// @vitest-environment node
/// <reference types="node" />
// The local checker (engine + static data + Flyk feeds + Open-Meteo) against mocked network and
// fake-indexeddb. Review Focus 1, 3 and 4 of the Stage 4 plan; Python /api/check/multi equality.
import { readFile } from 'node:fs/promises'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LayerUnavailable, createChecker, type Checker } from './checker'
import { openDb } from './idb'
import { TERRAIN_TTL_S } from './config'
import { BUILD_DIR, FILE_SHA, NOW, dumpDb, fixture, hang, json, mockNet, tick, type MockNet } from './testkit'
import type { MultiResult } from '../types'

const ALL = fixture.cases[0].categories
const MIN = 60_000
const GREEN = { lat: 60.06, lon: 25.505 } // all rows voit in Python with every source loaded
const FAR = { lat: 63.5, lon: 28.0 } // no zones, no grid cells in the build

let open: Checker[] = []
afterEach(() => {
  open.forEach((c) => c.dispose())
  open = []
})

function make(net: MockNet, over: Partial<Parameters<typeof createChecker>[0]> = {}) {
  let now = NOW
  const factory = 'indexedDB' in over ? over.indexedDB : new IDBFactory()
  const c = createChecker({ fetch: net.fetch, indexedDB: factory, clock: () => now, waitMs: 5000, ...over })
  open.push(c)
  return {
    c, factory,
    at: (ms: number) => {
      now = new Date(NOW.getTime() + ms)
    },
  }
}

/** One micrometre of latitude, in degrees (edge `point` lon/lat tolerance). */
const POINT_TOL_DEG = 1e-6 / 111_000

/**
 * Deep equality where non-integer numbers may differ by float noise only (proj4 vs pyproj: edge
 * distances ~1e-13 relative, points ~1e-14 deg): 1e-9 relative, and 1e-6 m for edge point lon/lat.
 * Integers, strings, codes, booleans and keys exactly.
 */
const ZONE_DETAIL_KEYS = ['id', 'code', 'source', 'floor', 'ceiling', 'activation', 'activity', 'conditions', 'uas_max_agl_m', 'temporary', 'start', 'end']

function expectSame(got: unknown, want: unknown, path = '$'): void {
  const isPoint = /\.point\[[01]\]$/.test(path)
  if (typeof want === 'number' && typeof got === 'number' && (isPoint || !Number.isInteger(want))) {
    const tol = isPoint ? POINT_TOL_DEG : 1e-9 * Math.max(1, Math.abs(want))
    if (!(Math.abs(got - want) <= tol)) expect(got, path).toBe(want)
    return
  }
  if (Array.isArray(want)) {
    expect(Array.isArray(got), path).toBe(true)
    expect((got as unknown[]).length, `${path}.length`).toBe(want.length)
    want.forEach((w, i) => expectSame((got as unknown[])[i], w, `${path}[${i}]`))
    return
  }
  if (want && typeof want === 'object') {
    expect(got && typeof got === 'object', path).toBe(true)
    // zone bands also carry the area as published (the app's zone popup); Python has the band only
    const extra = /\.zones\[\d+\]$/.test(path) ? ZONE_DETAIL_KEYS : path === '$.place' ? ['areas'] : []
    expect(Object.keys(got as object).filter((k) => !extra.includes(k)).sort(), `${path} keys`).toEqual(Object.keys(want).sort())
    for (const [k, w] of Object.entries(want)) expectSame((got as Record<string, unknown>)[k], w, `${path}.${k}`)
    return
  }
  expect(got, path).toEqual(want)
}

it('expectSame: tolerances are tight (a metre on an edge point or 1e-8 relative fails)', () => {
  const want = { rows: [{ edges: [{ distance_m: 782.62634882469, point: [25.52, 60.06] }] }], n: 3 }
  expectSame({ rows: [{ edges: [{ distance_m: 782.6263488247482, point: [25.52 + 1e-14, 60.06] }] }], n: 3 }, want)
  expect(() => expectSame({ rows: [{ edges: [{ distance_m: 782.62634882469, point: [25.52 + 2e-5, 60.06] }] }], n: 3 }, want)).toThrow()
  expect(() => expectSame({ rows: [{ edges: [{ distance_m: 782.62634882469 * (1 + 1e-8), point: [25.52, 60.06] }] }], n: 3 }, want)).toThrow()
  expect(() => expectSame({ rows: [{ edges: [{ distance_m: 782.62634882469, point: [25.52, 60.06] }] }], n: 3 + 1e-12 }, want)).toThrow()
  // an edge point on a whole degree: Python's JSON writes 26.0 as 26, the float noise still applies
  expectSame({ point: [25.999999999999996, 60] }, { point: [26, 60] })
})

const noGreen = (r: MultiResult) => {
  expect(r.shared.verdict).not.toBe('voit')
  expect(r.rows.filter((x) => x.verdict === 'voit')).toEqual([])
}

describe('equals Python /api/check/multi on the fixture build', () => {
  it.each(fixture.cases.map((k, i) => [i, k] as const))('case %i', async (_i, k) => {
    const { c } = make(mockNet())
    await c.ready()
    expectSame(await c.checkMulti(k.lat, k.lon, k.categories, k.spotter), k.expect)
  })
})

