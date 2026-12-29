"""Run the actual desktop binary against new OpenTTD 14.1 maps on Linux.

Requires Python 3, an OpenTTD installation with OpenGFX, and npm run build:desktop.
Optional environment variables: OTTD, OTTD_DATA (share/games/openttd), SLOT_BINARY.
The game only sees a temporary HOME. No saves, Steam or online services needed.
"""
import hashlib
import io
import json
import lzma
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.error
import urllib.request
import zipfile
import zlib


def sha(data):
    return hashlib.sha256(data).hexdigest()


def signature(data):
    """Independently compare date and map content after a real load + re-save."""
    assert data[:4] in (b"OTTZ", b"OTTX")
    raw = (zlib.decompress if data[:4] == b"OTTZ" else lzma.decompress)(data[8:])
    buf = io.BytesIO(raw)

    def get(size):
        part = buf.read(size)
        assert len(part) == size
        return part

    def gamma():
        first = get(1)[0]
        mask, count = 128, 0
        while count < 4 and first & mask:
            first ^= mask
            count += 1
            mask >>= 1
        return (first << (count * 8)) | int.from_bytes(get(count), "big")

    records = {}
    while (key := get(4)) != bytes(4):
        tag = get(1)[0]
        if tag & 15:
            rows = []
            while size := gamma():
                rows.append(get(size - 1))
            records[key] = rows
        else:
            length = (tag >> 4 << 24) | int.from_bytes(get(3), "big")
            records[key] = [get(length)]
    assert not buf.read()
    return {
        "day": int.from_bytes(records[b"DATE"][1][:4], "big"),
        "dimensions": list(struct.unpack(">II", records[b"MAPS"][1])),
        "terrain": sha(records[b"MAPH"][0]),
        "tiles": sha(records[b"MAPT"][0]),
    }


class Game:
    def __init__(self, temp):
        self.temp = temp
        self.data = temp / ".local/share/openttd"
        self.saves = self.data / "save"
        self.saves.mkdir(parents=True)
        self.config = temp / ".config/openttd/openttd.cfg"
        self.config.parent.mkdir(parents=True)
        (self.data / "scripts").mkdir()
        self.env = dict(os.environ, HOME=str(temp), XDG_DATA_HOME=str(temp / ".local/share"),
                        XDG_CONFIG_HOME=str(temp / ".config"), XDG_CACHE_HOME=str(temp / ".cache"))
        if os.getenv("OTTD_DATA"):
            for folder in ("baseset", "lang", "ai", "game"):
                src = Path(os.environ["OTTD_DATA"]).resolve() / folder
                if src.is_dir():
                    (self.data / folder).symlink_to(src, target_is_directory=True)
        self.bin = os.getenv("OTTD") or shutil.which("openttd") or "/usr/games/openttd"
        self.loaded = []
        self.rejected = []

    def run(self, name, src=None, *, seed=1231234, year=1955, codec="zlib:6", broken=False):
        self.config.write_text(
            "[misc]\nsavegame_format = " + codec + "\n[gui]\nthreaded_saves = false\n"
            "[game_creation]\nmap_x = 7\nmap_y = 7\n[network]\nsurvey_participation = no\n"
        )
        output = self.saves / (name + ".sav")
        assert not output.exists()
        (self.data / "scripts/game_start.scr").write_text("save " + name + "\n")
        args = [self.bin, "-s", "null", "-m", "null", "-v", "null:ticks=90",
                "-M", "NoMusic", "-S", "NoSound", "-x", "-d", "sl=2"]
        args += ["-g", str(src)] if src else ["-G", str(seed), "-t", str(year), "-g"]
        proc = subprocess.run(args, cwd=self.temp, env=self.env, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, timeout=40)
        if broken:
            # The engine may exit with 0 even if loading failed.
            assert "Game Load Failed" in proc.stdout and not output.exists(), proc.stdout
            self.rejected.append(name)
            return
        assert proc.returncode == 0 and "Game Load Failed" not in proc.stdout and output.exists(), proc.stdout
        result = output.read_bytes()
        if src:
            assert signature(src.read_bytes()) == signature(result), name
            self.loaded.append(name)
        return result


