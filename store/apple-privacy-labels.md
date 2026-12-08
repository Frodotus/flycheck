# App Store Connect: App Privacy answers

App: FlyCheck (`fi.flycheck.app`). Free; no ads, no in-app purchases, no account. Privacy policy URL: https://flycheck.fi/privacy/

## Data types

- **Location → Precise Location**: collected (it leaves the device to Open-Meteo and, rounded to 0.01 degrees, through the FlyCheck relay to adsb.lol; Open-Meteo, the relay's host Cloudflare and the other hosts may keep server logs, while adsb.lol only sees the relay).
  - Purpose: App Functionality (terrain height and nearby air traffic for the checked point).
  - Not linked to identity (no account, no identifiers).
  - Not used for tracking (no ads, no data brokers, no linking with third-party data; no App Tracking Transparency prompt).
- All other data types: not collected (no analytics, no crash reporting, no advertising).

## Location permission text (NSLocationWhenInUseUsageDescription)

The shipped strings (`gen/apple/flycheck-app_iOS/Info.plist` and `InfoPlist.strings`); a test keeps this file in sync with them.

- en: FlyCheck uses your location while the app is open to check the airspace there and to fetch the terrain height and nearby air traffic for the checked point.
- fi: FlyCheck käyttää sijaintiasi vain sovelluksen ollessa auki tarkistaakseen ilmatilan sekä hakeakseen tarkistetun pisteen maaston korkeuden ja lähellä olevan lentoliikenteen.
