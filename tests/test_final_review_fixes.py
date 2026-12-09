"""Final whole-branch review fixes (feat/more-data): I1-I3, expired/started temporary areas."""
import re
from pathlib import Path

from lennatys.verdict import REQUIRED_SOURCES

ROOT = Path(__file__).resolve().parent.parent


def test_frontend_required_sources_mirror_backend():
    src = (ROOT / "frontend/src/lib/state.svelte.ts").read_text(encoding="utf-8")
    m = re.search(r"REQUIRED_SOURCES: readonly string\[\] = \[([^\]]*)\]", src)
    assert m, "REQUIRED_SOURCES not found in state.svelte.ts"
    assert re.findall(r"'([a-z]+)'", m.group(1)) == list(REQUIRED_SOURCES)


# --- shared fixtures ---------------------------------------------------------------------------
from datetime import timedelta  # noqa: E402

from lennatys.models import Context, DensityCell  # noqa: E402
from lennatys.sources.temporary import parse_temporary, temporary_activity  # noqa: E402
from lennatys.verdict import evaluate  # noqa: E402
from tests.test_temporary import LAT, LON, NOW, RC, broken, ev, fc, feat, make, one  # noqa: E402

PAST = (NOW - timedelta(hours=1)).isoformat()
FUTURE = (NOW + timedelta(hours=1)).isoformat()
STRAY = [[LON - 0.01, LAT - 0.01], [LON + 0.01, LAT - 0.01], [LON, LAT + 0.01]]


# --- 4: expired / started temporary areas (verdict) -------------------------------------------

def test_activity_helper():
    assert temporary_activity(one(active=True), NOW) == "active"
    assert temporary_activity(one(active=True, end=FUTURE), NOW) == "active"
    assert temporary_activity(one(active=True, end=PAST), NOW) == "expired"
    assert temporary_activity(one(active=False, becoming=True, start=FUTURE), NOW) == "becoming"
    assert temporary_activity(one(active=False, becoming=True, start=None), NOW) == "becoming"
    assert temporary_activity(one(active=False, becoming=True, start=PAST), NOW) == "active"
    assert temporary_activity(one(active=False, becoming=True, start=PAST, end=PAST), NOW) == "expired"
    assert temporary_activity(one(active=False), NOW) == "inactive"
    assert temporary_activity(one(active=None), NOW) == "unknown"
    assert temporary_activity(one(active=None, end=PAST), NOW) == "unknown"  # conservative
    (hull,) = parse_temporary(fc(broken("H", verts=STRAY)))
    assert temporary_activity(hull, NOW) == "unreadable"


def test_active_r_with_end_in_past_ignored():
    r = ev(one(cls="TEMPO R", name="EFR1", end=PAST))
    assert r.verdict == "voit" and not any("EFR1" in x for x in r.reasons)
    assert ev(one(cls="TEMPO R", name="EFR1", end=FUTURE)).verdict == "ei"


def test_becoming_with_start_passed_is_active():
    r = ev(one(cls="TEMPO R", name="EFR2", active=False, becoming=True, start=PAST))
    assert r.verdict == "ei" and "Väliaikainen rajoitusalue EFR2" in r.reasons
    assert not any("aktivoitumassa" in x for x in r.reasons)
    r = ev(one(cls="TEMPO D", name="EFD2", active=False, becoming=True, start=PAST))
    assert r.verdict == "voit" and "Väliaikainen vaara-alue EFD2 – ei rajoita lennättämistä" in r.reasons
    r = ev(one(cls="TEMPO R", name="EFR3", active=False, becoming=True, start=PAST, end=PAST))
    assert r.verdict == "voit" and not any("EFR3" in x for x in r.reasons)
    r = ev(one(cls="TEMPO R", name="EFR4", active=False, becoming=True, start=FUTURE))
    assert r.verdict == "voit" and any("EFR4 aktivoitumassa" in x for x in r.reasons)


def test_unknown_activity_with_end_in_past_still_tarkista():
    r = ev(one(cls="TEMPO R", name="EFR5", active=None, end=PAST))
    assert r.verdict == "tarkista"


