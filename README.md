# FlyCheck.fi

Can I fly here? FlyCheck is a free, open source web app (and later phone app) for drone and
model-aircraft pilots in Finland. It answers *can I fly here, now, with this aircraft* from
open aviation data: airspace, UAS zones, temporary restrictions, aerodromes, obstacles, land use
and population density. Everything is computed on the device from published static data; the only
server-side piece is a small relay for air traffic. It is advisory, not a legal authority: always
check the official sources before flying.

Production: app [flycheck.fi](https://flycheck.fi), data `https://data.flycheck.fi`, traffic relay
`https://api.flycheck.fi/traffic`.

## Local development

    cd frontend && npm install
    npm run dev          # dev server on :5173; /data and /api are proxied to the local FastAPI
                         # (http://127.0.0.1:8765, override with VITE_DEV_BACKEND), no traffic relay
    npm test             # vitest
    npm run check

`npm run build` is the **production** build (-> `frontend/dist`): the app reads
`https://data.flycheck.fi` and the air traffic relay `https://api.flycheck.fi/traffic`
(overridable with `VITE_DATA_BASE`, `VITE_TRAFFIC_URL`; `VITE_TRAFFIC_URL=off` disables traffic).
`npm run build:local` is the build for local hosting (`.env.selfhost`: `VITE_DATA_BASE=/data`, no
traffic relay); use it for what FastAPI serves. `npm run dev` needs the backend running with
`data_dir` set (see below) to have data.

The backend (`lennatys/api.py`) is for local use only: it serves `frontend/dist` at `/` (SPA
fallback), the build output root at `/data/` and `/api/health`. It makes no outgoing requests and
runs no background work.

    .venv/bin/uvicorn lennatys.api:app --port 8765    # LENNATYS_CONFIG=./config.toml

## Static data (`data.flycheck.fi`, locally `/data/`)

The phone app computes every answer locally (`frontend/src/lib/local/`, engine in `engine/`)
from the published static data (schema 2: `current.json` at the root, `index/<set>/<sha>.json`,
`blobs/<sha>`). Build and publish:

    .venv/bin/python -m lennatys.build --out ~/flycheck-data/out --pbf finland-latest.osm.pbf --population
    .venv/bin/python -m lennatys.build --out ~/flycheck-data/out --only airspace,uas   # daily sets; the rest carried over
    .venv/bin/python -m lennatys.build.publish --data ~/flycheck-data/out --target r2 # upload to R2 (blobs, indexes, current.json last)

For local hosting set `data_dir = "/home/me/flycheck-data/out"` in `config.toml` (relative to
that file); `/data/current.json` is sent with `Cache-Control: no-cache`, blobs and indexes are
immutable. `/api/health` reports the version (sha256 of `current.json`) and age of that data.
Nothing else under `data_dir` is served; a missing file is a 404, never the app.

## About, privacy and offline

The ☰ menu opens *Tietoja ja tietosuoja / About and privacy*: the privacy text (fi/en) and
every data source with its licence (OpenAIP CC BY-NC 4.0, OpenStreetMap ODbL 1.0, Statistics
Finland CC BY 4.0, Maanmittauslaitos CC BY 4.0, Open-Meteo CC BY 4.0, adsb.lol ODbL 1.0), or, for
sources without an open licence, exactly what the provider publishes (see the table below). The exact position goes only to Open-Meteo
(elevation) and the traffic relay; the data and map-tile hosts see roughly which area is
viewed.

Offline: the service worker precaches the app shell; the app keeps the static data it has
loaded and the last-good live state in IndexedDB and answers from them. When a required live
source (Flyk temporary areas) is stale the answer is never green. Flyk responses are
network-only and never cached.

### Bundled data snapshot (Tauri apps)

The store apps work offline from the first start. After `npm run build:app` (which empties
`frontend/dist-app/`), run `npm run snapshot:app` (needs the Python venv active, python3 on PATH; reads the public
`https://data.flycheck.fi`, override with `--base`). It writes `frontend/dist-app/snapshot/`:
`current.json`, every `index/<set>/<sha>.json`, and the blobs of the country sets only (airspace,
uas, aerial, aerodromes, obstacles), uncompressed and sha256-verified; the grid sets (landuse,
powerlines, population) load on demand and read as unavailable (never green) until fetched. The
command fails over 25 MB of blobs (APK size guard). The snapshot is a build output, never
committed. In the app the client asks the network first and reads `./snapshot` only when the
network fails; a stored version at least as new as the snapshot is never replaced by it.

## Deploy (Cloudflare + GitHub Actions)

Production has no server of ours:

- **App**: `frontend/dist` (production build) on Cloudflare Pages, project `flycheck`, at `https://flycheck.fi`.
- **Visit counts**: the production web build carries the Cloudflare Web Analytics beacon (`vite.config.ts`, cookieless, no IP addresses stored) when the `CF_BEACON_TOKEN` secret is set; the store apps, local builds and builds without the secret do not.
- **Data**: R2 bucket `flycheck-data` (public at `https://data.flycheck.fi`, CORS for flycheck.fi and flycheck.pages.dev, the Tauri app origins (`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`) and localhost:5173). Layout: `blobs/<sha256>` (gzip, immutable), `index/<set>/<sha256>.json`, `current.json` (no-cache, uploaded last).
- **Worker** (`worker/`): `https://api.flycheck.fi/traffic?lat&lon` relays adsb.lol (edge cache 15 s, positions never logged); an optional `/flyk/*` fallback is off by default.
- **GitHub Actions** (`.github/workflows/`) build the data and publish it to R2 (only changed blobs are uploaded), and deploy the app and the Worker. Cloudflare resources are created by `scripts/cloudflare_setup.py` (dry run by default, `--apply` to create); the Cloudflare token and the R2 keys live only in GitHub secrets (and the maintainer's local files), never in the repo.

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | push, PR | pytest, engine tests + type check + Python/TypeScript differential test, frontend tests + check + build, worker tests |
| `data-hourly.yml` | hourly | pull, build `--only uas`, publish |
| `data-daily.yml` | daily 02:20 UTC | pull, build `--only airspace,aerial,aerodromes,obstacles`, publish |
| `data-monthly.yml` | monthly | download the Geofabrik Finland extract, full rebuild with `--pbf ... --population`, publish |
| `deploy-app.yml` | push to `main` (`frontend/**`, `engine/**`) | production build, `wrangler pages deploy` (project `flycheck`) |
| `deploy-worker.yml` | push to `main` (`worker/**`) | worker tests, `wrangler deploy` |

Each data workflow has its own concurrency group (one run at a time per workflow) and publishes with
`publish --only <its sets>`, which reads the remote `current.json` again right before writing it and
keeps the entries of all other sets, so the hourly, daily and monthly runs can overlap without rolling
each other back (the monthly run publishes only `landuse`, `powerlines` and `population`, the sets only it refreshes). Do not run a local
`publish` while the workflows are enabled, or use `--only` with it. Each one
first runs `python -m lennatys.build.pull --base https://data.flycheck.fi --out data-out`, which
mirrors the published tree over plain HTTPS (sha256 verified) so that `--only` builds carry the
other sets over and the gates compare against what is live. If nothing is published yet it fails
clearly: the **first publish is done locally** (full build, then `python -m lennatys.build.publish`).

### GitHub secrets

| Secret | Used by | Value |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | deploy workflows | API token with Pages and Workers edit rights |
| `CLOUDFLARE_ACCOUNT_ID` | deploy workflows and data workflows (as `R2_ACCOUNT_ID`) | Cloudflare account id |
| `R2_ACCESS_KEY_ID` | data workflows | R2 S3 access key id (write access to bucket `flycheck-data`) |
| `R2_SECRET_ACCESS_KEY` | data workflows | the matching R2 secret access key |

`lennatys.build.publish` reads `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; the
workflows map `R2_ACCOUNT_ID` from the `CLOUDFLARE_ACCOUNT_ID` secret, so there are four secrets in
total. No other secret is needed.

### First deployment (go-live order)

Follow this order; the workflows deploy as soon as they can, so the data must exist first.

1. **Create the Cloudflare resources**: `scripts/cloudflare_setup.py` (dry run), then `--apply`.
2. **Set the four GitHub secrets** above (in the repository settings; setting them does not run anything).
3. **First data publish from the maintainer's machine** (full build, then publish). Credentials: set
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment, or let the CLI derive
   them from a Cloudflare API token file: `R2_ACCOUNT_ID=... python -m lennatys.build.publish --data
   ~/flycheck-data/out --target r2 --cf-token-file ~/.cloudflare --cf-token-name <name>`. Check
   `https://data.flycheck.fi/current.json` afterwards.
4. **Deploy the Worker** (`cd worker && npx wrangler deploy`) and check `https://api.flycheck.fi/traffic?lat=60.17&lon=24.94`.
5. **Deploy the app to Pages** (`cd frontend && npm run build && npx wrangler pages deploy dist --project-name flycheck --branch main`) and smoke-test `https://flycheck.fi`.
6. **Enable the workflows** (and push to `main`). From now on do not publish locally.

Warning: pushing to `main` with the secrets already set, before step 3, runs `deploy-app.yml`
at once and puts an app live that has no data (every check reports stale or unavailable data),
while the hourly, daily and monthly data workflows fail until a `current.json` exists.

## Store apps (Tauri, `apps/tauri`)

The app `fi.flycheck.app` (Android and iOS) wraps the same frontend (`npm run build:app`, with the bundled
data snapshot). Mobile builds run only in GitHub Actions (`.github/workflows/apps.yml`), never locally:

| Job | Trigger | Result |
| --- | --- | --- |
| `app-android` | push/PR touching `apps/**`, `frontend/**`, `engine/**`, `lennatys/**`, `pyproject.toml` | debug APK (aarch64) as artifact; signed with the FlyCheck key when the secrets exist |
| `play-android` | manual dispatch on `main` | signed AAB (aarch64 + x86_64), uploaded to Google Play's internal track |
| `testflight-ios` | manual dispatch on `main` | signed IPA, uploaded to TestFlight |

Android versionCode and iOS bundleVersion are `100000 + run number`; a rerun reuses the number and the
stores refuse it, so start a new run. A missing upload secret skips only the upload (the artifact is still built).
Until the first data publish exists, builds fail at the `data.flycheck.fi/current.json` check.
Secrets (repository settings, never in the repo):

| Secret | Used by |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` | Android upload keystore (PKCS12, key alias `flycheck`), base64 of the file |
| `PLAY_SERVICE_ACCOUNT_JSON` | Play upload (service account with access to the app) |
| `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION` | App Store distribution certificate (base64 .p12) and provisioning profile (base64) |
| `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | App Store Connect API key, for the TestFlight upload |

Owner steps (each is an outward action):

1. Re-apply `scripts/cloudflare_setup.py --apply` (new CORS origin) and redeploy the Worker; push the public export.
2. Create the Play Console app `FlyCheck` (`fi.flycheck.app`) and grant the existing service account access; create the
   Apple App ID `fi.flycheck.app`, an App Store provisioning profile and the App Store Connect app record. Generate an
   Android upload keystore locally (`keytool`, never committed) and set the nine secrets.
3. Run `play-android` and `testflight-ios`; install from internal testing / TestFlight and check location, offline
   first start and traffic.
4. Submit the listings (texts, screenshots, privacy URL `https://flycheck.fi/privacy/`, data safety, privacy labels). If the
   Play account requires closed testing (12 testers, 14 days), run it before production.

## Data sources and licences

| Data | Source | Licence / terms |
| --- | --- | --- |
| Airspace, aerodromes | OpenAIP | CC BY-NC 4.0 |
| UAS geographical zones | Traficom | no licence stated for the dataset; © Traficom |
| P/R/D areas, aerodromes, obstacles (eAIP) | Fintraffic ANS | free for further refining and research, no resale as such ([eAIP GEN 0.1](https://www.ais.fi/en/about-website)); © Fintraffic ANS |
| Aerial photography restrictions | Puolustusvoimat | no published terms; file published for aerial photographers |
| Flight announcements, reservations, restricted/danger-area activity, temporary areas | Flyk | no published terms or API; public map data |
| Land use, power lines, obstacles | OpenStreetMap (Geofabrik extract) | ODbL 1.0 |
| Population density | Statistics Finland 1 km grid | CC BY 4.0 |
| Terrain elevation, weather | Open-Meteo | CC BY 4.0 |
| Air traffic | adsb.lol | ODbL 1.0 |
| Street map tiles | OpenFreeMap (OpenStreetMap data) | ODbL 1.0 |
| Topographic map, aerial photo | Maanmittauslaitos | CC BY 4.0 |

The app lists each source with its licence in *Tietoja ja lisenssit / About and licences*.

## Contributing and licence

FlyCheck is licensed under the **GNU Affero General Public License v3.0** (see `LICENSE`).
Contributions need a signed Contributor License Agreement (`CLA.md`): it lets the maintainer also
distribute your contribution under other licences (for example for paid app-store builds). A bot
([CLA Assistant](https://github.com/cla-assistant/cla-assistant)) asks you to sign on your first
pull request. Never commit tokens, personal coordinates or a `config.toml`.

## Public export (maintainer)

`python scripts/export_public.py --out DIR [--commit] [--force]` writes the allow-listed tree plus
`LICENSE` and `CLA.md` to `DIR`, scans it for secrets and personal data (deny-list built at run
time from local files, never committed; extra private config via `EXPORT_EXTRA_CONFIG` or `extra_config` in a git-ignored `.export-local.toml`, extra strings in a git-ignored `.export-denylist`) and fails with `file:line category` on any hit. With
`--commit` it makes a fresh single-commit git history; it never pushes.
