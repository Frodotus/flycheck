/**
 * The content-addressed layout (schema 2, FlyCheck Stage 6): current.json -> per-set indexes ->
 * blobs by sha256. The same fixture build in both layouts (fixtures/build = schema 1 flat,
 * fixtures/build-v2 = schema 2, made by the retired Python scripts/make_engine_fixture_build.py, now frozen) answers the same.
 */
import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { StaticData, currentVersion, sha256Hex, type FetchLike, type FileCache } from '../src/staticData'
import { buildContext, type LiveData } from '../src/context'
import { fromStored, toStored, type StoredArea } from '../src/temporaryState'
import type { Announcement } from '../src/models'
import cases from './fixtures/static_cases.json'

const V1 = 'test/fixtures/build'
const V2 = 'test/fixtures/build-v2'
const NOW = new Date(cases.now)
const BUILT = new Date(cases.built_at)
const H = 3600_000
const D = 24 * H
const enc = new TextEncoder()
const dec = new TextDecoder()

type Over = Record<string, string | Uint8Array | null>
/** The schema-2 fixture over HTTP: blobs arrive gzip-decoded (Content-Encoding: gzip). */
function v2(over: Over = {}) {
  const log: string[] = []
  const fetchLike: FetchLike = async (path) => {
    log.push(path)
    if (path in over) {
      const o = over[path]
      if (o === null) throw new Error(`not found: ${path}`)
      return o
    }
    const raw = await readFile(path)
    return path.includes('/blobs/') ? gunzipSync(raw) : raw
  }
  return { log, fetchLike }
}
const v1 = (): FetchLike => (path) => readFile(path)

const pointerText = async () => dec.decode(await readFile(`${V2}/current.json`))
const pointer = async () => JSON.parse(await pointerText()) as { sets: Record<string, { index: string }> }
const indexOf = async (set: string) => {
  const sha = (await pointer()).sets[set].index
  const path = `${V2}/index/${set}/${sha}.json`
  return { sha, path, doc: JSON.parse(dec.decode(await readFile(path))) as { files: Record<string, string> } }
}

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

const STALE_AT: [string, Date][] = [
  ['now', NOW], ['uas_edge', new Date(BUILT.getTime() + 3 * H)], ['uas_old', new Date(BUILT.getTime() + 3 * H + 1000)],
  ['days_4', new Date(BUILT.getTime() + 4 * D)], ['days_100', new Date(BUILT.getTime() + 100 * D)],
  ['days_401', new Date(BUILT.getTime() + 401 * D)],
]

async function expectSameAnswers(a: StaticData, b: StaticData, ensure = false) {
  for (const [label, at] of STALE_AT) expect([...b.stale(at)].sort(), label).toEqual([...a.stale(at)].sort())
  expect(b.areas().map(toStored)).toEqual(a.areas().map(toStored))
  expect(b.aerial()).toEqual(a.aerial())
  expect(b.aerodromes()).toEqual(a.aerodromes())
  expect(b.obstacles()).toEqual(a.obstacles())
  for (const { lat, lon } of [...cases.landuse, ...cases.density]) {
    if (ensure) await b.ensureArea(lat, lon)
    expect(b.landuseNear(lat, lon), `${lat},${lon}`).toEqual(a.landuseNear(lat, lon))
    expect(b.density(lat, lon, NOW), `${lat},${lon}`).toEqual(a.density(lat, lon, NOW))
  }
  for (const c of cases.contexts) {
    const live = liveOf(cases.live[c.live as keyof typeof cases.live])
    if (ensure) await b.ensureArea(c.lat, c.lon)
    expect(buildContext(b, live, c.lat, c.lon, NOW), `${c.lat},${c.lon},${c.live}`)
      .toEqual(buildContext(a, live, c.lat, c.lon, NOW))
  }
}

class MemCache implements FileCache {
  store = new Map<string, Uint8Array>()
  async get(sha: string) {
    return this.store.get(sha)
  }
  async put(sha: string, bytes: Uint8Array) {
    this.store.set(sha, bytes)
  }
}

