"""Differential goldens: Python reference answers for the TS engine (Stage 3 Task 6).

    python -m lennatys.build.golden --data DIR --out FILE --seed N --count K

From a static build (the engine fixture build, engine/test/fixtures/build), samples points:
a uniform grid over the data extent plus targeted points (every zone and temporary area: inside,
on and 5/9/11/15 m either side of edges, at and around vertices, inside holes; every land-use
area: inside, in holes, 5/100/149/151/1000/1990/2010 m outside; grid-cell boundaries; aerodrome
and aerial-area distances). Each case group is (point, static variant, live variant, `now`,
spotter) and holds the /api/check/multi answer (lennatys.multi.check_multi) for all 13
categories: one case per category row. `--count` is the minimum number of cases (rows); the
targeted groups are always written, seeded random groups fill up to the count.

Variants: static ok / old population / corrupt uas / corrupt land use / land-use cells stored one
cell low (only the +-1 cell margin finds them) (file overrides that the
TS test applies through its fetchLike); live none / fresh (+ four TSA reservation mixes, incl. active+becoming and always+becoming) /
temporary stale (last-good kept) / reservations missing; `now` = build + 1 min, the exact start
of a becoming area, the exact end of an active one, build + 2 h 50 min, build + 3 h exactly (the end of an
announcement, the uas max age), build + 3 h + 1 s (uas aged out). Land-use offsets include 149.97,
150 and 150.04 m (all round to the A3 limit). Plus reason-rendering boundary cases (fi and en): DST, distance and kg roundings.

    python -m lennatys.build.golden --real --data OUT --out FILE --seed N --count K

`--real` (generate_real): the same case shape from the real all-Finland build, a seeded subset:
UAS zones and airspace areas (P/R/D/TSA/CTR/RMZ; all with holes or several parts) inside, on and
5/15 m either side of edges and around vertices; aerial areas; aerodromes at 1 and 4.9/5.1 km;
A3 land use of random cells (inside, 5, 149.97/150/150.04 and 300 m out, cell lines); dense,
sparse and ~800-resident population cells (centre, borders, corners); uniform points over
Finland. Live inputs are synthetic: temporary areas placed on real points, reservations for real
TSA names in every state. Static variants: ok / old population / corrupt uas (top-level file
overrides; the build is symlinked, not copied).
"""

import argparse
import hashlib
import json
import math
import multiprocessing
import random
import shutil
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import shapely
from shapely.geometry import mapping, shape

from lennatys.build import resolve
from lennatys.build.grid import CELL_LAT, CELL_LON, ORIGIN_LAT, ORIGIN_LON
from lennatys.build.manifest import load_manifest
from lennatys.build.static_store import LiveData, StaticStore
from lennatys.categories import CATEGORIES
from lennatys.geo import _BACK, to_3067, to_xy
from lennatys.jsonable import to_jsonable
from lennatys.models import Aircraft, Alt, Announcement, Area, AreaKind, Reservation
from lennatys.multi import check_multi
from lennatys.reasons import Reason, edge_label, render
from lennatys.sources.reservations import normalise_name

ALL_IDS = list(CATEGORIES)


# --- JSON shapes shared with the TS tests (camelCase models, snake_case reason params) ----------

def iso(d: datetime) -> str:
    return d.astimezone(UTC).isoformat().replace("+00:00", "Z")


def area_json(a: Area) -> dict:
    """Area as the TS StoredArea (camelCase; UNL altitude as valueM null)."""
    return {"id": a.id, "name": a.name, "kind": str(a.kind), "geom": mapping(a.geom),
            "floor": {"valueM": to_jsonable(a.floor.value_m), "ref": a.floor.ref},
            "ceiling": {"valueM": to_jsonable(a.ceiling.value_m), "ref": a.ceiling.ref},
            "source": a.source, "activation": a.activation, "conditions": a.conditions,
            "uasMaxAglM": a.uas_max_agl_m, "temporary": a.temporary, "code": a.code,
            "becomingActive": a.becoming_active,
            "start": iso(a.start) if a.start else None, "end": iso(a.end) if a.end else None}


def ann_json(a: Announcement) -> dict:
    return {"id": a.id, "start": iso(a.start), "end": iso(a.end), "lat": a.lat, "lon": a.lon,
            "maxAltM": a.max_alt_m, "radiusM": a.radius_m, "type": a.type, "description": a.description}


def aircraft_json(a: Aircraft) -> dict:
    return {"hex": a.hex, "callsign": a.callsign, "lat": a.lat, "lon": a.lon, "altFt": a.alt_ft,
            "gsKt": a.gs_kt, "track": a.track, "seenS": a.seen_s}


def reservations_json(res) -> dict | None:
    if res is None:
        return None
    return {k: {"active": r.active, "becomingActive": r.becoming_active, "alwaysActive": r.always_active}
            for k, r in res.items()}


def live_json(live: LiveData | None) -> dict | None:
    if live is None:
        return None
    return {"temporary": [area_json(a) for a in live.temporary],
            "temporaryUnreadable": list(live.temporary_unreadable),
            "announcements": [ann_json(a) for a in live.announcements],
            "reservations": reservations_json(live.reservations),
            "terrainM": live.terrain_m,
            "traffic": [aircraft_json(a) for a in live.traffic] if live.traffic is not None else None,
            "fresh": sorted(live.fresh)}


def reason_json(r: Reason) -> dict:
    return {"code": r.code, "params": dict(r.params)}


class Interner:
    """Table of distinct values (reasons, texts); cases refer to them by index (keeps the file small)."""

    def __init__(self):
        self.values: list = []
        self._index: dict[str, int] = {}

    def __call__(self, v) -> int:
        key = json.dumps(v, ensure_ascii=False, sort_keys=True)
        if key not in self._index:
            self._index[key] = len(self.values)
            self.values.append(v)
        return self._index[key]