describe('Review Focus 1: never green before the required data is loaded', () => {
  it('empty cache, static data still loading', async () => {
    const net = mockNet()
    net.use((u) => (u.startsWith('/data/') ? hang() : undefined))
    const { c } = make(net, { waitMs: 50 })
    const r = await c.checkMulti(FAR.lat, FAR.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['airspace', 'uas', 'population']))
    expect(c.status().stale).toEqual(expect.arrayContaining(['airspace', 'uas']))
  })

  it('country sets loaded, the grid cells of the point still loading', async () => {
    const net = mockNet()
    net.use((u) => (net.blobRels(u).some((r) => /^(population|landuse)\//.test(r)) ? hang() : undefined))
    const { c } = make(net, { waitMs: 50 })
    await c.ready()
    const r = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toContain('population')
  })

  it('Flyk feeds still loading', async () => {
    const net = mockNet()
    net.use((u) => (u.includes('flyk') ? hang() : undefined))
    const { c } = make(net, { waitMs: 50 })
    const r = await c.checkMulti(FAR.lat, FAR.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['temporary', 'flyk']))
  })

  it('the same points are green once everything is loaded (the cases above are not vacuous)', async () => {
    const { c } = make(mockNet())
    await c.ready()
    for (const p of [GREEN, FAR]) {
      const r = await c.checkMulti(p.lat, p.lon, ALL, true)
      expect(r.shared.stale).toEqual([])
      expect(r.rows.every((x) => x.verdict === 'voit')).toBe(true)
    }
  })

  it('a grid cell answered with an HTTP error stays unavailable and is retried (not a sha mismatch)', async () => {
    const net = mockNet()
    let failed = 0
    net.use((u) => (net.blobRels(u).some((r) => r.startsWith('population/')) && failed++ === 0 ? new Response('busy', { status: 503 }) : undefined))
    const { c } = make(net)
    await c.ready()
    const first = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(first.shared.stale).toContain('population')
    noGreen(first)
    const again = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expectSame(again, fixture.cases[0].expect)
  })
})

describe('Review Focus 3: phone suspended for 30 min', () => {
  it('live sources show stale on resume and the vanish recovery restarts', async () => {
    const net = mockNet()
    const { c, factory, at } = make(net)
    await c.ready() // two live temporary areas accepted at NOW
    net.supplements = { type: 'FeatureCollection', features: [] }
    at(2 * MIN)
    await c.refresh() // empty feed: vanish-rejected, recovery pending since NOW + 2 min
    const db = await openDb(factory!)
    const pending = (await db.get<{ pending: { since: string } | null; areas: unknown[] }>('temporary'))!
    expect(pending.pending!.since).toBe(new Date(NOW.getTime() + 2 * MIN).toISOString())

    const resume = 2 * MIN + 30 * MIN
    at(resume)
    expect(c.status().stale).toEqual(expect.arrayContaining(['temporary', 'flyk']))
    const r = await c.checkMulti(FAR.lat, FAR.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['temporary', 'flyk']))

    await c.refresh() // same empty set, but not observed continuously: recovery restarts
    const after = (await db.get<{ pending: { since: string } | null; areas: unknown[] }>('temporary'))!
    expect(after.pending!.since).toBe(new Date(NOW.getTime() + resume).toISOString())
    expect(after.areas).toHaveLength(2) // without the restart the empty feed would be accepted now
    expect(c.status().stale).toContain('temporary')
    expect(c.status().stale).not.toContain('flyk')
    noGreen(await c.checkMulti(FAR.lat, FAR.lon, ALL, true))
  })
})

describe('terrain history', () => {
  it('startup prunes terrain entries older than the TTL and keeps fresh ones', async () => {
    const factory = new IDBFactory()
    const db = await openDb(factory)
    await db.terrainPut('old', { elevationM: 1, at: NOW.getTime() - (TERRAIN_TTL_S + 60) * 1000 })
    await db.terrainPut('fresh', { elevationM: 2, at: NOW.getTime() - 3600 * 1000 })
    const { c } = make(mockNet(), { indexedDB: factory })
    await c.ready()
    await new Promise((r) => setTimeout(r, 20))
    const again = await openDb(factory)
    expect(await again.terrainGet('old')).toBeUndefined()
    expect(await again.terrainGet('fresh')).toBeDefined()
  })
})

describe('Review Focus 4: IndexedDB unavailable', () => {
  it('no indexedDB at all: works from memory', async () => {
    const { c } = make(mockNet(), { indexedDB: null })
    await c.ready()
    const k = fixture.cases[0]
    expectSame(await c.checkMulti(k.lat, k.lon, k.categories, k.spotter), k.expect)
  })

  it('indexedDB.open throws (private mode): works from memory', async () => {
    const broken = { open: () => { throw new DOMException('denied', 'InvalidStateError') } } as unknown as IDBFactory
    const { c } = make(mockNet(), { indexedDB: broken })
    await c.ready()
    const k = fixture.cases[2]
    expectSame(await c.checkMulti(k.lat, k.lon, k.categories, k.spotter), k.expect)
  })
})

describe('contacts', () => {
  it('kept in memory only, never written to IndexedDB', async () => {
    const { c, factory } = make(mockNet())
    await c.ready()
    expect(c.contact('ann-1')).toEqual({ name: 'Testi Lentäjä', phone: '0400000009' })
    expect(c.contact('nope')).toBeNull()
    await c.checkMulti(62.05, 25.1, ALL, true)
    const dump = await dumpDb(factory!)
    expect(dump).toContain('ann-1') // the announcement itself is persisted (the scan sees it)
    expect(dump).not.toContain('0400000009')
    expect(dump).not.toContain('Testi Lentäjä')
  })
})

describe('static data versions', () => {
  it('re-checks current.json every 30 min and reopens the store on a new version', async () => {
    const net = mockNet()
    const { c, at } = make(net)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    net.current = 'v2'
    at(10 * MIN)
    const n = net.calls.filter((u) => u === '/data/current.json').length
    await c.refresh()
    expect(net.calls.filter((u) => u === '/data/current.json').length).toBe(n) // not due yet
    at(31 * MIN)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v2'))
    expect(net.calls).toContain(net.indexUrl('v2', 'airspace'))
  })

  it('keeps the opened version when the new one cannot be read', async () => {
    const net = mockNet()
    net.use((u) => (net.isIndexOf('v3', u) ? new Response('gone', { status: 404 }) : undefined))
    const { c, at } = make(net)
    await c.ready()
    net.current = 'v3'
    at(31 * MIN)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).not.toContain('airspace')
  })

  it('offline cold start opens the cached version (current.json + manifest + files from IndexedDB)', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    const online = await first.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    first.c.dispose()
    net.offline = true
    const { c } = make(net, { indexedDB: first.factory })
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
  })
})

