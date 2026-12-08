import pytest

from lennatys.models import Profile
from lennatys.rules import profile_limits, validate_profile

ROWS = [
    ("free_flight", True, True, 120, 1.0),
    ("free_flight", False, True, 300, 1.0),
    ("control_line", True, True, None, 3.0),
    ("control_line", False, True, None, 3.0),
    ("rc", True, True, 120, 1.5),
    ("rc", False, True, 300, 10.0),
    ("multirotor_fpv", True, True, 120, 1.5),
    ("multirotor_fpv", False, True, 120, 5.0),
    ("fixed_wing_fpv", True, True, 120, 1.5),
    ("fixed_wing_fpv", False, True, 120, 5.0),
    ("rocket", True, False, None, None),
    ("rocket", False, True, 300, 1.0),
]


@pytest.mark.parametrize("aircraft,dense,allowed,agl,kg", ROWS)
def test_sil16_rows(aircraft, dense, allowed, agl, kg):
    lim = profile_limits(Profile("sil16", aircraft), dense)
    assert (lim.allowed, lim.max_agl_m, lim.max_kg) == (allowed, agl, kg)


def test_control_line_line_length():
    assert profile_limits(Profile("sil16", "control_line"), True).line_m == 25


@pytest.mark.parametrize("a", ["multirotor_fpv", "fixed_wing_fpv"])
def test_fpv_observer_50(a):
    assert profile_limits(Profile("sil16", a), False).observer_above_m == 50
    assert profile_limits(Profile("sil16", "rc"), False).observer_above_m is None


def test_open_a3_note():
    lim = profile_limits(Profile("open", "drone", "A3", "C3"), False)
    assert "A3: pidä 150 m etäisyys asuin-, liike-, teollisuus- ja virkistysalueisiin" in lim.notes
    assert (lim.allowed, lim.max_agl_m, lim.max_kg, lim.observer_above_m) == (True, 120, 25.0, None)


@pytest.mark.parametrize("sub,cls,kg", [
    ("A1", "C0", 0.25), ("A1", "C1", 0.9), ("A1", "legacy250", 0.25),
    ("A2", "C2", 4.0), ("A3", "C4", 25.0), ("A3", "legacy25kg", 25.0),
])
def test_open_weights(sub, cls, kg):
    lim = profile_limits(Profile("open", "drone", sub, cls), False)  # weights do not depend on density
    assert lim.max_kg == kg and lim.max_agl_m == 120


@pytest.mark.parametrize("p", [
    Profile("open", "rocket"),
    Profile("open", "drone", "A1", "C3"),
    Profile("open", "drone"),
    Profile("sil16", "unknown"),
])
def test_invalid_combos_raise(p):
    with pytest.raises(ValueError):
        validate_profile(p)
    with pytest.raises(ValueError):
        profile_limits(p, False)


# --- SIL16 FPV: VLOS (observer above 50 m) vs VLOS exception (no observer, max 50 m) ---

def test_fpv_vlos_default_keeps_120_and_observer():
    lim = profile_limits(Profile("sil16", "multirotor_fpv"), dense=False)
    assert lim.max_agl_m == 120 and lim.observer_above_m == 50


@pytest.mark.parametrize("aircraft", ["multirotor_fpv", "fixed_wing_fpv"])
@pytest.mark.parametrize("dense", [True, False])
def test_fpv_vlos_exception_caps_at_50(aircraft, dense):
    lim = profile_limits(Profile("sil16", aircraft, vlos_exception=True), dense=dense)
    assert lim.max_agl_m == 50
    assert lim.observer_above_m is None
    assert "VLOS-poikkeus: FPV ilman tarkkailijaa enintään 50 m" in lim.notes


@pytest.mark.parametrize("p", [Profile("sil16", "rc", vlos_exception=True),
                               Profile("open", "drone", "A1", "C0", vlos_exception=True)])
def test_vlos_exception_only_for_sil16_fpv(p):
    with pytest.raises(ValueError):
        validate_profile(p)


@pytest.mark.parametrize("mass", [0, -1, 1000])
def test_mass_out_of_range_rejected(mass):
    with pytest.raises(ValueError):
        validate_profile(Profile("sil16", "rc", mass_kg=mass))


def test_mass_only_for_sil16():
    with pytest.raises(ValueError):
        validate_profile(Profile("open", "drone", "A1", "C0", mass_kg=0.2))


def test_a2_note():
    lim = profile_limits(Profile("open", "drone", "A2", "C2"), True)
    assert "A2: vähintään 30 m sivullisiin ihmisiin (hidas tila 5 m)" in lim.notes
    assert lim.allowed and lim.max_agl_m == 120
