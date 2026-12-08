"""Cache store: interval sources (airspace, uas, flyk) plus per-position caches.

Interval sources are refreshed synchronously by `refresh(source)`; on failure the
last good data and its timestamp are kept, so the age keeps growing until
`stale(now)` reports the source (older than 3x its interval, or never fetched).

Per-position caches (thread-safe, LRU + TTL, clock-driven):
- population: keyed by the Statistics Finland 1 km grid cell itself, i.e.
  (floor(E/1000), floor(N/1000)) in EPSG:3067 – the grid is aligned to whole
  kilometres there, so every point in a key shares one cell. TTL cell_ttl_s.
- terrain: keyed by a 100 m EPSG:3067 square (finer than the 1 km in the plan:
  elevation can vary tens of metres within 1 km and feeds MSL→AGL). TTL cell_ttl_s.
- traffic: 30 s per tile; tile = (round(lat*10), round(lon*5)), i.e. 0.1° lat ×
  0.2° lon (~11 × 10 km in Finland). One adsb.lol query per tile, centred on the
  tile, radius TRAFFIC_RADIUS_NM covers the whole tile plus the 20 km engine range.
  Failures (TrafficUnavailable, bad JSON) are cached as None for the same 30 s.
Area sources (airspace, uas) are sanity-checked: a refresh where more than 1 % of
the features could not be parsed, or which has more than 10 % fewer areas than the
last good set, is treated as FAILED (last good data kept, so it ages toward stale).

Failures of population/terrain are not cached: they return None and the caller
decides (population → "population" stale for that check; terrain → None).
"""

import json
import logging
import math
import os
import threading
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import httpx
import shapely

from .config import Settings
import shapely.ops

from .geo import to_3067, to_lonlat, to_wgs84, to_xy
from .models import (Aerodrome, AerialArea, Obstacle, Aircraft, Announcement, Area, AreaKind, DensityCell,
                     LanduseHit, ParseResult, Reservation)
from .sources.aerial import fetch_aerial, parse_aerial
from .sources.aerodromes import fetch_aerodromes, parse_aerodromes
from .sources.adsb import TrafficUnavailable, fetch_adsb, parse_adsb
from .sources.ed269 import fetch_ed269, parse_ed269
from .sources.flyk import fetch_flyk, parse_flyk
from .sources.obstacles import fetch_obstacles, parse_obstacles
from .sources.openaip import fetch_openaip, parse_openaip
from .sources.powerlines import (BuildCancelled, InProcessBuildRunner, SubprocessBuildRunner,
                                 download_pbf, filter_osm, load_landuse, load_powerlines)
from .sources.reservations import fetch_reservations, parse_reservations
from .sources.population import fetch_cell, fetch_cells, parse_wfs_cell, parse_wfs_cells
from .sources.temporary import fetch_temporary, parse_temporary, temporary_activity, temporary_ident
from .sources.terrain import fetch_elevation, parse_elevation

log = logging.getLogger(__name__)


def describe_error(e: BaseException) -> str:
    """Log-safe error summary: type (+ HTTP status), never the URL, query or message,
    which can carry user positions or keys."""
    if isinstance(e, httpx.HTTPStatusError):
        return f"{type(e).__name__} {e.response.status_code}"
    return type(e).__name__

SOURCES = ("airspace", "uas", "flyk", "reservations", "temporary", "aerial", "aerodromes", "obstacles", "powerlines")
OPTIONAL_SOURCES = ("reservations", "obstacles", "powerlines")  # never reported in `stale` (only affects the TSA rule)
MAX_SKIP_RATIO = 0.01  # >1 % of features unparseable → refresh rejected
MAX_TEMP_SKIP_RATIO = 0.20  # temporary feed: >20 % (or all) features dropped → rejected
MAX_TEMP_VANISH = 0.50  # temporary: >50 % (and >1) of the live R/D/Other areas gone at once → rejected
_TEMP_TRACKED_KINDS = (AreaKind.R, AreaKind.D, AreaKind.OTHER)
TEMP_EMPTY_PERSIST_S = 1800  # an empty feed rejected by the vanish rule is accepted after this long


class TemporaryVanish(ValueError):
    """Temporary refresh rejected only because live areas vanished (see _check_temporary_vanish)."""