describe('schema 2 answers exactly as schema 1 (same fixture build)', () => {
  it('eager: every set fresh, same areas, layers, land use, density and contexts', async () => {
    const a = await StaticData.open(v1(), V1, () => NOW)
    const b = await StaticData.open(v2().fetchLike, V2, () => NOW)
    expect([...b.stale(NOW)]).toEqual([])
    expect(b.areas().map(toStored)).toEqual(cases.all_areas)
    await expectSameAnswers(a, b)
  })

  it('lazy: country sets up front, grid cells on ensureArea; then the same answers', async () => {
    const a = await StaticData.open(v1(), V1, () => NOW)
    const { log, fetchLike } = v2()
    const b = await StaticData.open(fetchLike, V2, { clock: () => NOW, lazyGrid: true })
    const gridBlobs = new Set<string>()
    for (const set of ['landuse', 'population', 'powerlines']) for (const s of Object.values((await indexOf(set)).doc.files)) gridBlobs.add(s)
    expect(log.filter((p) => gridBlobs.has(p.split('/').pop()!))).toEqual([])
    expect(b.density(60.1725, 24.935, NOW)).toBeNull() // not loaded yet: never empty
    await expectSameAnswers(a, b, true)
  })

  it('reads only current.json, the set indexes and blobs by sha (never a version dir or manifest)', async () => {
    const { log, fetchLike } = v2()
    const s = await StaticData.open(fetchLike, V2, { clock: () => NOW, lazyGrid: true })
    await s.ensureArea(60.1725, 24.935)
    const ptr = await pointer()
    expect(log[0]).toBe(`${V2}/current.json`)
    for (const p of log.slice(1)) expect(p).toMatch(/^test\/fixtures\/build-v2\/(index\/[a-z]+\/[0-9a-f]{64}\.json|blobs\/[0-9a-f]{64})$/)
    for (const [set, e] of Object.entries(ptr.sets)) expect(log).toContain(`${V2}/index/${set}/${e.index}.json`)
  })
})

describe('schema 2 version', () => {
  it('is the sha256 of current.json (open and currentVersion agree)', async () => {
    const text = await pointerText()
    const want = await sha256Hex(enc.encode(text))
    const s = await StaticData.open(v2().fetchLike, V2, { clock: () => NOW, lazyGrid: true })
    expect(s.version).toBe(want)
    expect(await currentVersion(v2().fetchLike, V2)).toBe(want)
    const other = text.replace('"schema":2', '"schema":2,"x":1')
    expect(await currentVersion(v2({ [`${V2}/current.json`]: other }).fetchLike, V2)).toBe(await sha256Hex(enc.encode(other)))
  })

  it('a pointer that also names a legacy version dir is read as schema 2', async () => {
    const text = (await pointerText()).replace('"schema":2', '"schema":2,"version":"20261208T000000Z"')
    const { log, fetchLike } = v2({ [`${V2}/current.json`]: text })
    const s = await StaticData.open(fetchLike, V2, () => NOW)
    expect([...s.stale(NOW)]).toEqual([])
    expect(log.some((p) => p.includes('20261208T000000Z'))).toBe(false)
  })

  it('a publish during open never mixes: the indexes named by the pointer read first', async () => {
    const text = await pointerText()
    const swapped = JSON.parse(text)
    for (const e of Object.values(swapped.sets) as { index: string }[]) e.index = 'f'.repeat(64)
    let calls = 0
    const { fetchLike } = v2()
    const swapping: FetchLike = async (path) => {
      if (path === `${V2}/current.json` && calls++ > 0) return JSON.stringify(swapped)
      return fetchLike(path)
    }
    const s = await StaticData.open(swapping, V2, { clock: () => NOW, lazyGrid: true })
    await s.ensureArea(60.1725, 24.935)
    expect([...s.stale(NOW)]).toEqual([])
  })
})