describe('I1: a new version is accepted only when it serves its sets', () => {
  it('cold start after a publish whose manifest fails: the cached version, not stale; the retry (30 s) recovers', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    const online = await first.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(online.shared.verdict).toBe('voit')
    first.c.dispose()
    net.current = 'v2'
    let fail = true
    net.use((u) => (fail && net.isIndexOf('v2', u) ? new Response('timeout', { status: 504 }) : undefined))
    const { c, at } = make(net, { indexedDB: first.factory })
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).toEqual([])
    expect(await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
    fail = false
    at(10_000)
    await c.refresh() // backoff: not due yet
    expect(net.calls.filter((u) => u === net.indexUrl('v2', 'airspace'))).toHaveLength(1)
    at(30_000)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v2'))
    expect(c.status().stale).toEqual([])
  })

  it('the retry backs off (30 s, 2 min, 5 min) while the new version keeps failing', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    first.c.dispose()
    net.current = 'v2'
    net.use((u) => (net.isIndexOf('v2', u) ? new Response('timeout', { status: 504 }) : undefined))
    const { c, at } = make(net, { indexedDB: first.factory })
    await c.ready()
    const airspaceV2 = net.indexUrl('v2', 'airspace')
    const tries = () => net.calls.filter((u) => u === airspaceV2).length
    expect(tries()).toBe(1)
    for (const [t, n] of [[30_000, 2], [30_000 + 119_000, 2], [30_000 + 120_000, 3], [150_000 + 299_000, 3], [150_000 + 300_000, 4], [450_000 + 300_000, 5]] as const) {
      at(t)
      await c.refresh()
      expect(tries(), `at ${t}`).toBe(n)
    }
    expect(c.status().version).toBe(net.versionOf('v1'))
  })

  it('first open with no cache: a set that failed is retried at 30 s, not after 30 min', async () => {
    const net = mockNet()
    let fail = true
    net.use((u) => (fail && u === net.blobUrl('airspace.json') ? new Response('busy', { status: 503 }) : undefined))
    const { c, at } = make(net)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1')) // better than nothing: the other sets answer
    expect(c.status().stale).toContain('airspace')
    fail = false
    at(30_000)
    await c.refresh()
    expect(c.status().stale).toEqual([])
    expect((await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).shared.verdict).toBe('voit')
  })

  it('a session keeps its complete version when the new one does not serve every set', async () => {
    const net = mockNet()
    net.use((u) => (u === net.indexUrl('v2', 'airspace') ? new Response('{"broken', { status: 200 }) : undefined))
    const { c, at } = make(net)
    await c.ready()
    net.current = 'v2'
    at(31 * MIN)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).toEqual([])
  })
})

describe('I2: feed changes are notified; feed layers never draw empty for want of a feed', () => {
  it("notifies 'feeds' after the first feed load and after a refresh that changes them, not after an unchanged one", async () => {
    const net = mockNet()
    const { c, at } = make(net)
    const seen: string[] = []
    c.onChange((what) => seen.push(what))
    await c.ready()
    expect(seen.filter((w) => w === 'feeds')).toEqual(['feeds'])
    at(2 * MIN)
    await c.refresh() // same feeds
    expect(seen.filter((w) => w === 'feeds')).toHaveLength(1)
    net.announcements = { type: 'FeatureCollection', features: [] }
    at(4 * MIN)
    await c.refresh()
    expect(seen.filter((w) => w === 'feeds')).toHaveLength(2)
    expect((await c.layer('announcements', [25.0, 59.9, 28.6, 62.4])).features).toEqual([])
    net.reservations = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: {
      name: 'EFTSA9 TESTI', airspaceclass: 'TSA', active: false, becomingActive: false, alwaysActive: false } }] }
    at(6 * MIN)
    await c.refresh()
    expect(seen.filter((w) => w === 'feeds')).toHaveLength(3)
  })

  it('temporary and announcements reject until a feed state exists (first-ever open, Flyk slow)', async () => {
    const net = mockNet()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    net.use(async (u) => {
      if (u.includes('flyk')) await gate
      return undefined
    })
    const { c } = make(net, { waitMs: 50 })
    const box: [number, number, number, number] = [25.0, 59.9, 28.6, 62.4]
    await expect(c.layer('temporary', box)).rejects.toBeInstanceOf(LayerUnavailable)
    await expect(c.layer('announcements', box)).rejects.toBeInstanceOf(LayerUnavailable)
    const seen: string[] = []
    c.onChange((w) => seen.push(w))
    release()
    await c.ready()
    expect(seen).toContain('feeds')
    expect((await c.layer('temporary', box)).features.map((f) => f.properties!.code)).toEqual(['EFR950'])
    expect((await c.layer('announcements', box)).features.map((f) => f.properties!.id)).toEqual(['ann-1'])
  })

  it('the saved feed state (local db) counts: drawn at once on a cold start with Flyk unreachable', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    first.c.dispose()
    net.use((u) => (u.includes('flyk') ? hang() : undefined))
    const { c } = make(net, { indexedDB: first.factory, waitMs: 50 })
    const box: [number, number, number, number] = [25.0, 59.9, 28.6, 62.4]
    expect((await c.layer('temporary', box)).features.map((f) => f.properties!.code)).toEqual(['EFR950'])
    expect((await c.layer('announcements', box)).features.map((f) => f.properties!.id)).toEqual(['ann-1'])
  })
})

describe('I3: an unparseable or absent current.json is treated like no network', () => {
  it.each([
    ['empty (crash while writing)', () => new Response('', { status: 200 })],
    ['truncated', () => new Response('{"vers', { status: 200 })],
    ['absent', () => new Response('not found', { status: 404 })],
  ])('cold start, current.json %s: the cached version answers; the retry recovers', async (_n, bad) => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    const online = await first.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    first.c.dispose()
    let broken = true
    net.use((u) => (broken && u === '/data/current.json' ? bad() : undefined))
    const { c, at } = make(net, { indexedDB: first.factory })
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).toEqual([])
    expect(await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
    broken = false
    net.current = 'v2'
    at(30_000)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v2'))
  })
})

describe('I4: the local file store keeps only the accepted version', () => {
  const JUNK = 'f'.repeat(64)
  async function seeded() {
    const factory = new IDBFactory()
    await (await openDb(factory)).files.put(JUNK, new Uint8Array([1, 2, 3]))
    return factory
  }
  const has = async (factory: IDBFactory, sha: string) => (await (await openDb(factory)).files.get(sha)) !== undefined

  it('after a version is accepted from the network, files not in its manifest are deleted', async () => {
    const factory = await seeded()
    const { c } = make(mockNet(), { indexedDB: factory })
    await c.ready()
    await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(await has(factory, JUNK)).toBe(false)
    const m = JSON.parse(await readFile(new URL('manifest.json', BUILD_DIR), 'utf8'))
    expect(await has(factory, m.sets.airspace.sha256['airspace.json'])).toBe(true)
  })

  it('nothing is deleted while the cached version is in use (offline, or the new one failed)', async () => {
    const net = mockNet()
    const factory = await seeded()
    const first = make(net, { indexedDB: factory })
    await first.c.ready()
    first.c.dispose()
    await (await openDb(factory)).files.put(JUNK, new Uint8Array([1, 2, 3]))
    net.offline = true
    const off = make(net, { indexedDB: factory })
    await off.c.ready()
    expect(off.c.status().version).toBe(net.versionOf('v1'))
    expect(await has(factory, JUNK)).toBe(true)
    off.c.dispose()
    net.offline = false
    net.current = 'v2'
    net.use((u) => (net.isIndexOf('v2', u) ? new Response('', { status: 504 }) : undefined))
    const failed = make(net, { indexedDB: factory })
    await failed.c.ready()
    expect(failed.c.status().version).toBe(net.versionOf('v1'))
    expect(await has(factory, JUNK)).toBe(true)
  })
})

