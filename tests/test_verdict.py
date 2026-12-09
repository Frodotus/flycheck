from datetime import datetime, timedelta, timezone

import pytest
from shapely.geometry import box

from lennatys.models import (
    Aircraft,
    Alt,
    Announcement,
    Area,
    AreaKind,
    Context,
    DensityCell,
    NearestLimit,
    Profile,
)
from lennatys.verdict import REQUIRED_SOURCES, evaluate

LAT, LON = 62.0, 25.0
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
SFC = Alt(0, "SFC")
UNL = Alt(float("inf"), "UNL")
RC = Profile("sil16", "rc")  # sparse: max 300, dense: max 120
DLAT, DLON = 0.0045, 0.0095  # ~500 m half-size


def _lon_m(m):
    return m / (111_320 * 0.4695)


def _sq(cx=LON, cy=LAT):
    return box(cx - DLON, cy - DLAT, cx + DLON, cy + DLAT)


def area(kind, name="X", floor=SFC, activation="permanent", geom=None, uas_max=None, ceiling=UNL):
    return Area(f"id-{name}", name, kind, geom if geom is not None else _sq(), floor, ceiling,
                "test", activation, None, uas_max)


def ctx(areas=(), density=DensityCell("g", 10), terrain=100.0, stale=(), traffic=(), ann=(),
        landuse=()):  # () = land-use data present, nothing near; None = data missing
    return Context(list(areas), density, terrain, list(ann),
                   None if traffic is None else list(traffic), set(stale), NOW, landuse=landuse)


def ev(areas=(), profile=RC, **kw):
    return evaluate(LAT, LON, profile, ctx(areas, **kw))


SPARSE = "Haja-asutusalue (asukastiheyden perusteella)"
DENSE = "Tiheästi asuttu (asukastiheyden perusteella)"


def test_required_sources():
    assert REQUIRED_SOURCES == ("airspace", "uas", "population", "temporary")


def test_no_areas_voit():
    r = ev()
    assert r.verdict == "voit"
    assert r.max_agl_m == 300 and r.max_kg == 10.0
    assert r.reasons == [SPARSE]


# --- area table ---

