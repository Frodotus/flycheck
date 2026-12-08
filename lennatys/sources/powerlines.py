"""Power lines (OpenStreetMap, Geofabrik Finland extract), map layer only.

The ~780 MB pbf is downloaded (streamed) at most once per 30 days, filtered with pyosmium to
power=line / power=minor_line ways, simplified (~5 m) and written to a small GeoJSON cache; the pbf
is then deleted. Nothing here runs per user request.

The download + filter run in a separate process (`python -m lennatys.sources.powerlines PART PBF
OUT`, see SubprocessBuildRunner): pyosmium's location index on the full extract can take GBs, and an
OOM kill must hit only that child, never the "can I fly here?" service. The store waits for the
child in its background thread and terminates it on shutdown."""

import json
import logging
import os
import signal
import subprocess
import sys
import threading
from pathlib import Path

import httpx
import shapely
from shapely.geometry import LineString, mapping

from pyproj import Transformer

from lennatys.geo import _T

PBF_URL = "https://download.geofabrik.de/europe/finland-latest.osm.pbf"
USER_AGENT = "lennatys/0.1"
TOLERANCE_M = 5
POWER_KINDS = ("line", "minor_line")
_BACK = Transformer.from_crs("EPSG:3067", "EPSG:4326", always_xy=True)


def download_pbf(client: httpx.Client, dest: Path) -> None:
    """Stream the Finland extract into `dest` (caller renames it once complete)."""
    with client.stream("GET", PBF_URL, headers={"User-Agent": USER_AGENT},
                       timeout=httpx.Timeout(60, read=300)) as resp:
        resp.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in resp.iter_bytes(1 << 20):
                f.write(chunk)


def _simplify(coords: list[tuple[float, float]]) -> list[tuple[float, float]]:
    xy = [_T.transform(lon, lat) for lon, lat in coords]
    simple = LineString(xy).simplify(TOLERANCE_M, preserve_topology=False)
    return [tuple(round(v, 6) for v in _BACK.transform(x, y)) for x, y in simple.coords]


def filter_powerlines(path: Path | str) -> dict:
    """GeoJSON FeatureCollection of power=line / minor_line ways in an osm / pbf file."""
    import osmium

    feats = []
    fp = osmium.FileProcessor(str(path), osmium.osm.NODE | osmium.osm.WAY).with_locations() \
        .with_filter(osmium.filter.TagFilter(*(("power", k) for k in POWER_KINDS)))
    for w in fp:
        power = w.tags.get("power")
        if power not in POWER_KINDS:
            continue
        try:
            coords = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
        except osmium.InvalidLocationError:
            continue
        if len(coords) < 2:
            continue
        coords = _simplify(coords)
        if len(coords) < 2:
            continue
        feats.append({"type": "Feature", "geometry": mapping(LineString(coords)),
                      "properties": {"power": power, "voltage": w.tags.get("voltage")}})
    return {"type": "FeatureCollection", "features": feats}


# OSM tags → the A3 rule's area kinds (EU 2019/947: residential, commercial, industrial,
# recreational areas need 150 m horizontal distance in subcategory A3)
LANDUSE_KINDS = {
    ("landuse", "residential"): "residential",
    ("landuse", "commercial"): "commercial", ("landuse", "retail"): "commercial",
    ("landuse", "industrial"): "industrial",
    ("landuse", "recreation_ground"): "recreational", ("leisure", "park"): "recreational",
    ("leisure", "pitch"): "recreational", ("leisure", "sports_centre"): "recreational",
    ("leisure", "golf_course"): "recreational", ("leisure", "playground"): "recreational",
    ("leisure", "stadium"): "recreational",
}
LANDUSE_TOLERANCE_M = 10


def _landuse_kind(tags) -> str | None:
    for (k, v), kind in LANDUSE_KINDS.items():
        if tags.get(k) == v:
            return kind
    return None


def filter_landuse(path: Path | str) -> dict:
    """GeoJSON FeatureCollection of residential/commercial/industrial/recreational areas
    (closed ways and multipolygon relations), simplified ~10 m, props {layer, kind, name}."""
    import osmium

    wkb = osmium.geom.WKBFactory()
    feats = []
    fp = osmium.FileProcessor(str(path)).with_areas().with_filter(
        osmium.filter.TagFilter(*LANDUSE_KINDS.keys()))
    for o in fp:
        if not o.is_area():
            continue
        kind = _landuse_kind(o.tags)
        if kind is None:
            continue
        try:
            g = shapely.from_wkb(wkb.create_multipolygon(o))
        except Exception:  # broken multipolygon / missing locations: skip
            continue
        if g.is_empty:
            continue
        xy = shapely.transform(g, lambda x, y: _T.transform(x, y), interleaved=False).simplify(LANDUSE_TOLERANCE_M)
        if xy.is_empty:
            continue
        ll = shapely.transform(xy, lambda x, y: _BACK.transform(x, y), interleaved=False)
        ll = shapely.set_precision(ll, 1e-6)
        if ll.is_empty:
            continue
        feats.append({"type": "Feature", "geometry": mapping(ll),
                      "properties": {"layer": "landuse", "kind": kind, "name": o.tags.get("name")}})
    return {"type": "FeatureCollection", "features": feats}


