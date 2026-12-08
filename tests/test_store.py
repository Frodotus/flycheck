from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from lennatys.config import Settings, load_settings
from lennatys.sources.population import fetch_cells, parse_wfs_cells
from lennatys.store import Store

FIX = Path(__file__).parent / "fixtures"
T0 = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


class Clock:
    def __init__(self):
        self.now = T0

    def __call__(self):
        return self.now


class Upstream:
    """MockTransport handler serving fixtures; flip `fail` to simulate outages."""

    def __init__(self):
        self.fail: set[str] = set()
        self.calls: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.calls.append(url)
        for key, fixture in [("supplements", "supplements_sample.json"), ("traficom", "ed269_sample.json"), ("openaip", "openaip_fi_sample.json"),
                             ("flyk", "flyk_announcements.json"), ("geo.stat.fi", "wfs_cell.json"),
                             ("open-meteo", "elevation.json"), ("adsb.lol", "adsb_point.json")]:
            if key in url:
                if key in self.fail:
                    return httpx.Response(503)
                return httpx.Response(200, content=(FIX / fixture).read_bytes())
        return httpx.Response(404)


def make():
    up, clk = Upstream(), Clock()
    store = Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(up)), clk)
    return store, up, clk


def test_refresh_and_stale():
    store, up, clk = make()
    assert store.stale(clk.now) == {"airspace", "uas", "flyk", "temporary", "aerial", "aerodromes"}  # never fetched
    for s in ("airspace", "uas", "flyk", "temporary"):
        assert store.refresh(s) is True
    assert store.stale(clk.now) == {"aerial", "aerodromes"}  # info-only sources, fetched separately
    assert {a.source for a in store.areas()} == {"openaip", "traficom", "temporary"}
    assert store.announcements()
    clk.now = T0 + timedelta(seconds=3 * 120 + 1)
    assert store.stale(clk.now) == {"flyk", "temporary", "aerial", "aerodromes"}
    clk.now = T0 + timedelta(days=3, seconds=1)
    assert store.stale(clk.now) == {"airspace", "uas", "flyk", "temporary", "aerial", "aerodromes"}


def test_refresh_failure_keeps_last_good():
    store, up, clk = make()
    store.refresh("uas")
    before = store.areas("traficom")
    t_ok = store.ages(clk.now)["uas"]
    clk.now = T0 + timedelta(hours=1)
    up.fail.add("traficom")
    assert store.refresh("uas") is False
    assert store.areas("traficom") == before
    assert store.ages(clk.now)["uas"] == t_ok + 3600  # age not reset by the failure


def test_contacts_kept_in_memory_only_via_contact():
    store, up, clk = make()
    store.refresh("flyk")
    a = store.announcements()[0]
    assert not hasattr(a, "name") and not hasattr(a, "phonenumber")
    name, phone = store.contact(a.id)
    assert name.startswith("Testi")
    assert store.contact("missing") is None


def test_point_caches_and_failures():
    store, up, clk = make()
    assert store.density(61.4978, 23.7610).residents == 1200
    assert store.density(61.4979, 23.7611).residents == 1200  # same 1 km cell: cached
    assert sum("geo.stat.fi" in u for u in up.calls) == 1
    assert store.terrain(61.4978, 23.7610) == 84.0
    up.fail.update({"geo.stat.fi", "open-meteo"})
    assert store.density(61.0, 24.0) is None  # failure → None (caller marks stale)
    assert store.terrain(61.0, 24.0) is None


def test_traffic_cache_and_unavailable():
    store, up, clk = make()
    t = store.traffic(61.50, 23.76)
    assert isinstance(t, list)
    store.traffic(61.496, 23.760)
    assert sum("adsb.lol" in u for u in up.calls) == 1  # same tile within 30 s
    clk.now = T0 + timedelta(seconds=31)
    up.fail.add("adsb.lol")
    assert store.traffic(61.50, 23.76) is None


def test_traffic_bad_json_is_unavailable():
    clk = Clock()
    http = httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, content=b"<html>nope</html>")))
    assert Store(Settings(token="t"), http, clk).traffic(60.1, 24.9) is None


def test_parse_wfs_cells():
    cells = parse_wfs_cells((FIX / "wfs_cell.json").read_bytes())
    assert len(cells) == 1
    gid, residents, geom = cells[0]
    assert (gid, residents) == ("1kmN6822E0327", 1200)
    assert geom.contains(__import__("shapely").Point(23.7610, 61.4978))
    assert parse_wfs_cells((FIX / "wfs_empty.json").read_bytes()) == []


def test_fetch_cells_bbox_axis_order():
    seen = []
    http = httpx.Client(transport=httpx.MockTransport(
        lambda r: seen.append(str(r.url)) or httpx.Response(200, content=b"{}")))
    fetch_cells(http, (24.8, 60.1, 25.0, 60.2))
    assert "bbox=60.1%2C24.8%2C60.2%2C25.0" in seen[0] or "bbox=60.1,24.8,60.2,25.0" in seen[0]


def test_load_settings(tmp_path):
    p = tmp_path / "c.toml"
    p.write_text('token = "abc"\nadsb_key = "k"\n[intervals]\nflyk = 60\n')
    s = load_settings(p)
    assert s.token == "abc" and s.adsb_key == "k"
    assert s.intervals == {"flyk": 60, "reservations": 120, "temporary": 120, "uas": 86400, "airspace": 86400,
                           "aerial": 604800, "aerodromes": 86400,
                           "obstacles": 86400, "powerlines": 2592000}
    assert s.cell_ttl_s == 30 * 86400
    p.write_text('token = ""\n')  # the public app needs no token; an empty or old one is fine
    assert load_settings(p).token is None
    p.write_text('token = "a"\n[intervals]\nbogus = 5\n')
    with pytest.raises(ValueError):
        load_settings(p)


def test_example_config_loads():
    s = load_settings(Path(__file__).parent.parent / "config.example.toml")
    assert s.token is None  # public app: no token in the example