POWERLINE_ATTEMPT_GAP_S = 7 * 86_400
POWERLINE_PBF_MAX_AGE_S = 30 * 86_400
MAX_POWERLINE_DROP = 0.20  # power lines: <80 % of the last good feature count -> rejected
MAX_OBSTACLE_DROP = 0.20  # obstacles: >20 % fewer than the last good set → rejected
MAX_AERIAL_DROP = 0.50  # aerial-photo areas: >50 % fewer than the last good set → rejected
MAX_COUNT_DROP = 0.10  # >10 % fewer areas than the last good set → refresh rejected
STALE_FACTOR = 3
TRAFFIC_TTL_S = 30
TRAFFIC_RADIUS_NM = 16  # tile half-diagonal ~4 nm + 20 km (10.8 nm) engine range
CELL_CACHE_SIZE = 4096
TERRAIN_STEP_M = 100
LAYER_CACHE_SIZE = 256
LANDUSE_RADIUS_M = 2000
LANDUSE_BUFFER_M = 150  # A3: horizontal distance to residential/commercial/industrial/recreational areas
DEFAULT_CACHE_DIR = Path(__file__).resolve().parent.parent / ".cache"

Clock = Callable[[], datetime]
Bbox = tuple[float, float, float, float]  # min_lon, min_lat, max_lon, max_lat


class _TTLCache:
    """Small thread-safe LRU with per-entry expiry against an injected clock."""

    def __init__(self, maxsize: int, ttl_s: float):
        self._d: OrderedDict = OrderedDict()
        self._max, self._ttl = maxsize, ttl_s
        self._lock = threading.Lock()

    def get(self, key, now: datetime):
        """(True, value) on a fresh hit, else (False, None)."""
        with self._lock:
            hit = self._d.get(key)
            if hit is None:
                return False, None
            value, at = hit
            if (now - at).total_seconds() > self._ttl:
                del self._d[key]
                return False, None
            self._d.move_to_end(key)
            return True, value

    def put(self, key, value, now: datetime) -> None:
        with self._lock:
            self._d[key] = (value, now)
            self._d.move_to_end(key)
            while len(self._d) > self._max:
                self._d.popitem(last=False)


