/**
 * Port of the retired Python StaticStore tests (StaticStore + build_context) against a frozen fixture build made by
 * the Python build (retired scripts/make_engine_fixture_build.py) and Python-dumped answers
 * (fixtures/static_cases.json).
 */
import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import {
  LANDUSE_LAYER_MARGIN_M, StaticData, cellOf, cellsForBbox, currentVersion, loadManifest, sha256Hex, type FetchLike,
  type FileCache,
} from '../src/staticData'
import { distanceToGeometry, projectGeometry, toXY } from '../src/geo'
import { buildContext, emptyLiveData, type LiveData } from '../src/context'
import { fromStored, toStored, type StoredArea } from '../src/temporaryState'
import type { Announcement, Area, LanduseHit } from '../src/models'
import cases from './fixtures/static_cases.json'

const BASE = 'test/fixtures/build'
const NOW = new Date(cases.now)
const BUILT = new Date(cases.built_at)
const H = 3600_000
const D = 24 * H

const enc = new TextEncoder()
const dec = new TextDecoder()

/** Files from disk, with optional in-memory overrides (string or a function of the original). */
function disk(over: Record<string, string | ((orig: string) => string) | null> = {}): FetchLike {
  return async (path: string) => {
    if (path in over) {
      const o = over[path]
      if (o === null) throw new Error(`not found: ${path}`)
      if (typeof o === 'string') return o
      return o(dec.decode(await readFile(path)))
    }
    return readFile(path)
  }
}

/** A fetchLike over an in-memory file map. */
function mem(files: Record<string, string>): FetchLike {
  return async (path: string) => {
    if (!(path in files)) throw new Error(`not found: ${path}`)
    return enc.encode(files[path])
  }
}

const open = (f: FetchLike = disk(), base = BASE) => StaticData.open(f, base, () => NOW)

type Live = (typeof cases.live)[keyof typeof cases.live]
function liveOf(j: Live | null): LiveData | null {
  if (j === null) return null
  return {
    temporary: (j.temporary as unknown as StoredArea[]).map(fromStored),
    temporaryUnreadable: j.temporaryUnreadable,
    announcements: j.announcements.map((a) => ({ ...a, start: new Date(a.start), end: new Date(a.end) })) as Announcement[],
    reservations: j.reservations,
    terrainM: j.terrainM,
    traffic: j.traffic,
    fresh: new Set(j.fresh),
  }
}

const storedNoGeom = (a: Area) => {
  const { geom: _g, ...rest } = toStored(a)
  void _g
  const z = (t: string | null) => (t ? t.replace('.000Z', 'Z') : t)
  return { ...rest, start: z(rest.start), end: z(rest.end) }
}
const annJson = (a: Announcement) => ({ ...a, start: a.start.toISOString().replace('.000Z', 'Z'), end: a.end.toISOString().replace('.000Z', 'Z') })

type HitJson = Omit<LanduseHit, "point"> & { point: number[] }
function expectHits(got: LanduseHit[] | null, want: HitJson[] | null, where: string) {
  if (want === null) return expect(got, where).toBeNull()
  expect(got, where).not.toBeNull()
  expect(got!.map((h) => [h.kind, h.name, h.inside]), where).toEqual(want.map((h) => [h.kind, h.name, h.inside]))
  got!.forEach((h, i) => {
    expect(Math.abs(h.distanceM - want[i].distanceM), where).toBeLessThanOrEqual(0.1)
    expect(Math.abs(h.point[0] - want[i].point[0]), where).toBeLessThanOrEqual(2e-6)
    expect(Math.abs(h.point[1] - want[i].point[1]), where).toBeLessThanOrEqual(2e-6)
  })
}

