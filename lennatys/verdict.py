"""Verdict engine: pure evaluation of "can I fly here?"."""
import math
from datetime import timedelta, timezone
from zoneinfo import ZoneInfo

from shapely import Point
from shapely.ops import nearest_points

from .geo import _T, _pt, contains, to_3067, _bearing8_xy, distance_to_boundary_m, nearest_point_bearing
from .models import (
    Aircraft,
    Alt,
    Announcement,
    Area,
    AreaKind,
    CheckResult,
    Context,
    Edge,
    Limits,
    NearestLimit,
    Profile,
    ZoneBand,
)
from .reasons import Reason, render
from .reasons import _dist as _fmt_dist  # noqa: F401  (kept importable; formatting lives in reasons)
from .rules import profile_limits
from .sources.reservations import normalise_name
from .sources.temporary import temporary_activity

A3_LANDUSE_DISTANCE_M = 150
REQUIRED_SOURCES = ("airspace", "uas", "population", "temporary")
DENSE_RESIDENTS = 800
CONTROL_LINE_MAX_M = 25
RAISED_FLOOR_MIN_M = 10  # UAS zone floor ≥ this + 1 m counts as raised: fly up to the floor
CONTAINS_TOLERANCE_M = 10  # geo.contains default
ANNOUNCEMENT_RANGE_M = 10_000
ANNOUNCEMENT_HORIZON = timedelta(hours=24)
AERODROME_RANGE_M = 5_000
TRAFFIC_RANGE_M = 20_000
TRAFFIC_MAX_FT = 5_000

HELSINKI = ZoneInfo("Europe/Helsinki")
_RANK = {"voit": 0, "tarkista": 1, "ei": 2}
_UAS_KINDS = {AreaKind.UAS_RESTRICTIVE, AreaKind.UAS_PROHIBITING, AreaKind.UAS_ALLOWING}
_UAS_LIMITING_KINDS = {AreaKind.UAS_RESTRICTIVE, AreaKind.UAS_PROHIBITING}
_BAND_KINDS = {AreaKind.P, AreaKind.R, AreaKind.TSA, AreaKind.OTHER,
               AreaKind.UAS_RESTRICTIVE, AreaKind.UAS_PROHIBITING, AreaKind.UAS_ALLOWING}
_LIMIT_KINDS = {AreaKind.P, AreaKind.R, AreaKind.UAS_PROHIBITING,
                AreaKind.UAS_RESTRICTIVE, AreaKind.TSA}  # CTR, D: info only


def _agl(alt: Alt, terrain_m: float | None) -> float | None:
    """Altitude as metres AGL at the position; None if MSL and terrain unknown."""
    if alt.ref == "AGL":
        return alt.value_m
    if alt.ref == "SFC":
        return 0.0
    if alt.ref == "UNL":
        return math.inf
    return None if terrain_m is None else alt.value_m - terrain_m


def _not_allowed_params(p: Profile) -> dict:
    return {"rule_set": p.rule_set, "aircraft": p.aircraft,
            "subcategory": p.subcategory, "uas_class": p.uas_class}


def _dist_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    return Point(*_T.transform(lon1, lat1)).distance(Point(*_T.transform(lon2, lat2)))


def _raised_floor(a: Area, floor_agl: float) -> bool:
    """Restrictive/prohibiting UAS zone flown under (design §11): floor at least 1 m above
    RAISED_FLOOR_MIN_M; the pilot may fly up to the floor."""
    return a.kind in _UAS_LIMITING_KINDS and floor_agl - RAISED_FLOOR_MIN_M >= 1


def _applies(a: Area, floor_agl: float, eff_max: float) -> bool:
    """Floor within reach of the profile (no margin below floors, user decision 2026-12-07)."""
    return floor_agl <= eff_max


