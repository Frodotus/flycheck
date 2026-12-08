import pytest

from lennatys.categories import CATEGORIES, FPV_CATEGORIES, nominal_max_m, profile_of
from lennatys.models import Profile


def test_categories_table_matches_spec():
    assert list(CATEGORIES) == ["fpv_1_5", "fpv_5", "wing_fpv_1_5", "wing_fpv_5", "rc_1_5", "rc_10",
                                "free_1", "line_3", "rocket_1", "a1_c0", "a1_c1", "a2_c2", "a3_c3"]
    assert CATEGORIES["fpv_5"][1] == Profile("sil16", "multirotor_fpv", mass_kg=5)
    assert CATEGORIES["a2_c2"][1] == Profile("open", "drone", "A2", "C2")
    assert FPV_CATEGORIES == {"fpv_1_5", "fpv_5", "wing_fpv_1_5", "wing_fpv_5"}


def test_profile_of_spotter():
    assert profile_of("fpv_1_5", False).vlos_exception is True
    assert profile_of("fpv_1_5", True).vlos_exception is False
    assert profile_of("rc_1_5", False).vlos_exception is False
    with pytest.raises(KeyError):
        profile_of("nope", True)


def test_nominal_max():
    assert nominal_max_m(profile_of("fpv_1_5", True)) == 120
    assert nominal_max_m(profile_of("fpv_1_5", False)) == 50
    assert nominal_max_m(profile_of("rc_1_5", True)) == 300
    assert nominal_max_m(profile_of("line_3", True)) == 25
    assert nominal_max_m(profile_of("a1_c0", True)) == 120
