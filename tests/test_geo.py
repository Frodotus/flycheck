from shapely.geometry import box

from lennatys.geo import bearing8, contains, distance_to_boundary_m, nearest_point_bearing
from lennatys.models import Alt, Area, AreaKind

# ~1 km square around (62.0, 25.0): 0.0045 deg lat ~ 500 m, 0.0095 deg lon ~ 497 m at 62N
DLAT = 0.0045
DLON = 0.0095


def _area():
    geom = box(25.0 - DLON, 62.0 - DLAT, 25.0 + DLON, 62.0 + DLAT)
    return Area("a", "A", AreaKind.R, geom, Alt(0, "SFC"), Alt(float("inf"), "UNL"), "t", "permanent")


def _lon_offset(m):
    return m / (111_320 * 0.4695)  # cos(62deg)


def test_contains_inside_and_tolerance():
    a = _area()
    edge = 25.0 + DLON
    assert contains(a, 62.0, 25.0)
    assert contains(a, 62.0, edge + _lon_offset(5))
    assert not contains(a, 62.0, edge + _lon_offset(50))


def test_distance_to_boundary():
    a = _area()
    d = distance_to_boundary_m(a, 62.0, 25.0 + DLON + _lon_offset(2000))
    assert abs(d - 2000) < 20
    assert distance_to_boundary_m(a, 62.0, 25.0) == 0


def test_bearing8():
    assert bearing8(62.0, 25.0, 62.0, 24.0) == "W"
    assert bearing8(62.0, 25.0, 63.0, 25.0) == "N"
    assert nearest_point_bearing(_area(), 62.0, 25.0 + DLON + _lon_offset(2000)) == "W"
