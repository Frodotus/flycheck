"""Static data build + Python reference answers for the TS engine tests (Stage 3 Task 5).

Runs lennatys.build on the Stage 2 test fixtures (the same mocked sources and OSM extract as
tests/test_static_store.py, plus a land-use multipolygon with a hole and UAS/airspace zones with
holes, multiple parts and volumes) and copies the published
version (`current`) flat into engine/test/fixtures/build/. Then dumps, from StaticStore, a few
contexts (with LiveData variants), landuse_near and density answers into
engine/test/fixtures/static_cases.json.

Also writes the same build in the content-addressed layout (schema 2: blobs/, index/,
current.json) into engine/test/fixtures/build-v2/, for the schema-2 equivalence tests
(`--v2-only` re-derives just that from the committed flat build).

Run from the repo root: .venv/bin/python scripts/make_engine_fixture_build.py [--v2-only]
"""
import json
import shutil
import sys
import tempfile
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import httpx  # noqa: E402
from shapely.geometry import mapping  # noqa: E402

from lennatys.build import build, layout, resolve  # noqa: E402
from lennatys.build import population as pop_mod  # noqa: E402
from lennatys.build.manifest import load_manifest  # noqa: E402
from lennatys.build.golden import ann_json, area_json, iso as _iso, live_json  # noqa: E402
from lennatys.build.static_store import LiveData, StaticStore  # noqa: E402
from lennatys.jsonable import to_jsonable  # noqa: E402
from lennatys.models import Announcement, Reservation  # noqa: E402
from tests.test_static_store import ALL_SETS, OSM, all_client  # noqa: E402

OUT = ROOT / "engine" / "test" / "fixtures" / "build"
OUT_V2 = ROOT / "engine" / "test" / "fixtures" / "build-v2"
CASES = ROOT / "engine" / "test" / "fixtures" / "static_cases.json"

# A residential multipolygon with a hole (relation), for holes in landuse_near.
HOLE = """
  <node id="101" lat="62.3000" lon="28.2000"/><node id="102" lat="62.3000" lon="28.2200"/>
  <node id="103" lat="62.3100" lon="28.2200"/><node id="104" lat="62.3100" lon="28.2000"/>
  <node id="105" lat="62.3030" lon="28.2060"/><node id="106" lat="62.3030" lon="28.2140"/>
  <node id="107" lat="62.3070" lon="28.2140"/><node id="108" lat="62.3070" lon="28.2060"/>
  <way id="110"><nd ref="101"/><nd ref="102"/><nd ref="103"/><nd ref="104"/><nd ref="101"/></way>
  <way id="111"><nd ref="105"/><nd ref="106"/><nd ref="107"/><nd ref="108"/><nd ref="105"/></way>
  <relation id="120"><member type="way" ref="110" role="outer"/><member type="way" ref="111" role="inner"/>
    <tag k="type" v="multipolygon"/><tag k="landuse" v="residential"/><tag k="name" v="Reika"/></relation>
"""

# (lat, lon): residential Kamppi inside/edge/outside, the commercial area, the industrial area on
# both sides of the lon 25.0 cell boundary, the park, inside/in the hole of the multipolygon,
# a temporary-area point, sparse nowhere, cell-corner points.
POINTS = [(60.1725, 24.9350), (60.1725, 24.9425), (60.1700, 24.9350), (61.7625, 24.0350),
          (62.0020, 25.0000), (62.0020, 24.9940), (62.0020, 24.9990), (60.0401, 25.5050),
          (60.06, 25.505),
          (62.3015, 28.2100), (62.3050, 28.2100), (62.3050, 28.2300),
          (60.2293, 24.9119), (60.1863, 24.8669), (63.5, 28.0), (62.0, 25.0), (62.05, 25.1),
          (61.95, 24.9)]

def _sq(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]


_PERM = [{"permanent": "YES", "startDateTime": "2020-12-31T00:00:00.00Z", "endDateTime": "2030-01-01T00:00:00.00Z",
          "schedule": [{"day": ["ANY"], "startTime": "00:00:00Z", "endTime": "23:59:59Z"}]}]


def _vol(geom, upper, lower=None):
    v = {"upperLimit": upper, "uomDimensions": "M", "upperVerticalReference": "AGL",
         "lowerVerticalReference": "AGL", "horizontalProjection": geom}
    if lower is not None:
        v["lowerLimit"] = lower
    return v


