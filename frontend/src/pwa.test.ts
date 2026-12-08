/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Runs against the build output. Skipped locally until `npm run build`; fails in CI if dist is missing.
const built = existsSync('dist/manifest.webmanifest')
if (!built && process.env.CI) {
  it('dist/ has been built (run `npm run build` before `npm test` in CI)', () => {
    expect(built).toBe(true)
  })
}

describe.skipIf(!built)('PWA build output', () => {
  const m = built ? JSON.parse(readFileSync('dist/manifest.webmanifest', 'utf8')) : {}
  const sw = built ? readFileSync('dist/sw.js', 'utf8') : ''
  const denylist = (): RegExp[] => {
    const src = /denylist:\[(.*?)\]\}/.exec(sw)?.[1] ?? ''
    return [...src.matchAll(/\/((?:\\\/|[^/])+)\//g)].map((x) => new RegExp(x[1]))
  }

  it('the web build carries no Tauri plugin code (app-only)', () => {
    const files = readdirSync('dist/assets').filter((f) => f.endsWith('.js'))
    for (const f of files) expect(readFileSync(`dist/assets/${f}`, 'utf8')).not.toContain('plugin:geolocation')
    expect(sw).not.toContain('plugin-geolocation')
  })

  it('manifest has the required fields', () => {
    expect(m).toMatchObject({
      name: 'FlyCheck', short_name: 'FlyCheck', theme_color: '#0f1216',
      background_color: '#0f1216', display: 'standalone', start_url: '/',
    })
    const sizes = m.icons.map((i: { sizes: string }) => i.sizes)
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']))
  })

  it('the app is public: the manifest link sends no credentials', () => {
    const html = readFileSync('dist/index.html', 'utf8')
    expect(html).toMatch(/<link rel="manifest"/)
    expect(html).not.toContain('use-credentials')
  })

  it('index.html links an existing apple-touch-icon (iOS home screen)', () => {
    const html = readFileSync('dist/index.html', 'utf8')
    const href = /<link rel="apple-touch-icon" href="\/([^"]+)"/.exec(html)?.[1]
    expect(href).toBe('icon-192.png')
    expect(existsSync(`dist/${href}`)).toBe(true)
  })

  it('service worker caches nothing at run time; Flyk is network-only and no-store', () => {
    expect(sw.length).toBeGreaterThan(0)
    expect(sw).not.toMatch(/StaleWhileRevalidate|CacheFirst|NetworkFirst/)
    // the one route: flyk.com (announcement names and phone numbers) straight from the network,
    // bypassing the HTTP cache too
    expect([...sw.matchAll(/new \w+\.NetworkOnly\(/g)]).toHaveLength(1)
    const route = /registerRoute\(([^;]*?NetworkOnly\(\{fetchOptions:\{cache:"no-store"\}[^;]*?)\)[,;}]/.exec(sw)?.[1] ?? ''
    expect(route).toContain('"flyk.com"')
  })

  it('no club link: the navigation fallback answers every app URL (no ?k= exception)', () => {
    const d = denylist()
    expect(d.some((r) => r.test('/?k=TOKEN'))).toBe(false)
    expect(d.some((r) => r.test('/'))).toBe(false)
    expect(d.some((r) => r.test('/api/check?lat=1'))).toBe(false) // the app has no server API any more
  })

  it('no request to a server API: no same-origin /api/ path in any built JS (answers are local)', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(m?js)$/.test(e.name) ? [`${d}/${e.name}`] : [])
    const files = walk('dist')
    expect(files.length).toBeGreaterThan(1)
    const js = files.map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(js).toContain('flyk.com/api/') // the scan sees URL strings (Flyk's own API path is fine)
    expect(js).not.toMatch(/["'`]\/api\//)
    expect(js).not.toMatch(/\/api\/(check|layers|traffic|announcements)\b(?!\/announcements\.geojson)/)
  })

  it('ships the MapLibre worker as a hashed asset referenced by the bundle', () => {
    const assets = readdirSync('dist/assets')
    const worker = assets.find((f) => /^maplibre-gl-worker.*\.mjs$/.test(f))
    expect(worker).toBeDefined()
    const js = assets.filter((f) => /^index-.*\.js$/.test(f)).map((f) => readFileSync(`dist/assets/${f}`, 'utf8')).join('\n')
    expect(js).toContain(worker!)
  })

  it('precaches the MapLibre worker for offline use', () => {
    const worker = readdirSync('dist/assets').find((f) => /^maplibre-gl-worker.*\.mjs$/.test(f))
    expect(worker).toBeDefined()
    expect(sw).toContain(`assets/${worker}`)
  })
})