def test_nearest_limit_follows_activity():
    far = [[LON + 0.05, LAT], [LON + 0.06, LAT], [LON + 0.06, LAT + 0.01], [LON + 0.05, LAT + 0.01],
           [LON + 0.05, LAT]]
    started = one(cls="TEMPO R", name="STARTED", active=False, becoming=True, start=PAST, coords=far)
    assert ev(started).nearest_limit.name == "STARTED"
    expired = one(cls="TEMPO R", name="EXPIRED", end=PAST, coords=far)
    assert ev(expired).nearest_limit is None


# --- I3: map layer activity + unreadable hulls ------------------------------------------------

def test_layer_activity_property():
    areas = [one(code="ACT", cls="TEMPO R"),
             one(code="BEC", cls="TEMPO R", active=False, becoming=True, start=FUTURE),
             one(code="STA", cls="TEMPO R", active=False, becoming=True, start=PAST),
             one(code="UNK", cls="TEMPO R", active=None),
             one(code="UNKOLD", cls="TEMPO R", active=None, end=PAST),
             one(code="OFF", cls="TEMPO R", active=False),
             one(code="EXP", cls="TEMPO R", end=PAST),
             *parse_temporary(fc(broken("HUL", "TEMPO R", verts=STRAY, name="Hull")))]
    # the map layer is drawn on the phone (engine temporaryActivity); the rule is this one
    by = {a.code: temporary_activity(a, NOW) for a in areas}
    assert {c: x for c, x in by.items() if x != "expired"} == {
        "ACT": "active", "BEC": "becoming", "STA": "active", "UNK": "unknown", "UNKOLD": "unknown",
        "OFF": "inactive", "HUL": "unreadable"}
    assert by["EXP"] == "expired"
    hull = next(a for a in areas if a.code == "HUL")
    assert hull.name == "Hull" and hull.floor.ref == "SFC" and hull.ceiling.ref == "UNL"


# --- I2: empty / truncated temporary feed rejected ---------------------------------------------

def codes(store):
    return sorted(a.code for a in store.areas("temporary"))


def test_empty_feed_rejected_when_active_areas_known():
    store, st, clk = make(fc(feat("EFR1919", "TEMPO R", end=None), feat("D1", active=False)))
    assert store.refresh("temporary")
    fetched = store.ages(NOW)["temporary"]
    clk.now = NOW + timedelta(seconds=120)
    st["body"] = fc()
    assert store.refresh("temporary") is False
    assert codes(store) == ["D1", "EFR1919"]
    assert store.ages(clk.now)["temporary"] == fetched + 120  # not marked fresh: ages toward stale
    r = evaluate(LAT, LON, RC, Context(store.areas(), DensityCell("g", 10), 100.0, [], [], set(), clk.now))
    assert r.verdict == "ei"


def test_empty_feed_rejected_for_becoming_and_unknown():
    for f in (feat("B", "TEMPO R", active=False, becoming=True, start=FUTURE),
              feat("U", "Other", active=None)):
        store, st, _ = make(fc(f))
        assert store.refresh("temporary")
        st["body"] = fc()
        assert store.refresh("temporary") is False


def test_empty_feed_rejected_when_only_unreadable_known():
    store, st, _ = make(fc(broken("X", "TEMPO R", verts=STRAY)))
    assert store.refresh("temporary") is False  # all dropped → rejected (ruling 10) …
    store, st, _ = make(fc(broken("X", "TEMPO R", verts=STRAY), *[feat(f"OK{i}", active=False)
                                                                 for i in range(9)]))
    assert store.refresh("temporary") and store.temporary_unreadable() == ("X",)
    st["body"] = fc()
    assert store.refresh("temporary") is False


def test_empty_feed_accepted_when_nothing_active_remains():
    # inactive, expired-active, NOTAM-only items: nothing to lose
    store, st, _ = make(fc(feat("OFF", active=False), feat("OLD", "TEMPO R", end=PAST),
                           feat("NT", None), feat("UO", "TEMPO R", active=None, end=PAST)))
    assert store.refresh("temporary")
    st["body"] = fc()
    assert store.refresh("temporary") and store.areas("temporary") == []
    store, st, _ = make(fc())
    assert store.refresh("temporary")  # first fetch (startup) may be empty


