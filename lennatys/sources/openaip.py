"""OpenAIP airspace adapter (keyless nightly GeoJSON export)."""

import json
import logging

import httpx
from shapely.geometry import shape

from lennatys.geo import repair_polygonal
from lennatys.models import Alt, Area, AreaKind, ParseResult

log = logging.getLogger(__name__)

OPENAIP_URL = "https://s3.openaip.net/openaip-system-exports/fi_asp.geojson"

_TYPE = {
    1: AreaKind.R,
    2: AreaKind.D,
    3: AreaKind.P,
    4: AreaKind.CTR,
    6: AreaKind.RMZ,
    7: AreaKind.CTR,
    26: AreaKind.CTR,
    8: AreaKind.TSA,
    9: AreaKind.TSA,
}
_PERMANENT = {AreaKind.P, AreaKind.CTR, AreaKind.RMZ}
_FT = 0.3048
_UNIT_FT, _UNIT_M, _UNIT_FL = 1, 0, 6


def fetch_openaip(client: httpx.Client) -> bytes:
    resp = client.get(OPENAIP_URL)
    resp.raise_for_status()
    return resp.content


def _alt(limit: dict, is_upper: bool) -> Alt:
    value = float(limit["value"])
    unit = limit["unit"]
    datum = limit["referenceDatum"]
    if unit == _UNIT_FL:
        metres = value * 100 * _FT
    elif unit == _UNIT_FT:
        metres = value * _FT
    elif unit == _UNIT_M:
        metres = value
    else:
        raise ValueError(f"unknown unit {unit}")
    if datum == 2 or unit == _UNIT_FL:
        return Alt(metres, "MSL")
    if datum == 1:
        return Alt(metres, "MSL")
    if datum == 0:
        if metres == 0:
            return Alt(0.0, "SFC")
        return Alt(metres, "AGL")
    raise ValueError(f"unknown reference datum {datum}")


def _parse_feature(f: dict) -> Area | None:
    p = f["properties"]
    kind = _TYPE.get(p.get("type"))
    if kind is None:
        return None
    geom = repair_polygonal(shape(f["geometry"]))
    if geom.is_empty:
        raise ValueError("empty geometry after repair")
    floor = _alt(p["lowerLimit"], False)
    ceiling = _alt(p["upperLimit"], True)
    if ceiling.value_m == 0 and ceiling.ref == "SFC":
        ceiling = Alt(0.0, "SFC")
    return Area(
        id=str(p["_id"]),
        name=str(p.get("name") or p["_id"]),
        kind=kind,
        geom=geom,
        floor=floor,
        ceiling=ceiling,
        source="openaip",
        activation="permanent" if kind in _PERMANENT else "unknown",
    )


def parse_openaip(data: bytes) -> ParseResult:
    """Parse the export. Unmapped airspace types are filtered out silently (by
    design); malformed features of mapped types are skipped, logged and listed
    in `result.skipped`."""
    try:
        doc = json.loads(data)
        features = doc["features"]
        if not isinstance(features, list):
            raise TypeError
    except (ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"unparseable OpenAIP data: {exc}") from exc
    areas, skipped, considered = [], [], 0
    for n, f in enumerate(features):
        try:
            a = _parse_feature(f)
        except Exception as exc:  # malformed feature: skip, but report it
            considered += 1
            props = f.get("properties") if isinstance(f, dict) else None
            fid = str(props.get("_id", f"#{n}")) if isinstance(props, dict) else f"#{n}"
            reason = f"{type(exc).__name__}: {exc}"
            log.warning("OpenAIP: skipped feature %s: %s", fid, reason)
            skipped.append((fid, reason))
            continue
        if a is not None:
            considered += 1
            areas.append(a)
    return ParseResult(areas, skipped, considered=considered)
