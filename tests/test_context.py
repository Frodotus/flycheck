"""One production context builder, shared by the API (live Store) and StaticStore."""

from datetime import UTC, datetime

from lennatys.context import build_context
from lennatys.models import DensityCell


class Src:
    def __init__(self, density=DensityCell("g", 5)):
        self._density = density

    def stale(self, now): return {"aerial"}
    def density(self, lat, lon): return self._density
    def terrain(self, lat, lon): return 42.0
    def areas(self): return []
    def announcements(self): return []
    def traffic(self, lat, lon): return None
    def reservations(self, now): return None
    def temporary_unreadable(self): return ("X",)
    def aerial(self): return ()
    def aerodromes(self): return ()
    def landuse_near(self, lat, lon): return ()


NOW = datetime(2026, 12, 8, tzinfo=UTC)


def test_build_context_fields():
    c = build_context(Src(), 60.0, 25.0, NOW)
    assert c.stale == {"aerial"} and c.terrain_m == 42.0 and c.now == NOW
    assert c.temporary_unreadable == ("X",) and c.landuse == () and c.density == DensityCell("g", 5)


def test_build_context_population_failure_is_stale():
    c = build_context(Src(density=None), 60.0, 25.0, NOW)
    assert c.stale == {"aerial", "population"} and c.density is None