describe('map-layer safety cases (ported from the removed Python layer tests)', () => {
  const FIN: [number, number, number, number] = [19.0, 59.0, 32.0, 71.0]
  const resFeed = (...rows: [string, boolean, boolean, boolean][]) => ({
    type: 'FeatureCollection',
    features: rows.map(([name, active, becomingActive, alwaysActive]) => ({
      type: 'Feature', geometry: null, properties: { name, airspaceclass: 'TSA', active, becomingActive, alwaysActive },
    })),
  })
  const statuses = async (c: Checker) => Object.fromEntries((await c.layer('airspace', FIN)).features
    .map((f) => [f.properties!.name as string, f.properties!.reservation]))

  it('airspace: TSA reservation status with name normalisation; non-TSA null; missing -> unknown', async () => {
    const net = mockNet()
    // spaces and case differ from the OpenAIP names "EFTSA9 TESTI" / "EFTSAV36"
    net.reservations = resFeed(['eftsa9testi', false, true, false], ['EFTSAV 36', false, false, false])
    const { c, at } = make(net)
    await c.ready()
    let st = await statuses(c)
    expect(st['EFTSA9 TESTI']).toBe('becoming')
    expect(st.EFTSAV36).toBe('inactive')
    for (const [name, v] of Object.entries(st)) if (!/^EF(TSA|R|D)/.test(name)) expect(v, name).toBeNull()
    expect(st['EFUT CTR']).toBeNull()

    net.reservations = resFeed(['EF TSA9 TESTI', false, false, true]) // EFTSAV36 no longer listed
    at(2 * MIN)
    await c.refresh()
    st = await statuses(c)
    expect(st['EFTSA9 TESTI']).toBe('active')
    expect(st.EFTSAV36).toBe('unknown')
  })

  const airFeed = (...rows: [string, string, boolean, boolean][]) => ({
    type: 'FeatureCollection',
    features: rows.map(([code, cls, active, alwaysActive]) => ({
      type: 'Feature', geometry: null,
      properties: { name: `${code} X`, code, airspaceclass: cls, activity: 'NOTAM', active, becomingActive: false, alwaysActive },
    })),
  })
  it('airspace: R and D carry their live state by code; P and CTR do not; stale -> unknown', async () => {
    const net = mockNet()
    net.airspaces = airFeed(['EFR43', 'Restricted', false, false], ['EFD524A', 'Danger', true, false], ['EFP25', 'Prohibited', true, true])
    const { c, at } = make(net)
    await c.ready()
    let st = await statuses(c)
    expect(st['EFR43 HÄSTÖ-BUSÖ']).toBe('inactive')
    expect(st.EFD524A).toBe('active')
    expect(st['EFR901 REIKA']).toBe('unknown') // not in the feed
    expect(st['EFP25 OLKILUOTO']).toBeNull()
    expect(st['EFUT CTR']).toBeNull()
    net.use((u) => (u.includes('airspaces') ? new Response('down', { status: 503 }) : undefined))
    at(10 * MIN)
    await c.refresh()
    st = await statuses(c)
    expect([st['EFR43 HÄSTÖ-BUSÖ'], st.EFD524A]).toEqual(['unknown', 'unknown'])
  })

  it('airspace: a stale or missing reservations feed is unknown, never inactive', async () => {
    const net = mockNet()
    net.reservations = resFeed(['EFTSA9 TESTI', false, false, false], ['EFTSAV36', false, false, false])
    const { c, at } = make(net)
    await c.ready()
    expect(await statuses(c)).toMatchObject({ 'EFTSA9 TESTI': 'inactive', EFTSAV36: 'inactive' })
    net.use((u) => (u.includes('reservations') ? new Response('down', { status: 503 }) : undefined))
    at(10 * MIN)
    await c.refresh() // fails: the last good feed is now too old
    expect(await statuses(c)).toMatchObject({ 'EFTSA9 TESTI': 'unknown', EFTSAV36: 'unknown' })

    const cold = mockNet()
    cold.use((u) => (u.includes('reservations') ? new Response('down', { status: 503 }) : undefined))
    const fresh = make(cold, { indexedDB: null })
    await fresh.c.ready()
    expect(await statuses(fresh.c)).toMatchObject({ 'EFTSA9 TESTI': 'unknown', EFTSAV36: 'unknown' })
  })

  const LAT = 62.0
  const LON = 25.0
  const ring = (cx = LON, cy = LAT, d = 0.01) =>
    [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]
  const feat = (code: string, cls: string | null, over: Record<string, unknown> = {}, coords = ring()) => ({
    type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] },
    properties: { code, name: code, airspaceclass: cls, lower: 'GND', upper: '700 FT MSL', start: null, end: null,
      active: true, becomingActive: false, ...over },
  })

  it('temporary: expired areas left out, kinds R/D/other/notam, bbox, properties', async () => {
    const net = mockNet()
    const past = new Date(NOW.getTime() - 86_400_000).toISOString()
    net.supplements = { type: 'FeatureCollection', features: [
      feat('IN', 'TEMPO R', { name: 'Inside', start: '2026-12-01T00:00:00Z' }),
      feat('OUT', 'TEMPO R', {}, ring(LON + 5, LAT)),
      feat('DIM', 'Other', { active: false }),
      feat('DD', 'TEMPO D'),
      feat('NT', null),
      feat('OLD', 'TEMPO R', { end: past }),
    ] }
    const { c } = make(net)
    await c.ready()
    const fc = await c.layer('temporary', [24.9, 61.9, 25.1, 62.1])
    const by = Object.fromEntries(fc.features.map((f) => [f.properties!.code as string, f.properties!]))
    expect(Object.keys(by).sort()).toEqual(['DD', 'DIM', 'IN', 'NT'])
    expect(by.IN).toMatchObject({ kind: 'R', name: 'Inside', active: true, activity: 'active',
      start: '2026-12-01T00:00:00Z', end: null, lower: 'GND' })
    expect(by.DD.kind).toBe('D')
    expect(by.DIM).toMatchObject({ kind: 'other', active: false })
    expect(by.NT.kind).toBe('notam')
    for (const k of ['name', 'code', 'kind', 'active', 'becomingActive', 'lower', 'upper', 'start', 'end'])
      expect(by.IN, k).toHaveProperty(k)
    const all = await c.layer('temporary', [19.0, 59.0, 32.0, 71.0])
    expect(all.features.map((f) => f.properties!.code).sort()).toEqual(['DD', 'DIM', 'IN', 'NT', 'OUT'])
  })

  it('temporary: an active area whose geometry cannot be read is drawn as its hull (the map matches the verdict)', async () => {
    const net = mockNet()
    const broken = feat('H', 'TEMPO R')
    broken.geometry.coordinates = [[['1,2NaN'] as unknown as number[],
      [LON - 0.01, LAT - 0.01], [LON + 0.01, LAT - 0.01], [LON, LAT + 0.01]]]
    // enough readable features that the feed is not rejected as broken as a whole (skip ratio)
    const ok = Array.from({ length: 9 }, (_, i) => feat(`OK${i}`, 'TEMPO D', {}, ring(LON + 1 + i * 0.1, LAT)))
    net.supplements = { type: 'FeatureCollection', features: [broken, ...ok] }
    const { c } = make(net)
    await c.ready()
    const fc = await c.layer('temporary', [24.9, 61.9, 25.1, 62.1])
    expect(fc.features).toHaveLength(1)
    expect(fc.features[0].properties).toMatchObject({ code: 'H', name: 'H', activity: 'unreadable', kind: 'other',
      lower: 'GND', upper: 'UNL' })
    expect(fc.features[0].geometry).toMatchObject({ type: 'Polygon' })
    noGreen(await c.checkMulti(LAT, LON, ALL, true)) // inside the hull: never green
  })
})

