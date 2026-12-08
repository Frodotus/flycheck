"""StaticStore: the rule inputs (`Context`) from a static data build instead of live sources.

Reads the schema-2 layout when `<dir>/current.json` says so (lennatys.build.layout: per-set indexes,
blobs by sha256), else the schema-1 version named by `<dir>/current.json`, else `<dir>/current` (the
symlink), else a version dir with manifest.json (lennatys.build.resolve). Every file of every set is
checked against its sha256 when loading; a set with a missing or mismatching file (or index) is not
served and is reported stale; an unreadable schema-2 pointer serves nothing. Sets older than their max age are still served (like the live Store keeps
its last good data) but reported stale; population is the exception: stale population is treated
like a failed live lookup (density None, "population" stale -> dense assumed).

Temporary areas, reservations, announcements, terrain and traffic are not in the build: they come
from the optional `LiveData` (last-good values plus which feeds are fresh, as the live Store keeps
them); absent -> "temporary"/"flyk" stale, terrain/traffic unknown. The Context itself is assembled
by lennatys.context.build_context, the same function the API uses with the live Store.
"""

import json
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import shapely
import shapely.ops
from shapely.geometry import shape

from lennatys.context import build_context
from lennatys.geo import to_3067, to_lonlat, to_xy
from lennatys.models import (Aerodrome, AerialArea, Aircraft, Announcement, Area, Context, DensityCell,
                             LanduseHit, Reservation)
from lennatys.sources.population import cell_id
from lennatys.store import LANDUSE_RADIUS_M

from . import layout, resolve
from .country import area_from_feature
from .grid import CELL_LAT, CELL_LON, cell_of
from .manifest import load_manifest, sha256_file

log = logging.getLogger(__name__)

H, D = 3600, 86_400
MAX_AGE_S = {"airspace": 3 * D, "uas": 3 * H, "aerial": 21 * D, "aerodromes": 3 * D, "obstacles": 3 * D,
             "landuse": 90 * D, "powerlines": 90 * D, "population": 400 * D}
GRID = ("landuse", "powerlines", "population")
# Not reported in Context.stale, as in the live Store (not used by the rules / optional there):
# land use without data falls back to population density like the live Store without its cache.
NOT_REPORTED = {"obstacles", "powerlines", "landuse"}
POPULATION_SEARCH_M = 1000  # 1 km cells


@dataclass
class LiveData:
    """Inputs that are never built (live on the phone): the last-good values, like the live Store
    keeps them, plus `fresh` = the feeds among LIVE_FEEDS that are currently fresh. A feed not in
    `fresh` is reported stale ("temporary", "flyk"; reservations then count as missing), but its
    last-good data is still used as the live Store does (stale temporary areas still apply; only
    the OpenAIP-copy replacement needs a fresh feed)."""
    temporary: list[Area] = field(default_factory=list)
    temporary_unreadable: tuple[str, ...] = ()
    announcements: list[Announcement] = field(default_factory=list)
    reservations: dict[str, Reservation] | None = None
    terrain_m: float | None = None
    traffic: list[Aircraft] | None = None
    fresh: frozenset[str] = frozenset()


LIVE_FEEDS = ("temporary", "flyk", "reservations")
REPORTED_LIVE = ("temporary", "flyk")  # reservations are optional in the live Store too


class _StaticSource:
    """StaticStore + LiveData as a lennatys.context.ContextSource."""

    def __init__(self, store: "StaticStore", live: LiveData, now: datetime):
        self._s, self._live, self._now = store, live, now  # density staleness at the check time

    def stale(self, now: datetime) -> set[str]:
        # population is reported by build_context when density is None
        out = self._s.stale(now) - NOT_REPORTED - {"population"}
        return out | {f for f in REPORTED_LIVE if f not in self._live.fresh}

    def areas(self) -> list[Area]:
        return self._s.areas(temporary=self._live.temporary,
                             temporary_fresh="temporary" in self._live.fresh)

    def density(self, lat, lon):
        return self._s.density(lat, lon, self._now)

    def terrain(self, lat, lon):
        return self._live.terrain_m

    def announcements(self):
        return list(self._live.announcements)

    def traffic(self, lat, lon):
        return self._live.traffic

    def reservations(self, now):
        return self._live.reservations if "reservations" in self._live.fresh else None

    def temporary_unreadable(self):
        return tuple(self._live.temporary_unreadable)

    def aerial(self):
        return self._s.aerial()

    def aerodromes(self):
        return self._s.aerodromes()

    def landuse_near(self, lat, lon):
        return self._s.landuse_near(lat, lon)