# UAS zones with holes, multi-part geometries and several volumes (Stage 3 Task 6 goldens):
# a prohibiting zone with a hole around Kamppi, a two-part restrictive zone (one part with a hole
# = the Raja industrial area), and a restrictive zone with a raised-floor volume over Reika plus a
# ground volume with a hole.
EXTRA_UAS = [
    {"identifier": "FIN901", "country": "FIN", "name": "Reikävyöhyke UAS", "type": "COMMON",
     "restriction": "PROHIBITED", "reason": ["SENSITIVE"], "applicability": _PERM,
     "geometry": [_vol({"type": "Polygon", "coordinates": [_sq(24.90, 60.150, 24.98, 60.200),
                                                          _sq(24.925, 60.165, 24.945, 60.180)]}, 120)]},
    {"identifier": "FIN902", "country": "FIN", "name": "Kaksiosainen UAS", "type": "COMMON",
     "restriction": "REQ_AUTHORISATION", "reason": ["AIR_TRAFFIC"], "applicability": _PERM,
     "geometry": [_vol({"type": "MultiPolygon", "coordinates": [
         [_sq(24.98, 61.99, 25.02, 62.01), _sq(24.995, 61.998, 25.005, 62.004)],
         [_sq(25.49, 60.0326, 25.52, 60.0476)]]}, 60)]},
    {"identifier": "FIN903", "country": "FIN", "name": "Nostettu UAS", "type": "COMMON",
     "restriction": "REQ_AUTHORISATION", "reason": ["AIR_TRAFFIC"], "applicability": _PERM,
     "geometry": [_vol({"type": "Polygon", "coordinates": [_sq(28.19, 62.295, 28.23, 62.315)]}, 120, 30),
                  _vol({"type": "Polygon", "coordinates": [_sq(24.00, 61.70, 24.10, 61.75),
                                                          _sq(24.03, 61.72, 24.05, 61.73)]}, 50)]},
]


def _lim(value, unit, datum):
    return {"value": value, "unit": unit, "referenceDatum": datum}


# OpenAIP areas: a two-part R area (one part with a hole) and a TSA with an AGL floor and a hole.
EXTRA_AIRSPACE = [
    {"type": "Feature", "properties": {"_id": "golden-r901", "name": "EFR901 REIKA", "type": 1,
                                       "lowerLimit": _lim(0, 1, 0), "upperLimit": _lim(2000, 1, 1)},
     "geometry": {"type": "MultiPolygon", "coordinates": [
         [_sq(26.0, 61.0, 26.1, 61.05), _sq(26.03, 61.015, 26.07, 61.035)],
         [_sq(26.15, 61.0, 26.2, 61.05)]]}},
    {"type": "Feature", "properties": {"_id": "golden-tsa9", "name": "EFTSA9 TESTI", "type": 8,
                                       "lowerLimit": _lim(50, 0, 0), "upperLimit": _lim(95, 6, 1)},
     "geometry": {"type": "Polygon", "coordinates": [_sq(28.15, 62.25, 28.30, 62.35),
                                                     _sq(28.18, 62.29, 28.24, 62.32)]}},
]


def fixture_client():
    """all_client plus the EXTRA_UAS / EXTRA_AIRSPACE features in the mocked country sources."""
    base = all_client()

    def handler(req: httpx.Request) -> httpx.Response:
        resp = base.send(req)
        url = str(req.url)
        extra = EXTRA_UAS if "uas-reservations" in url else EXTRA_AIRSPACE if "fi_asp" in url else None
        if extra is None or resp.status_code != 200:
            return resp
        doc = json.loads(resp.read())
        doc["features"] = doc["features"] + extra
        return httpx.Response(200, json=doc)
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


LANDUSE_ONLY = [(62.0020, 24.9990 - 0.05), (62.0, 24.98), (62.3050, 28.2400), (60.18, 24.95)]


def hit_json(h) -> dict:
    return {"kind": h.kind, "name": h.name, "distanceM": h.distance_m, "inside": h.inside,
            "point": list(h.point)}


def no_geom(d: dict) -> dict:
    return {k: v for k, v in d.items() if k != "geom"}


def context_json(c) -> dict:
    """Geometries are left out here (dumped once in all_areas / aerial: same per context)."""
    return {
        "areas": [no_geom(area_json(a)) for a in c.areas],
        "density": {"gridId": c.density.grid_id, "residents": c.density.residents} if c.density else None,
        "terrainM": c.terrain_m,
        "announcements": [ann_json(a) for a in c.announcements],
        "traffic": c.traffic,
        "stale": sorted(c.stale),
        "reservations": {k: {"active": r.active, "becomingActive": r.becoming_active,
                             "alwaysActive": r.always_active} for k, r in c.reservations.items()}
        if c.reservations is not None else None,
        "temporaryUnreadable": list(c.temporary_unreadable),
        "aerial": [a.name for a in c.aerial],
        "aerodromes": [to_jsonable(a) for a in c.aerodromes],
        "landuse": [hit_json(h) for h in c.landuse] if c.landuse is not None else None,
    }


