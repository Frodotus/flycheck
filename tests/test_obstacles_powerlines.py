import io
import json
import os
import zipfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from lennatys.config import DEFAULT_INTERVALS, Settings
from lennatys.sources.obstacles import (MAX_ENTRY_BYTES, fetch_obstacles, find_obstacle_zip,
                                        parse_obstacles)
from lennatys.sources.powerlines import filter_powerlines
from lennatys.store import OPTIONAL_SOURCES, SOURCES, Store

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
ZIP = (FIX / "obstacles_sample.zip").read_bytes()
HEADER = "OBST ID;TYPE;COORD;LAT;LONG;HGT AGL (FT);ELEV MSL (FT);LGT COLOR;LGT TYPE;LGT INTST"


def page(*names):
    return "<html>" + "".join(f'<a href="/sites/default/files/2026-10/{n}">{n}</a>' for n in names) + "</html>"


def csv_zip(*rows, name="o.csv"):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(name, "\r\n".join([HEADER, *rows]) + "\r\n")
    return buf.getvalue()


def row(i, lat="61.9", lon="25.7", h="355", elev="983", lgt="R", typ="Mast"):
    return f"EFINOB {i};{typ};x;{lat};{lon};{h};{elev};{lgt};F;NIL"


class Clk:
    now = NOW

    def __call__(self):
        return self.now


# --- obstacles: link selection ---

def test_link_latest_not_after_today_ignores_chg_and_other():
    p = page("ef_efin_area1_obstdata_26_nov_2026.zip", "CHG_ef_efin_area1_obstdata_24_dec_2026.zip",
             "ef_efin_area1_obstdata_24_dec_2026.zip", "ef_efhk_ols_obstdata_16_APR_2026.zip",
             "CHG_ef_efin_area1_obstdata_26_nov_2026.zip")
    link = find_obstacle_zip(p, date(2026, 12, 7), "https://www.ais.fi/obstacles-suomi-finland")
    assert link == "https://www.ais.fi/sites/default/files/2026-10/ef_efin_area1_obstdata_26_nov_2026.zip"
    link = find_obstacle_zip(p, date(2026, 12, 24), "https://www.ais.fi/obstacles-suomi-finland")
    assert link.endswith("ef_efin_area1_obstdata_24_dec_2026.zip")


def test_link_all_future_picks_earliest():
    p = page("ef_efin_area1_obstdata_24_dec_2026.zip", "ef_efin_area1_obstdata_26_nov_2026.zip")
    assert find_obstacle_zip(p, date(2026, 1, 1)).endswith("26_nov_2026.zip")


def test_link_none():
    with pytest.raises(ValueError):
        find_obstacle_zip(page("CHG_ef_efin_area1_obstdata_26_nov_2026.zip"), date(2026, 12, 7))


def test_link_fixture_page():
    link = find_obstacle_zip((FIX / "obstacles_page.html").read_text(encoding="utf-8"), date(2026, 12, 7))
    assert "ef_efin_area1_obstdata_26_nov_2026.zip" in link and link.startswith("https://www.ais.fi/")


def test_fetch_two_requests_with_user_agent():
    seen = []

    def handler(r):
        seen.append((str(r.url), r.headers["user-agent"]))
        if r.url.path == "/obstacles-suomi-finland":
            return httpx.Response(200, text=page("ef_efin_area1_obstdata_26_nov_2026.zip"))
        return httpx.Response(200, content=ZIP)

    c = httpx.Client(transport=httpx.MockTransport(handler))
    assert fetch_obstacles(c, date(2026, 12, 7)) == ZIP
    assert len(seen) == 2 and all(ua == "lennatys/0.1" for _, ua in seen)


# --- obstacles: parse ---

def test_parse_fixture():
    obs = parse_obstacles(ZIP)
    assert len(obs) == 50
    o = obs[0]
    assert (o.id, o.type) == ("EFINOB 10031", "Mast")
    assert o.lat == pytest.approx(61.9308305888) and o.lon == pytest.approx(25.7317584521)
    assert o.height_agl_m == 108 and o.elev_msl_m == 300 and o.lit is True  # 355 ft, 983 ft


