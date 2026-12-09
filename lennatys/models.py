from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Literal

import shapely


class AreaKind(StrEnum):
    P = "P"
    R = "R"
    D = "D"
    TSA = "TSA"
    CTR = "CTR"
    RMZ = "RMZ"
    UAS_RESTRICTIVE = "UAS_RESTRICTIVE"
    UAS_PROHIBITING = "UAS_PROHIBITING"
    UAS_ALLOWING = "UAS_ALLOWING"
    OTHER = "OTHER"  # temporary area of class "Other" (unknown NOTAM area)
    NOTAM = "NOTAM"  # unclassified temporary item (e.g. obstacle NOTAM): map only


@dataclass(frozen=True)
class Alt:
    value_m: float
    ref: Literal["AGL", "MSL", "SFC", "UNL"]


@dataclass(frozen=True)
class Area:
    id: str
    name: str
    kind: AreaKind
    geom: shapely.Geometry  # EPSG:4326
    floor: Alt
    ceiling: Alt
    source: str
    activation: Literal["permanent", "unknown", "active", "inactive", "unreadable"]
    conditions: str | None = None
    uas_max_agl_m: float | None = None
    # Temporary areas (Flyk supplements): `activation` is "active"/"inactive"; becoming_active
    # marks an inactive area that is about to activate (info only).
    temporary: bool = False
    code: str | None = None
    becoming_active: bool = False
    start: datetime | None = None
    end: datetime | None = None


@dataclass(frozen=True)
class DensityCell:
    grid_id: str
    residents: int  # dense = residents >= 800


@dataclass(frozen=True)
class AerialArea:
    name: str
    geom: shapely.Geometry


@dataclass(frozen=True)
class Aerodrome:
    name: str
    icao: str | None
    type: int | None
    lat: float
    lon: float


class ParseResult(list):
    """Parsed areas (a plain list) plus the features that could not be parsed.

    `skipped` holds (feature id, reason) per dropped feature; `considered` counts
    features that were meant to be parsed (parsed + skipped, excluding features
    deliberately filtered out, e.g. unmapped OpenAIP types)."""

    def __init__(self, areas=(), skipped=(), considered: int = 0):
        super().__init__(areas)
        self.skipped: list[tuple[str, str]] = list(skipped)
        self.unreadable: list[str] = []
        self.idents: list[str] = []  # temporary feed: code (or #n) of every feature
        self.considered = considered

    @property
    def skip_ratio(self) -> float:
        return len(self.skipped) / self.considered if self.considered else 0.0


@dataclass(frozen=True)
class Obstacle:
    id: str
    type: str
    lat: float
    lon: float
    height_agl_m: int
    elev_msl_m: int
    lit: bool