def test_more_than_half_vanishing_rejected():
    store, st, _ = make(fc(*[feat(f"A{i}", "TEMPO R") for i in range(4)], feat("OFF", active=False)))
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"), feat("NEW", "TEMPO D"))  # 3 of 4 gone
    assert store.refresh("temporary") is False and len(codes(store)) == 5
    st["body"] = fc(feat("A0", "TEMPO R"), feat("A1", "TEMPO R"))  # 2 of 4 gone: exactly 50 %
    assert store.refresh("temporary") and codes(store) == ["A0", "A1"]


def test_baseline_stays_last_accepted_set():
    store, st, _ = make(fc(*[feat(f"A{i}", "TEMPO R") for i in range(4)]))
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"))
    assert store.refresh("temporary") is False
    assert store.refresh("temporary") is False  # same truncated feed again: still rejected


def test_single_disappearance_accepted():
    store, st, _ = make(fc(feat("ONLY", "TEMPO R"), feat("OFF", active=False)))
    assert store.refresh("temporary")
    st["body"] = fc(feat("OFF", active=False))  # NOTAM cancelled
    assert store.refresh("temporary") and codes(store) == ["OFF"]
    store, st, _ = make(fc(feat("A", "TEMPO R"), feat("B", "TEMPO R")))
    assert store.refresh("temporary")
    st["body"] = fc(feat("A", "TEMPO R"), feat("C", "TEMPO D"))
    assert store.refresh("temporary") and codes(store) == ["A", "C"]


def test_two_of_two_vanishing_rejected_but_turning_inactive_is_not_vanishing():
    store, st, _ = make(fc(feat("A", "TEMPO R"), feat("B", "TEMPO R")))
    assert store.refresh("temporary")
    st["body"] = fc(feat("C", "TEMPO D"))
    assert store.refresh("temporary") is False
    st["body"] = fc(feat("A", "TEMPO R", active=False), feat("B", "TEMPO R", active=False))
    assert store.refresh("temporary") and codes(store) == ["A", "B"]


def test_expired_areas_not_counted_as_vanished():
    store, st, clk = make(fc(feat("A", "TEMPO R", end=FUTURE), feat("B", "TEMPO R", end=FUTURE),
                             feat("C", "TEMPO R")))
    assert store.refresh("temporary")
    clk.now = NOW + timedelta(hours=2)  # A and B have ended
    st["body"] = fc(feat("C", "TEMPO R"))
    assert store.refresh("temporary") and codes(store) == ["C"]


# --- 5: power-line build in a child process ----------------------------------------------------
import json  # noqa: E402
import sys  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402

import httpx  # noqa: E402
import pytest  # noqa: E402

from lennatys.config import Settings  # noqa: E402
from lennatys.sources import powerlines as pl  # noqa: E402
from lennatys.store import Store  # noqa: E402
from tests.test_obstacles_powerlines import LINE_FC, OSM, Clk, write_cache  # noqa: E402


def runner_store(tmp_path, runner=None):
    return Store(Settings(token="t"), httpx.Client(), Clk(), cache_dir=tmp_path, powerline_runner=runner)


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


def test_default_runner_is_a_subprocess(tmp_path):
    store = runner_store(tmp_path)
    assert isinstance(store._powerline_runner, pl.SubprocessBuildRunner)


def test_module_entry_point_filters_in_child_process(tmp_path):
    src = tmp_path / "x.osm"
    src.write_text(OSM)
    out = tmp_path / "out.json"
    pl.SubprocessBuildRunner()(tmp_path / "x.part", src, out)  # real `python -m` child, no download
    assert len(json.loads(out.read_text())["features"]) == 2


def test_store_uses_runner_output_and_keeps_rules(tmp_path):
    f = write_cache(tmp_path, 40)
    store = runner_store(tmp_path, pl.SubprocessBuildRunner(py(
        "import json,sys; open(sys.argv[2],'wb').write(b'x'); "
        f"open(sys.argv[3],'w').write(json.dumps({LINE_FC!r}))")))
    assert store.refresh("powerlines")
    assert json.loads(f.read_text()) == LINE_FC and not list(tmp_path.glob("*.pbf*"))
    assert not list(tmp_path.glob("*.tmp"))