def result_json(out: dict, table: Interner) -> dict:
    """lennatys.multi.check_multi output in the TS MultiResult shape, plus en texts and edge labels.
    Reasons, texts, zone lists and edge lists are indices into `table`."""
    def reasons(codes) -> list[int]:
        return [table(reason_json(c)) for c in codes]

    def texts(ts) -> list[int]:
        return [table(t) for t in ts]

    def row(r: dict) -> dict:
        return {
            "category": r["category"], "label": r["label"], "verdict": r["verdict"],
            "reasons": texts(r["reasons"]), "reasonsEn": texts(render(c, "en") for c in r["reason_codes"]),
            "reasonCodes": reasons(r["reason_codes"]),
            "reason": table(r["reason"]) if r["reason"] is not None else None,
            "reasonCode": table(reason_json(r["reason_code"])) if r["reason_code"] else None,
            "maxAglM": r["max_agl_m"], "maxKg": r["max_kg"], "observerAboveM": r["observer_above_m"],
            "lineM": r["line_m"], "nominalMaxM": r["nominal_max_m"],
            "zones": table([{"name": z.name, "kind": z.kind, "floorM": z.floor_m, "ceilingM": z.ceiling_m}
                            for z in r["zones"]]),
            "edges": table([{"name": e.name, "kind": e.kind, "distanceM": e.distance_m, "bearing": e.bearing,
                             "inside": e.inside, "point": list(e.point), "landKind": e.land_kind,
                             "labelFi": edge_label(e, "fi"), "labelEn": edge_label(e, "en")}
                            for e in r["edges"]]),
        }
    d = out["place"]["density"]
    return {
        "place": {"density": {"gridId": d.grid_id, "residents": d.residents} if d else None,
                  "dense": out["place"]["dense"]},
        "shared": {"verdict": out["shared"]["verdict"], "reasons": texts(out["shared"]["reasons"]),
                   "reasonCodes": reasons(out["shared"]["reason_codes"]),
                   "stale": out["shared"]["stale"]},
        "rows": [row(r) for r in out["rows"]],
        "announcementsNear": [a.id for a in out["announcements_near"]],
        "trafficNear": [a.hex for a in out["traffic_near"]],
        "trafficAvailable": out["traffic_available"],
    }


# --- variants -------------------------------------------------------------------------------------

def _sq(lon0, lat0, lon1, lat1):
    return shapely.box(lon0, lat0, lon1, lat1)


def temporary_areas(built: datetime, t_start: datetime, t_end: datetime, static: StaticStore) -> list[Area]:
    """Temporary areas (as the feed parser produces them) of every activity, with holes and parts.
    t_start: a becoming area's start; t_end: an active area's end."""
    h = timedelta(hours=1)
    sfc, unl = Alt(0.0, "SFC"), Alt(math.inf, "UNL")

    def t(code, kind, geom, activation, start, end, floor=sfc, ceiling=Alt(300.0, "MSL"), becoming=False,
          name=None, ident=None):
        return Area(id=ident or f"temp-{code}", name=name or f"{code} TESTI", kind=kind, geom=geom,
                    floor=floor, ceiling=ceiling, source="temporary", activation=activation,
                    temporary=True, code=code, becoming_active=becoming, start=start, end=end)

    holed = _sq(27.0, 62.0, 27.1, 62.05).difference(_sq(27.03, 62.01, 27.07, 62.04))
    two = shapely.MultiPolygon([_sq(27.2, 62.0, 27.25, 62.03),
                                _sq(27.3, 62.0, 27.35, 62.03).difference(_sq(27.31, 62.01, 27.33, 62.02))])
    d524 = next(a for a in static.areas(source="openaip") if a.name.startswith("EFD524A"))
    return [
        # active R with a hole, ends exactly at t_end
        t("EFR777", AreaKind.R, holed, "active", built - h, t_end),
        # becoming D (two parts, one with a hole), starts exactly at t_start
        t("EFD778", AreaKind.D, two, "inactive", t_start, built + 5 * h, ceiling=Alt(150.0, "AGL"),
          becoming=True),
        # active OTHER with a raised AGL floor, over Kamppi
        t("EFO779", AreaKind.OTHER, _sq(24.92, 60.16, 24.95, 60.185), "active", built - 2 * h,
          built + 10 * h, floor=Alt(100.0, "AGL"), ceiling=unl),
        # activity unknown, over the Raja industrial area
        t("EFU780", AreaKind.R, _sq(24.99, 61.995, 25.01, 62.006), "unknown", None, None),
        # unreadable (hull), over the park
        t("EFX781", AreaKind.OTHER, _sq(25.495, 60.036, 25.515, 60.045), "unreadable", None, None,
          ident="temp-unreadable-EFX781"),
        # unclassified NOTAM item: map only
        t("EFN782", AreaKind.NOTAM, _sq(27.05, 62.1, 27.1, 62.15), "active", built - h, built + 4 * h),
        # becoming OTHER, starts exactly at t_end (when EFR777 ends)
        t("EFO783", AreaKind.OTHER, _sq(27.0, 62.06, 27.1, 62.09), "inactive", t_end, built + 6 * h,
          becoming=True),
        # Point and LineString (active R): kept as areas, the 10 m tolerance gives "ei"; also unreadable-listed
        t("EFP785", AreaKind.R, shapely.Point(25.6, 60.1), "active", built - h, built + 6 * h),
        t("EFL786", AreaKind.R, shapely.LineString([(24.8, 60.1), (24.88, 60.143)]), "active", built - h,
          built + 6 * h),
        # inactive, not becoming: ignored
        t("EFR784", AreaKind.R, _sq(27.15, 62.06, 27.2, 62.09), "inactive", None, None),
        # the feed's copy of the OpenAIP D area (replaces it while the feed is fresh)
        t("EFD524A", AreaKind.D, d524.geom, "active", built - h, built + 2 * h, ceiling=d524.ceiling,
          name="EFD524A TEMPORARY"),
    ]


