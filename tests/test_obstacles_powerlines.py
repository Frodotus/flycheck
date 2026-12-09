import io
import json
import os
import zipfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from lennatys.sources.obstacles import (MAX_ENTRY_BYTES, fetch_obstacles, find_obstacle_zip,
                                        parse_obstacles)
from lennatys.sources.powerlines import filter_powerlines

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


def write_cache(tmp_path, age_days):
    f = tmp_path / "powerlines.geojson"
    f.write_text(json.dumps(LINE_FC))
    t = (NOW - timedelta(days=age_days)).timestamp()
    os.utime(f, (t, t))
    return f


# --- layers ---

class LayerStore:
    def __init__(self, store):
        self._s = store

    def __getattr__(self, n):
        return getattr(self._s, n)


# --- backoff + sanity guard ---


