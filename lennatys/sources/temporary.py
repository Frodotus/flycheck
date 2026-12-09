"""Temporary R/D areas (AIP SUP + NOTAM-established) from Flyk's supplements feed (unofficial).

Only the fields we use are kept: notams[], activity text and urls are dropped at parse time."""

import json
import logging
import math
import re
from datetime import UTC, datetime

import httpx
import shapely
from shapely.geometry import shape

from lennatys.models import Alt, Area, AreaKind, ParseResult

log = logging.getLogger(__name__)

TEMPORARY_URL = "https://flyk.com/api/supplements.geojson"
USER_AGENT = "lennatys/0.1"
SOURCE = "temporary"
LAT_RANGE = (58.5, 70.5)  # sanity box for Finland; Flyk has shipped a vertex in Africa
LON_RANGE = (18.5, 32.5)
FT = 0.3048
_KIND = {"TEMPO R": AreaKind.R, "TEMPO D": AreaKind.D, "Other": AreaKind.OTHER}
_ALT = re.compile(r"^(\d+(?:\.\d+)?)\s*(FT|M)\s*(AGL|AMSL|MSL)$")


def fetch_temporary(client: httpx.Client) -> bytes:
    resp = client.get(TEMPORARY_URL, timeout=15, headers={"User-Agent": USER_AGENT})
    resp.raise_for_status()
    return resp.content


def parse_alt(text) -> Alt | None:
    """'GND'/'SFC', '700 FT MSL', '1300FT AMSL', '120M AGL' → Alt; None if unparseable
    (e.g. '000'/'999' flight-level style on NOTAM-only items)."""
    if not isinstance(text, str):
        return None
    t = text.strip().upper()
    if t in ("GND", "SFC"):
        return Alt(0.0, "SFC")
    if t == "UNL":
        return Alt(float("inf"), "UNL")
    m = _ALT.match(t)
    if not m:
        return None
    v = float(m.group(1)) * (FT if m.group(2) == "FT" else 1.0)
    return Alt(v, "AGL" if m.group(3) == "AGL" else "MSL")


def _time(v) -> datetime | None:
    if not isinstance(v, str):
        return None
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _in_finland(geom: shapely.Geometry) -> bool:
    min_lon, min_lat, max_lon, max_lat = geom.bounds
    return (LAT_RANGE[0] <= min_lat and max_lat <= LAT_RANGE[1]
            and LON_RANGE[0] <= min_lon and max_lon <= LON_RANGE[1])


_PUNTAL_LINEAL = ("Point", "MultiPoint", "LineString", "MultiLineString")


def _areal(geom: shapely.Geometry) -> shapely.Geometry | None:
    """Polygon/MultiPolygon as is; a GeometryCollection's polygons flattened to one MultiPolygon.
    Point/LineString (and Multi variants, or a GeometryCollection of only those) cannot bound an
    area but are kept as is: the 10 m `contains` tolerance applies (caller also flags them
    unreadable). Anything else -> None (unreadable)."""
    if geom.geom_type in ("Polygon", "MultiPolygon") or geom.geom_type in _PUNTAL_LINEAL:
        return geom
    if geom.geom_type == "GeometryCollection":
        polys = []
        for g in geom.geoms:
            if g.geom_type == "Polygon":
                polys.append(g)
            elif g.geom_type == "MultiPolygon":
                polys.extend(g.geoms)
        if polys:
            return shapely.MultiPolygon(polys)
        return geom if all(g.geom_type in _PUNTAL_LINEAL for g in geom.geoms) else None
    return None


def _vertices(coords, out: list, depth: int = 0) -> None:
    """Finite (lon, lat) pairs found anywhere in a (possibly malformed) coordinates tree."""
    if depth > 6 or not isinstance(coords, (list, tuple)):
        return
    if (len(coords) >= 2 and all(isinstance(v, (int, float)) and not isinstance(v, bool)
                                 for v in coords[:2])):
        if all(math.isfinite(v) for v in coords[:2]):
            out.append((float(coords[0]), float(coords[1])))
        return
    for c in coords:
        _vertices(c, out, depth + 1)


def _hull(geometry) -> shapely.Geometry | None:
    """Convex hull of the vertices inside the sanity box; None if fewer than 3 or degenerate."""
    pts: list = []
    try:
        _vertices(geometry.get("coordinates"), pts)
    except AttributeError:
        return None
    pts = list({p for p in pts if LON_RANGE[0] <= p[0] <= LON_RANGE[1]
                and LAT_RANGE[0] <= p[1] <= LAT_RANGE[1]})
    if len(pts) < 3:
        return None
    hull = shapely.MultiPoint(pts).convex_hull
    return hull if hull.geom_type == "Polygon" and not hull.is_empty else None


def temporary_ident(a: Area) -> str:
    """Feed identity of a parsed area (its code, or #n for a feature without one)."""
    return a.code or a.id.removeprefix("temp-unreadable-").removeprefix("temp-")


