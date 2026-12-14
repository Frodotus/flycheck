"""GitHub Actions workflows: valid YAML, minimal permissions, per-workflow concurrency,
publish credentials mapped to the env names lennatys.build.publish reads."""

import re
from pathlib import Path

import pytest
import yaml

WF = Path(__file__).parent.parent / ".github" / "workflows"
FILES = sorted(WF.glob("*.yml"))
DATA = [WF / "data-hourly.yml", WF / "data-daily.yml", WF / "data-monthly.yml"]
APPS = WF / "apps.yml"
APP_SECRETS = {"ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "PLAY_SERVICE_ACCOUNT_JSON", "IOS_CERTIFICATE",
               "IOS_CERTIFICATE_PASSWORD", "IOS_MOBILE_PROVISION", "APPLE_API_KEY_P8", "APPLE_API_KEY_ID",
               "APPLE_API_ISSUER", "MML_API_KEY"}
KNOWN_SECRETS = {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "CF_BEACON_TOKEN"} | APP_SECRETS


def load(p):
    return yaml.safe_load(p.read_text(encoding="utf-8"))


def on(d):
    return d.get("on", d.get(True))


def test_expected_workflows_exist():
    assert {p.name for p in FILES} >= {"ci.yml", "data-hourly.yml", "data-daily.yml", "data-monthly.yml",
                                       "deploy-app.yml", "deploy-worker.yml", "apps.yml"}


@pytest.mark.parametrize("p", FILES, ids=lambda p: p.name)
def test_minimal_permissions_and_pinned_actions(p):
    d = load(p)
    assert d["permissions"] == {"contents": "read"}
    for uses in re.findall(r"uses:\s*(\S+)", p.read_text()):
        # a major tag, or (apps.yml, as in Voultti) a full commit SHA with its version in a comment
        assert re.fullmatch(r"[\w./-]+@v\d+", uses) or re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", uses), uses
    for m in re.finditer(r"uses:\s*\S+@[0-9a-f]{40}(.*)", p.read_text()):
        assert re.fullmatch(r"\s+# v\d+(\.\d+)*", m.group(1)), m.group(0)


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
    only = re.search(r"build --out data-out --no-legacy (?:--pbf \S+ )?--only (\S+)", text)
    assert only, "every data job rebuilds only the sets it publishes"
    if not only.group(1).startswith('"$s"'):  # the daily job builds one set at a time (test_daily_sets_fail_alone)
        assert "publish --data data-out --target r2 --only " + only.group(1) in text
    for env in ("R2_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", "R2_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
                "R2_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}"):
        assert env in text
    assert text.index("lennatys.build.pull") < text.index("--no-legacy") < text.index("build.publish")


def test_data_sets_per_schedule():
    assert "--only uas" in (WF / "data-hourly.yml").read_text()
    assert "for s in airspace aerial aerodromes obstacles; do" in (WF / "data-daily.yml").read_text()
    m = (WF / "data-monthly.yml").read_text()
    assert "publish --data data-out --target r2 --only landuse,powerlines,population" in m
    # only its own sets: a failing daily source (aerial: 403 to GitHub's runners) must not hold these back
    assert "--pbf finland-latest.osm.pbf --only landuse,powerlines,population" in m


def test_daily_sets_fail_alone():
    """One failing source keeps its last good copy; the other sets still publish; the run still fails."""
    wf = yaml.safe_load((WF / "data-daily.yml").read_text())
    steps = wf["jobs"]["publish"]["steps"]
    build = next(s for s in steps if s.get("id") == "build")
    assert 'python -m lennatys.build --out data-out --no-legacy --only "$s"; then ok+=("$s"); else failed+=("$s"); fi' in build["run"]
    assert '>> "$GITHUB_OUTPUT"' in build["run"]
    pub = next(s for s in steps if "build.publish" in s.get("run", ""))
    assert pub["if"] == "steps.build.outputs.ok != ''"
    assert '--only "${{ steps.build.outputs.ok }}"' in pub["run"]
    fail = steps[steps.index(pub) + 1]
    assert fail["if"] == "steps.build.outputs.failed != ''" and "exit 1" in fail["run"]


def test_deploy_app_tests_before_deploy_and_pins_wrangler():
    app = (WF / "deploy-app.yml").read_text()
    assert app.index("npm test") < app.index("pages deploy") and re.search(r"wrangler@\d+\.\d+\.\d+ pages", app)


def test_deploys_use_wrangler_with_cloudflare_secrets():
    app = (WF / "deploy-app.yml").read_text()
    assert "pages deploy frontend/dist --project-name flycheck" in app and "frontend/**" in app
    wk = (WF / "deploy-worker.yml").read_text()
    assert "wrangler deploy" in wk and "worker/**" in wk


def steps_text(job):
    return "\n".join(str(s) for s in job["steps"])


def test_apps_triggers_and_jobs():
    d = load(APPS)
    t = on(d)
    assert set(t) == {"push", "pull_request", "workflow_dispatch"}
    for k in ("push", "pull_request"):
        assert set(t[k]["paths"]) >= {"apps/**", "frontend/**", "engine/**"}
    assert set(d["jobs"]) == {"app-android", "play-android", "testflight-ios"}
    assert d["jobs"]["app-android"]["if"].count("workflow_dispatch") == 1  # not built on a store dispatch
    assert set(on(d)["push"]["branches"]) == {"main"}
    assert set(on(d)["push"]["paths"]) >= {"lennatys/**", "pyproject.toml"}
    assert "refs/heads/main" not in d["jobs"]["app-android"]["if"]  # push and PR, not dispatch-only
    for name in ("play-android", "testflight-ios"):
        cond = d["jobs"][name]["if"]
        assert "refs/heads/main" in cond and "workflow_dispatch" in cond
    assert d["jobs"]["testflight-ios"]["runs-on"] == "macos-latest"


