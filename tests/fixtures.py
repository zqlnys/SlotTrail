"""Check public fixture copies named as in docs/evidence.md. No downloads or game required.

Pass a directory containing the ten primary files as the only argument.
Only temporary copies are modified. Requires a built desktop binary.
"""
import argparse
import io
from pathlib import Path
import re
import struct
import tempfile
import zipfile

from openttd import Desktop, sha


# SHA-256 of each published file, including the raw Bedrock NBT fixture.
SAMPLES = [
    ("colecrouter", "stardew", "16f6dfe6a94d84f7a3c36e26850b0efc9bfb72ddd1261857d1bab57a0529aae9"),
    ("tfitz237", "stardew", "9621975b9b03c00c8f52ef9d6194013318ad44aa9512e4cc8ed369a600acc206"),
    ("level.dat", "bedrock", "585c66c97593acc3c12ee3acee6ec66dc41087405c299ccaa0f261e477740328"),
    ("dagpunk-1.rws.gz", "rimworld", "e9d7caab503321f0c3d43e784ee271fb80a1149ba8e77e6f2b216a7a4fe3ed4d"),
    ("dagpunk-2.rws.gz", "rimworld", "993a4eee4df74aff6e107d646c7b7ae2c0919ebf3f244cf4cbb7e35eda2980b1"),
    ("dagpunk-3.rws.gz", "rimworld", "4b12c5cec7eaa6a71b17c9b94a3fe6add249f3e89fb98bf25226b3b7f808f750"),
    ("EnzoMartin-Test.rws", "rimworld", "5ad0355dfc3b1f943e6241deee82d0533fedb93fa9d7250b62020ee928aa16d0"),
    ("EnzoMartin-V15.rws", "rimworld", "edc2bc2103f8e28188656852412b8b780a2a0fc9623844c124edb35ac32944a7"),
    ("Querz-level.dat", "minecraft", "c895c56c15183e3f9da9dc9791f8404840dec013a672ee39d4e045b2fdf6121c"),
    ("Minestom-level.dat", "minecraft", "a60f2e37183c090e25e0c333d27658065adba0b6de584693ed7890fcc449bdae"),
]


def prepare(folder, name, kind, data):
    if kind == "stardew":
        ident = re.search(b"<uniqueIDForThisGame>([^<]+)", data)
        folder = folder.with_name(folder.name + "_" + (ident[1].decode() if ident else "0"))
        folder.mkdir()
        # The public fixture supplies the primary XML only.
        (folder / "SaveGameInfo").write_bytes(b"<Farmer/>")
        return folder, folder / folder.name, data
    folder.mkdir()
    if kind == "rimworld":
        path = folder / name
        return path, path, data
    if kind == "bedrock":
        # This is a metadata-only fixture. Use an independent level.dat header
        # and a placeholder pointer. A full database is deliberately absent.
        assert b"StorageVersion" + struct.pack("<I", 4) in data
        data = struct.pack("<II", 4, len(data)) + data
        db = folder / "db"
        db.mkdir()
        (db / "CURRENT").write_bytes(b"MANIFEST-000001\n")
        (db / "MANIFEST-000001").write_bytes(b"QA placeholder")
    else:
        assert kind == "minecraft"
        (folder / "region").mkdir()
    return folder, folder / "level.dat", data


def test_one(temp, index, samples, name, kind, fingerprint):
    source = (samples / name).read_bytes()
    assert sha(source) == fingerprint, f"Check sample version: {name}"
    active, main, original = prepare(temp / f"Example-{index}", name, kind, source)
    if kind == "bedrock":
        damaged, method = original[8:], "bedrock-header"
    elif original.startswith(b"\x1f\x8b"):
        damaged, method = original[:-4], "gzip-tail"
    else:
        damaged, method = original + b"\0" * 3, "padding"
    expected = "partial" if kind == "bedrock" else "ok"
    main.write_bytes(original)
    app = Desktop(temp)
    try:
        app.op("connect", path=str(active))
        assert app.op("inspect", id="live")["health"]["status"] == expected
        assert not app.view["active"].get("entries")
        main.write_bytes(damaged)
        assert app.op("status")["raw"]
        assert app.op("inspect", id="live")["health"]["status"] == "bad"
        candidate = app.op("repair")
        entry = candidate["active"]["entries"][0]
        assert entry["method"] == method and main.read_bytes() == damaged
        app.op("restore", id=entry["id"], confirmed=True)
        app.restart()
        assert main.read_bytes() == original
        assert app.op("inspect", id="live")["health"]["status"] == expected
        profile = app.view["active"]
        prior = next(v for v in profile["entries"] if v["id"] == profile["last"]["entry"])
        assert prior["raw"] and not prior.get("until") and prior["primary"] == sha(damaged)
        report = app.op("inspect", id=prior["id"])
        assert report["verified"] and report["health"]["status"] == "bad"
        with zipfile.ZipFile(io.BytesIO(app.op("export", id=prior["id"]))) as archive:
            assert archive.testzip() is None
            target = main.relative_to(active.parent).as_posix()
            assert archive.read(target) == damaged
        print(f"OK {name} {method} {expected} | exact restore and archived original", flush=True)
    finally:
        app.close()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("samples", type=Path)
    args = parser.parse_args()
    for i, sample in enumerate(SAMPLES):
        with tempfile.TemporaryDirectory(prefix="slottrail-fixture-") as d:
            test_one(Path(d), i, args.samples, *sample)
