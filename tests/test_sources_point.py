import json
from pathlib import Path


from lennatys.models import DensityCell
from lennatys.sources.population import parse_wfs_cell

FIX = Path(__file__).parent / "fixtures"


def _b(name):
    return (FIX / name).read_bytes()


HOME = (61.4978000, 23.7610000)


def test_wfs_home_cell():
    c = parse_wfs_cell(_b("wfs_cell.json"), *HOME)
    assert c == DensityCell("1kmN6822E0327", 1200)


def test_wfs_empty_is_zero():
    assert parse_wfs_cell(_b("wfs_empty.json"), *HOME) == DensityCell("1kmN6822E0327", 0)


def test_wfs_hidden_cell_is_zero():
    d = json.loads(_b("wfs_cell.json"))
    d["features"][0]["properties"]["vaesto"] = -1
    assert parse_wfs_cell(json.dumps(d).encode(), *HOME).residents == 0
    del d["features"][0]["properties"]["vaesto"]
    assert parse_wfs_cell(json.dumps(d).encode(), *HOME).residents == 0