def test_area_p_inside():
    r = ev([area(AreaKind.P, "EFP1")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltoalue EFP1"


def test_area_r_active():
    r = ev([area(AreaKind.R, "EFR1", activation="active")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Rajoitusalue EFR1"


def test_area_r_permanent():
    r = ev([area(AreaKind.R, "EFR2", activation="permanent")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Rajoitusalue EFR2"


def test_area_r_unknown():
    r = ev([area(AreaKind.R, "EFR3", activation="unknown")])
    assert r.verdict == "tarkista"
    assert r.reasons[0] == "Rajoitusalue EFR3 – tarkista aktivointi (NOTAM)"


def test_area_r_inactive():
    r = ev([area(AreaKind.R, "EFR4", activation="inactive")])
    assert r.verdict == "voit"
    assert r.reasons == [SPARSE]


def test_area_d_inside_is_info_only():
    """Danger areas do not restrict unmanned flight: no verdict effect, no height cap, info line only."""
    r = ev([area(AreaKind.D, "EFD1")])
    assert r.verdict == "voit"
    assert r.max_agl_m == ev([]).max_agl_m
    assert "Vaara-alue EFD1 – ei rajoita lennättämistä" in r.reasons


def test_temporary_d_is_info_only():
    from dataclasses import replace
    r = ev([replace(area(AreaKind.D, "EFD9", activation="active"), temporary=True)])
    assert r.verdict == "voit"
    assert "Väliaikainen vaara-alue EFD9 – ei rajoita lennättämistä" in r.reasons


def test_d_with_msl_bounds_and_no_terrain_is_not_a_check():
    r = ev([area(AreaKind.D, "EFD2", floor=Alt(300, "MSL"))], terrain=None)
    assert r.verdict == "voit"


def test_area_tsa_below_max():
    r = ev([area(AreaKind.TSA, "TSA1", floor=Alt(150, "AGL"))])
    assert r.verdict == "tarkista"
    assert r.max_agl_m == 150
    assert r.reasons[0] == "TSA TSA1 alaraja 150 m – max 150 m"


def test_area_tsa_above_max():
    r = ev([area(AreaKind.TSA, "TSA2", floor=Alt(400, "AGL"))])
    assert r.verdict == "voit"
    assert r.max_agl_m == 300
    assert r.reasons == [SPARSE]


def test_area_ctr_informational():
    r = ev([area(AreaKind.CTR, "EFHK CTR")])
    assert r.verdict == "voit"
    assert r.reasons[0] == "EFHK CTR – noudata UAS-vyöhykkeen ehtoja"


def test_area_ctr_covered_by_uas_zone():
    r = ev([area(AreaKind.CTR, "EFHK CTR"), area(AreaKind.UAS_ALLOWING, "Kenttä")])
    assert r.verdict == "voit"
    assert not any("Lennonjohtoalue" in s for s in r.reasons)
    assert "EFHK CTR – noudata UAS-vyöhykkeen ehtoja" in r.reasons
    assert "Salliva UAS-vyöhyke Kenttä – noudata kentän sääntöjä" in r.reasons


def test_area_rmz_info():
    r = ev([area(AreaKind.RMZ, "RMZ1")])
    assert r.verdict == "voit"
    assert r.reasons == ["RMZ RMZ1 – aktiivista liikennettä, erityistä varovaisuutta", SPARSE]


def test_area_uas_restrictive_inside():
    # a zone that needs permission is a "no" by default; the reason says permission makes it possible
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z1", uas_max=50)])
    assert r.verdict == "ei"
    assert r.max_agl_m == 50
    assert r.reasons[0] == RESTRICTIVE_Z1


RESTRICTIVE_Z1 = "Rajoittava UAS-vyöhyke Z1 – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää"


def test_area_uas_restrictive_inside_an_allowing_zone_is_check():
    # Traficom's restrictive zones exempt model-flying sites / allowing zones: follow that field's rules
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z1"), area(AreaKind.UAS_ALLOWING, "Kenttä")])
    assert r.verdict == "tarkista"
    assert RESTRICTIVE_Z1 in r.reasons


def test_area_uas_prohibiting_inside():
    r = ev([area(AreaKind.UAS_PROHIBITING, "Z2")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltävä UAS-vyöhyke Z2"


def test_area_uas_allowing_inside():
    r = ev([area(AreaKind.UAS_ALLOWING, "Z3")])
    assert r.verdict == "voit"
    assert r.reasons == ["Salliva UAS-vyöhyke Z3 – noudata kentän sääntöjä", SPARSE]


def test_area_profile_not_allowed():
    r = ev(profile=Profile("sil16", "rocket"), density=DensityCell("g", 1000))
    assert r.verdict == "ei"
    assert r.reasons[0] == "Ei sallittu tällä alueella (SIL16 · rocket)"
    assert r.max_agl_m is None and r.max_kg is None


def test_area_outside_is_ignored():
    far = _sq(cx=LON + _lon_m(3000))
    r = ev([area(AreaKind.P, "EFP9", geom=far)])
    assert r.verdict == "voit"
    assert r.nearest_limit.kind == "P"


# --- extras ---

def test_worst_wins():
    r = ev([area(AreaKind.D, "EFD1"), area(AreaKind.P, "EFP1")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltoalue EFP1"
    assert "Vaara-alue EFD1 – ei rajoita lennättämistä" in r.reasons


def test_allowing_zone_does_not_override_p():
    r = ev([area(AreaKind.UAS_ALLOWING, "Z3"), area(AreaKind.P, "EFP1")])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltoalue EFP1"


def test_stale_required_never_voit():
    r = ev(stale={"uas"})
    assert r.verdict == "tarkista"
    assert r.reasons[0] == "Tieto puuttuu tai vanhentunut: uas"
    assert r.stale == ["uas"]


def test_stale_lists_sorted_and_ei_not_lifted():
    r = ev([area(AreaKind.P, "EFP1")], stale={"population", "airspace"})
    assert r.verdict == "ei"
    assert r.stale == ["airspace", "population"]
    assert "Tieto puuttuu tai vanhentunut: airspace" in r.reasons


def test_traffic_none_does_not_downgrade():
    r = ev(traffic=None)
    assert r.verdict == "voit"
    assert r.traffic_available is False
    assert r.traffic_near == []


def test_traffic_near_filter():
    near_low = Aircraft("a1", "OH-ABC", LAT + 0.05, LON, 2000, 90, 0, 1)
    near_high = Aircraft("a2", "FIN1", LAT + 0.05, LON, 30000, 400, 0, 1)
    far = Aircraft("a3", "OH-XYZ", LAT + 0.5, LON, 1000, 90, 0, 1)
    r = ev(traffic=[near_low, near_high, far])
    assert r.verdict == "voit"
    assert r.traffic_available is True
    assert r.traffic_near == [near_low]


def test_announcements_near_filter():
    def ann(i, start_h, end_h, dlat, radius=0):
        return Announcement(i, NOW + timedelta(hours=start_h), NOW + timedelta(hours=end_h),
                            LAT + dlat, LON, 100, radius, "t", "d")
    active = ann("a", -1, 1, 0.05)
    soon = ann("b", 20, 22, 0.05)
    later = ann("c", 30, 32, 0.05)
    past = ann("d", -5, -1, 0.05)
    far = ann("e", -1, 1, 0.2)  # ~22 km
    far_big = ann("f", -1, 1, 0.2, radius=15_000)
    r = ev(ann=[active, soon, later, past, far, far_big])
    assert r.verdict == "voit"
    assert [a.id for a in r.announcements_near] == ["a", "b", "f"]


def test_tsa_msl_floor_converted():
    r = ev([area(AreaKind.TSA, "TSA3", floor=Alt(600, "MSL"))], terrain=520)
    assert r.verdict == "tarkista"
    assert r.max_agl_m == 80
    assert r.reasons[0] == "TSA TSA3 alaraja 80 m – max 80 m"


def test_missing_terrain_msl_area_tarkista():
    r = ev([area(AreaKind.TSA, "TSA4", floor=Alt(2000, "MSL"))], terrain=None)
    assert r.verdict == "tarkista"
    assert r.reasons[0] == "Maaston korkeus puuttuu – TSA4"


def test_area_floor_above_max_ignored_for_p():
    r = ev([area(AreaKind.P, "EFP2", floor=Alt(500, "AGL"))])
    assert r.verdict == "voit"
    assert r.nearest_limit is None


def test_boundary_tolerance_inside():
    edge = LON + DLON
    r = evaluate(LAT, edge + _lon_m(5), RC, ctx([area(AreaKind.P, "EFP1")]))
    assert r.verdict == "ei"


def test_nearest_limit_tsa_west():
    geom = box(LON - _lon_m(2800) - 0.05, LAT - 0.05, LON - _lon_m(2800), LAT + 0.05)
    r = ev([area(AreaKind.TSA, "TSA1", geom=geom), area(AreaKind.RMZ, "R", geom=_sq(cx=LON + _lon_m(500)))])
    assert r.verdict == "voit"
    nl = r.nearest_limit
    assert isinstance(nl, NearestLimit)
    assert (nl.name, nl.kind, nl.bearing) == ("TSA1", "TSA", "W")
    assert nl.distance_m == pytest.approx(2800, abs=30)


def test_density_none_treated_dense():
    r = ev(density=None)
    assert r.max_agl_m == 120 and r.max_kg == 1.5
    assert "Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja" in r.reasons


def test_open_a3_note_and_label():
    p = Profile("open", "drone", "A3", "C3")
    r = ev([area(AreaKind.P, "EFP1")], profile=p)
    assert r.verdict == "ei"
    assert r.reasons[-1].startswith("A3:")


def test_home_dense_fpv():
    r = ev(profile=Profile("sil16", "multirotor_fpv"), density=DensityCell("g", 1200))
    assert r.verdict == "voit"
    assert r.max_agl_m == 120 and r.max_kg == 1.5 and r.observer_above_m == 50
    assert r.reasons == [DENSE]
    assert r.density == DensityCell("g", 1200)


# --- CTR with UAS zones (design §11: CTR informational) ---

def test_area_ctr_zone_above_profile_max_ignored():
    r = ev([area(AreaKind.CTR, "EFHK CTR"),
            area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(500, "AGL"), uas_max=50)])
    assert r.verdict == "voit"
    assert r.max_agl_m == 300
    assert r.reasons == ["EFHK CTR – noudata UAS-vyöhykkeen ehtoja", SPARSE]


def test_ctr_with_unknown_activation_allowing_zone_is_info():
    r = ev([area(AreaKind.CTR, "EFHK CTR"), area(AreaKind.UAS_ALLOWING, "Z", activation="unknown")])
    assert r.verdict == "voit"
    assert r.reasons == ["EFHK CTR – noudata UAS-vyöhykkeen ehtoja",
                         "Salliva UAS-vyöhyke Z – noudata kentän sääntöjä", SPARSE]


def test_unknown_allowing_zone_outside_ctr_is_neutral():
    r = ev([area(AreaKind.UAS_ALLOWING, "Z", activation="unknown")])
    assert r.verdict == "voit"
    assert r.reasons == ["Salliva UAS-vyöhyke Z – noudata kentän sääntöjä", SPARSE]


# --- design §11: CTR informational, raised-floor UAS zones lower max ---

FPV = Profile("sil16", "multirotor_fpv")  # dense: max 120
HOME_DENSE = DensityCell("g", 1200)
CTR_INFO = "EFJY CTR – noudata UAS-vyöhykkeen ehtoja"


def test_ctr_alone_is_info_only():
    r = ev([area(AreaKind.CTR, "EFJY CTR")])
    assert r.verdict == "voit"
    assert r.max_agl_m == 300
    assert r.reasons == [CTR_INFO, SPARSE]


def test_ctr_above_profile_max_ignored():
    r = ev([area(AreaKind.CTR, "EFJY CTR", floor=Alt(400, "AGL"))])
    assert r.verdict == "voit"
    assert r.reasons == [SPARSE]


def test_home_like_raised_floor_restrictive_zone():
    name = "UAS-ilmatilavyöhyke C Jyväskylä"
    r = ev([area(AreaKind.CTR, "EFJY CTR", ceiling=Alt(609.6, "MSL")),
            area(AreaKind.UAS_RESTRICTIVE, name, floor=Alt(120, "AGL"))],
           profile=FPV, density=HOME_DENSE, terrain=150.0)
    assert r.verdict == "voit"
    assert r.max_agl_m == 120
    assert r.reasons[:2] == [
        CTR_INFO,
        f"Rajoittava UAS-vyöhyke {name} – alaraja 120 m, max 120 m",
    ]


@pytest.mark.parametrize("floor", [5, 10])
def test_prohibiting_zone_low_floor_still_ei(floor):
    r = ev([area(AreaKind.CTR, "EFJY CTR"),
            area(AreaKind.UAS_PROHIBITING, "Z", floor=Alt(floor, "AGL"))])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltävä UAS-vyöhyke Z"
    assert not any("alaraja" in s for s in r.reasons)


def test_prohibiting_zone_raised_floor_lowers_max():
    r = ev([area(AreaKind.UAS_PROHIBITING, "Z", floor=Alt(11, "AGL"))])
    assert r.verdict == "voit"
    assert r.max_agl_m == 11
    assert r.reasons == ["Kieltävä UAS-vyöhyke Z – alaraja 11 m, max 11 m", SPARSE]


def test_raised_floor_msl_unknown_terrain_tarkista():
    r = ev([area(AreaKind.CTR, "EFJY CTR"),
            area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(250, "MSL"))], terrain=None)
    assert r.verdict == "tarkista"
    assert r.reasons[0] == "Maaston korkeus puuttuu – Z"


def test_raised_floor_msl_known_terrain_lowers_max():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(250, "MSL"))], terrain=150.0)
    assert r.verdict == "voit"
    assert r.max_agl_m == pytest.approx(100)
    assert "Rajoittava UAS-vyöhyke Z – alaraja 100 m, max 100 m" \
        in r.reasons


def test_two_raised_floor_zones_lowest_wins():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "A", floor=Alt(60, "AGL")),
            area(AreaKind.UAS_PROHIBITING, "B", floor=Alt(40, "AGL"))])
    assert r.verdict == "voit"
    assert r.max_agl_m == 40
    assert r.reasons == [
        "Rajoittava UAS-vyöhyke A – alaraja 60 m, max 60 m",
        "Kieltävä UAS-vyöhyke B – alaraja 40 m, max 40 m",
        SPARSE,
    ]


def test_raised_floor_unknown_activation_still_lowers_max():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(60, "AGL"), activation="unknown")])
    assert r.verdict == "voit"
    assert r.max_agl_m == 60


