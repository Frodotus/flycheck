from shapely.geometry import box

from lennatys.models import Alt, Area, AreaKind
import dataclasses

from lennatys.context import build_context
from lennatys.jsonable import to_jsonable
from lennatys.multi import check_multi
from lennatys.reasons import edge_label
from tests.test_api import HOME, FakeStore, clock


def get(store, cats, spotter=True):
    """What the former /api/check/multi returned (the phone's engine mirrors check_multi)."""
    store = store or FakeStore()
    ids = list(dict.fromkeys(c.strip() for c in cats.split(",")))
    lat, lon = HOME["lat"], HOME["lon"]
    out = check_multi(lat, lon, ids, spotter, build_context(store, lat, lon, clock()))
    for row in out["rows"]:
        row["edges"] = [dataclasses.replace(e, name=edge_label(e, "fi")) for e in row["edges"]]
    return to_jsonable(out)


def test_multi_home_two_rows():
    j = get(None, "fpv_1_5,fpv_5")
    assert [r["category"] for r in j["rows"]] == ["fpv_1_5", "fpv_5"]
    a, b = j["rows"]
    assert a["verdict"] == "voit" and a["max_agl_m"] == 120 and a["reason"] is None
    assert b["verdict"] == "ei"
    assert b["reason"].startswith("Paino 5 kg ylittää sallitun 1,5 kg")
    assert j["place"]["dense"] is True and j["place"]["density"]["residents"] == 1200
    assert isinstance(a["edges"], list) and "nominal_max_m" in a


def test_multi_canonical_order():
    j = get(None, "fpv_5,fpv_1_5")
    assert [r["category"] for r in j["rows"]] == ["fpv_1_5", "fpv_5"]


def test_multi_spotter_off_caps_fpv_only():
    rows = {r["category"]: r for r in get(None, "fpv_1_5,rc_1_5", spotter=False)["rows"]}
    assert rows["fpv_1_5"]["max_agl_m"] == 50
    assert rows["rc_1_5"]["max_agl_m"] == 120


def test_multi_shared_reasons_intersection():
    ctr = Area("id-ctr", "EFTP CTR", AreaKind.CTR, box(23.7, 61.4, 23.9, 61.6),
               Alt(0, "SFC"), Alt(float("inf"), "UNL"), "openaip", "permanent")
    j = get(FakeStore(areas=[ctr]), "fpv_1_5,fpv_5")
    ctr_reason = "EFTP CTR – noudata UAS-vyöhykkeen ehtoja"
    assert ctr_reason in j["shared"]["reasons"]
    assert not any(r.startswith("Paino") for r in j["shared"]["reasons"])
    assert j["shared"]["verdict"] == "voit"
    assert any(r.startswith("Paino") for r in j["rows"][1]["reasons"])


def test_multi_stale_required_never_voit():
    j = get(FakeStore(stale=["uas"]), "fpv_1_5,rc_1_5")
    assert "uas" in j["shared"]["stale"]
    assert all(r["verdict"] != "voit" for r in j["rows"])
    assert j["shared"]["verdict"] == "tarkista"


def test_multi_single_context_fetch():
    class Counting(FakeStore):
        calls = {"density": 0, "terrain": 0, "traffic": 0}

        def density(self, lat, lon):
            self.calls["density"] += 1
            return super().density(lat, lon)

        def terrain(self, lat, lon):
            self.calls["terrain"] += 1
            return super().terrain(lat, lon)

        def traffic(self, lat, lon):
            self.calls["traffic"] += 1
            return super().traffic(lat, lon)

    store = Counting()
    get(store, "fpv_1_5,rc_1_5,a1_c0")
    assert store.calls == {"density": 1, "terrain": 1, "traffic": 1}


def test_multi_population_stale_never_voit():
    j = get(FakeStore(density=None), "fpv_1_5,rc_1_5")
    assert "population" in j["shared"]["stale"]
    assert all(r["verdict"] != "voit" for r in j["rows"])
    assert j["place"]["density"] is None


def test_multi_spotter_true_explicit():
    rows = {r["category"]: r for r in get(None, "fpv_1_5,rc_1_5", spotter=True)["rows"]}
    assert rows["fpv_1_5"]["max_agl_m"] == 120
    assert rows["rc_1_5"]["max_agl_m"] == 120


def test_multi_control_line_row_has_line_m():
    (row,) = get(None, "line_3")["rows"]
    assert row["line_m"] is not None and row["line_m"] > 0
    (rc,) = get(None, "rc_1_5")["rows"]
    assert rc["line_m"] is None


def test_multi_rows_carry_reason_codes():
    j = get(None, "fpv_1_5,fpv_5")
    for r in j["rows"]:
        assert len(r["reason_codes"]) == len(r["reasons"])
    a, b = j["rows"]
    assert a["reason_code"] is None
    assert b["reason_codes"][0] == {"code": "weight_over",
                                    "params": {"mass_kg": 5.0, "limit_kg": 1.5, "dense": True}}
    assert b["reason_code"] == b["reason_codes"][0]


def test_multi_shared_reason_codes():
    j = get(None, "fpv_1_5,fpv_5")
    assert j["shared"]["reasons"]
    assert len(j["shared"]["reason_codes"]) == len(j["shared"]["reasons"])
    assert all({"code", "params"} == set(c) for c in j["shared"]["reason_codes"])