describe('schema 2 integrity (never empty: unverifiable data is stale)', () => {
  it('an index missing or not matching its digest: that set stale, the others served', async () => {
    const uas = await indexOf('uas')
    const aerial = await indexOf('aerial')
    const { fetchLike } = v2({ [uas.path]: null, [aerial.path]: dec.decode(await readFile(aerial.path)) + ' ' })
    for (const lazyGrid of [false, true]) {
      const s = await StaticData.open(fetchLike, V2, { clock: () => NOW, lazyGrid })
      expect([...s.stale(NOW)].sort()).toEqual(['aerial', 'uas'])
      expect(s.served('uas') || s.served('aerial')).toBe(false)
      expect(s.areas().some((a) => a.source === 'traficom')).toBe(false)
      expect(s.areas().some((a) => a.source === 'openaip')).toBe(true)
      expect(s.aerial()).toEqual([])
    }
  })

  it('an index for another set or another time than the pointer says: that set stale', async () => {
    const ptr = await pointer()
    const uas = await indexOf('uas')
    // the pointer's uas entry names the airspace index (valid digest, wrong set)
    const wrongSet = JSON.parse(await pointerText())
    wrongSet.sets.uas.index = ptr.sets.airspace.index
    const s1 = await StaticData.open(v2({ [`${V2}/current.json`]: JSON.stringify(wrongSet) }).fetchLike, V2, () => NOW)
    expect([...s1.stale(NOW)]).toEqual(['uas'])
    const wrongTime = JSON.parse(await pointerText())
    wrongTime.sets.uas.generated_at = '2099-01-01T00:00:00Z'
    const s2 = await StaticData.open(v2({ [`${V2}/current.json`]: JSON.stringify(wrongTime) }).fetchLike, V2, () => NOW)
    expect([...s2.stale(NOW)]).toEqual(['uas'])
    void uas
  })

  it('a blob not matching its digest: the set stale (country up front, grid for the session)', async () => {
    const uas = (await indexOf('uas')).doc.files['uas.json']
    const pop = await indexOf('population')
    const cell = pop.doc.files['population/59_23.json']
    const { fetchLike } = v2({ [`${V2}/blobs/${uas}`]: '{"type":"FeatureCollection","features":[]}', [`${V2}/blobs/${cell}`]: 'corrupt' })
    const s = await StaticData.open(fetchLike, V2, { clock: () => NOW, lazyGrid: true })
    expect([...s.stale(NOW)]).toEqual(['uas'])
    await s.ensureArea(60.1725, 24.935)
    expect([...s.stale(NOW)].sort()).toEqual(['population', 'uas'])
    expect(s.density(60.1725, 24.935, NOW)).toBeNull()
  })

  it('an unreadable or malformed pointer: nothing served, version null', async () => {
    const good = JSON.parse(await pointerText())
    const variants = [
      '{', '{"schema":2}', '{"schema":2,"generated_at":"x","sets":[]}',
      JSON.stringify({ ...good, sets: { ...good.sets, uas: { ...good.sets.uas, index: '../../x' } } }),
      JSON.stringify({ ...good, sets: { ...good.sets, '../uas': good.sets.uas } }),
      JSON.stringify({ ...good, sets: { ...good.sets, uas: { ...good.sets.uas, generated_at: 5 } } }),
    ]
    for (const bad of variants) {
      for (const lazyGrid of [false, true]) {
        const { log, fetchLike } = v2({ [`${V2}/current.json`]: bad })
        const s = await StaticData.open(fetchLike, V2, { clock: () => NOW, lazyGrid })
        expect(s.stale(NOW).size, bad).toBe(8)
        expect(s.version, bad).toBeNull()
        expect(log.filter((p) => p.includes('/blobs/') || p.includes('/index/')), bad).toEqual([])
      }
      expect(await currentVersion(v2({ [`${V2}/current.json`]: bad }).fetchLike, V2), bad).toBeNull()
    }
  })
})

describe('schema 2 local file cache', () => {
  it('blobs are cached by sha and not fetched again; indexes are not put in the file cache', async () => {
    const cache = new MemCache()
    const first = v2()
    const a = await StaticData.open(first.fetchLike, V2, { clock: () => NOW, lazyGrid: true, cache })
    await a.ensureArea(60.1725, 24.935)
    const ptr = await pointer()
    for (const e of Object.values(ptr.sets)) expect(cache.store.has(e.index)).toBe(false)
    expect(cache.store.has((await indexOf('uas')).doc.files['uas.json'])).toBe(true)
    const second = v2()
    const b = await StaticData.open(second.fetchLike, V2, { clock: () => NOW, lazyGrid: true, cache })
    await b.ensureArea(60.1725, 24.935)
    expect(second.log.filter((p) => p.includes('/blobs/'))).toEqual([])
    expect([...b.stale(NOW)]).toEqual([])
    expect(b.density(60.1725, 24.935, NOW)).toEqual(cases.density[0].density)
  })
})
