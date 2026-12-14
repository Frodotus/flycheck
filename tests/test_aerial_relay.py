"""Aerial relay: a cleaned KMZ the owner's machine uploads, read by the build when the source refuses GitHub."""
import io
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from shapely.geometry import MultiPolygon, Polygon

from lennatys.build import BuildRejected, build
from lennatys.build.country import SPECS
from lennatys.models import AerialArea
from lennatys.sources.aerial import parse_aerial
from lennatys.sources.aerial_relay import RELAY_URL, relay_fetched_at, relay_kmz
from tests.test_build_country import seed

FIX = Path(__file__).parent / "fixtures"
T = datetime(2026, 12, 14, 3, 0, tzinfo=UTC)
SQ = Polygon([(25.0, 61.0), (25.1, 61.0), (25.1, 61.1), (25.0, 61.1)], [[(25.02, 61.02), (25.04, 61.02), (25.04, 61.04)]])
SQ2 = Polygon([(24.0, 64.5), (24.1, 64.5), (24.1, 64.6)])


def test_relay_kmz_round_trips_names_and_shapes():
    areas = [AerialArea("PSPR Riihimäki", SQ), AerialArea("Kaksi", MultiPolygon([SQ2, Polygon([(27, 63), (27.1, 63), (27.1, 63.1)])]))]
    back = parse_aerial(relay_kmz(areas, T))
    assert [a.name for a in back] == ["PSPR Riihimäki", "Kaksi"]
    assert back[0].geom.equals(SQ) and back[1].geom.equals(areas[1].geom)
    assert relay_fetched_at(relay_kmz(areas, T)) == T


def test_relay_never_carries_the_source_contact_fields():
    kml = ('<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>A</name>'
           '<description>POC Matti, matti@example.invalid</description><ExtendedData><Data name="email">'
           '<value>matti@example.invalid</value></Data></ExtendedData><Polygon><outerBoundaryIs><LinearRing><coordinates>'
           '25,61 25.1,61 25.1,61.1 25,61</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("doc.kml", kml)
    out = relay_kmz(parse_aerial(buf.getvalue()), T)
    with zipfile.ZipFile(io.BytesIO(out)) as z:
        blob = b"".join(z.read(n) for n in z.namelist())
    assert b"matti" not in blob and b"POC" not in blob and b"description" not in blob.lower()


def test_relay_time_must_be_present_aware_and_not_in_the_future():
    good = relay_kmz([AerialArea("A", SQ)], T)
    with zipfile.ZipFile(io.BytesIO(good)) as z:
        kml = z.read("doc.kml")
    for stamp in (None, "yesterday", "2026-12-14T03:00:00", (datetime.now(UTC) + timedelta(hours=1)).isoformat()):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("doc.kml", kml)
            if stamp is not None:
                z.writestr("fetched_at.txt", stamp)
        with pytest.raises(ValueError):
            relay_fetched_at(buf.getvalue())


def _client(direct_ok: bool, relay: bytes | None):
    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if url == RELAY_URL:
            return httpx.Response(200, content=relay) if relay is not None else httpx.Response(404)
        if "instructions-for-aerial" in url:
            return (httpx.Response(200, text=(FIX / "aerial_page.html").read_text(encoding="utf-8")) if direct_ok
                    else httpx.Response(403))
        if ".kmz" in url.lower():
            return httpx.Response(200, content=(FIX / "aerial_sample.kmz").read_bytes())
        return httpx.Response(503)
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


def test_direct_source_wins_and_carries_no_relay_time():
    feats, skip, as_of = SPECS["aerial"].produce(_client(True, None))
    assert feats and skip == 0.0 and as_of is None


def test_refused_source_falls_back_to_the_relay_with_its_fetch_time():
    relay = relay_kmz([AerialArea("A", SQ)], T)
    feats, _, as_of = SPECS["aerial"].produce(_client(False, relay))
    assert [f["properties"]["name"] for f in feats] == ["A"] and as_of == T


def test_refused_source_and_no_relay_fails():
    with pytest.raises(Exception):
        SPECS["aerial"].produce(_client(False, None))


def _relay_build(out: Path, at: datetime):
    areas = parse_aerial((FIX / "aerial_sample.kmz").read_bytes())  # as many areas as the seed's source
    return build(out, None, _client(False, relay_kmz(areas, at)), only={"aerial"})


def test_build_dates_a_relay_set_by_its_fetch_time_and_never_goes_back(tmp_path, monkeypatch):
    out = tmp_path / "out"
    now = datetime.now(UTC).replace(microsecond=0)
    stamp = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
    import lennatys.build as b
    monkeypatch.setattr(b, "_now", lambda: stamp(now - timedelta(days=10)))
    seed(out)  # aerial published 10 days ago (from the source)
    monkeypatch.undo()
    with pytest.raises(BuildRejected, match="aerial: relay copy not newer"):
        _relay_build(out, now - timedelta(days=12))
    m = _relay_build(out, now - timedelta(days=2))
    assert m.sets["aerial"].generated_at == stamp(now - timedelta(days=2))
    assert m.sets["airspace"].generated_at == stamp(now - timedelta(days=10))  # the others carried over as they were
    assert m.sets["aerial"].count == 6
    with pytest.raises(BuildRejected, match="aerial: relay copy not newer"):
        _relay_build(out, now - timedelta(days=2))


def test_relay_script_writes_a_cleaned_kmz_and_refuses_an_empty_source(tmp_path):
    from scripts.aerial_relay import main
    out = tmp_path / "aerial.kmz"
    assert main(["--out", str(out)], client=_client(True, None)) == 0
    assert len(parse_aerial(out.read_bytes())) == 6
    assert datetime.now(UTC) - relay_fetched_at(out.read_bytes()) < timedelta(minutes=1)
    bad = tmp_path / "bad.kmz"
    assert main(["--out", str(bad)], client=_client(False, None)) != 0 and not bad.exists()