def test_child_killed_keeps_old_cache_and_backoff(tmp_path):
    f = write_cache(tmp_path, 40)
    runs = []

    class Counting(pl.SubprocessBuildRunner):
        def __call__(self, *a):
            runs.append(1)
            return super().__call__(*a)

    store = runner_store(tmp_path, Counting(py("import os,signal; os.kill(os.getpid(), signal.SIGKILL)")))
    assert store.refresh("powerlines") is False  # e.g. OOM-killed: only the child dies
    assert json.loads(f.read_text()) == LINE_FC
    assert len(store.powerlines_in((24, 61, 30, 63))) == 2
    assert (tmp_path / "powerlines.attempt").exists()
    store.refresh("powerlines")
    assert runs == [1]  # 7-day backoff still applies


def test_bad_child_output_rejected(tmp_path):
    f = write_cache(tmp_path, 40)
    for code in ("import sys; open(sys.argv[3],'w').write('nope')",
                 "import sys; open(sys.argv[3],'w').write('{\"type\":\"FeatureCollection\",\"features\":[]}')"):
        (tmp_path / "powerlines.attempt").unlink(missing_ok=True)
        store = runner_store(tmp_path, pl.SubprocessBuildRunner(py(code)))
        assert store.refresh("powerlines") is False
        assert json.loads(f.read_text()) == LINE_FC


def test_close_terminates_running_child_and_restores_marker(tmp_path):
    write_cache(tmp_path, 40)
    old = (NOW - timedelta(days=30)).isoformat()
    (tmp_path / "powerlines.attempt").write_text(old)
    runner = pl.SubprocessBuildRunner(py("import time; time.sleep(60)"))
    store = runner_store(tmp_path, runner)
    result = {}
    t = threading.Thread(target=lambda: result.setdefault("ok", store.refresh("powerlines")))
    t.start()
    deadline = time.monotonic() + 10
    while runner.pid is None and time.monotonic() < deadline:
        time.sleep(0.01)
    pid = runner.pid
    assert pid is not None
    t0 = time.monotonic()
    store.close()
    t.join(10)
    assert not t.is_alive() and time.monotonic() - t0 < 8
    assert result["ok"] is False
    with pytest.raises(ProcessLookupError):  # child is gone (reaped)
        import os
        os.kill(pid, 0)
    # a build cut short by shutdown does not start the 7-day backoff
    assert (tmp_path / "powerlines.attempt").read_text() == old
    with pytest.raises(pl.BuildCancelled):
        runner(tmp_path / "a", tmp_path / "b", tmp_path / "c")  # no new child after close


def test_close_without_build_is_fine(tmp_path):
    runner_store(tmp_path).close()


def test_close_during_first_ever_build_removes_marker(tmp_path):
    runner = pl.SubprocessBuildRunner(py("import time; time.sleep(60)"))
    store = runner_store(tmp_path, runner)
    t = threading.Thread(target=store.refresh, args=("powerlines",))
    t.start()
    deadline = time.monotonic() + 10
    while runner.pid is None and time.monotonic() < deadline:
        time.sleep(0.01)
    store.close()
    t.join(10)
    assert not (tmp_path / "powerlines.attempt").exists()


def test_child_command_is_the_module_entry_point():
    cmd = pl.SubprocessBuildRunner()._cmd(Path("/a"), Path("/b"), Path("/c"))
    assert cmd[:3] == [sys.executable, "-m", "lennatys.sources.powerlines"] and cmd[3:] == ["/a", "/b", "/c"]


# --- follow-up 1: SIGTERM/SIGINT of the child = cancelled, not a failed attempt -----------------
import signal  # noqa: E402


class FakeProc:
    def __init__(self, rc):
        self.rc, self.pid = rc, 4242

    def wait(self, timeout=None):
        return self.rc

    def poll(self):
        return self.rc


def fake_runner(rc):
    return pl.SubprocessBuildRunner(popen=lambda *a, **kw: FakeProc(rc))


