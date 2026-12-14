"""Country-wide sets: fetch + parse with the live adapters, convert to GeoJSON features."""

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx
from shapely.geometry import Point, mapping

from lennatys.jsonable import to_jsonable
from lennatys.models import Aerodrome, AerialArea, Alt, Area, AreaKind, Obstacle
from lennatys.sources.aerial import PAGE_URL as AERIAL_URL, fetch_aerial, parse_aerial
from lennatys.sources.aerial_relay import fetch_relay, relay_fetched_at
from lennatys.sources.aerodromes import AERODROMES_URL, fetch_aerodromes, parse_aerodromes
from lennatys.sources.ed269 import ED269_URL, fetch_ed269, parse_ed269
from lennatys.sources.obstacles import PAGE_URL as OBSTACLES_URL, fetch_obstacles, parse_obstacles
from lennatys.sources.openaip import OPENAIP_URL, fetch_openaip, parse_openaip

MAX_SKIP_RATIO = 0.01  # same as Store: >1 % unparseable airspace/uas features
MAX_DROP_AREAS = 0.10
MAX_DROP_OTHER = 0.20


def _area_feature(a: Area) -> dict:
    props = to_jsonable({k: v for k, v in vars(a).items() if k != "geom"})
    return {"type": "Feature", "geometry": mapping(a.geom), "properties": props}


def _aerial_feature(a: AerialArea) -> dict:
    return {"type": "Feature", "geometry": mapping(a.geom), "properties": {"name": a.name}}


def _aerodrome_feature(a: Aerodrome) -> dict:
    return {"type": "Feature", "geometry": mapping(Point(a.lon, a.lat)),
            "properties": {"name": a.name, "icao": a.icao, "type": a.type}}


def _obstacle_feature(o: Obstacle) -> dict:
    props = to_jsonable(o)
    return {"type": "Feature", "geometry": mapping(Point(o.lon, o.lat)), "properties": props}


def area_from_feature(f: dict):
    """Inverse of _area_feature (used by tests and the Stage 3 loader)."""
    import math
    import shapely
    from shapely.geometry import shape
    p = dict(f["properties"])

    def alt(d):
        v = d["value_m"]
        return Alt(math.inf if v is None else v, d["ref"])

    for k in ("start", "end"):
        if p.get(k):
            p[k] = datetime.fromisoformat(p[k].replace("Z", "+00:00"))
    return Area(**{**p, "kind": AreaKind(p["kind"]), "floor": alt(p["floor"]),
                   "ceiling": alt(p["ceiling"]), "geom": shape(f["geometry"])})


@dataclass(frozen=True)
class CountrySpec:
    name: str
    licence: str
    source_url: str
    max_drop: float
    check_skips: bool
    # features, skip ratio[, as of: when the data was really fetched (a relay copy); None/absent = now]
    produce: Callable[[httpx.Client], tuple[list[dict], float] | tuple[list[dict], float, datetime | None]]


def _aerial(client: httpx.Client) -> tuple[list[dict], float, datetime | None]:
    """The source first; if it refuses (403 to GitHub's runners), the owner's relay copy, through the same parser."""
    try:
        data, as_of = fetch_aerial(client), None
    except Exception:
        data = fetch_relay(client)
        as_of = relay_fetched_at(data)
    return [_aerial_feature(a) for a in parse_aerial(data)], 0.0, as_of


def _areas(fetch, parse, client):
    res = parse(fetch(client))
    return [_area_feature(a) for a in res], res.skip_ratio


SPECS = {s.name: s for s in (
    CountrySpec("airspace", "CC BY-NC 4.0", OPENAIP_URL, MAX_DROP_AREAS, True,
                lambda c: _areas(fetch_openaip, parse_openaip, c)),
    CountrySpec("uas", "see source terms", ED269_URL, MAX_DROP_AREAS, True,
                lambda c: _areas(fetch_ed269, lambda b: parse_ed269(b, datetime.now(UTC)), c)),
    CountrySpec("aerial", "see source terms", AERIAL_URL, MAX_DROP_OTHER, False,
                _aerial),
    CountrySpec("aerodromes", "CC BY-NC 4.0", AERODROMES_URL, MAX_DROP_OTHER, False,
                lambda c: ([_aerodrome_feature(a) for a in parse_aerodromes(fetch_aerodromes(c))], 0.0)),
    CountrySpec("obstacles", "see source terms", OBSTACLES_URL, MAX_DROP_OTHER, False,
                lambda c: ([_obstacle_feature(o) for o in parse_obstacles(
                    fetch_obstacles(c, datetime.now(UTC).date()))], 0.0)),
)}


def feature_collection_bytes(features: list[dict]) -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": features},
                      ensure_ascii=False, separators=(",", ":")).encode("utf-8")