describe('StaticData from the Python fixture build', () => {
  it('loads the manifest', async () => {
    const m = await loadManifest(disk(), BASE)
    expect(m.schema).toBe(1)
    expect(Object.keys(m.sets).sort()).toEqual(
      ['aerial', 'aerodromes', 'airspace', 'landuse', 'obstacles', 'population', 'powerlines', 'uas'])
    expect(m.sets.uas.files).toEqual(['uas.json'])
    expect(m.sets.landuse.generatedAt).toBe(cases.built_at)
  })

  it('sha256 via WebCrypto', async () => {
    expect(await sha256Hex(enc.encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('serves every set fresh and the same areas, aerial and aerodromes as Python', async () => {
    const s = await open()
    expect([...s.stale(NOW)]).toEqual([])
    expect(s.areas().map(toStored)).toEqual(cases.all_areas)
    expect(s.aerial().map((a) => ({ name: a.name, geom: a.geom }))).toEqual(cases.aerial)
    expect(s.aerodromes()).toEqual(cases.contexts[0].context.aerodromes)
  })

  it('staleness by manifest age (Stage 2 max ages)', async () => {
    const s = await open()
    const at: Record<string, Date> = {
      now: NOW, uas_edge: new Date(BUILT.getTime() + 3 * H), uas_old: new Date(BUILT.getTime() + 3 * H + 1000),
      days_4: new Date(BUILT.getTime() + 4 * D), days_100: new Date(BUILT.getTime() + 100 * D),
      days_401: new Date(BUILT.getTime() + 401 * D),
    }
    for (const [label, want] of Object.entries(cases.stale)) expect([...s.stale(at[label])].sort(), label).toEqual(want)
  })

  it('landuse_near equals Python (cells, 2 km radius, inside first, holes)', async () => {
    const s = await open()
    for (const c of cases.landuse) expectHits(s.landuseNear(c.lat, c.lon), c.hits, `${c.lat},${c.lon}`)
  })

  it('density equals Python (absent cell = 0 residents)', async () => {
    const s = await open()
    for (const c of cases.density) expect(s.density(c.lat, c.lon, NOW), `${c.lat},${c.lon}`).toEqual(c.density)
  })

  it('contexts equal the Python contexts for every live variant', async () => {
    const s = await open()
    const lives = Object.fromEntries(Object.entries(cases.live).map(([k, v]) => [k, liveOf(v as Live | null)]))
    for (const c of cases.contexts) {
      const where = `${c.live} ${c.lat},${c.lon}`
      const ctx = buildContext(s, lives[c.live], c.lat, c.lon, NOW)
      const want = c.context
      expect([...ctx.stale].sort(), where).toEqual(want.stale)
      expect(ctx.density, where).toEqual(want.density)
      expectHits(ctx.landuse, want.landuse, where)
      expect(ctx.areas.map(storedNoGeom), where).toEqual(want.areas)
      expect(ctx.announcements.map(annJson), where).toEqual(want.announcements)
      expect(ctx.reservations, where).toEqual(want.reservations)
      expect(ctx.terrainM, where).toBe(want.terrainM)
      expect(ctx.traffic, where).toEqual(want.traffic)
      expect(ctx.temporaryUnreadable, where).toEqual(want.temporaryUnreadable)
      expect(ctx.aerial.map((a) => a.name), where).toEqual(want.aerial)
      expect(ctx.aerodromes, where).toEqual(want.aerodromes)
      expect(ctx.now, where).toEqual(NOW)
    }
  })
})

describe('StaticData integrity and live inputs', () => {
  it('sha mismatch marks the set stale and it is not served', async () => {
    const s = await open(disk({
      [`${BASE}/uas.json`]: (orig) => {
        const doc = JSON.parse(orig)
        doc.features = doc.features.slice(0, 1)
        return JSON.stringify(doc)
      },
    }))
    expect(s.stale(NOW).has('uas')).toBe(true)
    expect(s.areas().some((a) => a.source === 'traficom')).toBe(false)
    expect(s.areas().some((a) => a.source === 'openaip')).toBe(true)
    expect(buildContext(s, null, 60.1863, 24.8669, NOW).stale.has('uas')).toBe(true)
  })

  it('corrupt grid cell: population stale, density null and reported', async () => {
    const idx = JSON.parse(dec.decode(await readFile(`${BASE}/population/index.json`))).cells as string[]
    const over: Record<string, (o: string) => string> = {}
    for (const c of idx) over[`${BASE}/population/${c}.json`] = (o) => o.replace('5200', '1')
    const s = await open(disk(over))
    expect(s.stale(NOW).has('population')).toBe(true)
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
    const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
    expect(ctx.density).toBeNull()
    expect(ctx.stale.has('population')).toBe(true)
  })

  it('non-numeric residents (valid hash): density null, population reported stale (Python raises)', async () => {
    const idx = JSON.parse(dec.decode(await readFile(`${BASE}/population/index.json`))).cells as string[]
    const man = JSON.parse(dec.decode(await readFile(`${BASE}/manifest.json`)))
    for (const bad of ['"many"', '1e999']) {
      const over: Record<string, string> = {}
      for (const c of idx) {
        const f = `population/${c}.json`
        const text = dec.decode(await readFile(`${BASE}/${f}`)).replace(/"residents":\d+/g, `"residents":${bad}`)
        over[`${BASE}/${f}`] = text
        man.sets.population.sha256[f] = await sha256Hex(enc.encode(text))
      }
      over[`${BASE}/manifest.json`] = JSON.stringify(man)
      const s = await open(disk(over))
      expect(s.stale(NOW).has('population'), bad).toBe(false) // the set itself is intact
      expect(s.density(60.1725, 24.935, NOW), bad).toBeNull()
      const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
      expect(ctx.density, bad).toBeNull()
      expect(ctx.stale.has('population'), bad).toBe(true)
    }
  })

  it('corrupt land use: landuseNear null, not reported stale (as Python)', async () => {
    const idx = JSON.parse(dec.decode(await readFile(`${BASE}/landuse/index.json`))).cells as string[]
    const over: Record<string, (o: string) => string> = {}
    for (const c of idx) over[`${BASE}/landuse/${c}.json`] = (o) => o.replace('Kamppi', 'Kampp1')
    const s = await open(disk(over))
    expect(s.landuseNear(63.5, 28.0)).toBeNull()
    const ctx = buildContext(s, null, 63.5, 28.0, NOW)
    expect(ctx.landuse).toBeNull()
    expect(ctx.density).toEqual({ gridId: '1kmN7041E0549', residents: 0 })
    expect([...ctx.stale].sort()).toEqual(['flyk', 'temporary'])
  })

  it('missing file, unsafe path or missing digest -> set stale', async () => {
    const missing = await open(disk({ [`${BASE}/aerial.json`]: null }))
    expect(missing.stale(NOW).has('aerial')).toBe(true)
    expect(missing.aerial()).toEqual([])
    const m = JSON.parse(dec.decode(await readFile(`${BASE}/manifest.json`)))
    m.sets.aerodromes.files = ['../aerodromes.json']
    m.sets.obstacles.sha256 = {}
    const s = await open(disk({ [`${BASE}/manifest.json`]: JSON.stringify(m) }))
    expect([...s.stale(NOW)].sort()).toEqual(['aerodromes', 'obstacles'])
    expect(s.aerodromes()).toEqual([])
  })

  it('manifest unreadable: everything stale, nothing served', async () => {
    for (const bad of [null, '{', '{"schema":1,"generated_at":"x","sets":{"uas":{"files":[]}}}']) {
      const s = await open(disk({ [`${BASE}/manifest.json`]: bad }))
      expect(s.stale(NOW).size, String(bad)).toBe(8)
      expect(s.areas()).toEqual([])
      expect(s.landuseNear(60.1725, 24.935)).toBeNull()
      const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
      expect([...ctx.stale].sort()).toEqual(['aerial', 'aerodromes', 'airspace', 'flyk', 'population', 'temporary', 'uas'])
    }
  })

  it('staleness from a manifest age: still served, but reported', async () => {
    const m = JSON.parse(dec.decode(await readFile(`${BASE}/manifest.json`)))
    const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z')
    m.sets.uas.generated_at = iso(NOW.getTime() - 4 * H)
    m.sets.airspace.generated_at = iso(NOW.getTime() - D)
    m.sets.population.generated_at = iso(NOW.getTime() - 401 * D)
    const s = await open(disk({ [`${BASE}/manifest.json`]: JSON.stringify(m) }))
    const st = s.stale(NOW)
    expect(st.has('uas') && !st.has('airspace') && st.has('population')).toBe(true)
    expect(s.areas().some((a) => a.source === 'traficom')).toBe(true)
    const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
    expect(ctx.stale.has('uas') && ctx.stale.has('population')).toBe(true)
    expect(ctx.density).toBeNull()
  })

  it('follows base/current when present', async () => {
    const files: Record<string, string> = {}
    for (const f of ['manifest.json', 'uas.json']) files[`out/v1/${f}`] = dec.decode(await readFile(`${BASE}/${f}`))
    const m = JSON.parse(files['out/v1/manifest.json'])
    m.sets = { uas: m.sets.uas }
    files['out/current/manifest.json'] = JSON.stringify(m)
    files['out/current/uas.json'] = files['out/v1/uas.json']
    const s = await StaticData.open(mem(files), 'out', () => NOW)
    expect(s.stale(NOW).has('uas')).toBe(false)
    expect(s.areas().length).toBe(JSON.parse(files['out/v1/uas.json']).features.length)
    const flat = await StaticData.open(mem({ 'out/manifest.json': files['out/current/manifest.json'], 'out/uas.json': files['out/v1/uas.json'] }), 'out', () => NOW)
    expect(flat.stale(NOW).has('uas')).toBe(false)
  })

  it('the temporary copy replaces the OpenAIP one only while the feed is fresh', async () => {
    const s = await open()
    const d = s.areas('openaip').find((a) => a.name.startsWith('EFD524A'))!
    const t: Area = { ...d, id: 't1', source: 'temporary', temporary: true, code: 'efd524a', activation: 'active' }
    expect(s.areas('openaip', [t]).some((a) => a.name.startsWith('EFD524A'))).toBe(false)
    expect(s.areas(undefined, [t])).toContain(t)
    expect(s.areas('openaip', [t], false).some((a) => a.name.startsWith('EFD524A'))).toBe(true)
    expect(s.areas('openaip').some((a) => a.name.startsWith('EFD524A'))).toBe(true)
    const live: LiveData = { ...emptyLiveData(), temporary: [t], fresh: new Set(['flyk']) }
    const ctx = buildContext(s, live, 61.7625, 24.035, NOW)
    expect(ctx.stale.has('temporary')).toBe(true)
    expect(ctx.areas.filter((a) => a.name.startsWith('EFD524A')).length).toBe(2) // stale: both kept
    expect(ctx.reservations).toBeNull()
  })

  it('R/D activity is used only while the airspaces feed is fresh; it is never reported stale', async () => {
    const s = await open()
    const st = { EFR95: { active: false, becomingActive: false, alwaysActive: false, activity: 'NOTAM' } }
    const fresh = buildContext(s, { ...emptyLiveData(), areaStatus: st, fresh: new Set(['areaStatus']) }, 60.1725, 24.935, NOW)
    expect(fresh.areaStatus).toEqual(st)
    const old = buildContext(s, { ...emptyLiveData(), areaStatus: st, fresh: new Set() }, 60.1725, 24.935, NOW)
    expect(old.areaStatus).toBeNull()
    expect(old.stale.has('areaStatus')).toBe(false)
  })

  it('no live data: temporary/flyk stale, terrain/traffic unknown', async () => {
    const ctx = buildContext(await open(), null, 60.1725, 24.935, NOW)
    expect([...ctx.stale].sort()).toEqual(['flyk', 'temporary'])
    expect(ctx.terrainM).toBeNull()
    expect(ctx.traffic).toBeNull()
    expect(ctx.reservations).toBeNull()
    expect(ctx.areaStatus).toBeNull()
    expect(ctx.announcements).toEqual([])
    expect(ctx.temporaryUnreadable).toEqual([])
  })
})

describe('grid cells', () => {
  it('cellOf matches the Stage 2 grid', () => {
    expect(cellOf(25.0, 62.0)).toEqual([60, 60])
    expect(cellOf(24.9990, 62.0020)).toEqual([59, 60])
    expect(cellOf(19.0, 59.0)).toEqual([0, 0])
    expect(cellOf(18.95, 58.99)).toEqual([-1, -1])
  })

  it('cell-boundary land-use lookup reaches the neighbour cell', async () => {
    // polygon only in cell ix 60 (lon >= 25.0); the point is on the west side of the edge, cell 59
    const poly = { type: 'Polygon', coordinates: [[[25.0005, 62.001], [25.01, 62.001], [25.01, 62.004], [25.0005, 62.004], [25.0005, 62.001]]] }
    const cell = JSON.stringify({ type: 'FeatureCollection', features: [{
      type: 'Feature', geometry: poly, id: 0, properties: { layer: 'landuse', kind: 'residential', name: 'Naapuri' } }] })
    const index = JSON.stringify({ cells: ['60_60'] })
    const ts = NOW.toISOString().replace(/\.\d{3}Z$/, 'Z')
    const files = ['landuse/60_60.json', 'landuse/index.json']
    const manifest = JSON.stringify({ schema: 1, generated_at: ts, sets: { landuse: {
      generated_at: ts, count: 1, files,
      sha256: { [files[0]]: await sha256Hex(enc.encode(cell)), [files[1]]: await sha256Hex(enc.encode(index)) },
      licence: 'ODbL 1.0', source_url: 'x' } } })
    const s = await StaticData.open(mem({ 'b/manifest.json': manifest, 'b/landuse/60_60.json': cell, 'b/landuse/index.json': index }), 'b', () => NOW)
    const hits = s.landuseNear(62.002, 24.999)!
    expect(hits.length).toBe(1)
    expect(hits[0].name).toBe('Naapuri')
    expect(hits[0].inside).toBe(false)
    expect(hits[0].distanceM).toBeGreaterThan(70)
    expect(hits[0].distanceM).toBeLessThan(100)
    expect(s.landuseNear(62.002, 24.999 - 0.05)).toEqual([])
  })
})

// --- Stage 4: versioned pointer (current.json) and lazy, cached, verified grid loading ------------

const FILES: string[] = []
const FIX: Record<string, Uint8Array> = {}
async function fixtureFiles(): Promise<Record<string, Uint8Array>> {
  if (FILES.length) return FIX
  const man = JSON.parse(dec.decode(await readFile(`${BASE}/manifest.json`)))
  FILES.push('manifest.json', ...Object.values(man.sets as Record<string, { files: string[] }>).flatMap((s) => s.files))
  for (const f of FILES) FIX[f] = new Uint8Array(await readFile(`${BASE}/${f}`))
  return FIX
}

/** A published layout `d/current.json` -> `d/<version>/...` over the fixture build, logging fetches. */
async function published(versions: Record<string, Record<string, Uint8Array | string>> = {}) {
  const fix = await fixtureFiles()
  const files = new Map<string, Uint8Array | string>()
  for (const [rel, b] of Object.entries(fix)) files.set(`d/v1/${rel}`, b)
  for (const [v, over] of Object.entries(versions)) for (const [rel, b] of Object.entries(over)) files.set(`d/${v}/${rel}`, b)
  files.set('d/current.json', JSON.stringify({ version: 'v1' }))
  const log: string[] = []
  const fetchLike: FetchLike = async (path) => {
    log.push(path)
    const b = files.get(path)
    if (b === undefined) throw new Error(`not found: ${path}`)
    return b
  }
  return { files, log, fetchLike }
}

class MemCache implements FileCache {
  readonly store = new Map<string, Uint8Array>()
  gets = 0
  async get(sha: string) { this.gets++; return this.store.get(sha) }
  async put(sha: string, bytes: Uint8Array) { this.store.set(sha, bytes) }
}

const lazy = (f: FetchLike, cache?: FileCache) => StaticData.open(f, 'd', { clock: () => NOW, lazyGrid: true, cache })
const gridFetches = (log: string[]) => log.filter((p) => /\/(landuse|population|powerlines)\//.test(p))

describe('versioned pointer (current.json)', () => {
  it('resolves current.json to the version dir and never reads a current/ path', async () => {
    const { log, fetchLike } = await published()
    for (const s of [await StaticData.open(fetchLike, 'd', { clock: () => NOW }), await lazy(fetchLike)]) {
      expect([...s.stale(NOW)]).toEqual([])
      expect(s.version).toBe('v1')
    }
    expect(log.filter((p) => p !== 'd/current.json').every((p) => p.startsWith('d/v1/'))).toBe(true)
    expect(log.some((p) => p.includes('/current/'))).toBe(false)
  })

  it('a publish swap during open keeps the version it opened (no mixed versions)', async () => {
    // v2: every file different; current.json flips to v2 right after it is read
    await fixtureFiles()
    const v2: Record<string, string> = {}
    for (const rel of FILES) v2[rel] = 'garbage'
    const { files, log, fetchLike } = await published({ v2 })
    const swapping: FetchLike = async (path) => {
      const r = await fetchLike(path)
      if (path === 'd/current.json') files.set('d/current.json', JSON.stringify({ version: 'v2' }))
      return r
    }
    for (const lazyGrid of [false, true]) {
      files.set('d/current.json', JSON.stringify({ version: 'v1' }))
      log.length = 0
      const s = await StaticData.open(swapping, 'd', { clock: () => NOW, lazyGrid })
      await s.ensureArea(60.1725, 24.935, 0)
      expect([...s.stale(NOW)], `lazy=${lazyGrid}`).toEqual([])
      expect(s.version).toBe('v1')
      expect(log.filter((p) => p !== 'd/current.json').every((p) => p.startsWith('d/v1/')), `lazy=${lazyGrid}`).toBe(true)
      expect(s.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
    }
  })

  it('unreadable or unsafe current.json: nothing mixed in (flat base, else all stale)', async () => {
    for (const bad of ['{', '{"version":"../x"}', '{"version":""}', '{"version":"a/b"}', '{"version":1}']) {
      const { files, fetchLike } = await published()
      files.set('d/current.json', bad)
      const s = await lazy(fetchLike)
      expect(s.stale(NOW).size, bad).toBe(8)
      expect(s.version, bad).toBeNull()
    }
  })

  it('currentVersion reads the pointer (for the periodic re-check)', async () => {
    const { files, fetchLike } = await published()
    expect(await currentVersion(fetchLike, 'd')).toBe('v1')
    files.set('d/current.json', '{"version":"../v1"}')
    expect(await currentVersion(fetchLike, 'd')).toBeNull()
    files.delete('d/current.json')
    expect(await currentVersion(fetchLike, 'd')).toBeNull()
  })
})

describe('lazy grid loading', () => {
  it('opens without reading any grid cell; country sets are verified up front', async () => {
    const { log, fetchLike } = await published()
    const s = await lazy(fetchLike)
    expect(gridFetches(log)).toEqual([])
    expect(s.areas().map(toStored)).toEqual(cases.all_areas)
    expect([...s.stale(NOW)]).toEqual([])
  })

  it('a cell not ensured is unavailable: density null + population stale, land use null (never empty)', async () => {
    const { fetchLike } = await published()
    const s = await lazy(fetchLike)
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
    expect(s.landuseNear(60.1725, 24.935)).toBeNull()
    const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
    expect(ctx.density).toBeNull()
    expect(ctx.stale.has('population')).toBe(true)
    expect(ctx.landuse).toBeNull()
    // ensured elsewhere does not make this point available
    await s.ensureArea(63.5, 28.0, 0)
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
    expect(s.landuseNear(60.1725, 24.935)).toBeNull()
  })

  it('ensured cells answer exactly as eager for every static_cases point', async () => {
    const eager = await open()
    const { fetchLike } = await published()
    const lives = Object.fromEntries(Object.entries(cases.live).map(([k, v]) => [k, liveOf(v as Live | null)]))
    for (const c of cases.landuse) {
      const s = await lazy(fetchLike)
      await s.ensureArea(c.lat, c.lon, 0)
      expect(s.landuseNear(c.lat, c.lon), `${c.lat},${c.lon}`).toEqual(eager.landuseNear(c.lat, c.lon))
      expectHits(s.landuseNear(c.lat, c.lon), c.hits, `${c.lat},${c.lon}`)
    }
    for (const c of cases.density) {
      const s = await lazy(fetchLike)
      await s.ensureArea(c.lat, c.lon, 0)
      expect(s.density(c.lat, c.lon, NOW), `${c.lat},${c.lon}`).toEqual(c.density)
    }
    for (const c of cases.contexts) {
      const s = await lazy(fetchLike)
      await s.ensureArea(c.lat, c.lon, 0)
      const where = `${c.live} ${c.lat},${c.lon}`
      const got = buildContext(s, lives[c.live], c.lat, c.lon, NOW)
      const want = buildContext(eager, lives[c.live], c.lat, c.lon, NOW)
      expect(got, where).toEqual(want)
      expect([...got.stale].sort(), where).toEqual(c.context.stale)
    }
  })

  it('ensureArea with a radius covers every point within it', async () => {
    const eager = await open()
    const { fetchLike } = await published()
    const s = await lazy(fetchLike)
    await s.ensureArea(60.1725, 24.935, 3000)
    for (const [dlat, dlon] of [[0.02, 0], [-0.02, 0], [0, 0.05], [0, -0.05], [0.019, 0.039]]) {
      const [lat, lon] = [60.1725 + dlat, 24.935 + dlon]
      expect(s.density(lat, lon, NOW), `${lat},${lon}`).toEqual(eager.density(lat, lon, NOW))
      expect(s.landuseNear(lat, lon), `${lat},${lon}`).toEqual(eager.landuseNear(lat, lon))
    }
  })

  it('reads only the needed cells (land use 2 km, population +-1 cell), each once', async () => {
    const { log, fetchLike } = await published()
    const s = await lazy(fetchLike)
    await Promise.all([s.ensureArea(60.1725, 24.935, 0), s.ensureArea(60.1725, 24.935, 0)])
    await s.ensureArea(60.1725, 24.935, 0)
    const got = gridFetches(log)
    expect(new Set(got).size).toBe(got.length)
    expect(got.sort()).toEqual(['d/v1/landuse/59_23.json', 'd/v1/population/58_23.json', 'd/v1/population/59_23.json'])
  })

  it('sha mismatch on a lazily loaded cell: the set is stale for the session', async () => {
    const tamper = (o: Uint8Array | string) => (typeof o === 'string' ? o : dec.decode(o)).replace('5200', '5201')
    const { files, fetchLike } = await published()
    files.set('d/v1/population/59_23.json', tamper(files.get('d/v1/population/59_23.json')!))
    const s = await lazy(fetchLike)
    await s.ensureArea(63.5, 28.0, 0) // a good cell first
    expect(s.density(63.5, 28.0, NOW)).not.toBeNull()
    await s.ensureArea(60.1725, 24.935, 0)
    expect(s.stale(NOW).has('population')).toBe(true)
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
    expect(s.density(63.5, 28.0, NOW)).toBeNull() // whole set, also the good cell
    expect(buildContext(s, null, 63.5, 28.0, NOW).stale.has('population')).toBe(true)
    // the file being fixed later does not bring the set back in this session
    files.set('d/v1/population/59_23.json', FIX['population/59_23.json'])
    await s.ensureArea(60.1725, 24.935, 0)
    expect(s.stale(NOW).has('population')).toBe(true)

    const lu = await published()
    lu.files.set('d/v1/landuse/59_23.json', tamper(lu.files.get('d/v1/landuse/59_23.json')!).replace('Kamppi', 'Kampp1'))
    const t = await lazy(lu.fetchLike)
    await t.ensureArea(60.1725, 24.935, 0)
    expect(t.stale(NOW).has('landuse')).toBe(true)
    expect(t.landuseNear(60.1725, 24.935)).toBeNull()
    expect(t.landuseNear(63.5, 28.0)).toBeNull()
  })

  it('a failed cell fetch is unavailable (not stale) and retried by the next ensureArea', async () => {
    const { files, fetchLike } = await published()
    const keep = files.get('d/v1/population/59_23.json')!
    files.delete('d/v1/population/59_23.json')
    const s = await lazy(fetchLike)
    await s.ensureArea(60.1725, 24.935, 0)
    expect(s.stale(NOW).has('population')).toBe(false)
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
    files.set('d/v1/population/59_23.json', keep)
    await s.ensureArea(60.1725, 24.935, 0)
    expect(s.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
  })

  it('cache hit avoids the refetch; a corrupt cache entry is refetched, not trusted', async () => {
    const cache = new MemCache()
    const first = await published()
    const a = await lazy(first.fetchLike, cache)
    await a.ensureArea(60.1725, 24.935, 0)
    const man = JSON.parse(dec.decode(FIX['manifest.json']))
    expect(cache.store.has(man.sets.population.sha256['population/59_23.json'])).toBe(true)
    expect(cache.store.has(man.sets.uas.sha256['uas.json'])).toBe(true)

    const second = await published()
    const b = await lazy(second.fetchLike, cache)
    await b.ensureArea(60.1725, 24.935, 0)
    expect(second.log.sort()).toEqual(['d/current.json', 'd/v1/manifest.json'])
    expect(b.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
    expect([...b.stale(NOW)]).toEqual([])

    cache.store.set(man.sets.population.sha256['population/59_23.json'], enc.encode('corrupt'))
    const third = await published()
    const c = await lazy(third.fetchLike, cache)
    await c.ensureArea(60.1725, 24.935, 0)
    expect(gridFetches(third.log)).toEqual(['d/v1/population/59_23.json'])
    expect(c.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
    expect([...c.stale(NOW)]).toEqual([])
  })

  it('a failing cache (private mode) is ignored', async () => {
    const broken: FileCache = { get: async () => { throw new Error('no idb') }, put: async () => { throw new Error('no idb') } }
    const { fetchLike } = await published()
    const s = await lazy(fetchLike, broken)
    await s.ensureArea(60.1725, 24.935, 0)
    expect([...s.stale(NOW)]).toEqual([])
    expect(s.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
  })

  it('eager mode: ensureArea is a no-op', async () => {
    const s = await open()
    await s.ensureArea(60.1725, 24.935, 0)
    expect(s.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
  })
})

describe('bbox feature queries (map layers; never rule inputs)', () => {
  // Raja (id 2) spans cells 59_60 and 60_60; Reika (id 4) spans 61..62 x 65..66
  const RAJA: [number, number, number, number] = [24.99, 61.999, 25.01, 62.005]

  it('cellsForBbox: every cell the bbox touches, widened by a margin in metres', () => {
    expect(cellsForBbox([24.99, 62.001, 25.01, 62.003]).sort()).toEqual([[59, 60], [60, 60]])
    const wide = cellsForBbox([24.95, 62.01, 24.96, 62.02], 3000)
    expect(wide).toContainEqual([59, 60])
    expect(wide).toContainEqual([58, 60])
    expect(wide).toContainEqual([59, 59])
  })

  it('lazy: null until the cells are ensured (never empty), then each feature once, by id', async () => {
    const { log, fetchLike } = await published()
    const s = await lazy(fetchLike)
    expect(s.featuresIn('landuse', RAJA)).toBeNull()
    await s.ensureBbox('landuse', RAJA)
    expect(gridFetches(log).sort()).toEqual(['d/v1/landuse/59_60.json', 'd/v1/landuse/60_60.json'])
    const got = s.featuresIn('landuse', RAJA)!
    expect(got.map((f) => f.id)).toEqual([2])
    expect(got[0].properties).toEqual({ layer: 'landuse', kind: 'industrial', name: 'Raja' })
    // a cell not in the build is empty (as the live services), not unavailable
    expect(s.featuresIn('landuse', [20.0, 59.5, 20.01, 59.51])).toEqual([])
  })

  it('a margin loads (and needs) the neighbouring cells too', async () => {
    const { fetchLike } = await published()
    const s = await lazy(fetchLike)
    const box: [number, number, number, number] = [25.06, 62.01, 25.07, 62.02] // cell 60_60 only
    await s.ensureBbox('landuse', box)
    expect(s.featuresIn('landuse', box)!.map((f) => f.id)).toEqual([2])
    expect(s.featuresIn('landuse', box, 6000)).toBeNull() // 59_60 needed but not loaded
    await s.ensureBbox('landuse', box, 6000)
    expect(s.featuresIn('landuse', box, 6000)!.map((f) => f.id)).toEqual([2])
  })

  it('loading cells for a layer does not change any answer', async () => {
    const { fetchLike } = await published()
    const s = await lazy(fetchLike)
    await s.ensureBbox('population', [24.9, 60.15, 24.98, 60.2])
    await s.ensureBbox('landuse', [24.9, 60.15, 24.98, 60.2])
    const ctx = buildContext(s, null, 60.1725, 24.935, NOW)
    expect(ctx.stale.has('population')).toBe(false)
    expect(s.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
  })

  it('a tampered cell makes the set unavailable (null) and stale for the session', async () => {
    const { files, fetchLike } = await published()
    files.set('d/v1/landuse/59_60.json', dec.decode(files.get('d/v1/landuse/59_60.json') as Uint8Array).replace('Raja', 'Raj4'))
    const s = await lazy(fetchLike)
    await s.ensureBbox('landuse', RAJA)
    expect(s.featuresIn('landuse', RAJA)).toBeNull()
    expect(s.stale(NOW).has('landuse')).toBe(true)
  })

  it('a failed cell read stays unavailable and is retried', async () => {
    const { files, fetchLike } = await published()
    const keep = files.get('d/v1/powerlines/60_64.json')!
    files.delete('d/v1/powerlines/60_64.json')
    const s = await lazy(fetchLike)
    const box: [number, number, number, number] = [25.0, 62.19, 25.02, 62.21]
    await s.ensureBbox('powerlines', box)
    expect(s.featuresIn('powerlines', box)).toBeNull()
    expect(s.stale(NOW).has('powerlines')).toBe(false)
    files.set('d/v1/powerlines/60_64.json', keep)
    await s.ensureBbox('powerlines', box)
    expect(s.featuresIn('powerlines', box)!.map((f) => f.properties)).toEqual([{ power: 'line', voltage: null }])
  })

  it('eager: features without ensuring', async () => {
    const s = await open()
    expect(s.featuresIn('population', [24.93, 60.17, 24.94, 60.175])!.map((f) => f.id)).toEqual(['1kmN6672E0385'])
  })

  it('obstacles: the verified country set; none when it does not match the manifest', async () => {
    const s = await open()
    const obs = s.obstacles()
    expect(obs).toHaveLength(50)
    expect(obs.find((o) => o.id === 'EFINOB 10031')).toEqual({
      id: 'EFINOB 10031', type: 'Mast', heightAglM: 108, elevMslM: 300, lit: true, lat: 61.9308305888, lon: 25.7317584521,
    })
    const bad = await open(disk({ [`${BASE}/obstacles.json`]: (o) => o.replace('Mast', 'Mest') }))
    expect(bad.obstacles()).toEqual([])
    expect(bad.stale(NOW).has('obstacles')).toBe(true)
  })

  it('landuseLayer: areas in the bbox + one merged 150 m buffer outline; null while cells load', async () => {
    const { fetchLike } = await published()
    const s = await lazy(fetchLike)
    expect(s.landuseLayer(RAJA)).toBeNull()
    await s.ensureBbox('landuse', RAJA, LANDUSE_LAYER_MARGIN_M)
    const feats = s.landuseLayer(RAJA)!
    expect(feats.map((f) => f.properties)).toEqual([
      { role: 'area', kind: 'industrial', name: 'Raja' }, { role: 'buffer' },
    ])
    const buf = feats[1].geometry as { type: string; coordinates: number[][][] }
    expect(buf.type).toBe('MultiLineString')
    // Raja is ~520 m x 445 m: its buffer is one ring 150 m (+ raster margin) outside it
    expect(buf.coordinates).toHaveLength(1)
    const raja = projectGeometry(feats[0].geometry as never)
    for (const [lon, lat] of buf.coordinates[0]) {
      const d = distanceToGeometry(toXY(lat, lon), raja)
      expect(d).toBeGreaterThanOrEqual(150 - 0.2) // 6-dp lon/lat rounding
      expect(d).toBeLessThanOrEqual(150 + 7 * 25)
    }
    // no land use in the bbox (nor within reach): nothing drawn
    await s.ensureBbox('landuse', [20.0, 59.5, 20.01, 59.51], LANDUSE_LAYER_MARGIN_M)
    expect(s.landuseLayer([20.0, 59.5, 20.01, 59.51])).toEqual([])
  })
})

describe('served(set): verified and readable, regardless of age', () => {
  it('true for a verified set even when too old; false when missing or mismatching', async () => {
    const s = await open()
    expect(s.served('airspace')).toBe(true)
    expect(s.served('obstacles')).toBe(true)
    const old = await StaticData.open(disk(), BASE, () => new Date(NOW.getTime() + 400 * D))
    expect(old.stale(new Date(NOW.getTime() + 400 * D)).has('airspace')).toBe(true)
    expect(old.served('airspace')).toBe(true)
    const bad = await open(disk({ [`${BASE}/obstacles.json`]: (o) => o.replace('Mast', 'Mest') }))
    expect(bad.served('obstacles')).toBe(false)
    const none = await StaticData.open(() => Promise.reject(new Error('offline')), 'x', { lazyGrid: true })
    expect(none.served('airspace')).toBe(false)
  })
})
