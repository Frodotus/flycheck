"""Python /api/check/multi answers for the frontend local checker test (Stage 4 Task 2).

Opens the engine fixture build (engine/test/fixtures/build) with StaticStore, parses the small
Flyk feeds below with the Python parsers (all three fresh), a fixed Open-Meteo elevation and no
traffic, and dumps what /api/check/multi returns (fi edge labels, to_jsonable) for a few points
into frontend/src/lib/local/fixtures/python_multi.json, together with the raw feed bodies (the
TS test serves exactly these bodies through a mocked fetch).

Run from the repo root: .venv/bin/python scripts/make_client_multi_fixture.py
"""
import dataclasses
import json
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from lennatys.build.static_store import LiveData, StaticStore  # noqa: E402
from lennatys.categories import CATEGORIES  # noqa: E402
from lennatys.jsonable import to_jsonable  # noqa: E402
from lennatys.multi import check_multi  # noqa: E402
from lennatys.reasons import edge_label  # noqa: E402
from lennatys.sources.flyk import parse_flyk  # noqa: E402
from lennatys.sources.reservations import parse_reservations  # noqa: E402
from lennatys.sources.temporary import parse_temporary  # noqa: E402

BUILD = ROOT / "engine" / "test" / "fixtures" / "build"
OUT = ROOT / "frontend" / "src" / "lib" / "local" / "fixtures" / "python_multi.json"
NOW = "2026-12-08T11:42:04Z"
ELEVATION_M = 85.0


def _sq(x0, y0, x1, y1):
    return [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]


SUPPLEMENTS = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _sq(25.52, 60.0476, 25.55, 60.0676)},
     "properties": {"code": "EFR950", "name": "EFR950 TESTI", "airspaceclass": "TEMPO R", "lower": "GND",
                    "upper": "2000 FT MSL", "start": "2026-12-08T06:00:00Z", "end": "2026-12-09T18:00:00Z",
                    "active": True, "becomingActive": False}},
    {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _sq(24.88, 61.94, 24.92, 61.96)},
     "properties": {"code": "EFD951", "name": "EFD951 TESTI", "airspaceclass": "TEMPO D", "lower": "GND",
                    "upper": "1400 FT MSL", "start": "2026-12-08T06:00:00Z", "end": "2026-12-09T18:00:00Z",
                    "active": True, "becomingActive": False}},
]}

ANNOUNCEMENTS = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [25.12, 62.06]},
     "properties": {"_id": "ann-1", "start": "2026-12-08T10:00:00.000Z", "end": "2026-12-08T15:00:00.000Z",
                    "latitude": 62.06, "longitude": 25.12, "maxAltitude": 120, "radius": 500, "type": "rpas",
                    "name": "Testi Lentäjä", "phonenumber": "0400000009", "description": "kuvaus"}},
]}

RESERVATIONS = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": None,
     "properties": {"name": "EFTSA9 TESTI", "airspaceclass": "TSA", "active": True, "becomingActive": False,
                    "alwaysActive": False}},
]}

ALL = list(CATEGORIES)
CASES = [(60.06, 25.505, ALL, True), (61.95, 24.9, ALL, True), (62.05, 25.1, ALL, False),
         (62.3015, 28.21, ALL, True), (60.1725, 24.935, ALL, True), (63.5, 28.0, ALL, True),
         (63.5, 28.0, ["a1_c0", "fpv_5"], False)]


def main() -> None:
    now = datetime.fromisoformat(NOW.replace("Z", "+00:00")).astimezone(UTC)
    store = StaticStore(BUILD, lambda: now)
    temp = parse_temporary(json.dumps(SUPPLEMENTS).encode())
    anns, _ = parse_flyk(json.dumps(ANNOUNCEMENTS).encode())
    live = LiveData(temporary=list(temp), temporary_unreadable=tuple(temp.unreadable), announcements=anns,
                    reservations=parse_reservations(json.dumps(RESERVATIONS).encode()),
                    terrain_m=ELEVATION_M, traffic=None,
                    fresh=frozenset({"temporary", "flyk", "reservations"}))
    cases = []
    for lat, lon, ids, spotter in CASES:
        out = check_multi(lat, lon, ids, spotter, store.context(lat, lon, now, live))
        for row in out["rows"]:  # as the API: fi label as the edge name
            row["edges"] = [dataclasses.replace(e, name=edge_label(e, "fi")) for e in row["edges"]]
        cases.append({"lat": lat, "lon": lon, "categories": ids, "spotter": spotter, "expect": to_jsonable(out)})
    OUT.write_text(json.dumps({
        "now": NOW, "elevation_m": ELEVATION_M,
        "feeds": {"supplements": SUPPLEMENTS, "announcements": ANNOUNCEMENTS, "reservations": RESERVATIONS},
        "cases": cases}, ensure_ascii=False, indent=1) + "\n")
    print(f"{OUT}: {len(cases)} cases")


if __name__ == "__main__":
    main()