def test_restrictive_zone_sfc_unchanged():
    r = ev([area(AreaKind.CTR, "EFJY CTR"), area(AreaKind.UAS_RESTRICTIVE, "Z", uas_max=50)])
    assert r.verdict == "ei"
    assert r.max_agl_m == 50
    assert r.reasons[0] == "Rajoittava UAS-vyöhyke Z – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää"
    assert CTR_INFO in r.reasons


# --- fix round 1 (§11 review) ---

def test_ctr_not_nearest_limit():
    ctr = box(LON - _lon_m(300) - 0.05, LAT - 0.05, LON - _lon_m(300), LAT + 0.05)
    zone = box(LON + _lon_m(800), LAT - 0.05, LON + _lon_m(800) + 0.05, LAT + 0.05)
    r = ev([area(AreaKind.CTR, "EFJY CTR", geom=ctr), area(AreaKind.UAS_PROHIBITING, "Z", geom=zone)])
    nl = r.nearest_limit
    assert (nl.name, nl.kind, nl.bearing) == ("Z", "UAS_PROHIBITING", "E")
    assert nl.distance_m == pytest.approx(800, abs=30)


def test_raised_floor_just_above_max_ignored():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(125, "AGL"))],
           profile=FPV, density=HOME_DENSE)
    assert r.verdict == "voit"
    assert r.max_agl_m == 120
    assert not any("alaraja" in s for s in r.reasons)


