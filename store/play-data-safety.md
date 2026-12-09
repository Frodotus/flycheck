# Google Play: Data safety form answers

App: FlyCheck (`fi.flycheck.app`). Free; no ads, no purchases, no account. Privacy policy: https://flycheck.fi/privacy/

## Overview

- Does the app collect or share any of the required user data types? **Yes**: location, nothing else.
- Encrypted in transit: **Yes** (HTTPS only; every request goes to Open-Meteo, api.flycheck.fi, data.flycheck.fi, flycheck.fi, flyk.com or the map tile servers: OpenFreeMap, Maanmittauslaitos).
- Data deletion request: no mechanism is needed or offered, because there is no account or user database and FlyCheck stores no user data. Data held by third parties in their server logs expires under their policies (Open-Meteo: up to 90 days). Data on the device is removed by uninstalling the app or clearing its data.

## Location: Precise location

The exact position of every checked point (GPS position or a tapped point) goes to Open-Meteo. The same point rounded to 0.01 degrees (about 0.6 km2, below Google's 3 km2 threshold, so it also counts as precise) goes to the FlyCheck relay, which asks adsb.lol. Declare only Precise location (it covers the rounded value).

- Collected: **Yes** (it leaves the device).
- Shared: **Yes**: with Open-Meteo (terrain elevation) and with adsb.lol via the FlyCheck relay api.flycheck.fi (air traffic). Both act as service providers for app functionality. Open-Meteo may keep request logs (up to 90 days); adsb.lol receives only the rounded point from the relay, never the user's IP address or request directly.
- Processed ephemerally: **No** (third-party servers may log requests; FlyCheck's own relay does not log positions).
- Required or optional: **Required**, answered per Google's definitions. Granting the GPS permission is optional and the app also works with points tapped on the map, but every checked point, tapped or GPS, is sent in the same way and users cannot turn that off, so the data collection is not optional.
- Purpose: App functionality.
- Approximate location: not declared separately (the precise answer covers it).

## Everything else

- Personal info, financial info, health and fitness, messages, photos and videos, audio, files and docs, calendar, contacts: not collected, not shared.
- App activity, web browsing, app info and performance (crash logs, diagnostics): not collected (no analytics, no crash reporting).
- Device or other IDs: not collected by the app.
- Ads: no ads, no advertising ID.
