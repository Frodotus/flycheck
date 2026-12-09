import io
import re
import json
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from shapely.geometry import Point

from lennatys.config import DEFAULT_INTERVALS, Settings
from lennatys.models import Aerodrome, Context, DensityCell, Profile
from lennatys.sources.aerial import find_kmz_link, parse_aerial
from lennatys.sources.aerodromes import parse_aerodromes
from lennatys.store import SOURCES, Store
from lennatys.verdict import REQUIRED_SOURCES, evaluate
from tests.test_api import check

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
LAT, LON = 62.0, 25.0
RC = Profile("sil16", "rc")
KMZ = (FIX / "aerial_sample.kmz").read_bytes()
APT = (FIX / "aerodromes_sample.json").read_bytes()


def kmz(kml: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("doc.kml", kml)
    return buf.getvalue()


def pm(name, *rings, desc="<![CDATA[ORG MAASK POC Matti Meikalainen SPOSTI matti@example.fi]]>"):
    polys = "".join(f"<Polygon><outerBoundaryIs><LinearRing><coordinates>{r}</coordinates>"
                    "</LinearRing></outerBoundaryIs></Polygon>" for r in rings)
    return f"<Placemark><name>{name}</name><description>{desc}</description><MultiGeometry>{polys}</MultiGeometry></Placemark>"


SQ = "25.0,62.0,0 25.1,62.0,0 25.1,62.1,0 25.0,62.1,0 25.0,62.0,0"
SQ2 = "29.0,62.0,0 29.1,62.0,0 29.1,62.1,0 29.0,62.1,0 29.0,62.0,0"
KML = '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>{}</Document></kml>'


# --- scraper ---

def test_scraper_current_page_fixture():
    link = find_kmz_link((FIX / "aerial_page.html").read_text(encoding="utf-8"))
    assert link == ("https://puolustusvoimat.fi/documents/1948673/0/Ilmakuvausrajoitusaluepäivitys.kmz/"
                    "ca0e870e-7558-e0de-e106-9a05e491e832?t=1772626677390")


def test_scraper_changed_page_relative_link():
    link = find_kmz_link((FIX / "aerial_page_changed.html").read_text(encoding="utf-8"))
    assert link == ("https://puolustusvoimat.fi/documents/1948673/0/"
                    "Ilmakuvausrajoitusalueet_2027.KMZ/0000-1111?t=1&v=2")


def test_scraper_no_link():
    with pytest.raises(ValueError):
        find_kmz_link("<html><a href='/x.pdf'>x</a></html>")


# --- KML ---

def test_parse_fixture():
    areas = parse_aerial(KMZ)
    assert len(areas) == 6 and areas[0].name == "Taipalsaaren ampuma-alue"
    assert all(not a.geom.is_empty for a in areas)


def test_parse_multigeometry_and_no_description_retained():
    areas = parse_aerial(kmz(KML.format(pm("PSPR Riihimäki", SQ, SQ2))))
    (a,) = areas
    assert a.name == "PSPR Riihimäki" and a.geom.geom_type == "MultiPolygon"
    assert a.geom.contains(Point(25.05, 62.05)) and a.geom.contains(Point(29.05, 62.05))
    assert set(vars(a)) == {"name", "geom"} or {f for f in a.__dataclass_fields__} == {"name", "geom"}
    assert "matti" not in repr(a).lower() and "MAASK" not in repr(a)


def test_parse_skips_bad_placemarks():
    far = "100.0,10.0,0 100.1,10.0,0 100.1,10.1,0 100.0,10.0,0"
    body = pm("Hyvä", SQ) + pm("Kaukana", far) + pm("", SQ) + pm("Rikki", "a,b,c d,e,f")
    assert [a.name for a in parse_aerial(kmz(KML.format(body)))] == ["Hyvä"]


def test_parse_rejects_entities_and_huge_entries():
    evil = '<?xml version="1.0"?><!DOCTYPE k [<!ENTITY a "x">]><kml/>'
    with pytest.raises(ValueError):
        parse_aerial(kmz(evil))
    with pytest.raises(ValueError):
        parse_aerial(kmz(KML.format(" " * (20 * 1024 * 1024 + 1))))
    with pytest.raises(Exception):
        parse_aerial(b"not a zip")


# --- aerodromes parse ---

def test_parse_aerodromes_fixture():
    aps = parse_aerodromes(APT)
    assert len(aps) == 12
    assert sum(a.icao is None for a in aps) == 1
    kem = next(a for a in aps if a.icao == "EFKM")
    assert kem.name == "KEMIJÄRVI" and kem.type == 2


def test_parse_aerodromes_skips_malformed_and_rejects_non_collection():
    good = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [25, 62]},
            "properties": {"name": "X", "icaoCode": "", "type": 2}}
    bad = {"type": "Feature", "geometry": None, "properties": {"name": "Y"}}
    doc = json.dumps({"type": "FeatureCollection", "features": [good, bad, 5]}).encode()
    (a,) = parse_aerodromes(doc)
    assert a.icao is None and a.name == "X"
    with pytest.raises(ValueError):
        parse_aerodromes(b'{"hello": 1}')


# --- verdict ---

def ctx(aerial=(), aerodromes=(), stale=()):
    return Context([], DensityCell("g", 10), 100.0, [], [], set(stale), NOW,
                   aerial=tuple(aerial), aerodromes=tuple(aerodromes))


def ev(**kw):
    return evaluate(LAT, LON, RC, ctx(**kw))


def apt(name, icao, north_km):
    return Aerodrome(name, icao, 2, LAT + north_km / 111.2, LON)