def live_variants(built: datetime, t_start: datetime, t_end: datetime, static: StaticStore) -> dict:
    temp = temporary_areas(built, t_start, t_end, static)
    h = timedelta(hours=1)
    anns = [Announcement("a1", built - h, built + 3 * h, 60.17, 24.93, 120.0, 500.0, "drone", "x"),
            Announcement("a2", built + 20 * h, built + 30 * h, 62.0, 25.0, 50.0, 100.0, "drone", "y"),
            Announcement("a3", built - 5 * h, built - 2 * h, 62.3, 25.2, 50.0, 100.0, "drone", "z")]
    traffic = [Aircraft("t1", "OH-ABC", 60.20, 24.95, 2000, 90.0, 10.0, 1.0),
               Aircraft("t2", "FIN1", 60.25, 24.95, 30000, 400.0, 0.0, 1.0),
               Aircraft("t3", "OH-XYZ", 62.05, 25.1, None, None, None, 3.0)]

    def res(v36, tsa9):
        r = {"active": Reservation(True, False, False), "becoming": Reservation(False, True, False),
             "inactive": Reservation(False, False, False), "always": Reservation(False, False, True),
             "active_becoming": Reservation(True, True, False), "always_becoming": Reservation(False, True, True)}
        return {"EFTSAV36": r[v36], "EFTSA9TESTI": r[tsa9]}

    def live(fresh, reservations=res("active", "becoming"), **kw):
        base = dict(temporary=temp, temporary_unreadable=("EFX781", "EFZ999", "EFP785", "EFL786"), announcements=anns,
                    reservations=reservations, terrain_m=12.5, traffic=traffic)
        return LiveData(**{**base, **kw}, fresh=frozenset(fresh))

    all_fresh = {"temporary", "flyk", "reservations"}
    return {
        "none": None,
        "fresh": live(all_fresh),
        "fresh_res_b": live(all_fresh, res("becoming", "inactive")),
        "fresh_res_c": live(all_fresh, res("inactive", "always"), terrain_m=None, traffic=None),
        "fresh_res_d": live(all_fresh, res("active_becoming", "always_becoming")),
        "temporary_stale": live({"flyk", "reservations"}),
        "no_reservations": live({"temporary", "flyk"}, reservations=None),
    }


def static_variants(data: Path, built: datetime) -> dict[str, dict[str, str]]:
    """name -> {relative path: replacement text}."""
    m = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    m["sets"]["population"]["generated_at"] = iso(built - timedelta(days=401))
    uas = (data / "uas.json").read_text(encoding="utf-8")
    cells = sorted(p.relative_to(data).as_posix() for p in (data / "landuse").glob("*_*.json"))
    cell = next(c for c in cells if "Reika" in (data / c).read_text(encoding="utf-8"))
    # every land-use cell stored one cell low in lon (as cell_of may do on an exact boundary): only
    # the +-1 cell margin of the lookup finds those features
    mm = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    lu = mm["sets"]["landuse"]
    misbinned = {}
    keep = [f for f in lu["files"] if f not in cells]
    for c in cells:
        ix, iy = c.split("/")[1][:-5].split("_")
        new = f"landuse/{int(ix) - 1}_{iy}.json"
        text = (data / c).read_text(encoding="utf-8")
        misbinned[new] = text
        keep.append(new)
        lu["sha256"][new] = hashlib.sha256(text.encode("utf-8")).hexdigest()
    lu["files"] = sorted(keep)
    misbinned["manifest.json"] = json.dumps(mm, ensure_ascii=False, indent=1)
    return {
        "ok": {},
        "old_population": {"manifest.json": json.dumps(m, ensure_ascii=False, indent=1)},
        "corrupt_uas": {"uas.json": uas + "\n "},
        "corrupt_landuse": {cell: (data / cell).read_text(encoding="utf-8") + "\n "},
        "misbinned_landuse": misbinned,
    }


# --- points ---------------------------------------------------------------------------------------

def _lat_lon(x: float, y: float) -> tuple[float, float]:
    lon, lat = _BACK.transform(x, y)
    return float(lat), float(lon)


def _polygons(g) -> list:
    return list(g.geoms) if g.geom_type == "MultiPolygon" else [g] if g.geom_type == "Polygon" else []


def _ring_points(g, ring, rng: random.Random, offsets, n_seg: int, n_vert: int) -> list[tuple]:
    """Points on and off one ring (EPSG:3067): per sampled segment, the midpoint moved along the
    outward normal (positive = outside the polygonal geometry g) by each offset; per sampled
    vertex, the vertex and points 5/15 m along its bisector both ways."""
    out = []
    c = list(ring.coords)[:-1]
    n = len(c)
    for i in rng.sample(range(n), min(n_seg, n)):
        (ax, ay), (bx, by) = c[i], c[(i + 1) % n]
        L = math.hypot(bx - ax, by - ay)
        if L == 0:
            continue
        mx, my = (ax + bx) / 2, (ay + by) / 2
        nx, ny = -(by - ay) / L, (bx - ax) / L
        if g.covers(shapely.Point(mx + nx, my + ny)):  # left normal points inside: flip
            nx, ny = -nx, -ny
        for d in offsets:
            out.append((mx + nx * d, my + ny * d, f"edge{d:+g}"))
    for i in rng.sample(range(n), min(n_vert, n)):
        vx, vy = c[i]
        (px, py), (qx, qy) = c[i - 1], c[(i + 1) % n]
        bx, by = (px - vx) + (qx - vx), (py - vy) + (qy - vy)
        L = math.hypot(bx, by) or 1.0
        out.append((vx, vy, "vertex"))
        for d in (-15, -5, 5, 15):
            out.append((vx + bx / L * d, vy + by / L * d, f"vertex{d:+d}"))
    return out


