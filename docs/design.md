# Lennätys – "Voinko lentää tässä?" -sovellus · Design

Status: approved decisions incl. builder-check answers · 2026-12-07

## 1. Intent

A phone-first web app for model-aviation pilots that answers one question
at the pilot's current position: **"Can I fly here, and within what vertical and
horizontal limits?"** It replaces Flyk.com for this pre-flight check because Flyk's
UI is dated and clunky. The data stays the same kind Flyk shows; the value is a
clean, modern, fast interface built around the answer.

Users: pilots, on their phones, in the field (mobile data, sunlight,
one hand). Later possibly native apps.

## 2. Goals / non-goals / anti-goals

Goals
- Instant verdict for the GPS position (or a tapped point): **Voit lentää / Tarkista / Ei**.
- Vertical limit (max altitude) and horizontal limit (distance + direction to the
  nearest relevant boundary).
- Switchable profile: rule set **SIL16** or **open category (A1/A2/A3)**, aircraft
  type, and for open category the class label (C0–C4 / legacy <250 g).
- Show on the map: airspace areas, UAS zones, densely populated cells, other
  pilots' Flyk announcements, live manned traffic.
- Usable by pilots without installing anything (installable web app).

Non-goals (v1)
- Creating Flyk announcements (SIL16 requires them in Flyk; we only read).
- Background push notifications (out of scope).
- Accounts/login, flight logging, route planning.
- Native iOS/Android apps (but the API must allow them later).

Anti-goals
- **Presenting a green "Voit lentää" when data is missing or stale.** Any missing or
  stale source must downgrade the verdict to "Tarkista" and say which source.
- Hammering upstream services (Flyk, adsb.lol) – all fetching is server-side and cached.
- Passing other pilots' personal data (name/phone) to the browser unless needed
  for the announcement popup (see §6.4).
- Looking like Flyk (dense menus, many map modes).

## 3. Constraints

- Flyk announcement feed is unofficial and undocumented
  (`https://flyk.com/api/announcements/announcements.geojson`, `?next` for tomorrow).
  Fields: `_id, start, end, latitude, longitude, maxAltitude (m), radius (m),
  type (rpas|general|parachute|emergency|sar), name, phonenumber, description`.
- adsb.lol: `GET https://api.adsb.lol/v2/point/{lat}/{lon}/{radius_nm}` (≤250 nm),
  keyless 500 req/day/IP (free key 1 000/day), ODbL 1.0, data "as is". Fields used:
  `hex, flight, r, t, lat, lon, alt_baro (ft), alt_geom (ft), gs (kt), track, seen, dst, dir`.
- Population: Statistics Finland WFS `https://geo.stat.fi/geoserver/vaestoruutu/wfs`,
  layer `vaestoruutu:vaki2025_1km`, property `vaesto` (residents per 1 km cell).
  Verified: sample cell `1kmN6822E0327` → 1 200. SIL16 "tiheästi asuttu" = ≥ 800
  residents **or jobs** per km²; grid has residents only (limitation, §8).
- UAS geographical zones: Traficom publishes them machine-readable (ED-269);
  exact download URL to be confirmed in the first build task.
- Airspace (CTR, permanent P/R/D, TSA geometry): official AIXM is not public.
  Proposed source: OpenAIP (free API key, licence CC BY-NC 4.0 – fine for a
  non-commercial tool). Verify Finnish coverage in the first build task.
- Activations (NOTAM-activated R/D areas, AUP/UUP TSA reservations): FAA NMS API
  (free key) / Eurocontrol NOP – **phase 2**. Until then, areas that may be active
  give "Tarkista" with a link, never "Voit lentää".
- Static hosting (see README); no server of our own.
- UI language: Finnish.
- Not an official tool: persistent small disclaimer "Ei operatiiviseen käyttöön –
  vastuu on lennättäjällä".

## 4. Approaches considered

1. **Installable web app (PWA) + small Python backend** – chosen. One codebase for
   Android and iPhone, no app stores; backend fetches each source once for all
   users, caches, and computes the verdict in one tested place; JSON API usable by
   future native apps.
2. Native apps + same backend – better GPS/background, but two platforms, store
   review, Apple fee; not worth it now. Kept possible via the API.
3. Static front-end only – rejected: CORS against Flyk, exposed API keys, adsb.lol
   quota per member, rules spread into the client.

## 5. Decisions made with the user

