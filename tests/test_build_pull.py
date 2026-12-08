"""lennatys.build.pull: fetch the published tree (current.json, indexes, blobs) over plain HTTPS
into a local dir that the build accepts as --previous / carries sets over from."""

import gzip
import json
from pathlib import Path

import httpx
import pytest

from lennatys.build import layout
from lennatys.build.__main__ import main as build_main
from lennatys.build.pull import PullError, main as pull_main, pull
from tests.test_build_country import client

BASE = "https://data.example.test"


def _serve(root: Path, *, gzip_header=True, corrupt: str | None = None, missing: str | None = None):
    def handler(req: httpx.Request) -> httpx.Response:
        rel = req.url.path.lstrip("/")
        f = root / rel
        if rel == missing or not f.is_file():
            return httpx.Response(404)
        body = f.read_bytes()
        if corrupt and rel == corrupt:
            body = body[:-1] + b"X"
        if rel.startswith("blobs/") and gzip_header:
            return httpx.Response(200, content=body, headers={"Content-Encoding": "gzip"})
        if rel.startswith("blobs/"):
            return httpx.Response(200, content=body)
        return httpx.Response(200, content=body)
    return httpx.Client(transport=httpx.MockTransport(handler), base_url=BASE)


@pytest.fixture
def published(tmp_path):
    out = tmp_path / "pub"
    assert build_main(["--out", str(out), "--no-legacy"], client=client()) == 0
    return out


def tree(p: Path) -> dict:
    return {str(f.relative_to(p)): f.read_bytes() for f in sorted(p.rglob("*")) if f.is_file()}


def test_pull_reproduces_the_published_tree(published, tmp_path):
    dest = tmp_path / "pulled"
    n = pull(BASE, dest, _serve(published))
    assert n > 0
    assert tree(dest) == {k: v for k, v in tree(published).items() if not k.startswith(".build")}


def test_pull_with_raw_gzip_body_is_also_accepted(published, tmp_path):
    dest = tmp_path / "pulled"
    pull(BASE, dest, _serve(published, gzip_header=False))
    m, _ = layout.load(dest)
    assert m.sets


def test_pull_fails_without_current_json(tmp_path):
    with pytest.raises(PullError, match="current.json"):
        pull(BASE, tmp_path / "d", _serve(tmp_path / "empty"))
    assert not (tmp_path / "d" / "current.json").exists()


def test_corrupt_blob_is_rejected_and_pointer_not_written(published, tmp_path):
    ptr = layout.parse_pointer((published / "current.json").read_bytes())
    m, _ = layout.load(published)
    sha = next(iter(next(iter(m.sets.values())).sha256.values()))
    dest = tmp_path / "d"
    with pytest.raises(PullError):
        pull(BASE, dest, _serve(published, corrupt=f"blobs/{sha}"))
    assert not (dest / "current.json").exists()
    assert ptr


def test_missing_blob_fails(published, tmp_path):
    m, _ = layout.load(published)
    sha = next(iter(next(iter(m.sets.values())).sha256.values()))
    with pytest.raises(PullError):
        pull(BASE, tmp_path / "d", _serve(published, missing=f"blobs/{sha}"))


def test_pulled_tree_is_a_previous_for_an_incremental_build(published, tmp_path):
    dest = tmp_path / "pulled"
    pull(BASE, dest, _serve(published))
    before = layout.load(dest)[0]
    assert build_main(["--out", str(dest), "--only", "uas", "--no-legacy"], client=client()) == 0
    after = layout.load(dest)[0]
    assert set(after.sets) == set(before.sets)
    for name in before.sets:
        if name != "uas":
            assert after.sets[name].sha256 == before.sets[name].sha256


def test_main_exit_codes(published, tmp_path, monkeypatch):
    http = _serve(published)
    assert pull_main(["--base", BASE, "--out", str(tmp_path / "a")], client=http) == 0
    assert pull_main(["--base", BASE, "--out", str(tmp_path / "b")],
                     client=_serve(tmp_path / "empty")) == 2


def test_corrupt_gzip_stream_is_a_clean_pull_error(published, tmp_path):
    m, _ = layout.load(published)
    sha = next(iter(next(iter(m.sets.values())).sha256.values()))

    def handler(req: httpx.Request) -> httpx.Response:
        f = published / req.url.path.lstrip("/")
        if req.url.path == f"/blobs/{sha}":
            return httpx.Response(200, content=b"\x1f\x8b\x08\x00garbage-not-deflate")
        return httpx.Response(200, content=f.read_bytes()) if f.is_file() else httpx.Response(404)

    with pytest.raises(PullError):
        pull(BASE, tmp_path / "d", httpx.Client(transport=httpx.MockTransport(handler), base_url=BASE))