def test_config_and_required():
    assert DEFAULT_INTERVALS["aerial"] == 604800 and DEFAULT_INTERVALS["aerodromes"] == 86400
    assert {"aerial", "aerodromes"} <= set(SOURCES)
    assert not {"aerial", "aerodromes"} & set(REQUIRED_SOURCES)


def test_aerial_reason_exact_and_no_verdict_change():
    a = parse_aerial(kmz(KML.format(pm("Taipalsaaren ampuma-alue", SQ))))
    r = evaluate(62.05, 25.05, RC, ctx(aerial=a))
    assert "Ilmakuvausrajoitusalue Taipalsaaren ampuma-alue – älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)" in r.reasons
    assert r.verdict == "voit"
    r = evaluate(61.0, 25.05, RC, ctx(aerial=a))
    assert not any("Ilmakuvaus" in x for x in r.reasons)


def test_aerodrome_distance_boundary_order_and_exact_reason():
    aps = [apt("Kaukana", "EFXX", 5.1), apt("Kauempi", "EFYY", 4.9), apt("Lähellä", None, 0.85)]
    r = ev(aerodromes=aps)
    ap = [x for x in r.reasons if x.startswith("Lentopaikka")]
    assert len(ap) == 2 and ap[0].startswith("Lentopaikka Lähellä ")
    assert re.fullmatch(r"Lentopaikka Lähellä 8[45]\d m", ap[0])  # no icao: name only
    assert ap[1].startswith("Lentopaikka EFYY Kauempi ") and ap[1].endswith(" km")
    assert ap[1] == "Lentopaikka EFYY Kauempi 4,9 km"
    assert r.verdict == "voit"


def test_distance_format():
    from lennatys.verdict import _fmt_dist
    assert [_fmt_dist(d) for d in (850, 999.4, 1000, 2840, 4949)] == ["850 m", "999 m", "1,0 km", "2,8 km", "4,9 km"]


def test_aerodrome_order_nearest_first():
    r = ev(aerodromes=[apt("B", "EFBB", 3.0), apt("A", "EFAA", 1.2)])
    ap = [x for x in r.reasons if x.startswith("Lentopaikka")]
    assert ap == ["Lentopaikka EFAA A 1,2 km", "Lentopaikka EFBB B 3,0 km"]


def test_stale_aerial_is_info_only():
    r = ev(stale={"aerial", "aerodromes"})
    assert r.verdict == "voit"
    assert "Tieto puuttuu tai vanhentunut: aerial" in r.reasons


# --- store ---

class Up:
    def __init__(self):
        self.fail, self.calls, self.kmz = set(), [], KMZ

    def __call__(self, req):
        url = str(req.url)
        self.calls.append(url)
        for key in self.fail:
            if key in url:
                return httpx.Response(503)
        if "instructions-for-aerial-photographers" in url:
            return httpx.Response(200, content=(FIX / "aerial_page.html").read_bytes())
        if ".kmz" in url:
            return httpx.Response(200, content=self.kmz)
        if "fi_apt" in url:
            return httpx.Response(200, content=APT)
        return httpx.Response(404)


def make():
    up = Up()
    return Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(up)), lambda: NOW), up


def test_store_refresh_aerial_two_requests_and_failure_keeps_last_good():
    s, up = make()
    assert s.refresh("aerial") is True and len(up.calls) == 2
    good = s.aerial()
    assert len(good) == 6
    up.fail.add("kmz")
    assert s.refresh("aerial") is False and s.aerial() == good
    up.fail.clear()
    up.kmz = kmz(KML.format(""))  # 0 areas
    assert s.refresh("aerial") is False and s.aerial() == good
    up.kmz = kmz(KML.format(pm("A", SQ) + pm("B", SQ) + pm("C", SQ)))  # 6 -> 3: exactly 50 %, ok
    assert s.refresh("aerial") is True
    up.kmz = kmz(KML.format(pm("A", SQ)))  # 3 -> 1: > 50 % drop
    assert s.refresh("aerial") is False and len(s.aerial()) == 3
    up.kmz = b"garbage"
    assert s.refresh("aerial") is False and len(s.aerial()) == 3


def test_store_refresh_aerodromes_keeps_last_good():
    s, up = make()
    assert s.refresh("aerodromes") is True and len(s.aerodromes()) == 12
    up.fail.add("fi_apt")
    assert s.refresh("aerodromes") is False and len(s.aerodromes()) == 12


# --- layers ---

class FakeStore:
    def __init__(self, aerial=(), aerodromes=()):
        self._a, self._p = list(aerial), list(aerodromes)

    def aerial(self): return self._a
    def aerodromes(self): return self._p
    def areas(self, source=None): return []
    def announcements(self): return []
    def stale(self, now): return set()
    def ages(self, now): return {}
    def reservations(self, now): return None
    def temporary_unreadable(self): return ()
    def density(self, lat, lon): return DensityCell("g", 10)
    def terrain(self, lat, lon): return 100.0
    def traffic(self, lat, lon): return None


def test_check_passes_aerial_and_aerodromes_to_verdict():
    a = parse_aerial(kmz(KML.format(pm("Alue", SQ))))
    r = check(FakeStore(aerial=a, aerodromes=[Aerodrome("A", "EFAA", 2, 62.05, 25.06)]),
              {"lat": 62.05, "lon": 25.05, "rule_set": "sil16", "aircraft": "rc"})
    assert any(x.startswith("Ilmakuvausrajoitusalue Alue") for x in r["reasons"])
    assert any(x.startswith("Lentopaikka EFAA A ") for x in r["reasons"])
