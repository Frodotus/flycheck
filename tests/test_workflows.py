"""GitHub Actions workflows: valid YAML, minimal permissions, per-workflow concurrency,
publish credentials mapped to the env names lennatys.build.publish reads."""

import re
from pathlib import Path

import pytest
import yaml

WF = Path(__file__).parent.parent / ".github" / "workflows"
FILES = sorted(WF.glob("*.yml"))
DATA = [WF / "data-hourly.yml", WF / "data-daily.yml", WF / "data-monthly.yml"]
KNOWN_SECRETS = {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"}


def load(p):
    return yaml.safe_load(p.read_text(encoding="utf-8"))


def on(d):
    return d.get("on", d.get(True))


def test_expected_workflows_exist():
    assert {p.name for p in FILES} >= {"ci.yml", "data-hourly.yml", "data-daily.yml", "data-monthly.yml",
                                       "deploy-app.yml", "deploy-worker.yml"}


@pytest.mark.parametrize("p", FILES, ids=lambda p: p.name)
def test_minimal_permissions_and_pinned_actions(p):
    d = load(p)
    assert d["permissions"] == {"contents": "read"}
    for uses in re.findall(r"uses:\s*(\S+)", p.read_text()):
        assert re.fullmatch(r"[\w./-]+@v\d+", uses), uses


@pytest.mark.parametrize("p", FILES, ids=lambda p: p.name)
def test_only_documented_secrets(p):
    assert set(re.findall(r"secrets\.(\w+)", p.read_text())) <= KNOWN_SECRETS


@pytest.mark.parametrize("p", DATA, ids=lambda p: p.name)
def test_data_workflows_own_group_and_publish(p):
    d = load(p)
    assert d["concurrency"] == {"group": p.stem, "cancel-in-progress": False}
    assert "schedule" in on(d) and "workflow_dispatch" in on(d)
    text = p.read_text()
    assert "lennatys.build.pull" in text and "--no-legacy" in text
    assert "python -m lennatys.build.publish --data data-out --target r2" in text
    only = re.search(r"build --out data-out --no-legacy --only (\S+)", text)
    want = only.group(1) if only else "landuse,powerlines,population"  # monthly: the pbf/population sets
    assert "publish --data data-out --target r2 --only " + want in text
    for env in ("R2_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", "R2_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
                "R2_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}"):
        assert env in text
    assert text.index("lennatys.build.pull") < text.index("--no-legacy") < text.index("build.publish")


def test_data_sets_per_schedule():
    assert "--only uas" in (WF / "data-hourly.yml").read_text()
    assert "--only airspace,aerial,aerodromes,obstacles" in (WF / "data-daily.yml").read_text()
    m = (WF / "data-monthly.yml").read_text()
    assert "publish --data data-out --target r2 --only landuse,powerlines,population" in m
    assert "finland-latest.osm.pbf" in m and "--population" in m and "--pbf" in m and not re.search(r"run: .*lennatys.build --.*--only", m)


def test_deploy_app_tests_before_deploy_and_pins_wrangler():
    app = (WF / "deploy-app.yml").read_text()
    assert app.index("npm test") < app.index("pages deploy") and re.search(r"wrangler@\d+\.\d+\.\d+ pages", app)


def test_deploys_use_wrangler_with_cloudflare_secrets():
    app = (WF / "deploy-app.yml").read_text()
    assert "pages deploy frontend/dist --project-name flycheck" in app and "frontend/**" in app
    wk = (WF / "deploy-worker.yml").read_text()
    assert "wrangler deploy" in wk and "worker/**" in wk