def _geom_points(g4326, rng, offsets, n_seg=2, n_vert=1) -> list[tuple]:
    g = to_3067(g4326)
    out = []
    for poly in _polygons(g):
        p = poly.representative_point()
        out.append((p.x, p.y, "inside"))
        for ring in [poly.exterior, *poly.interiors]:
            out.extend(_ring_points(g, ring, rng, offsets, n_seg, n_vert))
        for hole in poly.interiors:
            hp = shapely.Polygon(hole).representative_point()
            out.append((hp.x, hp.y, "hole"))
    for part in shapely.get_parts(g):  # point/line geometry: planar distance, both sides and past the ends
        if part.geom_type == "Point":
            out.extend((part.x + d, part.y, f"point {d:g}") for d in offsets)
        elif part.geom_type == "LineString":
            (x0, y0), (x1, y1) = part.coords[0], part.coords[1]
            n = math.hypot(x1 - x0, y1 - y0)
            ux, uy = (x1 - x0) / n, (y1 - y0) / n
            mx, my = (x0 + x1) / 2, (y0 + y1) / 2
            ex, ey = part.coords[-1]
            for d in offsets:
                out.append((mx - uy * d, my + ux * d, f"line side {d:g}"))
                out.append((ex + ux * d, ey + uy * d, f"line end {d:g}"))
    return out


ZONE_OFFSETS = (-15, -5, 0, 5, 9, 11, 15)
# 149.97 / 150 / 150.04 all round to the A3 limit 150.0 (distances are rounded to 0.1 m)
LANDUSE_OFFSETS = (-5, 5, 100, 149, 149.97, 150, 150.04, 151, 1000, 1990, 2010)


def sample_points(data: Path, static: StaticStore, temp: list[Area], rng: random.Random,
                  grid_n: int) -> list[dict]:
    pts: list[dict] = []

    def add(lat, lon, label):
        pts.append({"lat": lat, "lon": lon, "label": label})

    def add_xy(items, prefix):
        for x, y, lab in items:
            add(*_lat_lon(x, y), f"{prefix}:{lab}")

    for a in static.areas() + temp:
        add_xy(_geom_points(a.geom, rng, ZONE_OFFSETS), f"zone {a.id}")
    landuse = {}
    for p in sorted((data / "landuse").glob("*_*.json")):
        for f in json.loads(p.read_text(encoding="utf-8"))["features"]:
            landuse.setdefault(f.get("id"), f)
    for fid, f in landuse.items():
        add_xy(_geom_points(shape(f["geometry"]), rng, LANDUSE_OFFSETS, n_seg=3), f"landuse {fid}")
        g = shape(f["geometry"])  # cell boundaries crossing the area's surroundings
        x0, y0, x1, y1 = g.bounds
        for ix in range(math.floor((x0 - ORIGIN_LON) / CELL_LON), math.floor((x1 - ORIGIN_LON) / CELL_LON) + 2):
            lon = ORIGIN_LON + ix * CELL_LON
            for lat in ((y0 + y1) / 2, y1 + 0.01, y0 - 0.017):
                for e in (0.0, -1e-9, 1e-9):
                    add(lat, lon + e, f"landuse {fid}:cell lon")
        for iy in range(math.floor((y0 - ORIGIN_LAT) / CELL_LAT), math.floor((y1 - ORIGIN_LAT) / CELL_LAT) + 2):
            lat = ORIGIN_LAT + iy * CELL_LAT
            for lon in ((x0 + x1) / 2, x1 + 0.02):
                for e in (0.0, -1e-9, 1e-9):
                    add(lat + e, lon, f"landuse {fid}:cell lat")
    for z in static.aerial():
        add_xy(_geom_points(z.geom, rng, (-5, 5), n_seg=1, n_vert=0), f"aerial {z.name}")
    for ap in static.aerodromes():
        x, y = to_xy(ap.lat, ap.lon)
        for d in (999.0, 1000.6, 1049.0, 1051.0, 4990.0, 5010.0):
            ang = rng.uniform(0, 2 * math.pi)
            add(*_lat_lon(x + d * math.cos(ang), y + d * math.sin(ang)), f"aerodrome {ap.name}:{d:g}")
    for lat, lon, lab in ((60.17, 24.93, "ann a1 center"), (60.17, 24.93 + 0.18, "ann a1 ~10.5 km"), (60.17, 24.93 + 0.19, "ann a1 ~10.6 km"),
                          (60.20 + 0.17, 24.95, "traffic t1 ~19 km"), (60.20 + 0.19, 24.95, "traffic t1 ~21 km")):
        add(lat, lon, lab)
    # uniform grid over the data extent
    xs, ys = [], []
    for a in static.areas() + temp:
        b = a.geom.bounds
        xs += [b[0], b[2]]
        ys += [b[1], b[3]]
    lo_x, hi_x, lo_y, hi_y = min(xs), max(xs), min(ys), max(ys)
    for i in range(grid_n):
        for j in range(grid_n):
            add(lo_y + (hi_y - lo_y) * (i + 0.5) / grid_n, lo_x + (hi_x - lo_x) * (j + 0.5) / grid_n, "grid")
    return pts


# --- reason rendering boundaries ------------------------------------------------------------------

