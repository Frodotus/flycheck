import pytest

from lennatys.models import AreaKind, Profile
from lennatys.reasons import CODES, Reason, render
from tests.test_verdict import area, ev

R = Reason
CASES = [
    (R("not_allowed", {"rule_set": "sil16", "aircraft": "rocket", "subcategory": None, "uas_class": None}), "Ei sallittu tällä alueella (SIL16 · rocket)"),
    (R("a3_dense"), "A3 ei sallittu tiheästi asutulla alueella – "
                    "vähintään 150 m asuin-, liike-, teollisuus- ja virkistysalueista"),
    (R("a3_landuse_inside", {"land_kind": "recreational", "name": None}),
     "Virkistysalue – olet alueella, A3 vaatii 150 m etäisyyden"),
    (R("a3_landuse_near", {"land_kind": "residential", "name": "Väinölä", "distance_m": 90.2}),
     "Asuinalue Väinölä 90 m – A3 vaatii 150 m etäisyyden"),
    (R("a3_landuse_near", {"land_kind": "commercial", "name": None, "distance_m": 1234}),
     "Liikealue 1,2 km – A3 vaatii 150 m etäisyyden"),
    (R("weight_over", {"mass_kg": 2.0, "limit_kg": 1.5, "dense": True}),
     "Paino 2 kg ylittää sallitun 1,5 kg (tiheästi asuttu)"),
    (R("weight_over", {"mass_kg": 12.0, "limit_kg": 10.0, "dense": False}),
     "Paino 12 kg ylittää sallitun 10 kg (haja-asutusalue)"),
    (R("temp_unreadable_area", {"name": "Hullo"}),
     "Väliaikainen alue Hullo – aluetta ei voitu lukea, tarkista NOTAM"),
    (R("temp_becoming", {"name": "EFR9", "start": "2026-12-08T08:00:00Z"}),
     "Väliaikainen alue EFR9 aktivoitumassa 8.12. 10:00"),
    (R("temp_becoming", {"name": "EFR9", "start": None}), "Väliaikainen alue EFR9 aktivoitumassa"),
    (R("ctr_info", {"name": "EFJY CTR"}), "EFJY CTR – noudata UAS-vyöhykkeen ehtoja"),
    (R("terrain_missing", {"name": "Z"}), "Maaston korkeus puuttuu – Z"),
    (R("tsa_becoming", {"name": "EFTSAM58"}), "TSA EFTSAM58 aktivoitumassa – tarkista ennen lentoa"),
    (R("uas_raised_floor", {"kind": "UAS_RESTRICTIVE", "name": "Z", "floor_m": 40.4, "max_m": 40.4}),
     "Rajoittava UAS-vyöhyke Z – vain vyöhykkeen ehdoilla/luvalla – alaraja 40 m, max 40 m"),
    (R("uas_raised_floor", {"kind": "UAS_PROHIBITING", "name": "Z", "floor_m": 30, "max_m": 30}),
     "Kieltävä UAS-vyöhyke Z – alaraja 30 m, max 30 m"),
    (R("prohibited", {"name": "EFP1"}), "Kieltoalue EFP1"),
    (R("temp_unknown", {"name": "Z1"}), "Väliaikainen alue Z1 – aktiivisuus ei tiedossa, tarkista NOTAM"),
    (R("temp_r", {"name": "EFR1919"}), "Väliaikainen rajoitusalue EFR1919"),
    (R("temp_d", {"name": "EFD1"}), "Väliaikainen vaara-alue EFD1 – ei rajoita lennättämistä"),
    (R("temp_other", {"name": "L"}), "Väliaikainen alue L – tarkista NOTAM"),
    (R("r_unknown", {"name": "EFR1"}), "Rajoitusalue EFR1 – tarkista aktivointi (NOTAM)"),
    (R("r_inactive", {"name": "EFR1", "activity": "NOTAM"}), "Rajoitusalue EFR1 ei ole nyt aktiivinen"),
    (R("r_becoming", {"name": "EFR1"}), "Rajoitusalue EFR1 aktivoitumassa – tarkista ennen lentoa"),
    (R("r_area", {"name": "EFR1"}), "Rajoitusalue EFR1"),
    (R("d_area", {"name": "EFD1"}), "Vaara-alue EFD1 – ei rajoita lennättämistä"),
    (R("tsa_floor", {"name": "T", "floor_m": 50.0, "max_m": 50.0}), "TSA T alaraja 50 m – max 50 m"),
    (R("rmz", {"name": "M"}), "RMZ M – aktiivista liikennettä, erityistä varovaisuutta"),
    (R("uas_restrictive", {"name": "Z"}), "Rajoittava UAS-vyöhyke Z – vain vyöhykkeen ehdoilla/luvalla"),
    (R("uas_prohibiting", {"name": "Z"}), "Kieltävä UAS-vyöhyke Z"),
    (R("uas_allowing", {"name": "Z"}), "Salliva UAS-vyöhyke Z – noudata kentän sääntöjä"),
    (R("unknown_area", {"kind": "NOTAM", "name": "Q"}), "NOTAM Q"),
    (R("temp_unreadable_list", {"names": ["a", "b"]}),
     "Väliaikaisia alueita ei voitu lukea: a, b – tarkista NOTAM"),
    (R("aerial_photo", {"name": "A"}),
     "Ilmakuvausrajoitusalue A – älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)"),
    (R("aerodrome_near", {"icao": "EFJY", "name": "JYVÄSKYLÄ", "distance_m": 2800}), "Lentopaikka EFJY JYVÄSKYLÄ 2,8 km"),
    (R("aerodrome_near", {"icao": None, "name": "X", "distance_m": 850.4}), "Lentopaikka X 850 m"),
    (R("stale_source", {"source": "uas"}), "Tieto puuttuu tai vanhentunut: uas"),
    (R("density_unknown"), "Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja"),
    (R("dense"), "Tiheästi asuttu (asukastiheyden perusteella)"),
    (R("sparse"), "Haja-asutusalue (asukastiheyden perusteella)"),
    (R("vlos_exception_note"), "VLOS-poikkeus: FPV ilman tarkkailijaa enintään 50 m"),
    (R("a2_note"), "A2: vähintään 30 m sivullisiin ihmisiin (hidas tila 5 m)"),
    (R("landuse_missing"), "Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse"),
    (R("a3_note"), "A3: pidä 150 m etäisyys asuin-, liike-, teollisuus- ja virkistysalueisiin"),
]