def _in_effect(a: Area, now) -> bool:
    """Area can affect the verdict now. Temporary areas follow temporary_activity (shared with
    the map layer): expired and inactive ones are ignored, becoming-but-started ones are active."""
    if a.temporary:
        return temporary_activity(a, now) not in ("inactive", "expired")
    return a.activation != "inactive"


def _relevant(a: Area, floor_agl: float | None, eff_max: float, now) -> bool:
    """Area matters for this profile: in effect (not becoming) and floor within reach.
    Unknown floor (MSL, no terrain) counts as relevant (conservative)."""
    if a.temporary and temporary_activity(a, now) == "becoming":
        return False
    return _in_effect(a, now) and (floor_agl is None or _applies(a, floor_agl, eff_max))


def _tsa_reservation(a: Area, ctx: Context) -> tuple[bool, bool]:
    """(inactive, becoming) of a TSA per the Flyk reservation feed. inactive: the feed says it is
    not active and not about to be, so it has no effect. Non-TSA / no feed entry: (False, False)."""
    if a.kind != AreaKind.TSA or ctx.reservations is None:
        return False, False
    res = ctx.reservations.get(normalise_name(a.name))
    if res is None:
        return False, False
    if not (res.active or res.always_active or res.becoming_active):
        return True, False
    return False, res.becoming_active and not (res.active or res.always_active)


def _uas_reason(a: Area) -> Reason:
    """§6.2 reason of a restrictive/prohibiting UAS zone."""
    if a.kind == AreaKind.UAS_RESTRICTIVE:
        return Reason("uas_restrictive", {"name": a.name})
    return Reason("uas_prohibiting", {"name": a.name})


def _becoming_reason(a: Area) -> Reason:
    start = a.start.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if a.start else None
    return Reason("temp_becoming", {"name": a.name, "start": start})


def _eff_max(limits: Limits) -> float:
    """Height the profile can reach here: inf when not allowed (every area relevant)."""
    if not limits.allowed:
        return math.inf
    if limits.max_agl_m is None:
        return float(limits.line_m or CONTROL_LINE_MAX_M)
    return float(limits.max_agl_m)


def evaluate(lat: float, lon: float, profile: Profile, ctx: Context) -> CheckResult:
    return evaluate_ranked(lat, lon, profile, ctx)[0]