def test_apps_secrets_never_on_pull_requests_and_only_via_env():
    d = load(APPS)
    text = APPS.read_text()
    for line in text.splitlines():
        if "secrets." in line:  # only ever `NAME: ${{ secrets.X }}` in an env or with block
            assert re.fullmatch(r"\s*[\w-]+: \$\{\{ secrets\.\w+ \}\}", line), line
        assert not re.search(r"(echo|printf).*secrets\.", line)
    # fork PRs get no secrets: the PR job only runs for branches of this repository
    assert "github.event.pull_request.head.repo.full_name == github.repository" in d["jobs"]["app-android"]["if"]
    # a secret is read inside shell only through an env var, never interpolated into a run script
    for job in d["jobs"].values():
        for step in job["steps"]:
            assert "secrets." not in step.get("run", "")
    assert set(re.findall(r"secrets\.(\w+)", text)) == APP_SECRETS
    assert "pull_request" not in str({k: v.get("if") for k, v in d["jobs"].items() if k != "app-android"})


def test_apps_android_signing_and_versions():
    text = APPS.read_text()
    assert text.count("100000 + GITHUB_RUN_NUMBER") == 3
    assert "FLYCHECK_ANDROID_KEYSTORE: ${{ runner.temp }}/flycheck-android.p12" in text  # play-android
    assert text.count("FLYCHECK_ANDROID_KEYSTORE_PASSWORD: ${{ secrets.ANDROID_KEYSTORE_PASSWORD }}") == 2
    assert 'base64 -d > "$RUNNER_TEMP/flycheck-android.p12"' in text
    assert "android build --debug --apk --target aarch64" in text
    assert "android build --aab --target aarch64 --target x86_64" in text
    assert "versionCode" in text and "bundleVersion" in text
    assert "r0adkll/upload-google-play@e738b9dd8f2476ea806d921b64aacd24f34515a5 # v1.1.5" in text
    assert "packageName: fi.flycheck.app" in text and "track: internal" in text
    assert "if: steps.play.outputs.upload == 'true'" in text and "if: steps.asc.outputs.upload == 'true'" in text
    assert "data.flycheck.fi" in text
    assert "voultti" not in text.lower() and "externalBin" not in text


def test_apps_ios_export_and_team():
    text = APPS.read_text()
    assert "brew install xcodegen" in text
    assert "--export-method app-store-connect" in text
    assert "xcrun altool --upload-app --type ios" in text
    assert "FD3HR66A69" in text or "developmentTeam" in (WF.parent.parent / "apps/tauri/src-tauri/tauri.conf.json").read_text()


def test_apps_mobile_jobs_snapshot_prereqs_in_order():
    d = load(APPS)
    for name, job in d["jobs"].items():
        t = steps_text(job)
        assert "3.14" in t and "pip install -e ." in t, name
        assert "npm ci" in t and "engine" in t and "frontend" in t and "apps/tauri" in t, name
        assert t.index("pip install -e .") < t.index("tauri -- ")


def test_apps_store_runs_never_cancelled():
    c = load(APPS)["concurrency"]
    # a dispatched release has its own group, apart from push/PR runs (a pending run is replaced by a newer one)
    assert "apps-release" in c["group"] and "workflow_dispatch" in c["group"]
    # as Voultti: only push/PR runs off main are cancelled; never main, never a dispatched release
    assert c["cancel-in-progress"] == "${{ github.ref != 'refs/heads/main' && github.event_name != 'workflow_dispatch' }}"


def test_web_and_app_builds_get_the_mml_key_from_a_secret():
    """VITE_MML_KEY is baked into the bundle at build time; it comes only from the MML_API_KEY secret."""
    for name in ("deploy-app.yml", "apps.yml"):
        text = (WF / name).read_text()
        assert re.findall(r"VITE_MML_KEY:\s*(.+)", text), name
        for v in re.findall(r"VITE_MML_KEY:\s*(.+)", text):
            assert v.strip() == "${{ secrets.MML_API_KEY }}", (name, v)
    app = load(WF / "deploy-app.yml")
    build = next(s for j in app["jobs"].values() for s in j["steps"] if s.get("run") == "npm run build")
    assert build["env"]["VITE_MML_KEY"] == "${{ secrets.MML_API_KEY }}"


def test_only_the_website_build_gets_the_web_analytics_token():
    """The Cloudflare Web Analytics site token comes from a secret (not the repo, so forks and self-hosted
    copies report nowhere) and only into the production web build, never into the store apps."""
    app = load(WF / "deploy-app.yml")
    build = next(s for j in app["jobs"].values() for s in j["steps"] if s.get("run") == "npm run build")
    assert build["env"]["VITE_CF_BEACON_TOKEN"] == "${{ secrets.CF_BEACON_TOKEN }}"
    assert "CF_BEACON" not in (WF / "apps.yml").read_text()