- Screen: **full-screen map** with overlays:
  - Top glass bar: status dot + verdict ("Voit lentää" / "Tarkista" / "Ei"),
    profile line (e.g. "SIL16 · FPV · tiheästi asuttu"), and nearest horizontal
    limit ("↔ 2,8 km W · EFXX CTR").
  - Right-edge vertical bar: colour scale with a **single max-altitude marker and
    number** (e.g. "120 m"), plus an aircraft icon when manned traffic is near.
    No other text labels.
  - Bottom-right locate button.
- Answer for current GPS position; tapping the map checks that point instead.
- Profiles switchable: SIL16 and open category.
- Pilots are the audience.
- Web app now, native apps possible later.

## 6. Design

### 6.1 Architecture
```
phone (PWA, MapLibre GL JS) ──HTTPS──> backend (Python, FastAPI)
                                         ├─ /api/check?lat&lon&profile  -> verdict JSON
                                         ├─ /api/layers/*.geojson        -> cached map layers
                                         ├─ /api/traffic?lat&lon         -> cached adsb.lol
                                         └─ fetchers (scheduled) -> cache (SQLite/files)
```
Fetch intervals: Flyk announcements 2 min; adsb.lol only on demand while a client
is open, cached 30 s per ~25 km tile, with a free adsb.lol key (1 000/day) –
over quota → traffic shown as unavailable; UAS zones and airspace daily;
population grid yearly (cell lookups cached).

Source precedence: Traficom ED-269 is authoritative for UAS zones; OpenAIP for
CTR/P/R/D/TSA/RMZ. Fallback if OpenAIP lacks Finnish areas: parse the Finnish
eAIP HTML (ENR 2.1, ENR 5.1–5.3) from ais.fi. Duplicates are resolved by source
precedence, not merged.

### 6.2 Verdict engine (backend, pure functions, heavily unit-tested)
Inputs: position, profile, current time, cached data. Output:
`{verdict, reasons[], max_alt_m, max_weight_kg, observer_above_m?,
nearest_limit:{name, kind, distance_m, bearing}, density:{residents, dense:bool},
announcements_near[], traffic_near[], data_age{source: seconds}, stale[]}`.

Rules:
- SIL16 table (densely populated / elsewhere): free-flight 120 m 1,0 kg / 300 m
  1,0 kg; control-line 25 m lines 3,0 kg both; RC fixed/rotary 120 m 1,5 kg /
  300 m 10 kg; multirotor & FPV 120 m 1,5 kg / 120 m 5,0 kg; fixed-wing FPV
  120 m 1,5 kg / 120 m 5,0 kg; model rocket not allowed / 300 m 1,0 kg.
  FPV observer required above 50 m. Not allowed in P/R areas or restrictive UAS
  zones without permission.
- Open category: 120 m max; subcategory/class rules A1 (C0, C1, legacy <250 g),
  A2 (C2), A3 (C3, C4, legacy <25 kg); A3 shows a warning if within 150 m of a
  densely populated cell (proxy for residential/commercial/recreational areas –
  documented limitation). UAS zone conditions apply.
- Inside a UAS zone: zone's own altitude limit/conditions override the profile max;
  restrictive zones → "Ei" unless profile/permission allows → "Tarkista".
- Area table (approved by the user; applies to both rule sets, open category uses
  the zone conditions for open category):

  | Area kind | Effect |
  |---|---|
  | P | "Ei" |
  | R | "Ei" if known active; "Tarkista" if activation unknown (phase 1) |
  | D | Info only – danger areas do not restrict unmanned flight (no verdict effect, no height cap, not on the altitude bar, not an edge) |
  | TSA | ignored if floor (AGL at position) > profile max; else "Tarkista" and max = floor (no margin, user decision 2026-12-07) |
  | CTR | governed by the restrictive UAS zone covering it; with no zone → "Ei" (SIL16 only allows uncontrolled airspace) |
  | RMZ | allowed, reason line "aktiivista liikennettä – erityistä varovaisuutta" |
  | Restrictive UAS zone | "Tarkista" – "vain vyöhykkeen ehdoilla/luvalla", max = zone altitude limit if lower |
  | Prohibiting UAS zone | "Ei" |
  | Allowing UAS zone (model-flying fields) | "Voit lentää", reason "noudata kentän sääntöjä"; such a field needs no extra config |

  Verdict = worst of all applicable rows and the profile rule (Ei > Tarkista > Voit lentää).