class Desktop:
    def __init__(self, temp):
        default = Path(__file__).resolve().parents[1] / "dist/SlotTrail"
        self.bin = Path(os.getenv("SLOT_BINARY", default)).resolve()
        self.version = subprocess.check_output([self.bin, "--version"], text=True).strip()
        self.library = temp / "Library"
        self.proc = None
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.restart()

    def close(self):
        if self.proc:
            self.proc.terminate()
            self.proc.wait(timeout=10)
            self.proc.stdout.close()
            self.proc = None

    def restart(self):
        self.close()
        self.proc = subprocess.Popen([self.bin, "--no-open", "--library", self.library],
                                     stdout=subprocess.PIPE, text=True)
        line = next((ln for ln in self.proc.stdout if ln.startswith("http://127.0.0.1:")), "")
        if not line:
            raise RuntimeError("SlotTrail did not start")
        self.origin, self.secret = line.strip().split("/#session=")
        self.view = {}
        self.op("status")

    def op(self, name, *, fail=None, **fields):
        fields["revision"] = self.view.get("revision", "")
        current = self.view.get("live") or self.view.get("raw")
        if current:
            fields.setdefault("expected", current["hash"])
        req = urllib.request.Request(self.origin + "/local/" + name, json.dumps(fields).encode(),
                                     {"Origin": self.origin, "X-SlotTrail": self.secret,
                                      "Content-Type": "application/json"})
        try:
            with self.http.open(req, timeout=20) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            reason = json.loads(error.read())["error"]
            assert fail and fail == reason, (name, reason, fail)
            return
        assert not fail, (name, fail)
        if name == "export":
            return body
        data = json.loads(body)
        if "revision" in data:
            self.view = data
        return data

    def previous(self, path, before, *, bad=False):
        self.restart()
        profile = self.view["active"]
        receipt = profile["last"]
        assert self.view["live"]["hash"] == receipt["after"]
        entry = next(v for v in profile["entries"] if v["id"] == receipt["entry"])
        assert entry["hash"] == receipt["before"] and not entry.get("until")
        assert entry["primary"] == sha(before)
        assert bool(entry.get("raw")) == bad
        folder = self.library / "objects" / entry["hash"]
        copy = folder / "verified" if (folder / "verified").exists() else folder / "slot"
        assert copy.read_bytes() == before
        inspected = self.op("inspect", id=entry["id"])
        assert inspected["verified"] and inspected["health"]["status"] == ("bad" if bad else "ok")
        with zipfile.ZipFile(io.BytesIO(self.op("export", id=entry["id"]))) as archive:
            assert archive.testzip() is None and archive.namelist() == [path.name]
            assert archive.read(path.name) == before
        return entry["id"]