def test_parse_lit_flag_and_bad_rows():
    z = csv_zip(row(1, lgt="NIL"), row(2, lgt=""), row(3, lgt="W"), row(4, h="abc"),
                row(5, lat="x"), row(6, lat="95"), "short;row", row(7))
    obs = parse_obstacles(z)
    assert [o.id for o in obs] == ["EFINOB 1", "EFINOB 2", "EFINOB 3", "EFINOB 7"]
    assert [o.lit for o in obs] == [False, False, True, True]


def test_parse_rejects_oversized_entry():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("o.csv", HEADER + "\r\n" + "A" * (MAX_ENTRY_BYTES + 10))
    with pytest.raises(ValueError):
        parse_obstacles(buf.getvalue())


def test_parse_not_a_zip():
    with pytest.raises(ValueError):
        parse_obstacles(b"nope")


# --- obstacles: store ---

def obstacle_store(payloads, tmp_path):
    it = iter(payloads)

    def handler(r):
        if r.url.path == "/obstacles-suomi-finland":
            return httpx.Response(200, text=page("ef_efin_area1_obstdata_26_nov_2026.zip"))
        return httpx.Response(200, content=next(it))

    s = Settings(token="t")
    return Store(s, httpx.Client(transport=httpx.MockTransport(handler)), Clk(), cache_dir=tmp_path)


def test_obstacles_refresh_and_drop_rule(tmp_path):
    store = obstacle_store([csv_zip(*(row(i) for i in range(10))), csv_zip(*(row(i) for i in range(7))),
                            csv_zip(*(row(i) for i in range(8))), csv_zip()], tmp_path)
    assert store.refresh("obstacles") and len(store.obstacles_in((25, 61, 29, 62))) == 10
    assert not store.refresh("obstacles") and len(store.obstacles_in((25, 61, 29, 62))) == 10  # -30 %
    assert store.refresh("obstacles") and len(store.obstacles_in((25, 61, 29, 62))) == 8  # -20 % ok
    assert not store.refresh("obstacles")  # empty


def test_obstacles_and_powerlines_optional_never_stale(tmp_path):
    assert {"obstacles", "powerlines"} <= set(SOURCES) and {"obstacles", "powerlines"} <= set(OPTIONAL_SOURCES)
    assert DEFAULT_INTERVALS["obstacles"] == 86_400 and DEFAULT_INTERVALS["powerlines"] == 2_592_000
    store = obstacle_store([], tmp_path)
    assert not {"obstacles", "powerlines"} & store.stale(NOW)


# --- powerlines: filter ---

OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6">
  <node id="1" lat="62.0000" lon="25.0000"/><node id="2" lat="62.0001" lon="25.0100"/>
  <node id="3" lat="62.0002" lon="25.0200"/><node id="4" lat="62.1000" lon="25.0000"/>
  <node id="5" lat="62.1000" lon="25.0100"/>
  <way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/><tag k="power" v="line"/><tag k="voltage" v="110000"/></way>
  <way id="11"><nd ref="4"/><nd ref="5"/><tag k="power" v="minor_line"/></way>
  <way id="12"><nd ref="1"/><nd ref="4"/><tag k="highway" v="road"/></way>
  <way id="13"><nd ref="1"/><nd ref="5"/><tag k="power" v="cable"/></way>