def rendering_cases() -> list[dict]:
    rs: list[Reason] = []
    for start in ("2026-10-25T00:59:59Z", "2026-10-25T01:00:00Z", "2026-10-25T00:30:00Z",
                  "2026-10-25T01:30:00Z", "2027-03-28T00:59:59Z", "2027-03-28T01:00:00Z",
                  "2027-03-28T00:30:00Z", "2027-10-31T00:59:59Z", "2027-10-31T01:00:00Z",
                  "2026-12-31T21:59:59Z", "2026-12-31T22:00:00Z", "2026-12-08T08:00:00Z", None):
        rs.append(Reason("temp_becoming", {"name": "EFD778 TESTI", "start": start}))
    for d in (0.0, 0.4, 0.5, 1.5, 2.5, 149.5, 150.5, 999.4, 999.5, 999.6, 1000, 1000.0, 1049.9, 1050,
              1050.0, 1149.9, 1150, 1250, 1350, 9949.9, 9950, 12345.6):
        rs.append(Reason("a3_landuse_near", {"land_kind": "residential", "name": "Kamppi", "distance_m": d}))
        rs.append(Reason("aerodrome_near", {"icao": "EFHK", "name": "HELSINKI", "distance_m": d}))
    rs.append(Reason("aerodrome_near", {"icao": None, "name": "MÄNTTÄ", "distance_m": 999.5}))
    for kg in (1.5, 5, 2.0, 0.25, 0.125, 0.375, 2.675, 1.005, 10.1, 25.0, 0.1 + 0.2, 4.999, 4.995, 1.0):
        for limit in (1.5, 25, 0.25):
            rs.append(Reason("weight_over", {"mass_kg": kg, "limit_kg": limit, "dense": kg > 2}))
    for m in (0.5, 1.5, 2.5, 49.5, 50.0, 30.5, 120.0):
        rs.append(Reason("tsa_floor", {"name": "EFTSA9 TESTI", "floor_m": m, "max_m": m}))
        for kind in ("UAS_RESTRICTIVE", "UAS_PROHIBITING"):
            rs.append(Reason("uas_raised_floor", {"kind": kind, "name": "Nostettu UAS", "floor_m": m, "max_m": m}))
    for lk in ("residential", "commercial", "industrial", "recreational", "unknown_kind"):
        for name in ("Kamppi", None, ""):
            rs.append(Reason("a3_landuse_inside", {"land_kind": lk, "name": name}))
    rs += [Reason("not_allowed", {"rule_set": "sil16", "aircraft": "rocket", "subcategory": None, "uas_class": None}),
           Reason("not_allowed", {"rule_set": "open", "aircraft": "drone", "subcategory": "A3", "uas_class": "C3"}),
           Reason("temp_unreadable_list", {"names": ["EFX781", "EFZ999"]}),
           Reason("unknown_area", {"kind": "OTHER", "name": "X"})]
    for code in ("ctr_info", "terrain_missing", "tsa_becoming", "prohibited", "temp_unknown", "temp_r",
                 "temp_d", "temp_other", "r_unknown", "r_area", "d_area", "rmz", "uas_restrictive",
                 "uas_prohibiting", "uas_allowing", "temp_unreadable_area", "aerial_photo"):
        rs.append(Reason(code, {"name": "Ääkkönen Å"}))
    for code in ("a3_dense", "landuse_missing", "density_unknown", "dense", "sparse",
                 "vlos_exception_note", "a2_note", "a3_note"):
        rs.append(Reason(code))
    rs.append(Reason("stale_source", {"source": "population"}))
    return [{"reason": reason_json(r), "fi": render(r, "fi"), "en": render(r, "en")} for r in rs]


# --- real mode: a seeded sample of the real all-Finland build -------------------------------------

REAL_ZONE_OFFSETS = (-15, -5, 0, 5, 15)
REAL_LANDUSE_OFFSETS = (-5, 5, 149.97, 150, 150.04, 300)
FINLAND = (19.5, 59.7, 31.6, 70.1)  # lon0, lat0, lon1, lat1


def _box_around(lat: float, lon: float, dlat: float, dlon: float):
    return _sq(lon - dlon, lat - dlat, lon + dlon, lat + dlat)


def real_temporary_areas(built, t_start, t_end, static: StaticStore, anchors: dict) -> list[Area]:
    """Temporary areas like temporary_areas(), placed on real points (`anchors`: name -> (lat, lon))."""
    h = timedelta(hours=1)
    sfc, unl = Alt(0.0, "SFC"), Alt(math.inf, "UNL")

    def t(code, kind, geom, activation, start, end, floor=sfc, ceiling=Alt(300.0, "MSL"), becoming=False,
          name=None, ident=None):
        return Area(id=ident or f"temp-{code}", name=name or f"{code} TESTI", kind=kind, geom=geom,
                    floor=floor, ceiling=ceiling, source="temporary", activation=activation,
                    temporary=True, code=code, becoming_active=becoming, start=start, end=end)

    la, lo = anchors["r"]
    holed = _box_around(la, lo, 0.025, 0.05).difference(_box_around(la, lo, 0.01, 0.02))
    la, lo = anchors["d"]
    two = shapely.MultiPolygon([_sq(lo - 0.06, la - 0.015, lo - 0.01, la + 0.015),
                                _sq(lo + 0.01, la - 0.015, lo + 0.06, la + 0.015)
                                .difference(_sq(lo + 0.02, la - 0.005, lo + 0.04, la + 0.005))])
    d_copy = anchors["d_copy"]
    p_la, p_lo = anchors["point"]
    return [
        t("EFR777", AreaKind.R, holed, "active", built - h, t_end),
        t("EFD778", AreaKind.D, two, "inactive", t_start, built + 5 * h, ceiling=Alt(150.0, "AGL"),
          becoming=True),
        t("EFO779", AreaKind.OTHER, _box_around(*anchors["other"], 0.012, 0.02), "active", built - 2 * h,
          built + 10 * h, floor=Alt(100.0, "AGL"), ceiling=unl),
        t("EFU780", AreaKind.R, _box_around(*anchors["unknown"], 0.006, 0.01), "unknown", None, None),
        t("EFX781", AreaKind.OTHER, _box_around(*anchors["unreadable"], 0.005, 0.01), "unreadable", None, None,
          ident="temp-unreadable-EFX781"),
        t("EFN782", AreaKind.NOTAM, _box_around(*anchors["notam"], 0.02, 0.04), "active", built - h, built + 4 * h),
        t("EFO783", AreaKind.OTHER, _box_around(la + 0.04, lo, 0.012, 0.05), "inactive", t_end, built + 6 * h,
          becoming=True),
        t("EFP785", AreaKind.R, shapely.Point(p_lo, p_la), "active", built - h, built + 6 * h),
        t("EFL786", AreaKind.R, shapely.LineString([(p_lo + 0.01, p_la), (p_lo + 0.06, p_la + 0.005)]), "active",
          built - h, built + 6 * h),
        t("EFR784", AreaKind.R, _box_around(*anchors["inactive"], 0.01, 0.02), "inactive", None, None),
        # the feed's copy of a real OpenAIP D area (replaces it while the feed is fresh)
        t(d_copy.name.split()[0], AreaKind.D, d_copy.geom, "active", built - h, built + 2 * h,
          ceiling=d_copy.ceiling, name=f"{d_copy.name.split()[0]} TEMPORARY"),
    ]


