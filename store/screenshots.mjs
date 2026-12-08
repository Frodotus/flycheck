#!/usr/bin/env node
// Store screenshots (Play phone, App Store 6.7"), fi and en, two states each. NOT run by the tests
// or CI: run it by hand (it starts a browser; heavy on a small machine).
//
// Usage (from the repo root, after `cd frontend && npm ci && npm run build`):
//   node store/screenshots.mjs [--out store/screenshots]
// It shoots the WEB build (frontend/dist), not the Tauri build: in a browser the app uses the browser
// geolocation API, which Playwright fakes (granted permission + SHOT_LAT/SHOT_LON); the Tauri build
// would call the native plugin, which does not exist there. The preview is served on port 5173
// (`--strictPort`) because only that origin (plus the app origins) is in the data/relay CORS lists;
// stop any dev server using 5173 first.
// Environment:
//   FLYCHECK_URL         page to shoot instead of the local preview (e.g. https://flycheck.fi);
//                        then no preview server is started.
//   CHROMIUM_PATH        Chromium/Chrome executable, used with `playwright-core` when full
//                        `playwright` is not installed (e.g. /usr/bin/google-chrome-stable).
//   SHOT_LAT, SHOT_LON   fake device position (default near Helsinki-Vantaa, 60.30, 24.95); the map is centred on it
//                        and the second shot taps the map centre to show a checked point.
// Playwright: `npm i --no-save playwright` (or playwright-core + CHROMIUM_PATH) in /tmp or frontend/.
//
// Output: <out>/<play|appstore>/<fi|en>/<01-map|02-check>.png
//   play     1080x1920 = 360x640 CSS px at deviceScaleFactor 3
//   appstore 1290x2796 = 430x932 CSS px at deviceScaleFactor 3
// The map style and data come from the network (OpenFreeMap, data.flycheck.fi), so run online. The
// language is set through the localStorage key the app uses (flycheck.lang).
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const require = createRequire(join(root, 'frontend', 'package.json'))

const LANG_KEY = 'flycheck.lang' // frontend/src/lib/i18n.ts LANG_KEY
const DEVICES = {
  play: { width: 360, height: 640, deviceScaleFactor: 3 },
  appstore: { width: 430, height: 932, deviceScaleFactor: 3 },
}
const LANGS = ['fi', 'en']
const lat = Number(process.env.SHOT_LAT ?? 60.30)
const lon = Number(process.env.SHOT_LON ?? 24.95)

const outIdx = process.argv.indexOf('--out')
const out = resolve(outIdx > 0 ? process.argv[outIdx + 1] : join(here, 'screenshots'))

function loadPlaywright() {
  for (const name of ['playwright', 'playwright-core']) {
    try { return require(name) } catch { /* try the next one */ }
  }
  throw new Error('install playwright (npm i --no-save playwright) or playwright-core with CHROMIUM_PATH')
}

async function startPreview() {
  const port = 5173
  const p = spawn('npx', ['vite', 'preview', '--port', '5173', '--strictPort'], {
    cwd: join(root, 'frontend'), stdio: ['ignore', 'pipe', 'inherit'],
  })
  const url = `http://localhost:${port}/`
  await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error('vite preview did not start')), 30_000)
    p.stdout.on('data', (d) => { if (String(d).includes(String(port))) { clearTimeout(t); ok() } })
    p.on('exit', (c) => fail(new Error(`vite preview exited (${c}); run npm run build first`)))
  })
  return { url, stop: () => p.kill() }
}

async function main() {
  const pw = loadPlaywright()
  const chromium = pw.chromium
  const preview = process.env.FLYCHECK_URL ? null : await startPreview()
  const url = process.env.FLYCHECK_URL ?? preview.url
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
  try {
    for (const [device, vp] of Object.entries(DEVICES)) {
      for (const lang of LANGS) {
        const ctx = await browser.newContext({
          viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.deviceScaleFactor,
          isMobile: true, hasTouch: true, locale: lang === 'fi' ? 'fi-FI' : 'en-GB',
          geolocation: { latitude: lat, longitude: lon }, permissions: ['geolocation'],
        })
        await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } }, [LANG_KEY, lang])
        const page = await ctx.newPage()
        const dir = join(out, device, lang)
        mkdirSync(dir, { recursive: true })
        await page.goto(url, { waitUntil: 'networkidle' })
        await page.waitForTimeout(3000) // map tiles, first data
        await page.screenshot({ path: join(dir, '01-map.png') })
        // a checked point: tap the middle of the map
        await page.mouse.click(vp.width / 2, vp.height / 2)
        await page.waitForTimeout(3000)
        await page.screenshot({ path: join(dir, '02-check.png') })
        await ctx.close()
        console.log(`${device}/${lang}: ${vp.width * vp.deviceScaleFactor}x${vp.height * vp.deviceScaleFactor}`)
      }
    }
  } finally {
    await browser.close()
    preview?.stop()
  }
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1) })