class Store:
    def __init__(self, settings: Settings, client: httpx.Client, clock: Clock,
                 cache_dir: Path | str | None = None, powerline_download=None, powerline_filter=None,
                 powerline_runner=None):
        self._settings = settings
        self._client = client
        self._clock = clock
        self._areas: dict[str, list[Area]] = {"airspace": [], "uas": [], "temporary": []}
        self._unreadable: tuple[str, ...] = ()
        self._vanish_pending: tuple[frozenset, datetime] | None = None  # (identity set, first seen)
        self._aerial: tuple[AerialArea, ...] = ()
        self._aerodromes: tuple[Aerodrome, ...] = ()
        self._obstacles: tuple[Obstacle, ...] = ()
        self._powerlines: tuple = ()
        self._landuse: tuple = ()  # (geometry EPSG:3067, props); empty until a cache with land use loads
        self._landuse_tree = None
        self._power_tree = None
        self._cache_dir = Path(cache_dir) if cache_dir is not None else DEFAULT_CACHE_DIR
        # The build runs in a child process (an OOM kill must not take the service down);
        # injected download/filter functions (tests) run in-process instead.
        if powerline_runner is not None:
            self._powerline_runner = powerline_runner
        elif powerline_download is not None or powerline_filter is not None:
            self._powerline_runner = InProcessBuildRunner(
                client, powerline_download or download_pbf, powerline_filter or filter_osm)
        else:
            self._powerline_runner = SubprocessBuildRunner()
        self._powerline_lock = threading.Lock()
        self._anns: list[Announcement] = []
        self._contacts: dict[str, tuple[str, str]] = {}
        self._reservations: dict[str, Reservation] = {}
        self._fetched: dict[str, datetime] = {}
        self._cells = _TTLCache(CELL_CACHE_SIZE, settings.cell_ttl_s)
        self._terrain = _TTLCache(CELL_CACHE_SIZE, settings.cell_ttl_s)
        self._traffic = _TTLCache(CELL_CACHE_SIZE, TRAFFIC_TTL_S)
        self._layers = _TTLCache(LAYER_CACHE_SIZE, settings.cell_ttl_s)

    # --- interval sources -------------------------------------------------
    def refresh(self, source: str) -> bool:
        """Fetch + parse one source; keep the last good data on any failure."""
        if source not in SOURCES:
            raise ValueError(f"unknown source {source}")
        try:
            if source == "airspace":
                areas = parse_openaip(fetch_openaip(self._client))
                self._accept_areas("airspace", areas)
            elif source == "uas":
                areas = parse_ed269(fetch_ed269(self._client), now=self._clock())
                self._accept_areas("uas", areas)
            elif source == "temporary":
                # Temporary areas legitimately come and go (no plain count-drop rule), but an
                # empty or truncated feed must not silently remove live areas: see
                # _check_temporary_vanish. Only a non-FeatureCollection body raises in parse.
                # any outcome other than the same vanish-rejected set again resets recovery
                pending, self._vanish_pending = self._vanish_pending, None
                areas = parse_temporary(fetch_temporary(self._client))
                if areas.considered and (len(areas.skipped) == areas.considered
                                         or areas.skip_ratio > MAX_TEMP_SKIP_RATIO):
                    raise ValueError(f"temporary: {len(areas.skipped)}/{areas.considered} "
                                     f"features unreadable: {[c for c, _ in areas.skipped[:10]]}")
                self._vanish_or_recover(areas, pending)
                self._areas = {**self._areas, "temporary": list(areas)}
                self._unreadable = tuple(areas.unreadable)
            elif source == "aerial":
                aerial = parse_aerial(fetch_aerial(self._client))
                if not aerial:
                    raise ValueError("no aerial areas parsed")
                prev = len(self._aerial)
                if prev and len(aerial) < (1 - MAX_AERIAL_DROP) * prev:
                    raise ValueError(f"aerial: area count dropped {prev} → {len(aerial)} "
                                     f"(> {MAX_AERIAL_DROP:.0%})")
                self._aerial = tuple(aerial)
            elif source == "aerodromes":
                aerodromes = parse_aerodromes(fetch_aerodromes(self._client))
                if not aerodromes:
                    raise ValueError("no aerodromes parsed")
                self._aerodromes = tuple(aerodromes)
            elif source == "obstacles":
                obstacles = parse_obstacles(fetch_obstacles(self._client, self._clock().date()))
                if not obstacles:
                    raise ValueError("no obstacles parsed")
                prev = len(self._obstacles)
                if prev and len(obstacles) < (1 - MAX_OBSTACLE_DROP) * prev:
                    raise ValueError(f"obstacles: count dropped {prev} → {len(obstacles)} "
                                     f"(> {MAX_OBSTACLE_DROP:.0%})")
                self._obstacles = tuple(obstacles)
            elif source == "powerlines":
                self._refresh_powerlines()
            elif source == "reservations":
                self._reservations = parse_reservations(fetch_reservations(self._client))
            else:
                anns, contacts = parse_flyk(fetch_flyk(self._client), keep_contact=True)
                self._anns, self._contacts = anns, contacts
        except Exception:
            log.exception("refresh %s failed; keeping last good data", source)
            return False
        if source != "powerlines":  # its age comes from the cache file (see _set_powerlines)
            self._fetched[source] = self._clock()
        log.info("refreshed %s", source)
        return True

    def _vanish_or_recover(self, areas: ParseResult, pending) -> None:
        """Apply the vanish rule, with recovery: when exactly the same identity set keeps coming
        back (no other outcome in between) for >= 3 x the interval (>= 1800 s if empty), it is
        accepted — e.g. a real batch cancellation. Any other outcome resets the timer."""
        try:
            self._check_temporary_vanish(areas)
        except TemporaryVanish:
            ids, now = frozenset(areas.idents), self._clock()
            if pending is None or pending[0] != ids:
                self._vanish_pending = (ids, now)
                raise
            need = (TEMP_EMPTY_PERSIST_S if not ids
                    else STALE_FACTOR * self._settings.intervals["temporary"])
            waited = (now - pending[1]).total_seconds()
            if waited < need:
                self._vanish_pending = pending
                raise
            log.warning("temporary: accepting feed (%d features) that the vanish rule rejected; "
                        "it persisted unchanged for %.0f s", len(ids), waited)

    def _check_temporary_vanish(self, areas: ParseResult) -> None:
        """Raise if the new feed drops live areas implausibly (keep last good, age toward stale).

        Live = R/D/Other areas of the last accepted set that were active, becoming active,
        unknown or unreadable, with no end or an end in the future (plus unreadable codes
        without a hull). Rejected: an empty feed while any is live, or more than 50 % (and more
        than one) of them missing from the feed at once. One cancelled NOTAM is accepted."""
        now = self._clock()
        live = {temporary_ident(a) for a in self._areas["temporary"]
                if a.kind in _TEMP_TRACKED_KINDS and (a.end is None or a.end > now)
                and temporary_activity(a, now) in ("active", "becoming", "unknown", "unreadable")}
        live |= set(self._unreadable)
        if not live:
            return
        if not areas.considered:
            raise TemporaryVanish(f"temporary: empty feed while {len(live)} areas are live: "
                             f"{sorted(live)[:10]}")
        gone = live - set(areas.idents)
        if len(gone) > 1 and len(gone) > MAX_TEMP_VANISH * len(live):
            raise TemporaryVanish(f"temporary: {len(gone)}/{len(live)} live areas vanished at once "
                             f"(> {MAX_TEMP_VANISH:.0%}): {sorted(gone)[:10]}")

    # --- power lines (disk cache, monthly background build) ----------------
    def _powerline_cache(self) -> Path:
        return self._cache_dir / "powerlines.geojson"

    def _set_powerlines(self, path: Path, built: bool = False) -> None:
        items = load_powerlines(path)
        tree = shapely.STRtree([g for g, _ in items]) if items else None
        self._powerlines, self._power_tree = tuple(items), tree
        land = tuple((to_3067(g), props) for g, props in load_landuse(path))
        self._landuse, self._landuse_tree = land, (shapely.STRtree([g for g, _ in land]) if land else None)
        self._fetched["powerlines"] = (self._clock() if built else
                                       datetime.fromtimestamp(path.stat().st_mtime, self._clock().tzinfo))

    def load_powerlines_cache(self) -> bool:
        """Load an existing .cache/powerlines.geojson (age from its mtime); False if absent/broken."""
        path = self._powerline_cache()
        try:
            if path.is_file():
                self._set_powerlines(path)
                return True
        except Exception as e:
            log.warning("power line cache unreadable: %s", describe_error(e))
        return False

    def _refresh_powerlines(self) -> None:
        """Rebuild the cache from the Geofabrik extract if it is missing or older than the interval.
        Any failure raises (caller logs); the existing cached geojson is left untouched."""
        with self._powerline_lock:
            interval = self._settings.intervals["powerlines"]
            path = self._powerline_cache()
            if self._power_tree is None and path.is_file():
                self.load_powerlines_cache()
            if path.is_file() and self._clock().timestamp() - path.stat().st_mtime < interval:
                return
            self._cache_dir.mkdir(parents=True, exist_ok=True)
            part = self._cache_dir / "finland-latest.osm.pbf.part"
            pbf = self._cache_dir / "finland-latest.osm.pbf"
            marker = self._cache_dir / "powerlines.attempt"
            tmp = path.with_suffix(".geojson.tmp")
            now = self._clock()
            part.unlink(missing_ok=True)
            if pbf.exists() and now.timestamp() - pbf.stat().st_mtime > POWERLINE_PBF_MAX_AGE_S:
                pbf.unlink()  # leftover from a failed filter, too old to be worth keeping
            try:  # backoff, persisted across restarts: success or failure, one attempt per 7 days
                last = datetime.fromisoformat(marker.read_text().strip())
                if (now - last).total_seconds() < POWERLINE_ATTEMPT_GAP_S:
                    log.info("power lines: last attempt too recent, skipping")
                    return
            except (OSError, ValueError, TypeError):
                pass
            try:
                previous_marker = marker.read_text(encoding="utf-8")
            except OSError:
                previous_marker = None
            marker.write_text(now.astimezone(UTC).isoformat(), encoding="utf-8")  # BEFORE downloading
            try:
                tmp.unlink(missing_ok=True)
                # download (if needed) + filter in a child process; it writes the result to tmp
                self._powerline_runner(part, pbf, tmp)
                fc = json.loads(tmp.read_text(encoding="utf-8"))
                feats = fc.get("features") if isinstance(fc, dict) else None
                if not isinstance(feats, list):
                    raise ValueError("powerlines: build output is not a FeatureCollection")
                n, prev = len(feats), len(self._powerlines)
                if n == 0 or (prev and n < (1 - MAX_POWERLINE_DROP) * prev):
                    raise ValueError(f"powerlines: implausible result {prev} -> {n} features")
                os.replace(tmp, path)
                pbf.unlink(missing_ok=True)
            except BuildCancelled:
                # cut short by shutdown, not a real attempt: do not start the 7-day backoff
                if previous_marker is None:
                    marker.unlink(missing_ok=True)
                else:
                    marker.write_text(previous_marker, encoding="utf-8")
                raise
            finally:  # a pbf that downloaded fine but failed to filter is kept (one) for the next try
                part.unlink(missing_ok=True)
                tmp.unlink(missing_ok=True)
            self._set_powerlines(path, built=True)

    def powerlines_in(self, bbox: Bbox) -> list:
        """(geometry, properties) of cached power lines intersecting the bbox."""
        tree = self._power_tree
        if tree is None:
            return []
        items = self._powerlines
        return [items[i] for i in sorted(tree.query(shapely.box(*bbox), predicate="intersects"))]

    def landuse_near(self, lat: float, lon: float,
                     radius_m: float = LANDUSE_RADIUS_M) -> tuple[LanduseHit, ...] | None:
        """Residential/commercial/industrial/recreational areas within radius, nearest first;
        None when no land-use data is loaded (rule falls back to population density)."""
        tree = self._landuse_tree
        if tree is None:
            return None
        here = shapely.Point(*to_xy(lat, lon))
        hits = []
        for i in tree.query(here, predicate="dwithin", distance=radius_m):
            g, props = self._landuse[i]
            inside = g.covers(here)
            edge = g.boundary
            d = edge.distance(here) if inside else g.distance(here)
            np_ = shapely.ops.nearest_points(edge, here)[0]
            hits.append(LanduseHit(props.get("kind"), props.get("name"), round(d, 1), inside,
                                   to_lonlat(np_.x, np_.y)))
        hits.sort(key=lambda h: (not h.inside, h.distance_m))
        return tuple(hits)

    def landuse_layer(self, bbox: Bbox) -> list[dict]:
        """Map layer for the A3 150 m rule: the areas in the bbox (role "area", kind, name) plus one
        merged 150 m boundary around them (role "buffer"). Empty without land-use data."""
        tree = self._landuse_tree
        if tree is None:
            return []
        key = ("landuse",) + tuple(round(v, 3) for v in bbox)
        now = self._clock()
        hit, cached = self._layers.get(key, now)
        if hit:
            return cached
        x0, y0 = to_xy(bbox[1], bbox[0])
        x1, y1 = to_xy(bbox[3], bbox[2])
        win = shapely.box(x0, y0, x1, y1)
        idx = sorted(tree.query(win.buffer(LANDUSE_BUFFER_M), predicate="intersects"))
        feats: list[dict] = []
        geoms = []
        for i in idx:
            g, props = self._landuse[i]
            geoms.append(g)
            if g.intersects(win):
                feats.append({"type": "Feature", "geometry": shapely.geometry.mapping(to_wgs84(g)),
                              "properties": {"role": "area", "kind": props.get("kind"),
                                             "name": props.get("name")}})
        if geoms:
            buf = shapely.union_all([g.buffer(LANDUSE_BUFFER_M, quad_segs=4) for g in geoms])
            buf = buf.intersection(win.buffer(LANDUSE_BUFFER_M)).simplify(2)
            if not buf.is_empty:
                feats.append({"type": "Feature", "geometry": shapely.geometry.mapping(to_wgs84(buf)),
                              "properties": {"role": "buffer"}})
        self._layers.put(key, feats, now)
        return feats

    def obstacles_in(self, bbox: Bbox) -> list[Obstacle]:
        return [o for o in self._obstacles
                if bbox[0] <= o.lon <= bbox[2] and bbox[1] <= o.lat <= bbox[3]]

    def _accept_areas(self, key: str, areas: ParseResult) -> None:
        """Swap in a parsed area set, or raise if it looks broken/truncated."""
        if not areas:
            raise ValueError(f"no {key} areas parsed")
        if areas.skip_ratio > MAX_SKIP_RATIO:
            raise ValueError(f"{key}: {len(areas.skipped)}/{areas.considered} features skipped "
                             f"(> {MAX_SKIP_RATIO:.0%}): {areas.skipped[:10]}")
        prev = len(self._areas[key])
        if prev and len(areas) < (1 - MAX_COUNT_DROP) * prev:
            raise ValueError(f"{key}: area count dropped {prev} → {len(areas)} "
                             f"(> {MAX_COUNT_DROP:.0%})")
        if areas.skipped:
            log.warning("%s: accepted with %d skipped features", key, len(areas.skipped))
        self._areas = {**self._areas, key: list(areas)}

    def areas(self, source: str | None = None) -> list[Area]:
        """All areas, or those of one origin ("openaip" airspace / "traficom" UAS zones / "temporary").

        OpenAIP also lists SUP areas (e.g. EFD507, a NOTAM-activated parachuting area) as if
        permanent. While the temporary feed is fresh, its copy (with live activation) replaces
        the OpenAIP one, matched by the code = first word of the OpenAIP name."""
        snap = self._areas
        airspace = snap["airspace"]
        if snap["temporary"] and "temporary" not in self.stale(self._clock()):
            codes = {a.code.upper() for a in snap["temporary"] if a.code}
            airspace = [a for a in airspace if (a.name.split() or [""])[0].upper() not in codes]
        out = airspace + snap["uas"] + snap["temporary"]
        return out if source is None else [a for a in out if a.source == source]

    def temporary_unreadable(self) -> tuple[str, ...]:
        """Codes of active/possibly active temporary areas dropped as unreadable."""
        return self._unreadable

    def aerial(self) -> tuple[AerialArea, ...]:
        return self._aerial

    def aerodromes(self) -> tuple[Aerodrome, ...]:
        return self._aerodromes

    def announcements(self) -> list[Announcement]:
        return list(self._anns)

    def contact(self, ann_id: str) -> tuple[str, str] | None:
        return self._contacts.get(ann_id)

    def ages(self, now: datetime) -> dict[str, float | None]:
        """Seconds since last successful refresh per source (None: never)."""
        return {s: (now - self._fetched[s]).total_seconds() if s in self._fetched else None
                for s in SOURCES}

    def stale(self, now: datetime) -> set[str]:
        out = set()
        for s, age in self.ages(now).items():
            if s in OPTIONAL_SOURCES:
                continue
            if age is None or age > STALE_FACTOR * self._settings.intervals[s]:
                out.add(s)
        return out

    def reservations(self, now: datetime) -> dict[str, Reservation] | None:
        """Last good reservation feed, or None if never fetched / older than 3x its interval."""
        age = self.ages(now)["reservations"]
        if age is None or age > STALE_FACTOR * self._settings.intervals["reservations"]:
            return None
        return self._reservations

    # --- per-position --------------------------------------------------------
    def density(self, lat: float, lon: float) -> DensityCell | None:
        x, y = to_xy(lat, lon)
        key = (math.floor(x / 1000), math.floor(y / 1000))
        now = self._clock()
        hit, cell = self._cells.get(key, now)
        if hit:
            return cell
        try:
            cell = parse_wfs_cell(fetch_cell(self._client, lat, lon), lat, lon)
        except Exception as e:
            log.warning("population fetch failed: %s", describe_error(e))
            return None
        self._cells.put(key, cell, now)
        return cell

    def terrain(self, lat: float, lon: float) -> float | None:
        x, y = to_xy(lat, lon)
        key = (math.floor(x / TERRAIN_STEP_M), math.floor(y / TERRAIN_STEP_M))
        now = self._clock()
        hit, elev = self._terrain.get(key, now)
        if hit:
            return elev
        try:
            elev = parse_elevation(fetch_elevation(self._client, lat, lon))
        except Exception as e:
            log.warning("terrain fetch failed: %s", describe_error(e))
            return None
        self._terrain.put(key, elev, now)
        return elev

    def traffic(self, lat: float, lon: float) -> list[Aircraft] | None:
        key = (round(lat * 10), round(lon * 5))
        now = self._clock()
        hit, ac = self._traffic.get(key, now)
        if hit:
            return ac
        try:
            ac = parse_adsb(fetch_adsb(self._client, key[0] / 10, key[1] / 5,
                                       TRAFFIC_RADIUS_NM, self._settings.adsb_key))
        except (TrafficUnavailable, ValueError, AttributeError, TypeError) as e:
            log.warning("traffic unavailable: %s", describe_error(e))
            ac = None
        self._traffic.put(key, ac, now)
        return ac

    def density_cells(self, bbox: Bbox) -> list:
        """(grid_id, residents, geometry) for cells in bbox; raises on upstream failure."""
        key = tuple(round(v, 3) for v in bbox)
        now = self._clock()
        hit, cells = self._layers.get(key, now)
        if hit:
            return cells
        cells = parse_wfs_cells(fetch_cells(self._client, key))
        self._layers.put(key, cells, now)
        return cells

    def close(self) -> None:
        """Stop a running power-line build child (its waiting thread then returns), close HTTP."""
        terminate = getattr(self._powerline_runner, "terminate", None)
        if terminate is not None:
            try:
                terminate()
            except Exception as e:
                log.warning("power line build: terminate failed: %s", describe_error(e))
        self._client.close()
