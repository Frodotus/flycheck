"""Shared JSON conversion for API responses and the static data build."""

import dataclasses
import math
from datetime import UTC, datetime
from enum import Enum


def to_jsonable(o):
    if dataclasses.is_dataclass(o) and not isinstance(o, type):
        return {f.name: to_jsonable(getattr(o, f.name)) for f in dataclasses.fields(o)}
    if isinstance(o, Enum):
        return o.value
    if isinstance(o, datetime):
        d = o.replace(tzinfo=UTC) if o.tzinfo is None else o.astimezone(UTC)
        return d.isoformat().replace("+00:00", "Z")
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {str(k): to_jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [to_jsonable(v) for v in o]
    return o