RES_STATES = {"active": Reservation(True, False, False), "becoming": Reservation(False, True, False),
              "inactive": Reservation(False, False, False), "always": Reservation(False, False, True),
              "active_becoming": Reservation(True, True, False), "always_becoming": Reservation(False, True, True)}


def real_live_variants(built, t_start, t_end, static: StaticStore, anchors: dict, tsa_names: list[str]) -> dict:
    temp = real_temporary_areas(built, t_start, t_end, static, anchors)
    h = timedelta(hours=1)
    la, lo = anchors["r"]
    anns = [Announcement("a1", built - h, built + 3 * h, la, lo, 120.0, 500.0, "drone", "x"),
            Announcement("a2", built + 20 * h, built + 30 * h, *anchors["other"], 50.0, 100.0, "drone", "y"),
            Announcement("a3", built - 5 * h, built - 2 * h, *anchors["d"], 50.0, 100.0, "drone", "z")]
    traffic = [Aircraft("t1", "OH-ABC", la + 0.03, lo, 2000, 90.0, 10.0, 1.0),
               Aircraft("t2", "FIN1", la + 0.08, lo, 30000, 400.0, 0.0, 1.0),
               Aircraft("t3", "OH-XYZ", *anchors["d"], None, None, None, 3.0)]
    states = list(RES_STATES)

    def res(shift):  # real TSA names (normalised), every state, rotated per variant; some names unlisted
        return {normalise_name(n): RES_STATES[states[(i + shift) % len(states)]]
                for i, n in enumerate(tsa_names) if (i + shift) % 7 != 6}

    def live(fresh, reservations=res(0), **kw):
        base = dict(temporary=temp, temporary_unreadable=("EFX781", "EFZ999", "EFP785", "EFL786"),
                    announcements=anns, reservations=reservations, terrain_m=12.5, traffic=traffic)
        return LiveData(**{**base, **kw}, fresh=frozenset(fresh))

    all_fresh = {"temporary", "flyk", "reservations"}
    return {
        "none": None,
        "fresh": live(all_fresh),
        "fresh_res_b": live(all_fresh, res(1)),
        "fresh_res_c": live(all_fresh, res(3), terrain_m=None, traffic=None),
        "fresh_res_d": live(all_fresh, res(4)),
        "temporary_stale": live({"flyk", "reservations"}),
        "no_reservations": live({"temporary", "flyk"}, reservations=None),
    }


def real_static_variants(data: Path, built: datetime) -> dict[str, dict[str, str]]:
    """As static_variants, only top-level file overrides (the real build is not copied)."""
    m = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    m["sets"]["population"]["generated_at"] = iso(built - timedelta(days=401))
    return {"ok": {},
            "old_population": {"manifest.json": json.dumps(m, ensure_ascii=False, indent=1)},
            "corrupt_uas": {"uas.json": (data / "uas.json").read_text(encoding="utf-8") + "\n "}}


def _shadow(data: Path, d: Path, over: dict[str, str]) -> None:
    """d = data with top-level symlinks, except the overridden files."""
    d.mkdir()
    for p in sorted(data.iterdir()):
        if p.name not in over:
            (d / p.name).symlink_to(p)
    for rel, text in over.items():
        assert "/" not in rel, rel
        (d / rel).write_text(text, encoding="utf-8")


def _cell_files(data: Path, name: str) -> list[Path]:
    return sorted((data / name).glob("*_*.json"))


