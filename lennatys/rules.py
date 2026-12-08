from lennatys.models import Limits, Profile
from lennatys.reasons import Reason

# aircraft -> (dense, elsewhere); each: (allowed, max_agl_m, max_kg)
SIL16 = {
    "free_flight": ((True, 120, 1.0), (True, 300, 1.0)),
    "control_line": ((True, None, 3.0), (True, None, 3.0)),
    "rc": ((True, 120, 1.5), (True, 300, 10.0)),
    "multirotor_fpv": ((True, 120, 1.5), (True, 120, 5.0)),
    "fixed_wing_fpv": ((True, 120, 1.5), (True, 120, 5.0)),
    "rocket": ((False, None, None), (True, 300, 1.0)),
}
FPV = {"multirotor_fpv", "fixed_wing_fpv"}
LINE_M = {"control_line": 25}
FPV_OBSERVER_ABOVE_M = 50  # SIL16 permit: FPV above 50 m needs an airspace observer
VLOS_EXCEPTION_NOTE = Reason("vlos_exception_note")

OPEN_MAX_AGL_M = 120
OPEN_CLASS_KG = {
    "C0": 0.25, "C1": 0.9, "C2": 4.0, "C3": 25.0, "C4": 25.0,
    "legacy25kg": 25.0, "legacy250": 0.25,
}
OPEN_SUBCATEGORY_CLASSES = {
    "A1": {"C0", "C1", "legacy250"},
    "A2": {"C2"},
    "A3": {"C3", "C4", "legacy25kg"},
}
A2_NOTE = Reason("a2_note")
A3_NOTE = Reason("a3_note")
A3_DENSE_REASON = Reason("a3_dense")


MAX_MASS_KG = 150


def validate_profile(profile: Profile) -> None:
    if profile.mass_kg is not None:
        if profile.rule_set != "sil16":
            raise ValueError("mass_kg is only for SIL16 (open category: the C class sets the mass)")
        if not 0 < profile.mass_kg <= MAX_MASS_KG:
            raise ValueError(f"mass_kg must be > 0 and ≤ {MAX_MASS_KG}")
    if profile.vlos_exception and not (profile.rule_set == "sil16" and profile.aircraft in FPV):
        raise ValueError("vlos_exception is only for SIL16 FPV aircraft")
    if profile.rule_set == "sil16":
        if profile.aircraft not in SIL16:
            raise ValueError(f"unknown SIL16 aircraft: {profile.aircraft}")
    elif profile.rule_set == "open":
        if profile.aircraft != "drone":
            raise ValueError("open category requires aircraft 'drone'")
        if profile.subcategory not in OPEN_SUBCATEGORY_CLASSES:
            raise ValueError("open category requires subcategory A1, A2 or A3")
        if profile.uas_class not in OPEN_SUBCATEGORY_CLASSES[profile.subcategory]:
            raise ValueError(
                f"class {profile.uas_class} not valid for {profile.subcategory}"
            )
    else:
        raise ValueError(f"unknown rule set: {profile.rule_set}")


def profile_limits(profile: Profile, dense: bool) -> Limits:
    validate_profile(profile)
    if profile.rule_set == "sil16":
        allowed, agl, kg = SIL16[profile.aircraft][0 if dense else 1]
        if profile.vlos_exception:  # no observer: stay at or below the observer limit
            return Limits(allowed=allowed, max_agl_m=min(agl, FPV_OBSERVER_ABOVE_M), max_kg=kg,
                          note_reasons=(VLOS_EXCEPTION_NOTE,))
        return Limits(
            allowed=allowed,
            max_agl_m=agl,
            max_kg=kg,
            observer_above_m=FPV_OBSERVER_ABOVE_M if profile.aircraft in FPV else None,
            line_m=LINE_M.get(profile.aircraft),
        )
    if profile.subcategory == "A3" and dense:
        # A3 must stay 150 m from residential/commercial/industrial/recreational areas;
        # a densely populated 1 km cell (≥ 800 residents) is treated as such an area.
        return Limits(allowed=False, max_agl_m=None, max_kg=OPEN_CLASS_KG[profile.uas_class],
                      not_allowed_reason=A3_DENSE_REASON)
    notes = {"A2": (A2_NOTE,), "A3": (A3_NOTE,)}.get(profile.subcategory, ())
    return Limits(
        allowed=True,
        max_agl_m=OPEN_MAX_AGL_M,
        max_kg=OPEN_CLASS_KG[profile.uas_class],
        note_reasons=notes,
    )