def temporary_activity(a: Area, now: datetime) -> str:
    """One activity rule for verdict and map: "active" | "becoming" | "unknown" | "inactive" |
    "unreadable" | "expired".

    - an area (active or becoming) whose end is in the past is "expired" (ignored everywhere);
    - becomingActive with start <= now is "active" (the feed lags the schedule);
    - a missing/odd active flag stays "unknown" even after its end (conservative: tarkista)."""
    if a.activation in ("unknown", "unreadable"):
        return a.activation
    if a.end is not None and a.end <= now:
        return "expired"
    if a.activation == "active":
        return "active"
    if a.becoming_active:
        return "active" if a.start is not None and a.start <= now else "becoming"
    return "inactive"


def _relevant_unreadable(p: dict) -> bool:
    """Dropped feature that could have been an active/possibly active R/D/Other area."""
    if p.get("airspaceclass") not in _KIND:
        return False
    return p.get("active") is not False or p.get("becomingActive") is True


def _notam_polygon(p: dict):
    """Flyk sometimes garbles a feature's shape while the NOTAM it came from carries the right
    polygon (seen: "AREA LATERAL LIMITS" read as an area named LATERAL with text coordinates).
    (polygon, NOTAM id or None) of the first usable ring in Finland, else None."""
    notams = p.get("notams")
    if not isinstance(notams, list):
        return None
    for n in notams:
        if not isinstance(n, dict) or not isinstance(n.get("coordinates"), list):
            continue
        try:
            g = _areal(shape({"type": "Polygon", "coordinates": [n["coordinates"]]}))
        except Exception:  # malformed: try the next NOTAM
            continue
        if g is not None and not g.is_empty and _in_finland(g):
            nid = n.get("id")
            return g, nid if isinstance(nid, str) and nid.strip() else None
    return None


def parse_temporary(data: bytes) -> ParseResult:
    """Areas from the feed. Raises ValueError if the body is not a GeoJSON FeatureCollection.
    A feature with a vertex outside Finland (or otherwise unusable) is dropped and its code
    logged; the others are kept."""
    try:
        doc = json.loads(data)
        features = doc.get("features") if doc.get("type") == "FeatureCollection" else None
    except (ValueError, AttributeError):
        features = None
    if not isinstance(features, list):
        raise ValueError("temporary: not a GeoJSON FeatureCollection")
    out: list[Area] = []
    skipped: list[tuple[str, str]] = []
    unreadable: list[str] = []
    idents: list[str] = []
    for n, f in enumerate(features):
        p = (f.get("properties") if isinstance(f, dict) else None) or {}
        code = p.get("code") if isinstance(p.get("code"), str) else None
        ident = code or f"#{n}"
        idents.append(ident)
        try:
            geom = _areal(shape(f["geometry"]))
            if geom is None or geom.is_empty or not _in_finland(geom):
                log.warning("temporary: dropped %s (outside Finland sanity box or empty)", ident)
                geom = None
        except Exception as e:  # malformed feature: drop it, keep the rest
            log.warning("temporary: dropped %s (%s)", ident, type(e).__name__)
            geom = None
        notam_name = None
        if geom is None:
            found = _notam_polygon(p)
            if found is not None:
                geom, notam_name = found
        if geom is None:
            skipped.append((ident, "unreadable"))
            if _relevant_unreadable(p):
                unreadable.append(ident)
                hull = _hull(f.get("geometry")) if isinstance(f, dict) else None
                if hull is not None:
                    name = p.get("name") if isinstance(p.get("name"), str) and p["name"].strip() else ident
                    out.append(Area(
                        id=f"temp-unreadable-{ident}", name=name, kind=AreaKind.OTHER, geom=hull,
                        floor=Alt(0.0, "SFC"), ceiling=Alt(float("inf"), "UNL"), source=SOURCE,
                        activation="unreadable", temporary=True, code=code))
            continue
        if geom.geom_type not in ("Polygon", "MultiPolygon") and _relevant_unreadable(p):
            unreadable.append(ident)  # point/line: kept as an area, but every answer must warn
        cls = p.get("airspaceclass")
        kind = _KIND.get(cls, AreaKind.NOTAM)
        name = notam_name or (p.get("name") if isinstance(p.get("name"), str) and p["name"].strip() else ident)
        flag = p.get("active")
        out.append(Area(
            id=f"temp-{ident}", name=name, kind=kind, geom=geom,
            floor=parse_alt(p.get("lower")) or Alt(0.0, "SFC"),
            ceiling=parse_alt(p.get("upper")) or Alt(float("inf"), "UNL"),
            source=SOURCE,
            activation="unknown" if not isinstance(flag, bool) else "active" if flag else "inactive",
            temporary=True, code=code, becoming_active=p.get("becomingActive") is True,
            start=_time(p.get("start")), end=_time(p.get("end")),
        ))
    res = ParseResult(out, skipped, considered=len(features))
    res.unreadable = unreadable
    res.idents = idents
    return res
