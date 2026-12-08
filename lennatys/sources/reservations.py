"""Flyk TSA/TRA reservations (activation state)."""

import json

import httpx

from lennatys.models import Reservation

USED_CLASSES = ("TSA", "TRA", "Local TRA")
MAX_SKIP_RATIO = 0.01  # >1 % unusable features → feed rejected
RESERVATIONS_URL = "https://flyk.com/api/reservations.geojson"


def fetch_reservations(client: httpx.Client) -> bytes:
    resp = client.get(RESERVATIONS_URL, timeout=15)
    resp.raise_for_status()
    return resp.content


def normalise_name(name: str) -> str:
    return name.upper().replace(" ", "")


def parse_reservations(data: bytes) -> dict[str, Reservation]:
    """name (normalised) -> Reservation. Raises ValueError if the body is not a usable feed."""
    try:
        features = json.loads(data).get("features")
    except (ValueError, AttributeError) as e:
        raise ValueError(f"reservations: not a GeoJSON feed: {e}") from None
    if not isinstance(features, list):
        raise ValueError("reservations: no features list")
    flags_by: dict[str, tuple[bool, bool, bool]] = {}  # OR over ALL entries of a name
    used: set[str] = set()  # names with at least one entry of a used class
    bad: set[str] = set()  # names with an entry of unusable flags: must stay unmatched
    considered = skipped = 0
    for f in features:
        try:
            p = f["properties"]
            name = p["name"]
            if not isinstance(name, str) or not name.strip():
                raise ValueError
        except (KeyError, TypeError, AttributeError, ValueError):
            considered += 1
            skipped += 1
            continue
        key = normalise_name(name)
        is_used = p.get("airspaceclass") in USED_CLASSES  # unknown/odd class: never counted
        if is_used:
            considered += 1
            used.add(key)
        flags = tuple(p.get(k) for k in ("active", "becomingActive", "alwaysActive"))
        if not all(isinstance(v, bool) for v in flags):
            bad.add(key)
            skipped += is_used
            continue
        prev = flags_by.get(key, (False, False, False))
        flags_by[key] = tuple(a or b for a, b in zip(prev, flags))
    out = {k: Reservation(*v) for k, v in flags_by.items() if k in used and k not in bad}
    if not out:
        raise ValueError("reservations: no parseable features")
    if skipped / considered > MAX_SKIP_RATIO:
        raise ValueError(f"reservations: {skipped}/{considered} features unusable (> {MAX_SKIP_RATIO:.0%})")
    return out