describe('privacy and traffic', () => {
  it('the position goes only to Open-Meteo when no traffic relay is configured', async () => {
    const net = mockNet()
    const { c } = make(net)
    await c.ready()
    await c.checkMulti(60.0610, 25.5678, ALL, true)
    const withPos = net.calls.filter((u) => u.includes('60.061'))
    expect(withPos.length).toBe(1)
    expect(withPos[0]).toMatch(/^https:\/\/api\.open-meteo\.com\/v1\/elevation\?/)
    expect(await c.traffic(60.04, 25.5)).toEqual({ available: false, aircraft: [] })
  })

  it('traffic through the configured relay', async () => {
    const net = mockNet()
    const ac = { hex: 'abc', callsign: 'OH-X', lat: 60.04, lon: 25.5, alt_ft: 1000, gs_kt: 90, track: 10, seen_s: 1 }
    net.use((u) => (u.startsWith('https://relay.example/traffic') ? json({ available: true, aircraft: [ac] }) : undefined))
    const { c } = make(net, { config: { trafficUrl: 'https://relay.example/traffic' } })
    await c.ready()
    expect(await c.traffic(60.04, 25.5)).toEqual({ available: true, aircraft: [ac] })
    const r = await c.checkMulti(60.05, 25.51, ['a1_c0'], true)
    expect(r.traffic_available).toBe(true)
    expect(r.traffic_near.map((a) => a.hex)).toEqual(['abc'])
  })

  it('the relay request carries coordinates rounded to 0.01 deg that the Worker accepts', async () => {
    // copy of COORD_RE in worker/src/index.ts: keep in sync
    const COORD_RE = /^-?\d{1,3}(\.\d{1,8})?$/
    const seen: string[] = []
    const net = mockNet()
    net.use((u) => {
      if (!u.startsWith('https://relay.example/traffic')) return undefined
      seen.push(u)
      return json({ available: true, aircraft: [] })
    })
    const { c } = make(net, { config: { trafficUrl: 'https://relay.example/traffic' } })
    await c.ready()
    await c.traffic(61.498765438249876, 25.123456789012345)
    await c.traffic(-0.0004, -179.99999999999997)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe('https://relay.example/traffic?lat=61.50&lon=25.12')
    for (const u of seen) {
      const q = new URL(u).searchParams
      expect(q.get('lat')).toMatch(COORD_RE)
      expect(q.get('lon')).toMatch(COORD_RE)
    }
  })

  it('the map refresh and the check share one relay request per 0.01 deg cell for 10 s', async () => {
    const seen: string[] = []
    const net = mockNet()
    net.use((u) => {
      if (!u.startsWith('https://relay.example/traffic')) return undefined
      seen.push(u)
      return json({ available: true, aircraft: [] })
    })
    const { c, at } = make(net, { config: { trafficUrl: 'https://relay.example/traffic' } })
    await c.ready()
    await Promise.all([c.traffic(60.041, 25.501), c.traffic(60.042, 25.502), c.checkMulti(60.043, 25.503, ['a1_c0'], true)])
    expect(seen).toHaveLength(1) // in flight together: one request
    at(9_000)
    await c.traffic(60.04, 25.5)
    expect(seen).toHaveLength(1) // still fresh
    await c.traffic(61.0, 25.5)
    expect(seen).toHaveLength(2) // another cell
    at(10_500)
    await c.traffic(60.04, 25.5)
    expect(seen).toHaveLength(3) // older than 10 s: asked again (the 30 s map refresh always is)
  })

  it('a failed relay answer is not reused', async () => {
    let n = 0
    const net = mockNet()
    net.use((u) => (u.startsWith('https://relay.example/') ? (++n === 1 ? new Response('', { status: 502 }) : json({ available: true, aircraft: [] })) : undefined))
    const { c } = make(net, { config: { trafficUrl: 'https://relay.example/traffic' } })
    expect((await c.traffic(60.04, 25.5)).available).toBe(false)
    expect((await c.traffic(60.04, 25.5)).available).toBe(true)
    expect(n).toBe(2)
  })

  it('relay failure: traffic unavailable', async () => {
    const net = mockNet()
    net.use((u) => (u.startsWith('https://relay.example/') ? new Response('', { status: 502 }) : undefined))
    const { c } = make(net, { config: { trafficUrl: 'https://relay.example/traffic' } })
    expect(await c.traffic(60.04, 25.5)).toEqual({ available: false, aircraft: [] })
  })
})

