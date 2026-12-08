"""Land use and power lines from a local OSM extract (the build never downloads the pbf)."""

from pathlib import Path

from lennatys.sources.powerlines import filter_landuse, filter_powerlines

LICENCE = "ODbL 1.0"
SOURCE_URL = "https://download.geofabrik.de/europe/finland-latest.osm.pbf"


def landuse_features(pbf: Path) -> list[dict]:
    return filter_landuse(pbf)["features"]


def powerline_features(pbf: Path) -> list[dict]:
    return filter_powerlines(pbf)["features"]
