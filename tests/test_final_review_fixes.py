"""Final whole-branch review fixes (feat/more-data): I1-I3, expired/started temporary areas."""
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


# --- shared fixtures ---------------------------------------------------------------------------



# --- 4: expired / started temporary areas (verdict) -------------------------------------------


# --- I3: map layer activity + unreadable hulls ------------------------------------------------


# --- I2: empty / truncated temporary feed rejected ---------------------------------------------

def codes(store):
    return sorted(a.code for a in store.areas("temporary"))


# --- 5: power-line build in a child process ----------------------------------------------------
import json  # noqa: E402
import sys  # noqa: E402

import httpx  # noqa: E402

from lennatys.sources import powerlines as pl  # noqa: E402
from tests.test_obstacles_powerlines import LINE_FC, OSM


def py(code):
    """Command factory for SubprocessBuildRunner: run `code` with argv = part, pbf, out."""
    return lambda part, pbf, out: [sys.executable, "-c", code, str(part), str(pbf), str(out)]


def test_build_downloads_when_missing_then_filters(tmp_path):
    part, pbf, out = tmp_path / "x.part", tmp_path / "x.pbf", tmp_path / "out.json"
    calls = []

    def download(client, dest):
        calls.append("dl")
        dest.write_bytes(b"pbf")

    def flt(p):
        calls.append(("flt", Path(p).read_bytes()))
        return LINE_FC

    pl.build(part, pbf, out, client=httpx.Client(), download=download, filter_=flt)
    assert calls == ["dl", ("flt", b"pbf")] and not part.exists() and pbf.exists()
    assert json.loads(out.read_text()) == LINE_FC
    calls.clear()
    pl.build(part, pbf, out, client=httpx.Client(), download=download, filter_=flt)
    assert calls == [("flt", b"pbf")]  # pbf already there: filter only


def test_module_entry_point_filters_in_child_process(tmp_path):
    src = tmp_path / "x.osm"
    src.write_text(OSM)
    out = tmp_path / "out.json"
    pl.SubprocessBuildRunner()(tmp_path / "x.part", src, out)  # real `python -m` child, no download
    assert len(json.loads(out.read_text())["features"]) == 2


def test_child_command_is_the_module_entry_point():
    cmd = pl.SubprocessBuildRunner()._cmd(Path("/a"), Path("/b"), Path("/c"))
    assert cmd[:3] == [sys.executable, "-m", "lennatys.sources.powerlines"] and cmd[3:] == ["/a", "/b", "/c"]


# --- follow-up 1: SIGTERM/SIGINT of the child = cancelled, not a failed attempt -----------------


class FakeProc:
    def __init__(self, rc):
        self.rc, self.pid = rc, 4242

    def wait(self, timeout=None):
        return self.rc

    def poll(self):
        return self.rc


def fake_runner(rc):
    return pl.SubprocessBuildRunner(popen=lambda *a, **kw: FakeProc(rc))


# --- follow-up 2: vanish-rule recovery ----------------------------------------------------------