def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


class StaticStore:
    def __init__(self, data_dir: Path, clock):
        self._schema2 = layout.is_schema2(Path(data_dir))
        self._dir = Path(data_dir) if self._schema2 else resolve(Path(data_dir))
        self._clock = clock
        self._generated: dict[str, datetime] = {}
        self._ok: set[str] = set()  # sets whose files all match the manifest
        self._sets = self._load_sets()
        for name, info in self._sets.items():
            try:
                self._generated[name] = _ts(info.generated_at)
                if self._verify(info):
                    self._ok.add(name)
                else:
                    log.warning("static build: %s does not match the manifest; not served", name)
            except (OSError, ValueError, TypeError) as exc:
                log.warning("static build: %s unreadable (%s)", name, type(exc).__name__)
        self._airspace = self._load_areas("airspace")
        self._uas = self._load_areas("uas")
        self._aerial = tuple(AerialArea(f["properties"]["name"], shape(f["geometry"]))
                             for f in self._features("aerial"))
        self._aerodromes = tuple(
            Aerodrome(name=f["properties"]["name"], icao=f["properties"].get("icao"),
                      type=f["properties"].get("type"), lat=f["geometry"]["coordinates"][1],
                      lon=f["geometry"]["coordinates"][0])
            for f in self._features("aerodromes"))
        self._cells: dict[tuple[str, int, int], list[dict]] = {}
        self._landuse_geom: dict = {}  # feature id -> (EPSG:3067 geometry, props)

    def _load_sets(self) -> dict:
        """Set name -> SetInfo of the publish (schema 2: each set from its index; a set whose index
        is missing or does not verify is left out, so it is stale)."""
        if not self._schema2:
            try:
                return load_manifest(self._dir).sets
            except (OSError, ValueError, KeyError, TypeError) as exc:
                log.warning("static build: manifest unreadable (%s)", type(exc).__name__)
                return {}
        try:
            ptr = layout.parse_pointer((self._dir / "current.json").read_bytes())
        except (OSError, ValueError) as exc:
            log.warning("static build: current.json unreadable (%s)", type(exc).__name__)
            return {}
        sets = {}
        for name, e in ptr["sets"].items():
            try:
                sets[name] = layout.parse_index(layout.read_index(self._dir, name, e["index"]), name, e)
            except (OSError, ValueError) as exc:
                log.warning("static build: %s index unreadable (%s)", name, type(exc).__name__)
        return sets

    def _read(self, name: str, rel: str) -> bytes:
        """The bytes of a set file (schema 2: its blob, verified)."""
        if self._schema2:
            return layout.read_blob(self._dir, self._sets[name].sha256[rel])
        return (self._dir / rel).read_bytes()

    def _verify(self, info) -> bool:
        for f in info.files:
            p = Path(f)
            if p.is_absolute() or ".." in p.parts:
                return False
            if self._schema2:
                sha = info.sha256.get(f)
                try:
                    layout.read_blob(self._dir, sha)
                except (OSError, ValueError):
                    return False
                continue
            path = self._dir / p
            if not path.is_file() or sha256_file(path) != info.sha256.get(f):
                return False
        return True

    def _features(self, name: str) -> list[dict]:
        if name not in self._ok:
            return []
        doc = json.loads(self._read(name, f"{name}.json").decode("utf-8"))
        return doc["features"]

    def _load_areas(self, name: str) -> list[Area]:
        return [area_from_feature(f) for f in self._features(name)]

    # --- staleness ----------------------------------------------------------
    def stale(self, now: datetime) -> set[str]:
        """Sets that are missing, do not match the manifest, or are older than their max age."""
        out = set()
        for name, max_age in MAX_AGE_S.items():
            at = self._generated.get(name)
            if name not in self._ok or at is None or (now - at).total_seconds() > max_age:
                out.add(name)
        return out

    # --- country sets ---------------------------------------------------------
    def areas(self, source: str | None = None, temporary: list[Area] | None = None,
              temporary_fresh: bool = True) -> list[Area]:
        """As Store.areas: airspace + UAS + temporary (last-good, also when stale); while the
        temporary feed is fresh, its copy replaces the OpenAIP one, matched by code = first word
        of the OpenAIP name."""
        airspace = self._airspace
        temporary = temporary or []
        if temporary and temporary_fresh:
            codes = {a.code.upper() for a in temporary if a.code}
            airspace = [a for a in airspace if (a.name.split() or [""])[0].upper() not in codes]
        out = airspace + self._uas + list(temporary)
        return out if source is None else [a for a in out if a.source == source]

    def aerial(self) -> tuple[AerialArea, ...]:
        return self._aerial

    def aerodromes(self) -> tuple[Aerodrome, ...]:
        return self._aerodromes

    # --- grid sets ------------------------------------------------------------
    def _cell(self, name: str, ix: int, iy: int) -> list[dict]:
        key = (name, ix, iy)
        hit = self._cells.get(key)
        if hit is None:
            rel = f"{name}/{ix}_{iy}.json"
            listed = rel in self._sets[name].files if name in self._sets else False
            hit = json.loads(self._read(name, rel).decode("utf-8"))["features"] if listed else []
            self._cells[key] = hit
        return hit

    def _near(self, name: str, lat: float, lon: float, radius_m: float) -> list[dict]:
        """Features of a grid set in every cell within radius of the point, plus one cell of margin
        (cell_of may put a feature on an exact boundary one cell low), de-duplicated by id."""
        dlat = radius_m / 111_000
        dlon = radius_m / (111_000 * max(math.cos(math.radians(lat)), 0.01))
        x0, y0 = cell_of(lon - dlon, lat - dlat)
        x1, y1 = cell_of(lon + dlon, lat + dlat)
        seen: dict = {}
        for ix in range(x0 - 1, x1 + 2):
            for iy in range(y0 - 1, y1 + 2):
                for f in self._cell(name, ix, iy):
                    seen.setdefault(f.get("id"), f)
        return [seen[k] for k in sorted(seen, key=lambda k: (str(type(k)), k))]

    def density(self, lat: float, lon: float, now: datetime | None = None) -> DensityCell | None:
        """The point's 1 km cell; a cell not in the build has no residents (as the live WFS).
        None when the population set is unavailable or stale at `now` (default: the clock)."""
        if "population" in self.stale(now or self._clock()):
            return None
        own = cell_id(lat, lon)
        for f in self._near("population", lat, lon, POPULATION_SEARCH_M):
            p = f.get("properties") or {}
            if p.get("grid_id") == own:
                return DensityCell(own, int(p.get("residents") or 0))
        return DensityCell(own, 0)

    def landuse_near(self, lat: float, lon: float,
                     radius_m: float = LANDUSE_RADIUS_M) -> tuple[LanduseHit, ...] | None:
        """As Store.landuse_near; None when the land-use set is unavailable (not built or corrupt)."""
        if "landuse" not in self._ok:
            return None
        here = shapely.Point(*to_xy(lat, lon))
        hits = []
        for f in self._near("landuse", lat, lon, radius_m):
            props = f.get("properties") or {}
            if props.get("layer", "landuse") != "landuse":
                continue
            fid = f.get("id")
            got = self._landuse_geom.get(fid)
            if got is None:
                got = to_3067(shape(f["geometry"]))
                self._landuse_geom[fid] = got
            g = got
            if g.is_empty or not shapely.dwithin(g, here, radius_m):
                continue
            inside = g.covers(here)
            edge = g.boundary
            d = edge.distance(here) if inside else g.distance(here)
            np_ = shapely.ops.nearest_points(edge, here)[0]
            hits.append(LanduseHit(props.get("kind"), props.get("name"), round(d, 1), inside,
                                   to_lonlat(np_.x, np_.y)))
        hits.sort(key=lambda h: (not h.inside, h.distance_m))
        return tuple(hits)

    # --- rule input -------------------------------------------------------------
    def context(self, lat: float, lon: float, now: datetime, live: LiveData | None = None) -> Context:
        """The Context lennatys.api builds from the live Store, from the static build + `live`."""
        return build_context(_StaticSource(self, live or LiveData(), now), lat, lon, now)
