"""Vertical zone bands for the altitude bar (CheckResult.zones)."""
from lennatys.models import Alt, AreaKind, ZoneBand
from tests.test_verdict import area, ev, FPV, HOME_DENSE


def test_no_areas_no_zones():
    assert ev([]).zones == []


def test_raised_floor_uas_zone_band():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "C", floor=Alt(120, "AGL"))], profile=FPV, density=HOME_DENSE)
    assert r.zones == [ZoneBand("C", "UAS_RESTRICTIVE", 120.0, None)]


def test_msl_bounds_converted_with_terrain():
    r = ev([area(AreaKind.R, "EFR507", ceiling=Alt(300, "MSL"))], terrain=100.0)
    assert r.zones == [ZoneBand("EFR507", "R", 0.0, 200.0)]


def test_danger_area_not_on_the_bar():
    assert ev([area(AreaKind.D, "EFD1")]).zones == []


def test_zone_above_profile_max_still_listed():
    r = ev([area(AreaKind.R, "R1", floor=Alt(400, "AGL"))])
    assert r.zones == [ZoneBand("R1", "R", 400.0, None)]


def test_ctr_rmz_inactive_not_listed():
    r = ev([area(AreaKind.CTR, "CTR"), area(AreaKind.RMZ, "RMZ"),
            area(AreaKind.R, "R0", activation="inactive")])
    assert r.zones == []


def test_unknown_floor_not_listed():
    r = ev([area(AreaKind.R, "D1", floor=Alt(300, "MSL"))], terrain=None)
    assert r.zones == []


def test_ceiling_below_ground_not_listed():
    r = ev([area(AreaKind.R, "D1", ceiling=Alt(50, "MSL"))], terrain=100.0)
    assert r.zones == []
