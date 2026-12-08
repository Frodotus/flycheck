# Verified data sources (2026-12-07)

All fixtures live in `tests/fixtures/`; regenerate with `scripts/fetch_fixtures.py` (one request per source).

## Traficom UAS zones (ED-269) - verified
- URL: `https://eservices.traficom.fi/Ilmatilasovellus/api/uas-reservations/json?lang=fi` (HTTP 200, `application/json`, ~1.7 MB, no auth). Linked from Traficom's "UAS-ilmatilavyohykkeet koneluettavassa muodossa" page (traficom.fi / droneinfo.fi). Title was `Finnish UASZoneVersion 2026-12-7`; 742 features.
- Top level: `title, description, features[]`. Feature keys: `identifier, country, name, type, restriction, reason[], applicability[], zoneAuthority[], extendedProperties{exceptionPermit}` (extendedProperties absent on ~37), `geometry[]`.
- Zone type: `type` = `COMMON` for all. Restriction: `restriction` in `PROHIBITED` (35), `REQ_AUTHORISATION` (589), `NO_RESTRICTION` (118). `reason[]` e.g. `AIR_TRAFFIC`.
- `geometry` is a 1-element list: `{uomDimensions: "M"|"FT", upperVerticalReference, lowerVerticalReference ("AGL"|"AMSL"), upperLimit?, lowerLimit?, horizontalProjection: {type: "Polygon", coordinates: [[[lon,lat],...]]}}`. `upperLimit` / `lowerLimit` are OPTIONAL (absent = unbounded / ground). Units: 630 zones M+AGL, 112 zones FT+AMSL. All horizontal geometries are Polygon (lon,lat WGS84), no circles.
- `applicability[]`: `permanent` ("YES" for all), `startDateTime`, `endDateTime`, `schedule[{day[], startTime, endTime}]`.
- Fixture `ed269_sample.json`: EFETUASA (REQ_AUTHORISATION), FIN400 (PROHIBITED), FIN345 (NO_RESTRICTION).