</osm>
"""


def test_filter_osm_fixture(tmp_path):
    p = tmp_path / "x.osm"
    p.write_text(OSM)
    fc = filter_powerlines(p)
    feats = fc["features"]
    assert len(feats) == 2
    by = {f["properties"]["power"]: f for f in feats}
    assert by["line"]["properties"]["voltage"] == "110000"
    assert by["minor_line"]["properties"]["voltage"] is None
    assert by["line"]["geometry"]["type"] == "LineString"
    # near-collinear middle vertex (≈1 m off) removed by 5 m simplification
    assert len(by["line"]["geometry"]["coordinates"]) == 2


# --- powerlines: store ---

LINE_FC = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[25.0, 62.0], [25.1, 62.0]]},
     "properties": {"power": "line", "voltage": "110000"}},
    {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[29.0, 62.0], [29.1, 62.0]]},
     "properties": {"power": "minor_line", "voltage": None}}]}


class Downloader:
    def __init__(self, fail=False):
        self.calls = 0
        self.fail = fail

    def __call__(self, client, dest):
        self.calls += 1
        Path(dest).write_bytes(b"partial")
        if self.fail:
            raise httpx.ConnectError("boom")


def pl_store(tmp_path, download, flt=lambda p: LINE_FC):
    return Store(Settings(token="t"), httpx.Client(), Clk(), cache_dir=tmp_path,
                 powerline_download=download, powerline_filter=flt)


def write_cache(tmp_path, age_days):
    f = tmp_path / "powerlines.geojson"
    f.write_text(json.dumps(LINE_FC))
    t = (NOW - timedelta(days=age_days)).timestamp()
    os.utime(f, (t, t))
    return f


def test_cache_fresh_no_download(tmp_path):
    write_cache(tmp_path, 3)
    d = Downloader()
    store = pl_store(tmp_path, d)
    assert store.refresh("powerlines") and d.calls == 0
    assert len(store.powerlines_in((24, 61, 30, 63))) == 2
    assert store.ages(NOW)["powerlines"] == pytest.approx(3 * 86400)


def test_cache_stale_downloads_and_deletes_pbf(tmp_path):
    f = write_cache(tmp_path, 31)
    seen = []
    d = Downloader()
    store = pl_store(tmp_path, d, lambda p: seen.append(Path(p).exists()) or {
        "type": "FeatureCollection", "features": LINE_FC["features"]})
    assert store.refresh("powerlines")
    assert d.calls == 1 and seen == [True]
    assert not list(tmp_path.glob("*.pbf*"))
    assert len(json.loads(f.read_text())["features"]) == 2
    assert (tmp_path / "powerlines.attempt").exists()


def test_missing_cache_downloads(tmp_path):
    d = Downloader()
    store = pl_store(tmp_path, d)
    assert store.refresh("powerlines") and d.calls == 1
    assert (tmp_path / "powerlines.geojson").exists()


def test_download_failure_keeps_old_geojson(tmp_path):
    f = write_cache(tmp_path, 40)
    store = pl_store(tmp_path, Downloader(fail=True))
    assert not store.refresh("powerlines")
    assert len(store.powerlines_in((24, 61, 30, 63))) == 2  # loaded from old cache
    assert json.loads(f.read_text()) == LINE_FC
    assert not list(tmp_path.glob("*.pbf*"))


def test_filter_failure_keeps_old_and_cleans_pbf(tmp_path):
    f = write_cache(tmp_path, 40)

    def bad(p):
        raise RuntimeError("parse")

    store = pl_store(tmp_path, Downloader(), bad)
    assert not store.refresh("powerlines")
    assert json.loads(f.read_text()) == LINE_FC
    assert [p.name for p in tmp_path.glob("*.pbf*")] == ["finland-latest.osm.pbf"]  # kept, no .part


def test_no_data_at_all_works(tmp_path):
    store = pl_store(tmp_path, Downloader(fail=True))
    assert not store.refresh("powerlines")
    assert store.powerlines_in((24, 61, 30, 63)) == []
    assert "powerlines" not in store.stale(NOW)


def test_load_cached_on_startup_sets_age(tmp_path):
    write_cache(tmp_path, 5)
    d = Downloader()
    store = pl_store(tmp_path, d)
    store.load_powerlines_cache()
    assert d.calls == 0 and len(store.powerlines_in((25, 61.9, 25.2, 62.1))) == 1
    assert store.ages(NOW)["powerlines"] == pytest.approx(5 * 86400)


# --- layers ---

class LayerStore:
    def __init__(self, store):
        self._s = store

    def __getattr__(self, n):
        return getattr(self._s, n)


def layer_store(tmp_path):
    """The store behind the former layers (the phone now draws them from the static build)."""
    write_cache(tmp_path, 1)
    store = obstacle_store([csv_zip(row(1, lat="61.9", lon="25.7", h="355"),
                                    row(2, lat="62.5", lon="26.5", lgt="NIL"))], tmp_path)
    store._powerline_runner = lambda *a: pytest.fail("fresh cache: no build expected")
    store.refresh("obstacles")
    store.refresh("powerlines")
    return store


def test_obstacles_in_bbox(tmp_path):
    store = layer_store(tmp_path)
    (o,) = store.obstacles_in((25.5, 61.5, 29, 62))
    assert (o.lon, o.lat) == (25.7, 61.9)
    assert (o.id, o.type, o.height_agl_m, o.lit) == ("EFINOB 1", "Mast", 108, True)
    assert len(store.obstacles_in((25.5, 61.8, 26.5, 62.5))) == 2


def test_powerlines_in_bbox(tmp_path):
    (g, p), = layer_store(tmp_path).powerlines_in((24.9, 61.9, 25.2, 62.1))
    assert g.geom_type == "LineString"
    assert p == {"power": "line", "voltage": "110000"}


# --- backoff + sanity guard ---

def test_failure_then_immediate_rerun_no_download(tmp_path):
    write_cache(tmp_path, 40)
    d = Downloader(fail=True)
    store = pl_store(tmp_path, d)
    assert not store.refresh("powerlines") and d.calls == 1
    store.refresh("powerlines")
    assert d.calls == 1


def test_restart_with_recent_marker_no_download(tmp_path):
    write_cache(tmp_path, 40)
    (tmp_path / "powerlines.attempt").write_text((NOW - timedelta(days=6)).isoformat())
    d = Downloader()
    pl_store(tmp_path, d).refresh("powerlines")
    assert d.calls == 0


def test_old_marker_and_stale_cache_downloads(tmp_path):
    write_cache(tmp_path, 40)
    (tmp_path / "powerlines.attempt").write_text((NOW - timedelta(days=7, seconds=1)).isoformat())
    d = Downloader()
    assert pl_store(tmp_path, d).refresh("powerlines") and d.calls == 1


def test_filter_failure_keeps_pbf_and_retry_filters_only(tmp_path):
    write_cache(tmp_path, 40)
    calls = []

    def flt(p):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("parse")
        return LINE_FC

    d = Downloader()
    store = pl_store(tmp_path, d, flt)
    assert not store.refresh("powerlines")
    store._clock.now = NOW + timedelta(days=8)
    assert store.refresh("powerlines")
    assert d.calls == 1 and len(calls) == 2 and not list(tmp_path.glob("*.pbf*"))


def test_old_leftover_pbf_deleted_and_redownloaded(tmp_path):
    write_cache(tmp_path, 40)
    pbf = tmp_path / "finland-latest.osm.pbf"
    pbf.write_bytes(b"old")
    t = (NOW - timedelta(days=31)).timestamp()
    os.utime(pbf, (t, t))
    d = Downloader()
    assert pl_store(tmp_path, d).refresh("powerlines") and d.calls == 1


def test_empty_result_rejected_keeps_old(tmp_path):
    f = write_cache(tmp_path, 40)
    store = pl_store(tmp_path, Downloader(), lambda p: {"type": "FeatureCollection", "features": []})
    assert not store.refresh("powerlines")
    assert json.loads(f.read_text()) == LINE_FC and len(store.powerlines_in((24, 61, 30, 63))) == 2


def test_big_drop_rejected_and_first_build_accepts_small(tmp_path):
    f = write_cache(tmp_path, 40)
    store = pl_store(tmp_path, Downloader(), lambda p: {"type": "FeatureCollection",
                                                         "features": LINE_FC["features"][:1]})
    assert not store.refresh("powerlines") and json.loads(f.read_text()) == LINE_FC
    fresh = tmp_path / "new"
    s2 = pl_store(fresh, Downloader(), lambda p: {"type": "FeatureCollection",
                                                  "features": LINE_FC["features"][:1]})
    assert s2.refresh("powerlines")