describe('layers', () => {
  it('airspace, uas, temporary, aerial, aerodromes and announcements from the loaded data', async () => {
    const { c } = make(mockNet())
    await c.ready()
    const box: [number, number, number, number] = [25.0, 59.9, 28.6, 62.4]
    const air = await c.layer('airspace', box)
    const tsa = air.features.find((f) => f.properties!.name === 'EFTSA9 TESTI')!
    expect(tsa.properties).toMatchObject({ kind: 'TSA', reservation: 'active', source: 'openaip' })
    expect(tsa.properties!.floor).toEqual({ value_m: 50, ref: 'AGL' })
    const temp = await c.layer('temporary', box)
    expect(temp.features.map((f) => f.properties!.code)).toEqual(['EFR950'])
    expect(temp.features[0].properties).toMatchObject({ kind: 'R', activity: 'active', active: true, lower: 'GND' })
    const anns = await c.layer('announcements', box)
    expect(anns.features.map((f) => f.properties!.id)).toEqual(['ann-1'])
    expect(anns.features[0].properties).not.toHaveProperty('phone')
    expect((await c.layer('uas', [24.0, 61.7, 24.1, 61.8])).features.length).toBeGreaterThan(0)
    expect((await c.layer('airspace', [20.0, 69.0, 20.1, 69.1])).features).toEqual([])
    await expect(c.layer('aerial', box)).resolves.toMatchObject({ type: 'FeatureCollection' })
    await expect(c.layer('aerodromes', box)).resolves.toMatchObject({ type: 'FeatureCollection' })
  })
})

describe('country layers never draw empty for missing data', () => {
  it('slow first open: airspace/uas/aerial/aerodromes/obstacles reject; onChange fires once the data is in', async () => {
    const net = mockNet()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    net.use(async (u) => {
      if (u === '/data/current.json') await gate
      return undefined
    })
    const { c } = make(net, { waitMs: 50 })
    const changes: number[] = []
    c.onChange((what) => { if (what === 'static') changes.push(1) })
    for (const n of ['airspace', 'uas', 'aerial', 'aerodromes', 'obstacles'] as const)
      await expect(c.layer(n, [25.0, 59.9, 28.8, 62.4]), n).rejects.toBeInstanceOf(LayerUnavailable)
    expect(changes).toEqual([])
    release()
    await c.ready()
    expect(changes).toEqual([1])
    expect((await c.layer('airspace', [25.0, 59.9, 28.6, 62.4])).features.length).toBeGreaterThan(0)
    const obs = (await c.layer('obstacles', [25.7, 61.9, 25.75, 61.95])).features
    expect(obs.find((f) => f.properties?.id === 'EFINOB 10031')?.properties)
      .toMatchObject({ type: 'Mast', height_agl_m: 108, elev_msl_m: 300, lit: true })
  })

  it('a set that does not match its manifest digest rejects (stays unavailable), the others draw', async () => {
    const net = mockNet()
    net.use(async (u) => (u === net.blobUrl('obstacles.json')
      ? new Response((await readFile(new URL('obstacles.json', BUILD_DIR), 'utf8')).replace('Mast', 'Mest'))
      : undefined))
    const { c } = make(net)
    await c.ready()
    await expect(c.layer('obstacles', [25.7, 61.9, 25.75, 61.95])).rejects.toBeInstanceOf(LayerUnavailable)
    expect((await c.layer('airspace', [25.0, 59.9, 28.6, 62.4])).features.length).toBeGreaterThan(0)
  })

  it('onChange: unsubscribe stops notifications', async () => {
    const { c } = make(mockNet())
    const seen: number[] = []
    const off = c.onChange(() => seen.push(1))
    off()
    await c.ready()
    expect(seen).toEqual([])
  })
})

describe('grid and obstacle layers (lazy cells; never rule inputs)', () => {
  const RAJA: [number, number, number, number] = [24.99, 61.999, 25.01, 62.005]

  it('obstacles: points in the bbox with the /api/layers properties', async () => {
    const { c } = make(mockNet())
    const fc = await c.layer('obstacles', [25.7, 61.9, 25.75, 61.95])
    const o = fc.features.find((f) => f.properties!.id === 'EFINOB 10031')!
    expect(o.geometry).toEqual({ type: 'Point', coordinates: [25.7317584521, 61.9308305888] })
    expect(o.properties).toEqual({ id: 'EFINOB 10031', type: 'Mast', elev_msl_m: 300, height_agl_m: 108, lit: true })
    for (const f of fc.features) {
      const [lon, lat] = (f.geometry as { coordinates: number[] }).coordinates
      expect(lon >= 25.7 && lon <= 25.8 && lat >= 61.9 && lat <= 62.0).toBe(true)
    }
  })

  it('powerlines: features of the loaded cells with their properties', async () => {
    const net = mockNet()
    const { c } = make(net)
    const fc = await c.layer('powerlines', [25.0, 62.19, 25.02, 62.21])
    expect(fc.features).toEqual([{
      type: 'Feature', geometry: { type: 'LineString', coordinates: [[25.0, 62.2], [25.01, 62.2]] },
      properties: { power: 'line', voltage: null },
    }])
    expect(net.calls).toContain(net.blobUrl('powerlines/60_64.json'))
  })

  it('density: dense cells only (>= 800 residents), grid_id + residents', async () => {
    const { c } = make(mockNet())
    const fc = await c.layer('density', [24.9, 60.15, 24.98, 60.2])
    expect(fc.features.map((f) => f.properties)).toContainEqual({ grid_id: '1kmN6672E0385', residents: 5200 })
    for (const f of fc.features) expect(f.properties!.residents as number).toBeGreaterThanOrEqual(800)
    expect((await c.layer('density', [24.99, 61.999, 25.01, 62.005])).features).toEqual([]) // 120 residents
  })

  it('landuse: areas + one merged 150 m buffer outline', async () => {
    const { c } = make(mockNet())
    const fc = await c.layer('landuse', RAJA)
    expect(fc.features.map((f) => f.properties)).toEqual([{ role: 'area', kind: 'industrial', name: 'Raja' }, { role: 'buffer' }])
    expect(fc.features[1].geometry).toMatchObject({ type: 'MultiLineString' })
  })

  it('a cell that cannot be read rejects (the map keeps what it has), never an empty layer', async () => {
    const net = mockNet()
    net.use((u) => (net.blobRels(u).includes('landuse/59_60.json') ? new Response('down', { status: 503 }) : undefined))
    const { c } = make(net)
    await expect(c.layer('landuse', RAJA)).rejects.toBeInstanceOf(LayerUnavailable)
  })

  it('too wide a bbox rejects like the server caps (obstacles 1 deg, others 0.5 deg)', async () => {
    const { c } = make(mockNet())
    await expect(c.layer('density', [24.0, 60.0, 24.6, 60.1])).rejects.toBeInstanceOf(LayerUnavailable)
    await expect(c.layer('landuse', [24.0, 60.0, 24.1, 60.6])).rejects.toBeInstanceOf(LayerUnavailable)
    await expect(c.layer('powerlines', [24.0, 60.0, 24.6, 60.1])).rejects.toBeInstanceOf(LayerUnavailable)
    await expect(c.layer('obstacles', [24.0, 60.0, 24.9, 60.9])).resolves.toMatchObject({ type: 'FeatureCollection' })
    await expect(c.layer('obstacles', [24.0, 60.0, 25.1, 60.1])).rejects.toBeInstanceOf(LayerUnavailable)
  })

  it('loading layer cells never changes an answer', async () => {
    const net = mockNet()
    const { c } = make(net)
    const before = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, false)
    await c.layer('landuse', [25.4, 59.99, 25.6, 60.14])
    await c.layer('density', [25.4, 59.99, 25.6, 60.14])
    expect(await c.checkMulti(GREEN.lat, GREEN.lon, ALL, false)).toEqual(before)
  })
})