def evaluate_ranked(lat: float, lon: float, profile: Profile,
                    ctx: Context) -> tuple[CheckResult, list[tuple[str, Reason]]]:
    """evaluate plus the (verdict, reason) rows that drove the verdict, worst first."""
    dense = ctx.density is None or ctx.density.residents >= DENSE_RESIDENTS
    limits = profile_limits(profile, dense)

    rows: list[tuple[str, Reason]] = []  # (verdict, reason) driving the verdict
    info: list[Reason] = []
    zones: list[ZoneBand] = []
    eff_max = _eff_max(limits)
    if not limits.allowed:
        rows.append(("ei", limits.not_allowed_reason
                     or Reason("not_allowed", _not_allowed_params(profile))))
    max_agl = eff_max
    if (profile.rule_set == "open" and profile.subcategory == "A3" and limits.allowed
            and ctx.landuse is None):  # land-use data missing: the 150 m distance is unchecked
        rows.append(("tarkista", Reason("landuse_missing")))
    if (profile.rule_set == "open" and profile.subcategory == "A3" and limits.allowed
            and ctx.landuse):
        near = next((h for h in ctx.landuse if h.inside or h.distance_m < A3_LANDUSE_DISTANCE_M), None)
        if near is not None:
            lu = {"land_kind": near.kind, "name": near.name}
            rows.append(("ei", Reason("a3_landuse_inside", lu) if near.inside
                         else Reason("a3_landuse_near", {**lu, "distance_m": near.distance_m})))
    if (profile.mass_kg is not None and limits.max_kg is not None
            and profile.mass_kg > limits.max_kg):
        rows.append(("ei", Reason("weight_over", {"mass_kg": profile.mass_kg,
                                                  "limit_kg": limits.max_kg, "dense": dense})))

    inside = [a for a in ctx.areas if _in_effect(a, ctx.now) and contains(a, lat, lon)]
    # Restrictive zones exempt model-flying sites / allowing zones (Traficom's zone texts): there, check
    in_allowing = any(a.kind == AreaKind.UAS_ALLOWING for a in inside)

    for a in inside:
        if a.kind == AreaKind.NOTAM:  # unclassified temporary item: map only
            continue
        if a.activation == "unreadable":  # hull of an active area we could not read
            rows.append(("tarkista", Reason("temp_unreadable_area", {"name": a.name})))
            continue
        if a.temporary and temporary_activity(a, ctx.now) == "becoming":  # not started: info only
            floor = _agl(a.floor, ctx.terrain_m)
            if a.kind in (AreaKind.R, AreaKind.OTHER) and (
                    floor is None or floor <= eff_max):
                info.append(_becoming_reason(a))
            continue
        tsa_inactive, becoming = _tsa_reservation(a, ctx)
        if tsa_inactive:
            continue  # feed says: not active, not about to be
        floor = _agl(a.floor, ctx.terrain_m)
        if a.kind in _BAND_KINDS and floor is not None:
            top = _agl(a.ceiling, ctx.terrain_m)
            if top is None or top > 0:
                zones.append(ZoneBand(a.name, str(a.kind), max(0.0, floor),
                                      None if top is None or math.isinf(top) else top))
        if a.kind == AreaKind.CTR:  # design §11: no verdict effect, info only
            if floor is not None and floor <= eff_max:
                info.append(Reason("ctr_info", {"name": a.name}))
            continue
        if a.kind == AreaKind.D:  # danger areas do not restrict unmanned flight: info only
            if floor is None or floor <= eff_max:
                info.append(Reason("temp_d" if a.temporary else "d_area", {"name": a.name}))
            continue
        if ctx.terrain_m is None and "MSL" in (a.floor.ref, a.ceiling.ref):
            rows.append(("tarkista", Reason("terrain_missing", {"name": a.name})))
            if floor is None:
                continue
        if not _applies(a, floor, eff_max):
            continue
        if becoming:
            info.append(Reason("tsa_becoming", {"name": a.name}))
        k = a.kind
        if _raised_floor(a, floor):
            # Raised-floor restrictive/prohibiting zone (design §11): fly below it.
            zone_max = floor
            max_agl = min(max_agl, zone_max)
            info.append(Reason("uas_raised_floor", {"kind": str(a.kind), "name": a.name,
                                                   "floor_m": floor, "max_m": zone_max}))
            continue
        if k in _UAS_KINDS:
            # Zone's vertical band: its ceiling caps the height (above it the pilot
            # leaves the zone). Unknown (MSL ceiling, no
            # terrain) already produced a tarkista row above.
            ceiling = _agl(a.ceiling, ctx.terrain_m)
            if ceiling is not None:
                if ceiling <= 0:
                    continue  # zone entirely below ground level here
                max_agl = min(max_agl, ceiling)
        if k == AreaKind.P:
            rows.append(("ei", Reason("prohibited", {"name": a.name})))
        elif a.temporary and a.activation == "unknown":
            rows.append(("tarkista", Reason("temp_unknown", {"name": a.name})))
        elif a.temporary and k == AreaKind.R:
            rows.append(("ei", Reason("temp_r", {"name": a.name})))
        elif a.temporary and k == AreaKind.OTHER:
            rows.append(("tarkista", Reason("temp_other", {"name": a.name})))
        elif k == AreaKind.R:
            if a.activation == "unknown":
                rows.append(("tarkista", Reason("r_unknown", {"name": a.name})))
            else:
                rows.append(("ei", Reason("r_area", {"name": a.name})))
        elif k == AreaKind.TSA:
            tsa_max = max(0.0, floor)
            max_agl = min(max_agl, tsa_max)
            rows.append(("tarkista", Reason("tsa_floor", {"name": a.name, "floor_m": floor, "max_m": tsa_max})))
        elif k == AreaKind.RMZ:
            info.append(Reason("rmz", {"name": a.name}))
        elif k == AreaKind.UAS_RESTRICTIVE:
            if a.uas_max_agl_m is not None:
                max_agl = min(max_agl, a.uas_max_agl_m)
            # needs permission: a "no" by default (the reason says permission makes it possible)
            rows.append(("tarkista" if in_allowing else "ei", _uas_reason(a)))
        elif k == AreaKind.UAS_PROHIBITING:
            rows.append(("ei", _uas_reason(a)))
        elif k == AreaKind.UAS_ALLOWING:
            info.append(Reason("uas_allowing", {"name": a.name}))
        else:  # unknown kind: never green
            rows.append(("tarkista", Reason("unknown_area", {"kind": str(a.kind), "name": a.name})))

    if ctx.temporary_unreadable:
        info.append(Reason("temp_unreadable_list", {"names": list(ctx.temporary_unreadable)}))

    here = Point(lon, lat)
    for z in ctx.aerial:
        if z.geom.covers(here):
            info.append(Reason("aerial_photo", {"name": z.name}))
    near = sorted(((_dist_m(lat, lon, ap.lat, ap.lon), ap) for ap in ctx.aerodromes),
                  key=lambda t: t[0])
    for d, ap in near:
        if d > AERODROME_RANGE_M:
            break
        info.append(Reason("aerodrome_near", {"icao": ap.icao, "name": ap.name, "distance_m": d}))

    for src in sorted(ctx.stale):
        reason = Reason("stale_source", {"source": src})
        if src in REQUIRED_SOURCES:
            rows.append(("tarkista", reason))
        else:
            info.append(reason)

    if ctx.density is None:
        info.append(Reason("density_unknown"))
    else:
        info.append(Reason("dense" if dense else "sparse"))
    info.extend(limits.note_reasons)

    rows.sort(key=lambda r: -_RANK[r[0]])  # stable: insertion order within a rank
    verdict = rows[0][0] if rows else "voit"

    if not limits.allowed:
        result_max = None
    elif limits.max_agl_m is None and max_agl == eff_max:
        result_max = None  # control line: no height limit unless an area lowers it
    else:
        result_max = max_agl

    codes = [r for _, r in rows] + info
    result = CheckResult(
        verdict=verdict,
        reasons=[render(r, "fi") for r in codes],
        reason_codes=codes,
        max_agl_m=result_max,
        max_kg=limits.max_kg,
        observer_above_m=limits.observer_above_m,
        nearest_limit=_nearest_limit(lat, lon, ctx, eff_max),
        density=ctx.density,
        announcements_near=_announcements_near(lat, lon, ctx),
        traffic_near=_traffic_near(lat, lon, ctx.traffic),
        traffic_available=ctx.traffic is not None,
        zones=zones,
        stale=sorted(ctx.stale),
    )
    return result, rows