@pytest.mark.parametrize("rc", [-signal.SIGTERM, -signal.SIGINT])
def test_child_sigterm_or_sigint_is_cancelled(tmp_path, rc):
    with pytest.raises(pl.BuildCancelled):
        fake_runner(rc)(tmp_path / "a", tmp_path / "b", tmp_path / "c")
    f = write_cache(tmp_path, 40)
    old = (NOW - timedelta(days=30)).isoformat()
    (tmp_path / "powerlines.attempt").write_text(old)
    assert runner_store(tmp_path, fake_runner(rc)).refresh("powerlines") is False
    assert (tmp_path / "powerlines.attempt").read_text() == old  # no 7-day backoff
    assert json.loads(f.read_text()) == LINE_FC
    fresh = tmp_path / "fresh"
    assert runner_store(fresh, fake_runner(rc)).refresh("powerlines") is False
    assert not (fresh / "powerlines.attempt").exists()


@pytest.mark.parametrize("rc", [-signal.SIGKILL, 1])
def test_child_sigkill_or_error_is_a_failure(tmp_path, rc):
    with pytest.raises(RuntimeError):
        fake_runner(rc)(tmp_path / "a", tmp_path / "b", tmp_path / "c")
    write_cache(tmp_path, 40)
    assert runner_store(tmp_path, fake_runner(rc)).refresh("powerlines") is False
    assert (tmp_path / "powerlines.attempt").read_text().startswith("2026-12-07T12:00:00")


# --- follow-up 2: vanish-rule recovery ----------------------------------------------------------

def four_live():
    return make(fc(*[feat(f"A{i}", "TEMPO R") for i in range(4)]))


def test_same_truncated_set_accepted_after_3_intervals():
    store, st, clk = four_live()
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"), feat("NEW", "TEMPO D"))
    for dt in (0, 120, 240, 359):
        clk.now = NOW + timedelta(seconds=dt)
        assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=360)
    assert store.refresh("temporary") is True and codes(store) == ["A0", "NEW"]
    assert "temporary" not in store.stale(clk.now)


def test_recovery_logs_warning(caplog):
    store, st, clk = four_live()
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"))
    store.refresh("temporary")
    clk.now = NOW + timedelta(seconds=400)
    with caplog.at_level("WARNING"):
        assert store.refresh("temporary")
    assert any("persisted" in r.getMessage() for r in caplog.records if r.levelname == "WARNING")


def test_different_set_resets_timer():
    store, st, clk = four_live()
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"))
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=300)
    st["body"] = fc(feat("A1", "TEMPO R"))  # different set: timer restarts here
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=400)
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=660)
    assert store.refresh("temporary") is True and codes(store) == ["A1"]


def test_failed_fetch_in_between_resets_timer():
    store, st, clk = four_live()
    assert store.refresh("temporary")
    st["body"] = fc(feat("A0", "TEMPO R"))
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=120)
    st["status"] = 503
    assert store.refresh("temporary") is False
    st["status"] = 200
    clk.now = NOW + timedelta(seconds=400)
    assert store.refresh("temporary") is False  # restarted at 400 s
    clk.now = NOW + timedelta(seconds=760)
    assert store.refresh("temporary") is True


def test_empty_feed_needs_1800_s():
    store, st, clk = four_live()
    assert store.refresh("temporary")
    st["body"] = fc()
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=1799)
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=1800)
    assert store.refresh("temporary") is True and store.areas("temporary") == []


def test_recovery_uses_configured_interval():
    from lennatys.config import DEFAULT_INTERVALS
    clk = type("C", (), {"now": NOW, "__call__": lambda self: self.now})()
    body = {"b": fc(*[feat(f"A{i}", "TEMPO R") for i in range(4)])}
    client = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=body["b"])))
    store = Store(Settings(token="t", intervals={**DEFAULT_INTERVALS, "temporary": 60}), client, clk)
    assert store.refresh("temporary")
    body["b"] = fc(feat("A0", "TEMPO R"))
    assert store.refresh("temporary") is False
    clk.now = NOW + timedelta(seconds=180)
    assert store.refresh("temporary") is True