describe('auto refresh', () => {
  it('feeds every 120 s only while visible, at once on becoming visible, none after dispose', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('document', doc)
    try {
      const net = mockNet()
      const { c } = make(net, { autoRefresh: true, indexedDB: null })
      await c.ready()
      const n = () => net.calls.filter((u) => u.includes('supplements')).length
      expect(n()).toBe(1)
      vi.advanceTimersByTime(120_000)
      await tick(20)
      expect(n()).toBe(2)
      doc.visibilityState = 'hidden'
      vi.advanceTimersByTime(360_000)
      await tick(20)
      expect(n()).toBe(2)
      doc.visibilityState = 'visible'
      doc.dispatchEvent(new Event('visibilitychange'))
      await tick(20)
      expect(n()).toBe(3)
      c.dispose()
      vi.advanceTimersByTime(120_000)
      doc.dispatchEvent(new Event('visibilitychange'))
      await tick(20)
      expect(n()).toBe(3)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('fix round 1', () => {
  it('a check waits at most waitMs in total (static data and terrain both hanging)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const net = mockNet()
      net.use((u) => (u.startsWith('/data/') || u.includes('elevation') ? hang() : undefined))
      const { c } = make(net, { waitMs: 8000, indexedDB: null })
      let done: MultiResult | null = null
      const p = c.checkMulti(FAR.lat, FAR.lon, ALL, true).then((r) => (done = r))
      await vi.advanceTimersByTimeAsync(7999)
      expect(done).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(done).not.toBeNull()
      noGreen((await p) as MultiResult)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a rejected newer version does not become the offline cold-start version', async () => {
    const net = mockNet()
    // v2 is published but its airspace digest does not match: worse than v1, so the session keeps v1
    net.editIndex('v2', 'airspace', (d) => {
      d.files['airspace.json'] = '0'.repeat(64)
    })
    const { c, factory, at } = make(net)
    await c.ready()
    net.current = 'v2'
    at(31 * MIN)
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v1'))
    c.dispose()
    net.offline = true
    const cold = make(net, { indexedDB: factory })
    cold.at(31 * MIN)
    await cold.c.ready()
    expect(cold.c.status().version).toBe(net.versionOf('v1'))
  })
})

describe('offline after one successful check (Task 5)', () => {
  const STATIC = ['airspace', 'uas', 'aerial', 'aerodromes']

  it('same session: answers from the loaded data; never green once the live feeds are stale', async () => {
    const net = mockNet()
    const { c, at } = make(net)
    await c.ready()
    const online = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(online.shared.verdict).toBe('voit') // not vacuous
    net.offline = true
    at(MIN) // feeds still fresh: the same answer, from memory and the local db
    expect(await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
    at(10 * MIN)
    await c.refresh() // fails (offline): keeps the last-good state, now too old
    const r = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['temporary', 'flyk']))
    for (const s of STATIC) expect(r.shared.stale).not.toContain(s) // static data answered from cache
    expect(r.rows.map((x) => x.category)).toEqual(online.rows.map((x) => x.category))
  })

  it('cold start offline later: static data from the local db, live feeds stale, never green', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    expect((await first.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).shared.verdict).toBe('voit')
    first.c.dispose()
    net.offline = true
    const { c, at } = make(net, { indexedDB: first.factory })
    at(10 * MIN)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    const r = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    noGreen(r)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['temporary', 'flyk']))
    for (const s of STATIC) expect(r.shared.stale).not.toContain(s)
    expect(r.shared.stale).not.toContain('population') // the point's grid cells came from the db
  })
})

