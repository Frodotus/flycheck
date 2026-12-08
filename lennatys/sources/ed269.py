"""Traficom UAS zone (ED-269) adapter."""

import json
import logging
import math
from datetime import UTC, datetime

import httpx
from shapely.geometry import shape

from lennatys.geo import repair_polygonal
from lennatys.models import Alt, Area, AreaKind, ParseResult

log = logging.getLogger(__name__)

ED269_URL = "https://eservices.traficom.fi/Ilmatilasovellus/api/uas-reservations/json?lang=fi"

_KIND = {
    "PROHIBITED": AreaKind.UAS_PROHIBITING,
    "REQ_AUTHORISATION": AreaKind.UAS_RESTRICTIVE,
    "NO_RESTRICTION": AreaKind.UAS_ALLOWING,
}
# Vertical references: AGL as is; AMSL and WGS84 (ellipsoid, ~geoid within tens of
# metres in Finland) treated as MSL. Anything else (incl. missing) is rejected.
_VREF = {"AGL": "AGL", "AMSL": "MSL", "WGS84": "MSL"}
_FT = 0.3048
_ALL_DAYS = {"MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"}


def fetch_ed269(client: httpx.Client) -> bytes:
    resp = client.get(ED269_URL)
    resp.raise_for_status()
    return resp.content


def _metres(value: float, uom: str) -> float:
    return float(value) * (_FT if uom == "FT" else 1.0)


def _kind(restriction) -> AreaKind:
    """Unknown restriction types are treated as restrictive (never dropped)."""
    k = _KIND.get(restriction)
    if k is None:
        log.warning("ED-269: unknown restriction %r → treated as restrictive", restriction)
        return AreaKind.UAS_RESTRICTIVE
    return k


def _dt(s) -> datetime | None:
    if s is None:
        return None
    d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _all_day(entry: dict) -> bool:
    """Schedule covers every day, all day (or is absent on a permanent entry)."""
    sched = entry.get("schedule")
    if not sched:
        return str(entry.get("permanent", "")).upper() == "YES"
    for s in sched:
        days = {str(d).upper() for d in s.get("day") or []}
        if not ("ANY" in days or _ALL_DAYS <= days):
            continue
        start, end = str(s.get("startTime", "")), str(s.get("endTime", ""))
        if start.startswith("00:00") and (end.startswith("23:59") or end.startswith("24:00")):
            return True
    return False


def _allowing_activation(app: list, now: datetime) -> str:
    """Allowing zones (designated flying sites) are only trusted while valid:
    outside [start, end] → inactive; within dates but limited schedule → unknown."""
    states = set()
    for entry in app:
        try:
            start, end = _dt(entry.get("startDateTime")), _dt(entry.get("endDateTime"))
        except (TypeError, ValueError):
            states.add("unknown")
            continue
        if (start is not None and now < start) or (end is not None and now > end):
            states.add("inactive")
        elif _all_day(entry):
            states.add("permanent")
        else:
            states.add("unknown")
    for s in ("permanent", "unknown"):
        if s in states:
            return s
    return "inactive"


def _activation(feature: dict, kind: AreaKind, now: datetime) -> str:
    app = feature.get("applicability") or []
    if not app:
        return "permanent"
    if kind == AreaKind.UAS_ALLOWING:
        return _allowing_activation(app, now)
    # restrictive / prohibiting: conservative, the dates never switch them off
    if any(str(a.get("permanent", "")).upper() == "YES" for a in app):
        return "permanent"
    return "unknown"


def _conditions(feature: dict) -> str | None:
    ext = feature.get("extendedProperties") or {}
    permit = ext.get("exceptionPermit")
    if permit:
        return str(permit)
    reasons = feature.get("reason") or []
    if reasons:
        return ", ".join(str(r) for r in reasons)
    return None


def _vref(g: dict, key: str) -> str:
    ref = g.get(key)
    if ref not in _VREF:
        raise ValueError(f"unknown vertical reference {key}={ref!r}")
    return _VREF[ref]


def _volume(g: dict) -> tuple[Alt, Alt, float | None, object]:
    uom = g.get("uomDimensions", "M")
    if uom not in ("M", "FT"):
        raise ValueError(f"unknown uomDimensions {uom!r}")
    if g.get("lowerLimit") is None:
        floor = Alt(0.0, "SFC")
    else:
        floor = Alt(_metres(g["lowerLimit"], uom), _vref(g, "lowerVerticalReference"))
        if floor.ref == "AGL" and floor.value_m == 0:
            floor = Alt(0.0, "SFC")
    uas_max = None
    if g.get("upperLimit") is None:
        ceiling = Alt(math.inf, "UNL")
    else:
        ceiling = Alt(_metres(g["upperLimit"], uom), _vref(g, "upperVerticalReference"))
        if ceiling.ref == "AGL":
            uas_max = ceiling.value_m
    geom = repair_polygonal(shape(g["horizontalProjection"]))
    if geom.is_empty:
        raise ValueError("empty geometry after repair")
    return floor, ceiling, uas_max, geom


def _parse_feature(f: dict, now: datetime) -> list[Area]:
    """One Area per geometry volume: id `{identifier}`, then `{identifier}#{i}`."""
    ident = str(f["identifier"])
    vols = f["geometry"]
    if not isinstance(vols, list) or not vols:
        raise ValueError("no geometry volumes")
    kind = _kind(f.get("restriction"))
    activation = _activation(f, kind, now)
    name = str(f.get("name") or ident)
    conditions = _conditions(f)
    out = []
    for i, g in enumerate(vols):
        floor, ceiling, uas_max, geom = _volume(g)
        out.append(Area(
            id=ident if i == 0 else f"{ident}#{i}",
            name=name,
            kind=kind,
            geom=geom,
            floor=floor,
            ceiling=ceiling,
            source="traficom",
            activation=activation,
            conditions=conditions,
            uas_max_agl_m=uas_max,
        ))
    return out


def parse_ed269(data: bytes, now: datetime | None = None) -> ParseResult:
    """Parse the ED-269 feed. `now` (default: current UTC) decides the activation
    of allowing zones. Malformed features are skipped, logged and listed in
    `result.skipped`; the caller decides whether too many were skipped."""
    now = now or datetime.now(UTC)
    try:
        doc = json.loads(data)
        features = doc["features"]
        if not isinstance(features, list):
            raise TypeError
    except (ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"unparseable ED-269 data: {exc}") from exc
    areas, skipped = [], []
    for n, f in enumerate(features):
        try:
            areas.extend(_parse_feature(f, now))
        except Exception as exc:  # malformed feature: skip, but report it
            fid = str(f.get("identifier", f"#{n}")) if isinstance(f, dict) else f"#{n}"
            reason = f"{type(exc).__name__}: {exc}"
            log.warning("ED-269: skipped feature %s: %s", fid, reason)
            skipped.append((fid, reason))
    return ParseResult(areas, skipped, considered=len(features))