def filter_osm(path: Path | str) -> dict:
    """Power lines + land-use areas in one FeatureCollection (one cache file, one monthly build)."""
    return {"type": "FeatureCollection",
            "features": filter_powerlines(path)["features"] + filter_landuse(path)["features"]}


def _load(path: Path, landuse: bool) -> list[tuple[shapely.Geometry, dict]]:
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    out = []
    for f in doc["features"]:
        props = f.get("properties") or {}
        if (props.get("layer") == "landuse") != landuse:
            continue
        g = shapely.geometry.shape(f["geometry"])
        if not g.is_empty:
            out.append((g, props))
    return out


def load_powerlines(path: Path) -> list[tuple[shapely.Geometry, dict]]:
    return _load(path, landuse=False)


def load_landuse(path: Path) -> list[tuple[shapely.Geometry, dict]]:
    return _load(path, landuse=True)


class BuildCancelled(Exception):
    """The build was stopped because the app is shutting down."""


def build(part: Path, pbf: Path, out: Path, client: httpx.Client | None = None,
          download=download_pbf, filter_=None) -> None:
    """Download the extract to `part` and rename it to `pbf` (unless `pbf` exists), filter it and
    write the FeatureCollection to `out`. The caller checks the result and replaces its cache."""
    pbf, part, out = Path(pbf), Path(part), Path(out)
    if not pbf.exists():
        own = client is None
        client = client or httpx.Client(follow_redirects=True, timeout=30)
        try:
            download(client, part)
        finally:
            if own:
                client.close()
        os.replace(part, pbf)
    out.write_text(json.dumps((filter_ or filter_osm)(pbf)), encoding="utf-8")


class InProcessBuildRunner:
    """Runs build() in the calling thread (tests / injected download and filter functions)."""

    def __init__(self, client: httpx.Client, download=download_pbf, filter_=filter_powerlines):
        self._client, self._download, self._filter = client, download, filter_

    def __call__(self, part: Path, pbf: Path, out: Path) -> None:
        build(part, pbf, out, client=self._client, download=self._download, filter_=self._filter)


_ROOT = Path(__file__).resolve().parent.parent.parent
_CANCEL_RCS = (-signal.SIGTERM, -signal.SIGINT)


def _module_cmd(part: Path, pbf: Path, out: Path) -> list[str]:
    return [sys.executable, "-m", "lennatys.sources.powerlines", str(part), str(pbf), str(out)]


class SubprocessBuildRunner:
    """Runs the build in a child process and waits for it (call from a worker thread).

    A non-zero exit (including death by signal, e.g. the OOM killer) raises RuntimeError.
    terminate() stops a running child (SIGTERM, then SIGKILL) and refuses new ones; the
    waiting call then raises BuildCancelled. A child that died of SIGTERM/SIGINT is also
    BuildCancelled: under systemd (KillMode=control-group) or Ctrl-C the child gets the signal
    before store.close() runs. SIGKILL (e.g. the OOM killer) stays a failure."""

    def __init__(self, cmd=_module_cmd, popen=subprocess.Popen):
        self._cmd = cmd
        self._popen = popen
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._closed = False

    @property
    def pid(self) -> int | None:
        proc = self._proc
        return proc.pid if proc is not None else None

    def __call__(self, part: Path, pbf: Path, out: Path) -> None:
        args = self._cmd(Path(part).resolve(), Path(pbf).resolve(), Path(out).resolve())
        env = {**os.environ, "PYTHONPATH": os.pathsep.join(
            p for p in (str(_ROOT), os.environ.get("PYTHONPATH")) if p)}
        with self._lock:
            if self._closed:
                raise BuildCancelled("power line build: shutting down")
            proc = self._proc = self._popen(args, stdin=subprocess.DEVNULL, env=env)
        try:
            rc = proc.wait()
        finally:
            with self._lock:
                self._proc = None
        if self._closed or rc in _CANCEL_RCS:
            raise BuildCancelled(f"power line build stopped by shutdown (exit {rc})")
        if rc != 0:
            raise RuntimeError(f"power line build process exited with {rc}")

    def terminate(self, timeout_s: float = 5) -> None:
        with self._lock:
            self._closed = True
            proc = self._proc
        if proc is None or proc.poll() is not None:
            return
        proc.terminate()
        try:
            proc.wait(timeout_s)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def main(argv: list[str] | None = None) -> int:
    """Child entry point: PART PBF OUT (absolute paths)."""
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 3:
        print("usage: python -m lennatys.sources.powerlines PART PBF OUT", file=sys.stderr)
        return 2
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    build(*(Path(a) for a in args))
    return 0


if __name__ == "__main__":
    sys.exit(main())
