from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Literal

import shapely

from .reasons import Reason, render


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
class Profile:
    rule_set: Literal["sil16", "open"]
    aircraft: str
    subcategory: Literal["A1", "A2", "A3"] | None = None
    uas_class: str | None = None
    vlos_exception: bool = False  # SIL16 FPV flown without an observer: max 50 m
    mass_kg: float | None = None  # SIL16: aircraft take-off mass, checked against the limit


@dataclass(frozen=True)
class DensityCell:
    grid_id: str
    residents: int  # dense = residents >= 800


@dataclass(frozen=True)
class Announcement:
    id: str
    start: datetime
    end: datetime
    lat: float
    lon: float
    max_alt_m: float
    radius_m: float
    type: str
    description: str


@dataclass(frozen=True)
class Aircraft:
    hex: str
    callsign: str
    lat: float
    lon: float
    alt_ft: int | None
    gs_kt: float | None
    track: float | None
    seen_s: float


@dataclass(frozen=True)
class Reservation:
    """Flyk reservation state of a TSA/TRA (keyed by normalised name)."""
    active: bool
    becoming_active: bool
    always_active: bool


@dataclass(frozen=True)
class Limits:
    allowed: bool
    max_agl_m: float | None
    max_kg: float | None
    observer_above_m: float | None = None
    line_m: float | None = None
    note_reasons: tuple[Reason, ...] = ()
    not_allowed_reason: Reason | None = None  # specific "ei" reason when allowed is False

    @property
    def notes(self) -> tuple[str, ...]:
        """Finnish rendering of note_reasons."""
        return tuple(render(r, "fi") for r in self.note_reasons)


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


@dataclass
class Context:
    areas: list[Area]
    density: DensityCell | None
    terrain_m: float | None
    announcements: list[Announcement]
    traffic: list[Aircraft] | None
    stale: set[str]
    now: datetime
    reservations: "dict[str, Reservation] | None" = None  # None = missing or stale
    temporary_unreadable: tuple[str, ...] = ()  # codes of active temporary areas we could not read
    aerial: "tuple[AerialArea, ...]" = ()  # aerial-photo restriction areas (info only)
    aerodromes: "tuple[Aerodrome, ...]" = ()  # aerodromes / heliports (info only)
    landuse: "tuple[LanduseHit, ...] | None" = None  # nearest first; None = data not available


@dataclass(frozen=True)
class LanduseHit:
    """A residential/commercial/industrial/recreational area near a point (OSM)."""
    kind: str  # residential | commercial | industrial | recreational
    name: str | None
    distance_m: float  # outside: to the area; inside: to its edge (the way out)
    inside: bool
    point: tuple[float, float]  # nearest edge point, lon/lat


@dataclass(frozen=True)
class NearestLimit:
    name: str
    kind: str
    distance_m: float
    bearing: str


@dataclass(frozen=True)
class ZoneBand:
    """A zone's vertical extent above the checked point, metres AGL (ceiling None = no top)."""
    name: str
    kind: str
    floor_m: float
    ceiling_m: float | None


@dataclass(frozen=True)
class CheckResult:
    verdict: Literal["voit", "tarkista", "ei"]
    reasons: list[str]
    max_agl_m: float | None
    max_kg: float | None
    observer_above_m: float | None
    nearest_limit: NearestLimit | None
    density: DensityCell | None
    announcements_near: list[Announcement]
    traffic_near: list[Aircraft]
    traffic_available: bool
    stale: list[str]
    zones: list[ZoneBand] = field(default_factory=list)
    reason_codes: list[Reason] = field(default_factory=list)  # parallel to reasons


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


@dataclass(frozen=True)
class Edge:
    name: str
    kind: str
    distance_m: float
    bearing: str
    inside: bool
    point: tuple[float, float]  # lon, lat
    land_kind: str | None = None  # LANDUSE edges: residential | commercial | industrial | recreational