def test_raised_floor_margin_above_max_ignored():
    r = ev([area(AreaKind.UAS_PROHIBITING, "Z", floor=Alt(130, "AGL"))],
           profile=FPV, density=HOME_DENSE)
    assert r.verdict == "voit"
    assert r.max_agl_m == 120
    assert r.reasons == [DENSE]


def test_tsa_floor_just_above_max_ignored():
    r = ev([area(AreaKind.TSA, "TSA1", floor=Alt(305, "AGL"))])
    assert r.verdict == "voit"
    assert r.max_agl_m == 300
    assert not any("TSA1" in s for s in r.reasons)


def test_tsa_floor_below_max_caps_at_floor():
    r = ev([area(AreaKind.TSA, "TSA1", floor=Alt(295, "AGL"))])
    assert r.verdict == "tarkista"
    assert r.max_agl_m == 295
    assert r.reasons[0] == "TSA TSA1 alaraja 295 m – max 295 m"


def test_tsa_floor_just_below_max_is_nearest_limit():
    geom = box(LON + _lon_m(800), LAT - 0.05, LON + _lon_m(800) + 0.05, LAT + 0.05)
    r = ev([area(AreaKind.TSA, "TSA1", floor=Alt(295, "AGL"), geom=geom)])
    assert r.nearest_limit.name == "TSA1"