def run_test(temp):
    game = Game(temp)
    app = Desktop(temp)
    try:
        original = game.run("original")
        other = game.run("second", year=1984, seed=81818, codec="lzma:2")
        assert original[:4] == b"OTTZ" and other[:4] == b"OTTX"
        assert signature(original)["day"] != signature(other)["day"]
        game.run("control", game.saves / "original.sav")
        path = game.saves / "active.sav"
        path.write_bytes(original[:-4])
        game.run("missingfooter", path, broken=True)
        app.op("connect", path=str(path))
        assert app.view["active"]["game"] == "openttd"
        h = app.op("inspect", id="live")["health"]
        assert h["status"] == "bad" and h["method"] == "zlib-tail", h
        candidate = app.op("repair")["created"]
        assert path.read_bytes() == original[:-4]
        verified = app.op("inspect", id=candidate)
        assert verified["verified"] and verified["primary"] == sha(original)
        app.op("restore", id=candidate, confirmed=True)
        assert path.read_bytes() == original
        game.run("repaired", path)
        bad = app.previous(path, original[:-4], bad=True)
        app.op("restore", id=bad, confirmed=True, fail="unsafe-copy")
        assert path.read_bytes() == original

        snapshot = app.op("save", label="1955")["created"]
        trunc = original[:len(original) // 2]
        path.write_bytes(trunc)
        game.run("truncated", path, broken=True)
        app.op("status")
        candidate = app.op("repair")
        assert candidate["active"]["entries"][0]["method"] == "backup"
        assert path.read_bytes() == trunc
        app.op("restore", id=candidate["created"], confirmed=True)
        assert path.read_bytes() == original
        app.previous(path, trunc, bad=True)
        game.run("recovered", path)

        path.write_bytes(other[:-12])
        game.run("missingxzfooter", path, broken=True)
        app.op("status")
        h = app.op("inspect", id="live")["health"]
        assert h["status"] == "bad" and h["method"] == "xz-tail", h
        candidate = app.op("repair")["created"]
        assert path.read_bytes() == other[:-12]
        app.op("restore", id=candidate, confirmed=True)
        assert path.read_bytes() == other
        app.previous(path, other[:-12], bad=True)
        game.run("repairedxz", path)
        app.op("status")
        h = app.op("inspect", id="live")["health"]
        assert h["status"] == "ok" and "xz" in h["checks"], h
        game.run("before", path)
        # Damage the archive itself while a different save is active. The
        # live file cannot supply the missing bytes in this scenario.
        entry = next(v for v in app.view["active"]["entries"] if v["id"] == snapshot)
        folder = app.library / "objects" / entry["hash"]
        (folder / "slot").write_bytes(original[:-2])
        assert app.op("inspect", id=snapshot)["health"]["code"] == "corrupt"
        app.op("restore", id=snapshot, confirmed=True, fail="corrupt")
        app.op("repairBackup", id=snapshot, expected=entry["hash"])
        assert path.read_bytes() == other
        assert (folder / "slot").read_bytes() == original[:-2]
        assert (folder / "verified").read_bytes() == original
        app.restart()
        assert app.op("inspect", id=snapshot)["verified"]
        app.op("restore", id=snapshot, confirmed=True)
        assert path.read_bytes() == original
        undo = app.previous(path, other)
        game.run("rollback", path)
        app.op("restore", id=undo, confirmed=True)
        assert path.read_bytes() == other
        app.previous(path, original)
        game.run("undo", path)

        path.write_bytes(b"")
        app.op("status")
        assert app.op("inspect", id="live")["health"]["code"] == "empty"
        app.op("restore", id=snapshot, confirmed=True)
        app.previous(path, b"", bad=True)
        game.run("isempty", path)
        path.unlink()
        app.op("status")
        app.op("recreate", id=snapshot, confirmed=True)
        assert path.read_bytes() == original
        game.run("recreated", path)
        orphan = game.saves / "orphan.sav"
        orphan.write_bytes(trunc)
        app.op("connect", path=str(orphan))
        app.op("repair", fail="unrepairable")
        assert orphan.read_bytes() == trunc
        print(json.dumps({
            "build": app.version, "binarySHA256": sha(app.bin.read_bytes()),
            "original": dict(signature(original), sha256=sha(original), bytes=len(original)),
            "second": dict(signature(other), sha256=sha(other), bytes=len(other)),
            "rejectedByGame": game.rejected, "loadedAndResaved": game.loaded,
            "archivesVerifiedAfterRestart": 6, "orphanUnchanged": True, "archivedReplicaVerified": True,
        }, indent=2))
    finally:
        app.close()


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O so that the assertions are enabled")
    with tempfile.TemporaryDirectory(prefix="slottrail-openttd-") as tmp:
        run_test(Path(tmp))