- Altitude datum: profile limits are AGL. Area limits in ft MSL / FL are converted
  to AGL using terrain elevation at the position (source: Open-Meteo elevation API,
  Copernicus DEM ~90 m; cached per ~1 km cell). Missing terrain → any MSL-based area at the
  position gives "Tarkista". *(my call)*
- Flyk announcements and traffic are informational: shown on map and as reason
  lines, never change the verdict. Traffic source failure is shown ("liikenne ei
  saatavilla") but does not downgrade.
- Required sources for a green verdict: airspace, UAS zones, population cell.
  Stale or missing required source → never "Voit lentää".

### 6.3 Front-end
- MapLibre GL JS, OSM-based vector or NLS (Maanmittauslaitos) raster background.
- Layers: airspace areas (colour by kind: P/R red, D orange, TSA blue, CTR yellow,
  UAS zones per type), densely populated cells (subtle tint, ≥800), Flyk
  announcements (🛸 circles, dashed), traffic (✈︎ icons with altitude), own
  max-range circle.
- Profile selector: bottom sheet from the profile line; remembered in localStorage.
- Works offline for the last result (service worker), clearly marked stale.

### 6.4 Privacy
Announcement popups show time, altitude, radius and description. Name/phone are
shown only on explicit tap ("Näytä yhteystiedot") because they are already public
to every Flyk user and useful for coordination. Nothing personal is logged or
stored beyond the in-memory cache.

### 6.5 Access and hosting
Superseded: the app is public and static (Cloudflare Pages, R2, a relay Worker); see README.

## 7. Phases
1. Backend skeleton, data source verification (UAS zones URL, OpenAIP coverage),
   verdict engine with SIL16 + open category, Flyk + adsb.lol + population.
2. Front-end: map, top bar, altitude bar, profile selector, layers, PWA install.
3. Static hosting (Cloudflare); pilot test.
4. Later: NOTAM/AUP activations, native apps.

## 8. Known limitations
- Population grid counts residents only; business districts may be dense by jobs
  but show sparse. Verdict text must say "asukastiheyden perusteella".
- No activation data in phase 1 → conservative "Tarkista".
- Flyk feed is unofficial and may change; adsb.lol misses non-ADS-B traffic.

## 9. Left to the builder
Exact library versions, cache storage format, map style details, icon set,
test structure, exact Finnish microcopy beyond the strings above.

## 10. Addendum (2026-12-07): TSA/TRA activation from Flyk reservations

Approved by the user. 179/378 Finnish TRA/TSA have a GND floor; without activation
data the §6.2 TSA row gives "tarkista, max 0 m" over large areas. Source: Flyk
`https://flyk.com/api/reservations.geojson` (unofficial, same status as the
announcement feed; derived from Eurocontrol AUP/UUP + NOTAM). Properties used:
`name, active, becomingActive, alwaysActive`.

- New interval source `reservations` (refresh 120 s), **not** a required source.
- Match by normalised name (upper-case, spaces removed) against TSA-kind areas
  (TSA and TRA from OpenAIP).
- Rule for a TSA-kind area that would otherwise apply:
  - reservations missing/stale, or area name not in the feed → unchanged §6.2 TSA row (conservative).
  - `active` or `alwaysActive` → unchanged §6.2 TSA row.
  - `becomingActive` only → no verdict change; informational reason
    `"TSA {name} aktivoitumassa – tarkista ennen lentoa"`.
  - none of the above → area ignored.
- A broken or stale feed must never produce a greener verdict than §6.2.

## 11. Addendum (2026-12-07): CTR rule and raised-floor UAS zones

Approved by the user. The SIL16 permit allows operation "valvomattomassa ilmatilassa
tai rajoittavan tai kieltävän UAS-ilmatilavyöhykkeen ulkopuolella"; Traficom's
airport UAS zones (sectors with different floors) carry the drone limits inside
controlled airspace. Supersedes the CTR row of §6.2 and the CTR coverage rules.

- CTR-kind areas (CTR, and OpenAIP TMA/CTA mapped to CTR): no verdict effect. If the
  area applies (floor ≤ profile max), add informational reason
  `"{name} – noudata UAS-vyöhykkeen ehtoja"`.
- UAS_RESTRICTIVE / UAS_PROHIBITING zone with floor_agl > 10 m (and ≤ profile max):
  no verdict row; max = min(max, floor_agl) (no margin, user decision 2026-12-07); informational reason
  `"{zone reason} – alaraja {floor} m, max {max} m"` (zone reason = its §6.2 text).
  Zones with floor_agl ≤ 10 m keep the §6.2 rows unchanged.
- UAS_ALLOWING zones: unchanged (informational, ceiling clamps max); with no CTR rule,
  an allowing zone with unknown activation is informational everywhere.
- Everything else in §6.2/§10 unchanged.

## 12. Addendum (2026-12-07): Hosting (superseded)

Superseded by the static architecture: app on Cloudflare Pages, data on R2, traffic relay Worker (see README).

## 13. Addendum (2026-12-07): Map layer filtering and layer menu

Approved by the user (after comparing Flyk's drone-map filter). The map shows what
limits drone flying, matching the verdict logic; a compact layer menu toggles groups.

Default visibility ("smart"):
- UAS zones: shown (prohibiting/restrictive/allowing as now).
- P and R: shown. D: shown faint (lower opacity).
- TSA/TRA (kind TSA): shown only if the Flyk reservation feed says active/alwaysActive
  (normal style) or becomingActive (faint dashed); hidden if inactive; if reservation
  status is unknown (feed stale, name not in feed) shown faint (conservative).
- CTR (incl. TMA/CTA mapped to CTR): thin outline only; TMA/CTA/FIZ-type areas whose
  floor is above the profile max are hidden (see floor rule).
- RMZ: hidden by default.
- Floor rule: an area is hidden if its floor is above the current profile max:
  AGL/SFC floors compared directly; MSL floors hidden only if floor − 300 m > max
  (conservative terrain allowance; never hides something that could apply).
- Announcements, traffic, own position, density (zoom ≥ 11): as now.

Layer menu (button top-right under the top bar, opens a bottom sheet; choices persist
in localStorage `lennatys.layers`): UAS-vyöhykkeet · P/R-alueet · Vaara-alueet (D) ·
Varatut TSA/TRA · Lennonjohtoalueet (CTR) · Tiheästi asutut · Lennätysilmoitukset ·
Liikenne · "Näytä kaikki alueet" (disables the smart floor/reservation hiding).

Backend: `/api/layers/airspace.geojson` features gain `reservation`:
"active" | "becoming" | "inactive" | "unknown" (TSA kind only; others null).

## 14. Addendum (2026-12-07): Temporary areas, aerial-photo restrictions, aerodromes, obstacles, power lines

Approved by the user (power lines from OpenStreetMap). Updated after the final review to match
what was built (Geofabrik instead of Overpass, the new obstacles page, fail-safe rules).

Sources
- Temporary R/D areas (AIP SUP + NOTAM-established, e.g. EFR1919): Flyk
  `https://flyk.com/api/supplements.geojson` (unofficial). Fields used: name/code,
  airspaceclass, lower/upper, start/end, active/becomingActive; notams[], activity text and
  urls are dropped at parse time. Refresh 120 s. Source name `temporary`, a REQUIRED source
  (never fetched or older than 3 × 120 s → "tarkista", never "voit").
  - Class mapping: `TEMPO R` → R, `TEMPO D` → D, `Other` → other, null class (NOTAM-only
    items, e.g. obstacles) → map only (no verdict effect).
  - Altitudes: "GND"/"SFC", "700 FT MSL", "1300FT AMSL", "120M AGL", "UNL"; unparseable
    (e.g. NOTAM `000`/`999`) → floor SFC / ceiling UNL (conservative).
  - Sanity rule: a feature with a vertex outside 58.5–70.5 N, 18.5–32.5 E (or otherwise
    unreadable geometry) is dropped and its code logged; the others are kept.
- Aerial photography restriction areas: Puolustusvoimat KMZ linked from
  `https://puolustusvoimat.fi/en/instructions-for-aerial-photographers` (the page is scraped
  for the current .kmz link). Weekly refresh. Not required (stale → info only).
- Aerodromes/heliports: OpenAIP `https://s3.openaip.net/openaip-system-exports/fi_apt.geojson`.
  Daily refresh. Not required (stale → info only).
- Obstacles (≥100 m AGL, points): Fintraffic AIS, page
  `https://www.ais.fi/obstacles-suomi-finland`. The page also lists the next AIRAC file, so
  the zip is chosen by effective date: the latest `ef_efin_area1_obstdata_DD_mon_YYYY.zip`
  (not `CHG_` files) whose date is ≤ today (if all are in the future, the earliest). Daily
  check; >20 % fewer obstacles than the last good set → rejected. Optional (never stale).
- Power lines: OpenStreetMap `power=line|minor_line` for Finland from the Geofabrik extract
  `https://download.geofabrik.de/europe/finland-latest.osm.pbf` (~780 MB), at most monthly
  (Overpass was dropped: overpass-api.de asks automated users not to use it and was at
  capacity; mirrors were broken). New dependency: `osmium` (pyosmium).
  - The download (streamed to `.part`, renamed when complete) and the pyosmium filter run in
    a separate process (`python -m lennatys.sources.powerlines`), so an out-of-memory kill
    hits only that child; a background thread waits for it, and app shutdown terminates it.
  - Lines are simplified (~5 m) and cached as `.cache/powerlines.geojson` (age from its
    mtime); the pbf is then deleted (a pbf that downloaded but failed to filter is kept for
    up to 30 days and re-filtered). An attempt marker limits tries to one per 7 days, also
    across restarts (a build cut short by shutdown does not count).
  - A child killed by SIGTERM/SIGINT (service stop) counts as cancelled, not as an attempt;
    SIGKILL (e.g. out of memory) and other errors are failed attempts.
  - An empty result or <80 % of the last good line count is rejected; any failure keeps the
    old cache. Served by bbox at zoom ≥ 11; never fetched per user request. Optional
    (never stale). ODbL: attribution "© OpenStreetMap contributors".

Temporary activity (one rule for verdict and map)
- active flag true → active, false → inactive, missing/not a boolean → unknown.
- becomingActive with start ≤ now → active (the feed can lag the schedule); otherwise
  becoming.
- end in the past → expired: ignored by the verdict and not drawn (an unknown flag stays
  unknown after its end: conservative).

Verdict
- Temporary R: active → "ei"; temporary D: info only (any activity); Other active → "tarkista";
  unknown activity (R/Other) → "tarkista" ("… aktiivisuus ei tiedossa, tarkista NOTAM");
  becoming → info reason "Väliaikainen alue {name} aktivoitumassa {start}"; inactive or
  expired → ignored. Same floor rule as other areas.
- Aerial-photo restriction containing the point → info reason
  "Ilmakuvausrajoitusalue {name} – kuvaaminen vaatii Puolustusvoimien luvan"
  (no verdict change).
- Aerodrome within 5 km → info reason "Lentopaikka {icao/name} {distance}".
- Obstacles/power lines: map only.
- Stale `aerial`, `aerodromes` (and `flyk`) are info only, in the backend and in the UI;
  only the REQUIRED sources (airspace, uas, population, temporary) force "Tarkista" /
  "Tietoja puuttuu".

Fail-safe rules for the temporary feed
- A refresh is rejected (last good set kept, so it ages toward stale → "tarkista") when:
  - all features, or more than 20 % of them, are unreadable;
  - the previous accepted set had live R/D/Other areas (active, becoming, unknown or
    unreadable, with no end or an end in the future) and the new feed is empty; or
  - more than 50 % (and more than one) of those live areas are missing from the new feed at
    once. A single disappearance (a cancelled NOTAM) is accepted.
  - Recovery: a feed rejected only by the two vanish rules is accepted (with a warning in
    the log) once exactly the same set of feature codes has come back on every fetch for
    ≥ 3 × the refresh interval (360 s), or ≥ 1800 s if it is empty. Any other outcome in
    between restarts the timer.
- An unreadable but possibly active R/D/Other feature (active flag not false, or
  becomingActive) gives an info reason on every result: "Väliaikaisia alueita ei voitu lukea:
  {codes} – tarkista NOTAM". If it has ≥3 finite vertices inside the sanity box, their convex
  hull is kept as an area: a point inside it gets "tarkista" ("Väliaikainen alue {name} –
  aluetta ei voitu lukea, tarkista NOTAM").

Map / menu: new toggles "Väliaikaiset alueet" (on), "Ilmakuvausrajoitukset" (on),
"Lentopaikat" (on), "Esteet" (on, zoom ≥ 10), "Voimalinjat" (on, zoom ≥ 11).
The temporary layer carries `activity` ("active" | "becoming" | "unknown" | "inactive" |
"unreadable"; the `active` boolean is kept for compatibility). Active and unknown areas are
drawn solid and filled; becoming faint and dashed; inactive hidden unless "Näytä kaikki
alueet"; unreadable convex hulls dashed with the active fill. Temporary R is never hidden by
the floor rule.
Aerial-photo layer shows the note "Kartta ei sisällä kaikkia kuvauskieltokohteita".
OSM attribution added to the map attribution control.