def test_raised_floor_below_11_uses_section_6_2_row():
    r = ev([area(AreaKind.UAS_PROHIBITING, "Z", floor=Alt(10.5, "AGL"))])
    assert r.verdict == "ei"
    assert r.reasons[0] == "Kieltävä UAS-vyöhyke Z"
    assert not any("alaraja" in s for s in r.reasons)


def test_ctr_missing_terrain_no_tarkista():
    r = ev([area(AreaKind.CTR, "EFJY CTR", ceiling=Alt(609.6, "MSL"))], terrain=None)
    assert r.verdict == "voit"
    assert r.reasons == [CTR_INFO, SPARSE]


def test_ctr_msl_floor_missing_terrain_silent():
    r = ev([area(AreaKind.CTR, "EFJY CTR", floor=Alt(300, "MSL"))], terrain=None)
    assert r.verdict == "voit"
    assert r.reasons == [SPARSE]


def test_raised_floor_at_eff_max():
    r = ev([area(AreaKind.UAS_PROHIBITING, "Z", floor=Alt(120, "AGL"))],
           profile=FPV, density=HOME_DENSE)
    assert r.verdict == "voit"
    assert r.max_agl_m == 120


def test_raised_floor_50_gives_max_50():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(50, "AGL"))],
           profile=FPV, density=HOME_DENSE)
    assert r.verdict == "voit"
    assert r.max_agl_m == 50


