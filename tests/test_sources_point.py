import json
from datetime import UTC
from pathlib import Path

import httpx
import pytest
import respx

from lennatys.models import DensityCell
from lennatys.sources.adsb import TrafficUnavailable, fetch_adsb, parse_adsb
from lennatys.sources.flyk import parse_flyk
from lennatys.sources.population import fetch_cell, parse_wfs_cell
from lennatys.sources.terrain import fetch_elevation, parse_elevation

FIX = Path(__file__).parent / "fixtures"


def _b(name):
    return (FIX / name).read_bytes()


HOME = (61.4978000, 23.7610000)


def test_wfs_home_cell():
    c = parse_wfs_cell(_b("wfs_cell.json"), *HOME)
    assert c == DensityCell("1kmN6822E0327", 1200)


def test_wfs_empty_is_zero():
    assert parse_wfs_cell(_b("wfs_empty.json"), *HOME) == DensityCell("1kmN6822E0327", 0)


def test_wfs_hidden_cell_is_zero():
    d = json.loads(_b("wfs_cell.json"))
    d["features"][0]["properties"]["vaesto"] = -1
    assert parse_wfs_cell(json.dumps(d).encode(), *HOME).residents == 0
    del d["features"][0]["properties"]["vaesto"]
    assert parse_wfs_cell(json.dumps(d).encode(), *HOME).residents == 0


@respx.mock
def test_fetch_cell_and_elevation_urls():
    r = respx.get(url__startswith="https://geo.stat.fi/geoserver/vaestoruutu/wfs").respond(
        200, content=_b("wfs_cell.json")
    )
    e = respx.get(url__startswith="https://api.open-meteo.com/v1/elevation").respond(
        200, content=_b("elevation.json")
    )
    with httpx.Client() as c:
        assert fetch_cell(c, *HOME)
        assert parse_elevation(fetch_elevation(c, *HOME)) == 84.0
    assert "bbox=61.49769" in str(r.calls[0].request.url) and ",23.7609," in str(r.calls[0].request.url)
    assert e.called


def test_elevation():
    assert parse_elevation(_b("elevation.json")) == 84.0


def test_elevation_malformed():
    with pytest.raises(ValueError):
        parse_elevation(b'{"elevation": []}')
    with pytest.raises(ValueError):
        parse_elevation(b"nope")


def test_flyk_announcement_has_no_contact_fields():
    anns, contacts = parse_flyk(_b("flyk_announcements.json"))
    assert anns and contacts == {}
    a = anns[0]
    assert a.start.tzinfo is not None and a.start.utcoffset().total_seconds() == 0
    assert a.start.tzinfo == UTC
    assert a.radius_m == 1500 and a.max_alt_m == 120 and a.description == "Testikuvaus"
    assert not hasattr(a, "name") and not hasattr(a, "phonenumber")
    assert "Lentäjä" not in repr(a) and "0400000001" not in repr(a)


def test_flyk_contact_map():
    anns, contacts = parse_flyk(_b("flyk_announcements.json"), keep_contact=True)
    assert contacts["6b163da5bb2dddc2314e4f1f"] == ("Testi Lentäjä 1", "0400000001")
    assert len(contacts) == len(anns)


def test_flyk_malformed_skipped_and_nulls():
    d = {
        "features": [
            {"properties": {"_id": "x"}},
            {
                "properties": {
                    "_id": "ok",
                    "start": "2026-12-07T05:00:00.000Z",
                    "end": "2026-12-07T06:00:00.000Z",
                    "latitude": 60.0,
                    "longitude": 25.0,
                    "maxAltitude": 120,
                    "radius": None,
                    "type": "rpas",
                    "description": None,
                    "name": None,
                    "phonenumber": None,
                }
            },
        ]
    }
    anns, _ = parse_flyk(json.dumps(d).encode())
    assert [a.id for a in anns] == ["ok"]
    assert anns[0].radius_m == 0 and anns[0].description == ""


def test_adsb_parse():
    ac = parse_adsb(_b("adsb_point.json"))
    assert ac[0].callsign == "FIN5Z" and ac[0].alt_ft == 29875
    assert ac[1].callsign == "FIN8PK" and ac[1].alt_ft == 19625
    assert ac[1].gs_kt == 271.0 and ac[1].track == 23.0 and ac[1].seen_s == 5.591  # seen_pos: age of the position


def test_adsb_parse_atr_and_edge_cases():
    data = {
        "ac": [
            {"hex": "aa", "flight": "FIN440  ", "alt_baro": 22125, "lat": 60.0, "lon": 25.0, "seen": 1.5},
            {"hex": "bb", "alt_baro": "ground", "r": "OH-X", "lat": 1, "lon": 2},
            {"hex": "cc", "alt_geom": 500, "lat": 1, "lon": 2, "seen": 0.1, "seen_pos": 4.2},
            {"hex": "dd", "alt_baro": 100},
        ]
    }
    ac = parse_adsb(json.dumps(data).encode())
    assert [a.hex for a in ac] == ["aa", "bb", "cc"]
    assert ac[0].callsign == "FIN440" and ac[0].alt_ft == 22125 and ac[0].seen_s == 1.5
    assert ac[1].callsign == "OH-X" and ac[1].alt_ft == 0 and ac[1].seen_s == 0
    assert ac[2].callsign == "cc" and ac[2].alt_ft == 500 and ac[2].seen_s == 4.2


@respx.mock
def test_adsb_429_raises_unavailable():
    respx.get("https://api.adsb.lol/v2/point/60.0/25.0/20").respond(429)
    with httpx.Client() as c, pytest.raises(TrafficUnavailable):
        fetch_adsb(c, 60.0, 25.0, 20, None)


@respx.mock
def test_adsb_timeout_and_key_header():
    route = respx.get("https://api.adsb.lol/v2/point/60.0/25.0/20")
    route.side_effect = httpx.ConnectTimeout("t")
    with httpx.Client() as c, pytest.raises(TrafficUnavailable):
        fetch_adsb(c, 60.0, 25.0, 20, None)
    route.side_effect = None
    route.respond(200, content=b"{}")
    with httpx.Client() as c:
        fetch_adsb(c, 60.0, 25.0, 20, None)
        fetch_adsb(c, 60.0, 25.0, 20, "k")
    assert "x-api-key" not in route.calls[-2].request.headers
    assert route.calls[-1].request.headers["x-api-key"] == "k"
