"""lennatys.build.snapshot: the bundled app data snapshot (country-set blobs only)."""

from pathlib import Path

import json

import pytest

from lennatys.build import layout, snapshot
from lennatys.build.__main__ import main as build_main
from lennatys.build.pull import pull
from tests.test_build_country import client
from tests.test_build_pull import BASE, _serve, tree


@pytest.fixture(scope="module")
def published(tmp_path_factory):
    out = tmp_path_factory.mktemp("pub")
    assert build_main(["--out", str(out), "--no-legacy"], client=client()) == 0
    return out


def _blobs_of(out: Path, names) -> set[str]:
    m, _ = layout.load(out)
    return {s for n in names if n in m.sets for s in m.sets[n].sha256.values()}


def test_pull_sets_filter_writes_all_indexes_and_only_named_blobs(published, tmp_path):
    m, _ = layout.load(published)
    names = set(m.sets)
    assert len(names) > 1
    keep = {sorted(names)[0]}
    dest = tmp_path / "d"
    pull(BASE, dest, _serve(published), sets=keep)
    got = {p.name for p in (dest / "blobs").iterdir()}
    only = _blobs_of(published, keep)
    other = _blobs_of(published, names - keep) - only
    assert got == only and not (got & other)
    full = tree(published)
    pulled = tree(dest)
    assert {k: v for k, v in pulled.items() if not k.startswith("blobs/")} == \
        {k: v for k, v in full.items() if not k.startswith("blobs/") and not k.startswith(".build")}
    assert layout.load(dest)[0].sets.keys() == names
    for sha in only:
        layout.read_blob(dest, sha)  # verified


def test_pull_sets_filter_still_verifies(published, tmp_path):
    keep = {sorted(layout.load(published)[0].sets)[0]}
    sha = next(iter(_blobs_of(published, keep)))
    from lennatys.build.pull import PullError
    with pytest.raises(PullError):
        pull(BASE, tmp_path / "d", _serve(published, corrupt=f"blobs/{sha}"), sets=keep)


def test_snapshot_writes_plain_blobs_and_reports_size(published, tmp_path, capsys):
    out = tmp_path / "snap"
    names = set(layout.load(published)[0].sets)
    sets = names & set(snapshot.COUNTRY_SETS) or {sorted(names)[0]}
    rc = snapshot.main(["--base", BASE, "--out", str(out)], client=_serve(published), sets=sets)
    assert rc == 0
    only = _blobs_of(published, sets)
    files = {p.name: p.read_bytes() for p in (out / "blobs").iterdir()}
    assert set(files) == only
    for sha, data in files.items():  # served as static files: no gzip, sha of the bytes
        assert layout.sha256_bytes(data) == sha
    assert (out / "current.json").is_file()
    assert (out / "index").is_dir()
    listed = json.loads((out / "files.json").read_text())
    on_disk = sorted(str(f.relative_to(out)) for f in out.rglob("*") if f.is_file() and f.name != "files.json")
    assert sorted(listed) == on_disk
    assert "current.json" in listed and all(f"blobs/{s}" in listed for s in only)
    assert f"{sum(len(d) for d in files.values())} bytes" in capsys.readouterr().out


def test_snapshot_fails_over_the_cap(published, tmp_path, capsys):
    out = tmp_path / "snap"
    names = set(layout.load(published)[0].sets)
    rc = snapshot.main(["--base", BASE, "--out", str(out), "--max-bytes", "10"],
                       client=_serve(published), sets=names)
    assert rc == 3
    assert "over" in capsys.readouterr().err


def test_country_sets_are_the_five():
    assert set(snapshot.COUNTRY_SETS) == {"airspace", "uas", "aerial", "aerodromes", "obstacles"}


def test_snapshot_pull_failure_is_exit_2(tmp_path):
    assert snapshot.main(["--base", BASE, "--out", str(tmp_path / "s")], client=_serve(tmp_path / "none")) == 2
    assert not (tmp_path / "s" / "current.json").exists()