def real_sample_points(data: Path, static: StaticStore, temp: list[Area], rng: random.Random,
                       scale: int = 1) -> list[dict]:
    pts: list[dict] = []

    def add(lat, lon, label):
        pts.append({"lat": lat, "lon": lon, "label": label})

    def add_xy(items, prefix):
        for x, y, lab in items:
            add(*_lat_lon(x, y), f"{prefix}:{lab}")

    def pick(xs, n):
        return rng.sample(xs, min(n, len(xs)))

    def multi_or_holed(a):
        return a.geom.geom_type == "MultiPolygon" or any(p.interiors for p in _polygons(a.geom))

    # zones: UAS (every kind), airspace P/R/D/TSA/CTR/RMZ; all with holes / several parts
    uas = static.areas(source="traficom")
    airspace = static.areas(source="openaip")
    zones = [a for a in uas + airspace if multi_or_holed(a)]
    for kind, n in (("UAS_RESTRICTIVE", 20), ("UAS_PROHIBITING", 8), ("UAS_ALLOWING", 8), ("P", 7), ("R", 6),
                    ("D", 6), ("TSA", 8), ("CTR", 5), ("RMZ", 4)):
        zones += pick([a for a in uas + airspace if str(a.kind) == kind and a not in zones], n * scale)
    for a in zones + temp:
        add_xy(_geom_points(a.geom, rng, REAL_ZONE_OFFSETS, n_seg=1, n_vert=1), f"zone {a.id}")
    aerial = list(static.aerial())
    for z in [z for z in aerial if z.geom.geom_type == "MultiPolygon" or any(p.interiors for p in _polygons(z.geom))] \
            + pick(aerial, 10 * scale):
        add_xy(_geom_points(z.geom, rng, (-15, -5, 5, 15), n_seg=1, n_vert=1), f"aerial {z.name}")
    for ap in pick(list(static.aerodromes()), 25 * scale):
        x, y = to_xy(ap.lat, ap.lon)
        for d in (999.0, 1001.0, 4900.0, 5100.0):
            ang = rng.uniform(0, 2 * math.pi)
            add(*_lat_lon(x + d * math.cos(ang), y + d * math.sin(ang)), f"aerodrome {ap.name}:{d:g}")
    # A3 land use: random cells, random features (inside, holes, 5 m and 150 m +- 0.04 m, 300 m)
    for p in pick(_cell_files(data, "landuse"), 20 * scale):
        fs = [f for f in json.loads(p.read_text(encoding="utf-8"))["features"]
              if (f.get("properties") or {}).get("layer", "landuse") == "landuse"]
        for k, f in enumerate(pick(fs, 2)):
            fid = f.get("id")
            g = shape(f["geometry"])
            add_xy(_geom_points(g, rng, REAL_LANDUSE_OFFSETS, n_seg=2, n_vert=1), f"landuse {fid}")
            if k == 0:  # grid-cell lines next to the area
                x0, y0, x1, y1 = g.bounds
                ix = math.floor((x1 - ORIGIN_LON) / CELL_LON) + 1
                iy = math.floor((y1 - ORIGIN_LAT) / CELL_LAT) + 1
                for e in (0.0, -1e-9, 1e-9):
                    add((y0 + y1) / 2, ORIGIN_LON + ix * CELL_LON + e, f"landuse {fid}:cell lon")
                    add(ORIGIN_LAT + iy * CELL_LAT + e, (x0 + x1) / 2, f"landuse {fid}:cell lat")
    # population: dense and sparse 1 km cells, their centres, borders and corners
    cells = []
    for p in _cell_files(data, "population"):
        for f in json.loads(p.read_text(encoding="utf-8"))["features"]:
            pr = f.get("properties") or {}
            cells.append((pr.get("grid_id"), int(pr.get("residents") or 0)))
    dense = [c for c in cells if c[1] >= 800]
    sparse = [c for c in cells if c[1] < 800]
    near800 = [c for c in cells if 700 <= c[1] <= 900]
    for gid, r in pick(dense, 12 * scale) + pick(sparse, 12 * scale) + pick(near800, 6 * scale):
        n, e = int(gid[4:8]) * 1000, int(gid[9:13]) * 1000
        lab = f"population {gid} ({r})"
        add(*_lat_lon(e + 500, n + 500), f"{lab}:centre")
        for dx, dy, side in ((0, 500, "w"), (1000, 500, "e"), (500, 0, "s"), (500, 1000, "n"), (0, 0, "corner")):
            for eps in (-0.5, 0.0, 0.5):
                add(*_lat_lon(e + dx + (eps if side in "we" or side == "corner" else 0),
                              n + dy + (eps if side in "sn" or side == "corner" else 0)), f"{lab}:{side}{eps:+g}")
    # uniform random over Finland
    lon0, lat0, lon1, lat1 = FINLAND
    for _ in range(300 * scale):
        add(rng.uniform(lat0, lat1), rng.uniform(lon0, lon1), "uniform")
    return pts


_WORK = None  # (stores, points, nows, live variants) for the forked workers of generate_real


def _check_group(g: tuple) -> dict:
    stores, points, nows, lvars = _WORK
    pi, s, lv, n, sp = g
    p = points[pi]
    ctx = stores[s].context(p["lat"], p["lon"], nows[n], lvars[lv])
    return check_multi(p["lat"], p["lon"], ALL_IDS, sp, ctx)