## Airspace: OpenAIP - key pending for the REST API, keyless export verified
- REST API (NOT VERIFIED, key pending): base `https://api.core.openaip.net/api`, endpoint `GET /airspaces`, auth header `x-openaip-api-key: <key>` (or `apiKey` query param), paged. Params believed: `country=FI`, `page`, `limit`, `type`. A GitHub issue (openAIP/openaip #483, Nov 2026) reports Cloudflare 403s on the API even with a key.
- Keyless nightly export (VERIFIED, HTTP 200, `application/geo+json`, 1.7 MB): `https://s3.openaip.net/openaip-system-exports/fi_asp.geojson`. FeatureCollection, 981 features, all Polygon; feature `properties` use the same keys as API items. Licence: OpenAIP data is CC BY-NC 4.0 (per design.md; not re-verified here).
- Properties: `_id, name, type, icaoClass, activity, onDemand, onRequest, byNotam, specialAgreement, requestCompliance, country, upperLimit{value,unit,referenceDatum}, lowerLimit{...}, hoursOfOperation{operatingHours[...]}`.
- `type` codes seen in FI (count, example) - names inferred from OpenAIP enum + feature names: 1 Restricted (102, EFR11), 2 Danger (429, EFD104), 3 Prohibited (7, EFP10), 4 CTR (19, EFTP CTR), 6 RMZ (15, "EFMI FIZ UPPER"), 7 TMA (22), 8 TRA (225, EFTRAA04), 9 TSA (153, EFTSAD03), 12 ADIZ (1), 26 CTA (7), 29 low-altitude overflight restriction (1, EFNOISE01). All of CTR, P, R, D, TSA, RMZ exist. Other codes (not in FI): 0 Other, 5 TMZ, 10 FIR, 11 UIR, 13 ATZ, ...
- `unit`: 1 = FT, 6 = FL, (0 = M). `referenceDatum`: 0 = GND, 1 = MSL, 2 = STD (flight level). Seen combos: upper (FT,MSL) 388, (FL,STD) 593; lower (FT,GND) 746, (FT,MSL) 224, (FL,STD) 11. `byNotam` true on 7 features; `activity` 0 everywhere. Hours are all-day placeholders in sample; activation is not in this data (phase 2).
- Fixture `openaip_fi_sample.json`: 8 features (EFUT CTR, EFP25, EFR43, EFD524A, EFTSAV36, EFIK RMZ, EFPO TMA EAST, EFIV CTA).
- Decision for Task 5: the keyless export gives full Finnish coverage, so no eAIP fallback needed; API key optional. Confirm the key-based API later if wanted.

## Fallback: Finnish eAIP ENR 5.1 (publicly fetchable)
- Index `https://www.ais.fi/eaip/` lists AIRAC dirs; current (2026-11-26): `https://www.ais.fi/eaip/006-2026_2026_11_26/eAIP/EF-ENR%205.1-en-GB.html` (HTTP 200, 2 MB HTML, no auth). ENR 5.1 covers only P/R/D areas (not CTR, which is in ENR 2.1). Rows: designation, `Area bounded by lines joining points DDMMSSN DDDMMSSE - ...`, upper/lower limits (`FL 65`, `1300 FT MSL`, `SFC`), activity, hours. Fixture `eaip_enr51_sample.html` is a trimmed excerpt.

## Statistics Finland WFS - verified
- `https://geo.stat.fi/geoserver/vaestoruutu/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=vaestoruutu:vaki2025_1km&outputFormat=application/json&srsName=EPSG:4326&bbox=LAT1,LON1,LAT2,LON2,urn:ogc:def:crs:EPSG::4326`
- Sample point (bbox +-0.0001) returns cell `grd_id` `1kmN6822E0327`, `vaesto` 1200 (props: oid, grd_id, id_nro, xkoord, ykoord, kunta, vaesto, miehet, naiset, ika_*). Lake point 61.60,25.50 returns `features: []`, numberReturned 0. Fixtures `wfs_cell.json`, `wfs_empty.json`.

## Open-Meteo elevation - verified
- `https://api.open-meteo.com/v1/elevation?latitude=..&longitude=..` -> `{"elevation":[84.0]}`. Fixture `elevation.json`.

## adsb.lol - verified
- `https://api.adsb.lol/v2/point/{lat}/{lon}/{radius_nm}` -> `{ac[], msg, now, total, ctime, ptime}`; ac items include `hex, flight, r, t, alt_baro, gs, track, lat, lon, seen, dst, dir` (`alt_baro` may be the string "ground"). Fixture `adsb_point.json` (50 nm, 2 aircraft).

## Flyk announcements - verified
- `https://flyk.com/api/announcements/announcements.geojson` -> GeoJSON FeatureCollection; Point geometry; properties `_id, start, end, user, latitude, longitude, maxAltitude, radius, type, phonenumber, name, description, art16Flight, active, becomingActive, radiusImperial, maxAltitudeImperial`. Fixture has `name`/`phonenumber` replaced with fakes and descriptions generic-ised (redaction happens in memory in `fetch_fixtures.py` before writing).

## Flyk reservations - verified
- `https://flyk.com/api/reservations.geojson` -> GeoJSON FeatureCollection of ~629 Polygon features; properties `name` (e.g. `EFTRAJY41`, `EFTSAM58`), `airspaceclass` (TSA, TRA, Local TRA, FBZ, CBA), `activity`, `upper`, `lower`, `upperMeters`, `lowerMeters` (often absent/None), `notams`, `alwaysActive`, `active`, `becomingActive`. No personal data. Refresh 120 s; used only to ignore ground-floor TSA/TRA areas that are NOT reserved (names matched with `name.upper().replace(" ", "")`). Missing/stale (> 3x 120 s) feed or unmatched name keeps the conservative "tarkista, max 0 m".
- Fixture `reservations_sample.json` (one request, geometry trimmed to 3 vertices): real `EFTSAH51` (active) and `EFTSAA07` (inactive). At fetch time no feature was becomingActive or alwaysActive, so `EFTRAJY41` (becomingActive) and `EFTSAM58` (alwaysActive) are COPIES of the inactive feature with the name and flag set by hand.

## Obstacles and power lines (map-only layers)

- **Obstacles** (Fintraffic AIS, Area 1): `https://www.ais.fi/obstacles-suomi-finland` links
  `ef_efin_area1_obstdata_DD_mon_YYYY.zip`; the latest effective date <= today (UTC) is used (earliest if
  all are in the future; `CHG_` and aerodrome-specific zips ignored). One CSV, `;`-separated. Refreshed
  daily; refresh rejected if empty or >20 % fewer obstacles. Layer `/api/layers/obstacles.geojson?bbox=` (<= 1° x 1°).
  Fixture: `tests/fixtures/obstacles_sample.zip` (50 rows) and `obstacles_page.html`.
- **Power lines** (OpenStreetMap contributors, via Geofabrik `finland-latest.osm.pbf`, ~780 MB): downloaded in a
  background thread at most once per 30 days (only if `.cache/powerlines.geojson` is missing or older), filtered
  with pyosmium to `power=line|minor_line`, simplified (5 m), written to `.cache/powerlines.geojson`, pbf deleted.
  Failures keep the old cache. Layer `/api/layers/powerlines.geojson?bbox=` (<= 0.5° x 0.5°).
  Attribution: `© OpenStreetMap contributors`. Neither source is required nor affects verdicts or `stale`.