def _nearest_limit(lat: float, lon: float, ctx: Context, eff_max: float) -> NearestLimit | None:
    best: tuple[float, Area] | None = None
    for a in ctx.areas:
        if a.kind not in _LIMIT_KINDS:
            continue
        if _tsa_reservation(a, ctx)[0]:  # inactive TSA: no effect, no edge
            continue
        if not _relevant(a, _agl(a.floor, ctx.terrain_m), eff_max, ctx.now):
            continue
        d = distance_to_boundary_m(a, lat, lon)
        if d <= CONTAINS_TOLERANCE_M:
            continue
        if best is None or d < best[0]:
            best = (d, a)
    if best is None:
        return None
    d, a = best
    return NearestLimit(a.name, str(a.kind), d, nearest_point_bearing(a, lat, lon))


def _announcements_near(lat: float, lon: float, ctx: Context) -> list[Announcement]:
    horizon = ctx.now + ANNOUNCEMENT_HORIZON
    return [
        n for n in ctx.announcements
        if n.end >= ctx.now and n.start <= horizon
        and _dist_m(lat, lon, n.lat, n.lon) <= ANNOUNCEMENT_RANGE_M + n.radius_m
    ]


def _traffic_near(lat: float, lon: float, traffic: list[Aircraft] | None) -> list[Aircraft]:
    if traffic is None:
        return []
    return [
        t for t in traffic
        if (t.alt_ft is None or t.alt_ft <= TRAFFIC_MAX_FT)
        and _dist_m(lat, lon, t.lat, t.lon) <= TRAFFIC_RANGE_M
    ]