def generate_real(data: Path, seed: int, count: int, jobs: int | None = None) -> dict:
    """--real: a seeded sample of the real all-Finland build (see real_sample_points), synthetic but
    realistic live inputs on real points, fixed `now` values relative to the build time."""
    data = resolve(Path(data)).resolve()
    rng = random.Random(seed)
    built = datetime.fromisoformat(load_manifest(data).generated_at.replace("Z", "+00:00"))
    t_start, t_end = built + timedelta(minutes=30), built + timedelta(minutes=90)
    nows = {"n0": built + timedelta(minutes=1), "start": t_start, "end": t_end,
            "n3": built + timedelta(hours=2, minutes=50), "h3": built + timedelta(hours=3),
            "uas_old": built + timedelta(hours=3, seconds=1)}
    svars = real_static_variants(data, built)
    stores = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name, over in svars.items():
            d = Path(tmp) / name
            _shadow(data, d, over)
            stores[name] = StaticStore(d, lambda: nows["n0"])
        static = stores["ok"]
        airspace = static.areas(source="openaip")
        uas = static.areas(source="traficom")

        def rep(a):
            p = a.geom.representative_point()
            return (p.y, p.x)

        def of(kind, src):
            return [a for a in src if str(a.kind) == kind]
        aps = list(static.aerodromes())
        tsas = of("TSA", airspace)
        anchors = {"r": rep(rng.choice(of("UAS_RESTRICTIVE", uas) or airspace)),
                   "d": (lambda a: (a.lat, a.lon))(rng.choice(aps)),
                   "other": rep(rng.choice(of("CTR", airspace))),
                   "unknown": rep(rng.choice(of("R", airspace))),
                   "unreadable": rep(rng.choice(of("UAS_PROHIBITING", uas) or airspace)),
                   "notam": rep(rng.choice(of("D", airspace))),
                   "point": rep(rng.choice(of("UAS_ALLOWING", uas) or airspace)),
                   "inactive": rep(rng.choice(of("UAS_RESTRICTIVE", uas) or airspace)),
                   "d_copy": rng.choice([a for a in of("D", airspace) if a.name.split()])}
        tsa_names = sorted({a.name for a in rng.sample(tsas, min(40, len(tsas)))})
        lvars = real_live_variants(built, t_start, t_end, static, anchors, tsa_names)
        temp = lvars["fresh"].temporary
        points = real_sample_points(data, static, temp, rng)

        combos = [(s, lv, n, sp) for s in svars for lv in lvars for n in nows for sp in (True, False)]
        primary = [(s, lv, n, sp) for (s, lv, n, sp) in combos if s == "ok"]
        tsa_ids = {a.id for a in tsas + temp if a.kind == AreaKind.TSA}
        groups: list[tuple] = []
        for i, p in enumerate(points):
            # every point once: half the fresh baseline (rotating instant, spotter on/off), half rotating combos
            if i % 2 == 0:
                groups.append((i, "ok", "fresh", ("start", "end", "n0", "n3")[i // 2 % 4], i % 4 == 0))
            else:
                pool_ = primary if i % 3 else combos
                groups.append((i,) + pool_[(i * 13 + 5) % len(pool_)])
            if p["label"].startswith("zone ") and p["label"][5:].rsplit(":", 1)[0] in tsa_ids:
                for lv in ("fresh_res_b", "fresh_res_c", "fresh_res_d", "no_reservations"):
                    groups.append((i, "ok", lv, "n0", i % 2 == 1))
        while len(groups) * len(ALL_IDS) < count:
            groups.append((rng.randrange(len(points)),) + rng.choice(combos))

        table = Interner()
        out_groups = []
        global _WORK
        _WORK = (stores, points, nows, lvars)
        with multiprocessing.get_context("fork").Pool(jobs) as pool:  # workers share the opened stores
            for (pi, s, lv, n, sp), res in zip(groups, pool.imap(_check_group, groups, chunksize=4)):
                out_groups.append({"point": pi, "static": s, "live": lv, "now": n, "spotter": sp,
                                   "expect": result_json(res, table)})
        _WORK = None
    return {
        "mode": "real", "seed": seed, "count": len(out_groups) * len(ALL_IDS), "data": str(data),
        "built_at": iso(built), "nows": {k: iso(v) for k, v in nows.items()},
        "static_variants": svars,
        "live_variants": {k: live_json(v) for k, v in lvars.items()},
        "points": points,
        "table": table.values,
        "groups": out_groups,
        "reasons": rendering_cases(),
    }


# --- main -----------------------------------------------------------------------------------------

def generate(data: Path, seed: int, count: int, grid_n: int = 14) -> dict:
    data = resolve(Path(data)).resolve()
    rng = random.Random(seed)
    built = datetime.fromisoformat(load_manifest(data).generated_at.replace("Z", "+00:00"))
    t_start, t_end = built + timedelta(minutes=30), built + timedelta(minutes=90)
    nows = {"n0": built + timedelta(minutes=1), "start": t_start, "end": t_end,
            "n3": built + timedelta(hours=2, minutes=50),
            "h3": built + timedelta(hours=3),  # exact end of announcement a1 and the uas 3 h max age
            "uas_old": built + timedelta(hours=3, seconds=1)}
    svars = static_variants(data, built)
    stores = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name, over in svars.items():
            d = Path(tmp) / name
            shutil.copytree(data, d)
            for rel, text in over.items():
                (d / rel).write_text(text, encoding="utf-8")
            stores[name] = StaticStore(d, lambda: nows["n0"])
        static = stores["ok"]
        lvars = live_variants(built, t_start, t_end, static)
        temp = lvars["fresh"].temporary
        points = sample_points(data, static, temp, rng, grid_n)

        combos = [(s, lv, n, sp) for s in svars for lv in lvars for n in nows for sp in (True, False)]
        primary = [(s, lv, n, sp) for (s, lv, n, sp) in combos if s == "ok"]
        groups: list[tuple] = []
        tsa_ids = {a.id for a in static.areas() + temp if a.kind == AreaKind.TSA}
        for i, p in enumerate(points):
            if p["label"] == "grid":
                continue
            # each targeted point: the fresh baseline at the boundary instants, plus rotating combos
            n = ("start", "end", "n0")[i % 3]
            groups.append((i, "ok", "fresh", n, i % 2 == 0))
            groups.append((i,) + primary[(i * 7) % len(primary)])
            groups.append((i,) + combos[(i * 13 + 5) % len(combos)])
            # exact decision boundaries that need their own variant / instant
            if p["label"].startswith("zone ") and p["label"][5:].rsplit(":", 1)[0] in tsa_ids:
                groups.append((i, "ok", "fresh_res_d", "n0", i % 2 == 0))  # TSA active/always + becoming
            if p["label"].startswith("landuse") and i % 3 == 0:
                groups.append((i, "misbinned_landuse", "fresh", "n0", i % 2 == 0))  # +-1 cell margin
            if p["label"].startswith("ann a1") or i % 4 == 0:
                groups.append((i, "ok", "fresh", "h3", i % 2 == 0))  # announcement end, uas max age
        grid = [i for i, p in enumerate(points) if p["label"] == "grid"]
        for i in grid:
            groups.append((i,) + rng.choice(combos))
        while len(groups) * len(ALL_IDS) < count:
            groups.append((rng.randrange(len(points)),) + rng.choice(combos))

        table = Interner()
        out_groups = []
        for pi, s, lv, n, sp in groups:
            p = points[pi]
            ctx = stores[s].context(p["lat"], p["lon"], nows[n], lvars[lv])
            res = check_multi(p["lat"], p["lon"], ALL_IDS, sp, ctx)
            out_groups.append({"point": pi, "static": s, "live": lv, "now": n, "spotter": sp,
                               "expect": result_json(res, table)})
    return {
        "seed": seed, "count": len(out_groups) * len(ALL_IDS), "data": str(data), "built_at": iso(built),
        "nows": {k: iso(v) for k, v in nows.items()},
        "static_variants": svars,
        "live_variants": {k: live_json(v) for k, v in lvars.items()},
        "points": points,
        "table": table.values,
        "groups": out_groups,
        "reasons": rendering_cases(),
    }


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--data", required=True, type=Path, help="static build (dir with manifest.json or current/)")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--count", type=int, default=5000, help="minimum number of cases (category rows)")
    ap.add_argument("--jobs", type=int, default=min(8, multiprocessing.cpu_count()), help="--real: worker processes")
    ap.add_argument("--real", action="store_true",
                    help="sample the real all-Finland build (generate_real) instead of the fixture build")
    args = ap.parse_args(argv)
    doc = generate_real(args.data, args.seed, args.count, args.jobs) if args.real else generate(args.data, args.seed, args.count)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                        encoding="utf-8")
    print(f"golden: {doc['count']} cases in {len(doc['groups'])} groups ({len(doc['points'])} points), "
          f"{len(doc['reasons'])} rendering cases -> {args.out}")


if __name__ == "__main__":
    main()