def live_variants(static: StaticStore, now: datetime) -> dict:
    """LiveData variants: none, fresh (temporary copy of EFD524A replaces the OpenAIP one),
    temporary stale (last-good kept, no replacement), reservations not fresh."""
    d = next(a for a in static.areas(source="openaip") if a.name.startswith("EFD524A"))
    t = replace(d, id="t1", source="temporary", temporary=True, code="EFD524A", activation="active",
                start=now - timedelta(hours=1), end=now + timedelta(hours=2))
    ann = Announcement(id="a1", start=now - timedelta(hours=1), end=now + timedelta(hours=3),
                       lat=60.17, lon=24.93, max_alt_m=120.0, radius_m=500.0, type="drone",
                       description="x")
    res = {"EFTSA1": Reservation(active=True, becoming_active=False, always_active=False)}
    base = dict(temporary=[t], temporary_unreadable=("EFR99",), announcements=[ann],
                reservations=res, terrain_m=12.5, traffic=None)
    return {
        "none": None,
        "fresh": LiveData(**base, fresh=frozenset({"temporary", "flyk", "reservations"})),
        "temporary_stale": LiveData(**base, fresh=frozenset({"flyk", "reservations"})),
        "no_reservations": LiveData(**base, fresh=frozenset({"temporary", "flyk"})),
    }


def write_v2(src: Path = OUT, dst: Path = OUT_V2) -> None:
    """The flat schema-1 build `src` in the schema-2 layout (no legacy version) at `dst`."""
    m = load_manifest(src)
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    indexes = {}
    for name, info in m.sets.items():
        for f in info.files:
            data = (src / f).read_bytes()
            assert layout.sha256_bytes(data) == info.sha256[f], f
            layout.write_blob(dst, info.sha256[f], data)
        indexes[name] = (layout.write_index(dst, name, layout.index_bytes(name, info))[0], info)
    (dst / "current.json").write_text(json.dumps(layout.pointer_doc(m.generated_at, indexes),
                                                 separators=(",", ":")))


def main() -> None:
    if "--v2-only" in sys.argv[1:]:
        write_v2()
        print(f"schema 2: {sum(1 for _ in OUT_V2.rglob('*'))} entries in {OUT_V2}")
        return
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        pbf = tmp / "x.osm"
        pbf.write_text(OSM.replace("</osm>", HOLE + "</osm>"))
        saved, pop_mod._sleep = pop_mod._sleep, lambda s: None
        try:
            build(tmp / "out", None, fixture_client(), only=ALL_SETS, pbf=pbf)
        finally:
            pop_mod._sleep = saved
        if OUT.exists():
            shutil.rmtree(OUT)
        shutil.copytree(resolve(tmp / "out"), OUT)
    write_v2()

    m = load_manifest(OUT)
    built_at = datetime.fromisoformat(m.generated_at.replace("Z", "+00:00"))
    now = built_at + timedelta(minutes=1)
    static = StaticStore(OUT, lambda: now)
    assert static.stale(now) == set(), static.stale(now)
    contexts = []
    for name, live in live_variants(static, now).items():
        for lat, lon in POINTS:
            contexts.append({"lat": lat, "lon": lon, "live": name,
                             "context": context_json(static.context(lat, lon, now, live))})
    landuse = [{"lat": lat, "lon": lon, "hits": [hit_json(h) for h in static.landuse_near(lat, lon)]}
               for lat, lon in POINTS + LANDUSE_ONLY]
    density = [{"lat": lat, "lon": lon, "density": {"gridId": d.grid_id, "residents": d.residents}}
               for lat, lon in POINTS for d in [static.density(lat, lon, now)]]
    stale_at = {label: sorted(static.stale(at)) for label, at in (
        ("now", now), ("uas_edge", built_at + timedelta(hours=3)),
        ("uas_old", built_at + timedelta(hours=3, seconds=1)),
        ("days_4", built_at + timedelta(days=4)), ("days_100", built_at + timedelta(days=100)),
        ("days_401", built_at + timedelta(days=401)))}
    doc = {"now": _iso(now), "built_at": m.generated_at,
           "all_areas": [area_json(a) for a in static.areas()],
           "aerial": [{"name": a.name, "geom": mapping(a.geom)} for a in static.aerial()],
           "live": {k: live_json(v) for k, v in live_variants(static, now).items()},
           "contexts": contexts, "landuse": landuse, "density": density, "stale": stale_at}
    CASES.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    size = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print(f"build: {size} bytes in {OUT}; cases: {CASES.stat().st_size} bytes, {len(contexts)} contexts")


if __name__ == "__main__":
    main()
