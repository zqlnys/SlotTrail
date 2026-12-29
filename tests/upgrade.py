"""Cross-version library and interrupted-trial test using a 0.3.0 desktop binary."""
from pathlib import Path
import os
import tempfile
from openttd import Desktop

V3 = Path(os.environ["SLOT_LEGACY"]).resolve()
V4 = Path(os.environ.get("SLOT_BINARY", Path(__file__).resolve().parents[1] / "dist/SlotTrail")).resolve()


def check(temp):
    active = temp / "旧版存档" / "Colony 1.rws"
    active.parent.mkdir()
    laptop = temp / "old.rws"
    first = b"<savegame><game><ticksGame>34664</ticksGame></game></savegame>"
    second = first.replace(b"34664", b"43432")
    active.write_bytes(first)
    laptop.write_bytes(second)

    os.environ["SLOT_BINARY"] = str(V3)
    old = Desktop(temp)
    try:
        assert old.version == "SlotTrail 0.3.0"
        old.op("connect", path=str(active))
        keep = old.op("save", label="冬季的营地")["created"]
        other = old.op("import", path=str(laptop))["created"]
        review = old.op("prepare", a=other, b="live")["active"]["session"]
        old.op("trial", id=review["id"], side="A", confirmed=True)
        assert active.read_bytes() == second
    finally:
        old.close()

    os.environ["SLOT_BINARY"] = str(V4)
    current = Desktop(temp)
    try:
        assert current.version == "SlotTrail 0.4.0"
        assert current.view["active"]["session"]["phase"] == "a"
        assert current.op("inspect", id=keep)["verified"]
        current.op("cancel", id=review["id"], confirmed=True)
        assert active.read_bytes() == first
        assert current.op("inspect", id=keep)["health"]["value"] == "34664"
        current.op("restore", id=other, confirmed=True)
        assert active.read_bytes() == second
        previous = current.previous(active, first)
        current.op("restore", id=previous, confirmed=True)
        current.restart()
        assert active.read_bytes() == first
        assert current.op("inspect", id="live")["health"]["status"] == "ok"
        assert any(v["id"] == keep and v["label"] == "冬季的营地"
                   for v in current.view["active"]["entries"])
        print("OK · 0.3.0 → 0.4.0 · Unicode paths, saved trial, previous archive, export, rollback and undo")
    finally:
        current.close()


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    with tempfile.TemporaryDirectory(prefix="slot-upgrade-") as directory:
        check(Path(directory))