def _a3_boundary_edge(p, h) -> Edge | None:
    """Line to the A3 150 m boundary around the nearest area: outside it, how much room is left
    (towards the area); inside it (or inside the area), the shortest way out."""
    hx, hy = _T.transform(*h.point)
    dx, dy = hx - p.x, hy - p.y
    dist = math.hypot(dx, dy)
    if dist == 0:
        return None
    ux, uy = dx / dist, dy / dist  # unit vector point → nearest area edge
    gap = A3_LANDUSE_DISTANCE_M
    if h.inside:  # cross the area edge, then 150 m more
        d, tx, ty, inside = h.distance_m + gap, hx + ux * gap, hy + uy * gap, True
    elif h.distance_m > gap:
        d = h.distance_m - gap
        tx, ty, inside = p.x + ux * d, p.y + uy * d, False
    else:  # within 150 m: step away from the area
        d = gap - h.distance_m
        tx, ty, inside = p.x - ux * d, p.y - uy * d, True
    lon2, lat2 = _T.transform(tx, ty, direction="INVERSE")
    # name/land_kind are codes; the label ("Asuinalue Väinölä") comes from reasons.edge_label
    return Edge(h.name or "", "LANDUSE", round(d, 1), _bearing8_xy(p.x, p.y, tx, ty), inside,
                (round(float(lon2), 6), round(float(lat2), 6)), land_kind=h.kind)


def nearest_edges(lat: float, lon: float, ctx: Context, profile: Profile, n: int = 3) -> list[Edge]:
    """Up to n nearest limiting-zone edges relevant to the profile, nearest first.
    Inside a zone the distance is to the way out (boundary), not 0."""
    dense = ctx.density is None or ctx.density.residents >= DENSE_RESIDENTS
    eff_max = _eff_max(profile_limits(profile, dense))
    p = _pt(lat, lon)
    found: list[Edge] = []
    for a in ctx.areas:
        if a.kind not in _LIMIT_KINDS:
            continue
        if _tsa_reservation(a, ctx)[0]:  # inactive TSA: no effect, no edge
            continue
        if not _relevant(a, _agl(a.floor, ctx.terrain_m), eff_max, ctx.now):
            continue
        g = to_3067(a.geom)
        inside = g.geom_type in ("Polygon", "MultiPolygon") and bool(g.contains(p))  # point/line: no way out
        target = g.boundary if inside else g
        near = nearest_points(target, p)[0]
        d = float(near.distance(p))
        if d == 0:
            continue
        lon2, lat2 = _T.transform(near.x, near.y, direction="INVERSE")
        found.append(Edge(a.name, str(a.kind), d, _bearing8_xy(p.x, p.y, near.x, near.y),
                          inside, (float(lon2), float(lat2))))
    if profile.rule_set == "open" and profile.subcategory == "A3" and ctx.landuse:
        edge = _a3_boundary_edge(p, ctx.landuse[0])  # nearest area (inside first)
        if edge is not None:
            found.append(edge)
    found.sort(key=lambda e: e.distance_m)
    return found[:n]