def test_raised_floor_control_line_reports_max():
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(20, "AGL"))],
           profile=Profile("sil16", "control_line"))
    assert r.verdict == "voit"
    assert r.max_agl_m == 20


@pytest.mark.parametrize("allowing_ceiling,expected", [(80, 60), (30, 30)])
def test_raised_floor_with_allowing_and_tsa_min_of_all(allowing_ceiling, expected):
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(60, "AGL")),
            area(AreaKind.UAS_ALLOWING, "K", ceiling=Alt(allowing_ceiling, "AGL")),
            area(AreaKind.TSA, "T", floor=Alt(70, "AGL"))])
    assert r.verdict == "tarkista"  # TSA row
    assert r.max_agl_m == expected


@pytest.mark.parametrize("uas_max", [200, 20])
def test_raised_floor_restrictive_ignores_uas_max(uas_max):
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", floor=Alt(60, "AGL"), uas_max=uas_max)])
    assert r.verdict == "voit"
    assert r.max_agl_m == 60


# --- aircraft weight (SIL16): over the density-dependent limit → ei ---

def test_weight_over_dense_limit_ei():
    r = ev([], profile=Profile("sil16", "multirotor_fpv", mass_kg=2.0), density=HOME_DENSE)
    assert r.verdict == "ei"
    assert r.reasons[0] == "Paino 2 kg ylittää sallitun 1,5 kg (tiheästi asuttu)"


def test_weight_within_sparse_limit_voit():
    r = ev([], profile=Profile("sil16", "multirotor_fpv", mass_kg=2.0))
    assert r.verdict == "voit"
    assert r.max_kg == 5.0


def test_weight_at_limit_ok():
    r = ev([], profile=Profile("sil16", "multirotor_fpv", mass_kg=1.5), density=HOME_DENSE)
    assert r.verdict == "voit"


def test_weight_over_sparse_limit_ei():
    r = ev([], profile=Profile("sil16", "rc", mass_kg=12.5))
    assert r.verdict == "ei"
    assert r.reasons[0] == "Paino 12,5 kg ylittää sallitun 10 kg (haja-asutusalue)"


def test_weight_unknown_density_uses_dense_limit():
    r = ev([], profile=Profile("sil16", "multirotor_fpv", mass_kg=2.0), density=None)
    assert r.verdict == "ei"


# --- open A3: 150 m from residential/commercial/recreational areas → not in densely populated areas ---

def test_a3_dense_ei():
    r = ev([], profile=Profile("open", "drone", "A3", "C3"), density=HOME_DENSE)
    assert r.verdict == "ei"
    assert r.reasons[0] == ("A3 ei sallittu tiheästi asutulla alueella – "
                            "vähintään 150 m asuin-, liike-, teollisuus- ja virkistysalueista")
    assert r.max_agl_m is None


def test_a3_unknown_density_ei():
    r = ev([], profile=Profile("open", "drone", "A3", "C3"), density=None)
    assert r.verdict == "ei"


def test_a3_sparse_voit_with_note():
    r = ev([], profile=Profile("open", "drone", "A3", "C3"))
    assert r.verdict == "voit"
    assert r.max_agl_m == 120
    assert any(s.startswith("A3:") for s in r.reasons)


def test_a1_dense_still_voit():
    r = ev([], profile=Profile("open", "drone", "A1", "C0"), density=HOME_DENSE)
    assert r.verdict == "voit"
