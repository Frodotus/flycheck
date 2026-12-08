from shapely.geometry import box

from lennatys.categories import profile_of
from lennatys.models import Alt, AreaKind
from lennatys.verdict import nearest_edges
from tests.test_verdict import LAT, LON, _lon_m, area, ctx

RC = profile_of("rc_1_5", True)


def _edges(areas, profile=RC, **kw):
    return nearest_edges(LAT, LON, ctx(areas), profile, **kw)


def _zone_east(m, kind=AreaKind.R, name="Z", **kw):
    return area(kind, name, geom=box(LON + _lon_m(m), LAT - 0.005, LON + _lon_m(m + 1000), LAT + 0.005), **kw)


def test_nearest_edges_outside():
    (e,) = _edges([_zone_east(800)])
    assert abs(e.distance_m - 800) < 30
    assert e.bearing == "E" and e.inside is False and e.point[0] > LON and e.name == "Z"


def test_nearest_edges_inside_way_out():
    z = area(AreaKind.R, "R", geom=box(LON - _lon_m(1000), LAT - 0.009, LON + _lon_m(1000), LAT + 0.009))
    (e,) = _edges([z])
    assert e.inside is True
    assert e.distance_m > 500


def test_nearest_edges_inside_300m():
    z = area(AreaKind.R, "R", geom=box(LON - _lon_m(300), LAT - 0.02, LON + _lon_m(1700), LAT + 0.02))
    (e,) = _edges([z])
    assert e.inside is True and abs(e.distance_m - 300) < 30 and e.bearing == "W"


def test_nearest_edges_irrelevant_floor_excluded():
    z = _zone_east(800, AreaKind.UAS_RESTRICTIVE, floor=Alt(120, "AGL"))
    assert _edges([z], profile_of("fpv_1_5", False)) == []
    assert len(_edges([z], RC)) == 1


def test_nearest_edges_max_three_sorted():
    zs = [_zone_east(m, name=f"Z{m}") for m in (900, 300, 700, 500, 1100)]
    es = _edges(zs)
    assert [e.name for e in es] == ["Z300", "Z500", "Z700"]
    assert es == sorted(es, key=lambda e: e.distance_m)


def test_nearest_edges_info_kinds_never_listed():
    zs = [_zone_east(300, k, name=k.value) for k in (AreaKind.CTR, AreaKind.RMZ)]
    assert _edges(zs) == []


def _tsa_ctx(areas, res):
    from lennatys.sources.reservations import normalise_name
    c = ctx(areas)
    c.reservations = {normalise_name(a.name): res for a in areas}
    return c


def test_nearest_edges_inactive_tsa_excluded():
    from lennatys.models import Reservation
    t = area(AreaKind.TSA, "TSA X", geom=box(LON - _lon_m(1000), LAT - 0.009, LON + _lon_m(1000), LAT + 0.009),
             floor=Alt(80, "AGL"))
    assert nearest_edges(LAT, LON, _tsa_ctx([t], Reservation(False, False, False)), RC) == []
    (e,) = nearest_edges(LAT, LON, _tsa_ctx([t], Reservation(True, False, False)), RC)
    assert e.inside is True


def test_nearest_edges_inactive_tsa_takes_no_slot():
    from lennatys.models import Reservation
    from lennatys.sources.reservations import normalise_name
    tsas = [_zone_east(m, AreaKind.TSA, name=f"TSA {m}", floor=Alt(80, "AGL")) for m in (100, 200, 300)]
    real = _zone_east(900, name="R")
    c = ctx(tsas + [real])
    c.reservations = {normalise_name(t.name): Reservation(False, False, False) for t in tsas}
    assert [e.name for e in nearest_edges(LAT, LON, c, RC)] == ["R"]


def test_danger_area_is_not_an_edge():
    assert _edges([_zone_east(800, kind=AreaKind.D)]) == []