def test_render_fi_matches_legacy_strings():
    for reason, text in CASES:
        assert render(reason, "fi") == text
    assert {r.code for r, _ in CASES} == CODES


def test_name_with_braces_renders_literally():
    assert render(Reason("r_area", {"name": "X{0}%s"})) == "Rajoitusalue X{0}%s"


def test_to_json_and_hashable():
    r = Reason("r_area", {"name": "X"})
    assert r.to_json() == {"code": "r_area", "params": {"name": "X"}}
    assert hash(r) == hash(Reason("r_area", {"name": "X"}))


def test_unknown_code_and_lang_raise():
    with pytest.raises(KeyError):
        render(Reason("nope"))
    with pytest.raises(ValueError):
        render(Reason("dense"), "xx")


@pytest.mark.parametrize("kinds,profile", [
    ([AreaKind.P], Profile("sil16", "rc")),
    ([AreaKind.R, AreaKind.D, AreaKind.TSA, AreaKind.RMZ], Profile("sil16", "rc")),
    ([AreaKind.UAS_RESTRICTIVE, AreaKind.UAS_ALLOWING, AreaKind.CTR], Profile("sil16", "rc")),
    ([], Profile("sil16", "rocket")),
    ([], Profile("sil16", "multirotor_fpv", vlos_exception=True)),
    ([], Profile("open", "drone", "A3", "C3")),
    ([], Profile("open", "drone", "A2", "C2")),
])
def test_evaluate_reason_codes_parallel(kinds, profile):
    result = ev([area(k, f"N{i}") for i, k in enumerate(kinds)], profile=profile)
    assert result.reason_codes
    assert [render(r) for r in result.reason_codes] == result.reasons


NAME_ONLY = {"unknown_area"}  # "{kind} {name}" is identical in every language


def test_every_code_has_fi_and_en():
    from lennatys import reasons
    assert set(reasons._FI) == CODES
    assert set(reasons._EN) == CODES
    for reason, fi in CASES:
        en = render(reason, "en")
        assert en
        if reason.code not in NAME_ONLY:
            assert en != fi, reason.code


def test_render_en_examples():
    assert render(R("weight_over", {"mass_kg": 2.0, "limit_kg": 1.5, "dense": True}), "en") == \
        "Weight 2 kg exceeds the 1.5 kg limit (densely populated)"
    assert render(R("aerodrome_near", {"icao": "EFJY", "name": "JYVÄSKYLÄ", "distance_m": 2800}), "en") == \
        "Aerodrome EFJY JYVÄSKYLÄ 2.8 km"
    assert render(R("stale_source", {"source": "uas"}), "en") == "Data missing or outdated: uas"
    assert render(R("a3_landuse_near", {"land_kind": "residential", "name": "Väinölä", "distance_m": 90}), "en") == \
        "Residential area Väinölä 90 m – A3 needs 150 m distance"


def test_unknown_lang_raises():
    with pytest.raises(ValueError):
        render(R("dense"), "sv")


def test_every_reason_built_in_verdict_has_a_code():
    import re
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent / "lennatys"
    pat = re.compile(r'rows\.append\(\("[^"]*",\s*f?"|info\.append\(f?"')
    for name in ("verdict.py", "rules.py"):
        assert not pat.findall((root / name).read_text()), name


def test_not_allowed_open_category_labels():
    p = {"rule_set": "open", "aircraft": "drone", "subcategory": "A3", "uas_class": "C3"}
    assert render(R("not_allowed", p), "fi") == "Ei sallittu tällä alueella (Avoin A3 · C3)"
    assert render(R("not_allowed", p), "en") == "Not allowed in this area (Open A3 · C3)"
    s = {"rule_set": "sil16", "aircraft": "rocket", "subcategory": None, "uas_class": None}
    assert render(R("not_allowed", s), "en") == "Not allowed in this area (SIL16 · rocket)"


def test_aerodrome_near_without_icao():
    p = {"icao": None, "name": "Halli", "distance_m": 850.4}
    assert render(R("aerodrome_near", p), "fi") == "Lentopaikka Halli 850 m"
    assert render(R("aerodrome_near", p), "en") == "Aerodrome Halli 850 m"


def test_temp_becoming_start_is_utc_z_and_renders_helsinki():
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo
    from lennatys.verdict import _becoming_reason
    a = area("TEMP_R", "EFR9")
    a = a.__class__(**{**a.__dict__, "start": datetime(2026, 12, 8, 10, 0, tzinfo=ZoneInfo("Europe/Helsinki"))})
    r = _becoming_reason(a)
    assert r.params["start"] == "2026-12-08T08:00:00Z"
    assert render(r, "fi") == "Väliaikainen alue EFR9 aktivoitumassa 8.12. 10:00"
    assert render(r, "en") == "Temporary area EFR9 activating 8 Dec 10:00 (Finnish time)"


def test_landuse_missing_en():
    assert render(R("landuse_missing"), "en") == \
        "Built-up area data missing – check the 150 m distance yourself"
