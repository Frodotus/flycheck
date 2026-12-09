"""Residential / commercial / industrial / recreational areas from OSM (A3 150 m rule)."""
import json


from lennatys.sources.powerlines import filter_landuse, filter_osm, load_landuse

OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6">
  <node id="1" lat="62.0000" lon="25.0000"/><node id="2" lat="62.0000" lon="25.0100"/>
  <node id="3" lat="62.0050" lon="25.0100"/><node id="4" lat="62.0050" lon="25.0000"/>
  <node id="5" lat="62.1000" lon="25.0000"/><node id="6" lat="62.1000" lon="25.0100"/>
  <node id="7" lat="62.1050" lon="25.0100"/><node id="8" lat="62.1050" lon="25.0000"/>
  <node id="9" lat="62.2000" lon="25.0000"/><node id="10" lat="62.2000" lon="25.0100"/>
  <way id="20"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/>
    <tag k="landuse" v="residential"/><tag k="name" v="Väinölä"/></way>
  <way id="21"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="leisure" v="park"/></way>
  <way id="22"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="landuse" v="forest"/></way>
  <way id="23"><nd ref="9"/><nd ref="10"/><tag k="power" v="line"/></way>
</osm>
"""


def _osm(tmp_path):
    p = tmp_path / "x.osm"
    p.write_text(OSM)
    return p


def test_filter_landuse_kinds(tmp_path):
    feats = filter_landuse(_osm(tmp_path))["features"]
    kinds = sorted(f["properties"]["kind"] for f in feats)
    assert kinds == ["recreational", "residential"]  # forest ignored
    res = next(f for f in feats if f["properties"]["kind"] == "residential")
    assert res["properties"]["name"] == "Väinölä"
    assert res["properties"]["layer"] == "landuse"
    assert res["geometry"]["type"] in ("Polygon", "MultiPolygon")


def test_filter_osm_combines_power_and_landuse(tmp_path):
    feats = filter_osm(_osm(tmp_path))["features"]
    assert sum(1 for f in feats if f["properties"].get("layer") == "landuse") == 2
    assert sum(1 for f in feats if "power" in f["properties"]) == 1


def test_load_landuse_skips_power(tmp_path):
    p = tmp_path / "c.geojson"
    p.write_text(json.dumps(filter_osm(_osm(tmp_path))))
    items = load_landuse(p)
    assert len(items) == 2 and all(props["layer"] == "landuse" for _, props in items)


# --- store: nearest areas ---




# --- verdict: A3 150 m rule ---


# --- edges: A3 rows get a line to the nearest area ---


def _metres(p1, p2):
    from lennatys.geo import to_xy
    (x1, y1), (x2, y2) = to_xy(p1[1], p1[0]), to_xy(p2[1], p2[0])
    return ((x1 - x2) ** 2 + (y1 - y2) ** 2) ** 0.5


# --- map layer: areas + merged 150 m boundary ---


