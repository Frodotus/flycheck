"""The one place that assembles the rule input (`Context`) from a data source.

Used by the API with the live Store and by the StaticStore (static build + phone-side live
data), so both paths always build the same Context from the same kind of answers.
"""

from datetime import datetime
from typing import Protocol

from .models import (Aerodrome, AerialArea, Aircraft, Announcement, Area, Context, DensityCell,
                     LanduseHit, Reservation)


class ContextSource(Protocol):
    def stale(self, now: datetime) -> set[str]: ...
    def areas(self) -> list[Area]: ...
    def density(self, lat: float, lon: float) -> DensityCell | None: ...
    def terrain(self, lat: float, lon: float) -> float | None: ...
    def announcements(self) -> list[Announcement]: ...
    def traffic(self, lat: float, lon: float) -> list[Aircraft] | None: ...
    def reservations(self, now: datetime) -> dict[str, Reservation] | None: ...
    def temporary_unreadable(self) -> tuple[str, ...]: ...
    def aerial(self) -> tuple[AerialArea, ...]: ...
    def aerodromes(self) -> tuple[Aerodrome, ...]: ...
    def landuse_near(self, lat: float, lon: float) -> tuple[LanduseHit, ...] | None: ...


def build_context(src: ContextSource, lat: float, lon: float, now: datetime) -> Context:
    """A failed population lookup (density None) is reported as stale "population"."""
    stale = set(src.stale(now))
    density = src.density(lat, lon)
    if density is None:
        stale.add("population")
    landuse_near = getattr(src, "landuse_near", None)  # test doubles may not have land use
    return Context(
        areas=src.areas(),
        density=density,
        terrain_m=src.terrain(lat, lon),
        announcements=src.announcements(),
        traffic=src.traffic(lat, lon),
        stale=stale,
        now=now,
        reservations=src.reservations(now),
        temporary_unreadable=src.temporary_unreadable(),
        aerial=src.aerial(),
        aerodromes=src.aerodromes(),
        landuse=landuse_near(lat, lon) if landuse_near is not None else None,
    )
