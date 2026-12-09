import io
import re
import json
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from shapely.geometry import Point

from lennatys.models import Aerodrome, DensityCell
from lennatys.sources.aerial import find_kmz_link, parse_aerial
from lennatys.sources.aerodromes import parse_aerodromes

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
LAT, LON = 62.0, 25.0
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


def apt(name, icao, north_km):
    return Aerodrome(name, icao, 2, LAT + north_km / 111.2, LON)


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


