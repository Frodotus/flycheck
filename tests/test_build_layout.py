"""Content-addressed data layout (schema 2, FlyCheck Stage 6 Task 1): blobs by sha256 (gzip),
per-set indexes, current.json written last. An hourly `--only uas` publish adds only the new uas
blob and index and replaces current.json; StaticStore answers the same from schema 2 as from the
schema-1 version dir of the same build; /data/ serves blobs gzip-encoded and immutable."""

import gzip
import json
import os
import shutil
import time
from pathlib import Path

import httpx
import pytest

from lennatys.build import BuildRejected, build, layout
from lennatys.build.__main__ import main
from lennatys.build.manifest import sha256_file
from tests.test_build_country import SETS, client

TS = "%Y-%m-%dT%H:%M:%SZ"


def _uas_renamed_client(base_handler):
    """Like `base_handler`, but every UAS zone name changes (same count: no gate)."""
    def handler(req: httpx.Request) -> httpx.Response:
        r = base_handler(req)
        if "uas-reservations" in str(req.url) and r.status_code == 200:
            d = json.loads(r.read())
            for f in d["features"]:
                f["name"] = f.get("name", "") + " B"
            return httpx.Response(200, json=d)
        return r
    return handler


def _files(out: Path) -> dict[str, bytes]:
    """Every file of the schema-2 layout (blobs, indexes, current.json), by path."""
    got = {"current.json": (out / "current.json").read_bytes()}
    for top in ("blobs", "index"):
        for p in (out / top).rglob("*"):
            if p.is_file():
                got[p.relative_to(out).as_posix()] = p.read_bytes()
    return got


def test_first_schema2_build_carries_over_from_a_schema1_publish(tmp_path, monkeypatch):
    """The live dir before the switch: current.json = {"version"} only."""
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    v = json.loads((out / "current.json").read_text())["version"]
    shutil.rmtree(out / "blobs")
    shutil.rmtree(out / "index")
    (out / "current.json").write_text(json.dumps({"version": v}))
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    m = build(out, None, client(), only={"uas"})
    assert set(m.sets) == set(SETS)
    lm, ptr = layout.load(out)
    assert ptr["sets"]["airspace"]["generated_at"] == "2026-12-01T00:00:00Z"
    for info in lm.sets.values():
        for sha in info.sha256.values():
            assert layout.read_blob(out, sha)


@pytest.mark.parametrize("damage", ["corrupt", "missing"])
def test_corrupt_previous_blob_rejects_and_keeps_pointer(tmp_path, damage):
    out = tmp_path / "out"
    build(out, None, client())
    before = (out / "current.json").read_bytes()
    sha = json.loads((out / "index" / "uas" / (json.loads(before)["sets"]["uas"]["index"] + ".json"))
                     .read_text())["files"]["uas.json"]
    if damage == "corrupt":
        (out / "blobs" / sha).write_bytes(gzip.compress(b"corrupt"))
    else:
        (out / "blobs" / sha).unlink()
    with pytest.raises(BuildRejected, match="uas"):
        build(out, None, client(), only={"aerodromes"})
    assert (out / "current.json").read_bytes() == before


# --- StaticStore reads schema 2 -----------------------------------------------------------------
POINTS = [(60.1725, 24.9350), (60.1725, 24.9425), (61.7625, 24.0350), (62.0020, 25.0000),
          (62.0020, 24.9940), (60.0401, 25.5050), (60.06, 25.505), (60.2293, 24.9119),
          (63.5, 28.0), (60.1863, 24.8669), (62.2, 25.005)]


# --- /data/ serves the layout ---------------------------------------------------------------------


def test_sha256_file_and_bytes_agree(tmp_path):
    p = tmp_path / "f"
    p.write_bytes(b"abc")
    assert sha256_file(p) == layout.sha256_bytes(b"abc")


# --- fix round 1 ------------------------------------------------------------------------------------
def _uas_blob(out: Path) -> Path:
    ptr = json.loads((out / "current.json").read_text())
    idx = json.loads((out / "index" / "uas" / f"{ptr['sets']['uas']['index']}.json").read_text())
    return out / "blobs" / idx["files"]["uas.json"]


def test_write_index_repairs_a_corrupt_existing_index(tmp_path):
    data = b'{"x":1}'
    sha, new = layout.write_index(tmp_path, "uas", data)
    assert new
    p = layout.index_path(tmp_path, "uas", sha)
    p.write_bytes(b'{"x":2}')
    assert layout.write_index(tmp_path, "uas", data) == (sha, True)
    assert p.read_bytes() == data
    assert layout.write_index(tmp_path, "uas", data) == (sha, False)


def test_write_blob_refuses_data_not_matching_the_digest(tmp_path):
    with pytest.raises(layout.LayoutError):
        layout.write_blob(tmp_path, layout.sha256_bytes(b"a"), b"b")


def test_a_second_concurrent_build_is_refused_without_touching_anything(tmp_path, monkeypatch, capsys):
    import fcntl
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    tmp_left = out / "20261130T000000Z.tmp-left"  # another build's work dir: must survive
    tmp_left.mkdir()
    old = time.time() - 3 * 86_400
    junk = out / "blobs" / ("e" * 64)
    junk.write_bytes(b"x")
    os.utime(junk, (old, old))
    before = {p: p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name != ".build.lock"}
    fd = os.open(out / ".build.lock", os.O_RDWR)
    fcntl.flock(fd, fcntl.LOCK_EX)  # the other build
    try:
        monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
        assert main(["--out", str(out), "--only", "uas"], client=client()) == 2
        assert "another build is running" in capsys.readouterr().err
        with pytest.raises(BuildRejected, match="another build"):
            build(out, None, client(), only={"uas"})
    finally:
        os.close(fd)
    after = {p: p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name != ".build.lock"}
    assert after == before and tmp_left.is_dir() and junk.exists()
    build(out, None, client(), only={"uas"})  # lock released: builds again
    assert not junk.exists()