describe('content-addressed data (schema 2): offline pointer, version switch, pruning', () => {
  type Rec = { version: string; current: string; manifest?: string; indexes?: Record<string, string> }
  const record = async (factory: IDBFactory) => (await (await openDb(factory)).get<Rec>('static'))!
  const has = async (factory: IDBFactory, sha: string) => (await (await openDb(factory)).files.get(sha)) !== undefined
  const SETS = ['aerial', 'aerodromes', 'airspace', 'landuse', 'obstacles', 'population', 'powerlines', 'uas']

  it('the offline pointer is current.json plus every set index it references', async () => {
    const net = mockNet()
    const { c, factory } = make(net)
    await c.ready()
    const rec = await record(factory!)
    expect(rec.version).toBe(net.versionOf('v1'))
    expect(rec.current).toBe(net.pointerText('v1'))
    expect(rec.manifest).toBeUndefined()
    const ptr = JSON.parse(rec.current) as { sets: Record<string, { index: string }> }
    expect(Object.keys(ptr.sets).sort()).toEqual(SETS)
    expect(Object.keys(rec.indexes!).sort()).toEqual(Object.values(ptr.sets).map((e) => e.index).sort())
    for (const set of SETS) expect(`/data/index/${set}/${ptr.sets[set].index}.json`).toBe(net.indexUrl('v1', set))
  })

  it('an hourly publish (uas only): fetches current.json, the uas index and blob; prunes the old uas blob', async () => {
    const net = mockNet()
    const uasText = (await readFile(new URL('uas.json', BUILD_DIR), 'utf8')).replace('Reikävyöhyke UAS', 'Reikävyöhyke UAS B')
    expect(uasText).toContain('UAS B')
    const newUas = net.addBlob(uasText)
    net.changed.v2 = ['uas']
    net.editIndex('v2', 'uas', (d) => {
      d.files['uas.json'] = newUas
    })
    const { c, factory, at } = make(net)
    await c.ready()
    await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    const oldUas = (await readFile(new URL('manifest.json', BUILD_DIR), 'utf8')).match(/"uas.json": "([0-9a-f]{64})"/)![1]
    expect(await has(factory!, oldUas)).toBe(true)
    net.current = 'v2'
    at(31 * MIN)
    const from = net.calls.length
    await c.refresh()
    expect(c.status().version).toBe(net.versionOf('v2'))
    expect(c.status().stale).toEqual([])
    expect(net.calls.slice(from).filter((u) => u.startsWith('/data/')))
      .toEqual(['/data/current.json', '/data/current.json', net.indexUrl('v2', 'uas'), `/data/blobs/${newUas}`])
    const zones = (await c.layer('uas', [24.85, 60.1, 25.0, 60.25])).features.map((f) => f.properties!.name)
    expect(zones).toContain('Reikävyöhyke UAS B')
    expect(await has(factory!, newUas)).toBe(true)
    expect(await has(factory!, oldUas)).toBe(false) // no longer referenced
    expect(await has(factory!, FILE_SHA['airspace.json'])).toBe(true)
    const rec = await record(factory!)
    expect(rec.version).toBe(net.versionOf('v2'))
    expect(Object.keys(rec.indexes!)).toContain(net.indexUrl('v2', 'uas').match(/([0-9a-f]{64})/)![1])
    // and the next cold start offline answers from v2
    c.dispose()
    net.offline = true
    const cold = make(net, { indexedDB: factory })
    cold.at(32 * MIN)
    await cold.c.ready()
    expect(cold.c.status().version).toBe(net.versionOf('v2'))
    expect((await cold.c.layer('uas', [24.85, 60.1, 25.0, 60.25])).features.map((f) => f.properties!.name)).toContain('Reikävyöhyke UAS B')
  })

  it('a corrupt index in the offline record is not trusted: refetched online', async () => {
    const net = mockNet()
    const first = make(net)
    await first.c.ready()
    first.c.dispose()
    const db = await openDb(first.factory!)
    const rec = (await db.get<Rec>('static'))!
    const uasSha = net.indexUrl('v1', 'uas').match(/([0-9a-f]{64})/)![1]
    await db.put('static', { ...rec, indexes: { ...rec.indexes, [uasSha]: '{"broken' } })
    const { c } = make(net, { indexedDB: first.factory })
    await c.ready()
    expect(c.status().stale).toEqual([])
    expect(net.calls.filter((u) => u === net.indexUrl('v1', 'uas')).length).toBe(2)
  })

  it('upgrade from a Stage 4 (schema 1) offline record: cold start offline still answers; online switches to schema 2 reusing the files', async () => {
    const net = mockNet()
    net.schema = 1
    const first = make(net)
    await first.c.ready()
    const online = await first.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(online.shared.verdict).toBe('voit')
    first.c.dispose()
    expect((await record(first.factory!)).manifest).toBeDefined()

    net.offline = true
    const off = make(net, { indexedDB: first.factory })
    await off.c.ready()
    expect(off.c.status().version).toBe('v1')
    expect(await off.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
    off.c.dispose()

    net.offline = false
    net.schema = 2
    const from = net.calls.length
    const up = make(net, { indexedDB: first.factory })
    await up.c.ready()
    expect(up.c.status().version).toBe(net.versionOf('v1'))
    expect(await up.c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
    // same files, same digests: nothing downloaded again
    expect(net.calls.slice(from).filter((u) => u.startsWith('/data/blobs/'))).toEqual([])
    const rec = await record(first.factory!)
    expect(rec.indexes).toBeDefined()
    expect(rec.manifest).toBeUndefined()
  })
})

describe('zoneOut (wire form of an altitude-bar zone)', () => {
  it('keeps the band and the area as published, with ISO times', async () => {
    const { zoneOut } = await import('./checker')
    expect(zoneOut({
      name: 'T', kind: 'R', floorM: 0, ceilingM: 200, id: 'x', code: 'EFR1', source: 'flyk',
      floor: { valueM: 0, ref: 'SFC' }, ceiling: { valueM: 300, ref: 'MSL' }, activation: 'active',
      activity: 'NOTAM', conditions: null, uasMaxAglM: null, temporary: true,
      start: new Date('2026-12-07T08:00:00Z'), end: new Date('2026-12-07T10:00:00Z'),
    })).toEqual({
      name: 'T', kind: 'R', floor_m: 0, ceiling_m: 200, id: 'x', code: 'EFR1', source: 'flyk',
      floor: { value_m: 0, ref: 'SFC' }, ceiling: { value_m: 300, ref: 'MSL' }, activation: 'active',
      activity: 'NOTAM', conditions: null, uas_max_agl_m: null, temporary: true,
      start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z',
    })
  })
})

describe('checkCircle (toimintailmoitus circle)', () => {
  it('checkCircle returns the zones the circle touches, labelled like edges', async () => {
    const { c } = make(mockNet())
    await c.ready()
    const cat = ALL[0]
    const multi = await c.checkMulti(GREEN.lat, GREEN.lon, [cat], true)
    const edge = multi.rows[0].edges[0]
    expect(edge).toBeTruthy()
    const r = await c.checkCircle(GREEN.lat, GREEN.lon, edge.distance_m + 100, cat, true)
    expect(r.radius_m).toBe(edge.distance_m + 100)
    expect(r.hits[0].name).toBe(edge.name)
    expect(r.hits[0].distance_m).toBe(edge.distance_m)
    const small = await c.checkCircle(GREEN.lat, GREEN.lon, Math.max(1, edge.distance_m - 100), cat, true)
    expect(small.hits.map((h) => h.name)).not.toContain(edge.name)
  })
})
