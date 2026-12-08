// @vitest-environment node
/// <reference types="node" />
// The bundled data snapshot: network first, the snapshot only when the network cannot answer.
// Local fakes only: the "snapshot" is the fixture build served under /snapshot/ without grid blobs.
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it } from 'vitest'
import { sha256Hex } from '@flycheck/engine'
import { createChecker, type Checker } from './checker'
import { withSnapshot } from './snapshot'
import { FILE_SHA, NOW, fixture, hang, mockNet, type MockNet } from './testkit'

const ALL = fixture.cases[0].categories
const GREEN = { lat: 62.12, lon: 25.505 }
const GRID = ['landuse/', 'powerlines/', 'population/']

let open: Checker[] = []
afterEach(() => {
  open.forEach((c) => c.dispose())
  open = []
})

/** What the app serves at ./snapshot: the label's build, country-set blobs only. */
function snapshotOf(label: string): MockNet {
  const s = mockNet()
  s.current = label
  return s
}

const HTML = () => new Response('<!doctype html><title>app</title>', { status: 200, headers: { 'content-type': 'text/html' } })

/** The paths a snapshot of `label` holds (what snapshot/files.json lists). */
function listing(snap: MockNet, label: string, grid: boolean): string[] {
  const ptr = JSON.parse(snap.pointerText(label)) as { sets: Record<string, { index: string }> }
  const files = ['current.json', ...Object.entries(ptr.sets).map(([n, e]) => `index/${n}/${e.index}.json`)]
  for (const [rel, sha] of Object.entries(FILE_SHA)) if (grid || !GRID.some((g) => rel.startsWith(g))) files.push(`blobs/${sha}`)
  return files
}

/** One fetch: /snapshot/x from the snapshot net (as /data/x; like Tauri, 200 HTML for what it lacks), the rest from `net`. */
function routed(net: MockNet, snap: MockNet, label = 'v1'): typeof fetch {
  const held = new Set(listing(snap, label, false))
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/snapshot/')) {
      const rel = url.slice('/snapshot/'.length)
      if (rel === 'files.json') return new Response(JSON.stringify([...held]), { status: 200 })
      if (!held.has(rel)) return HTML()
      return snap.fetch(`/data/${rel}`, init)
    }
    return net.fetch(input, init)
  }) as typeof fetch
}

function make(f: typeof fetch, factory: IDBFactory | undefined, snapshot: string | null = '/snapshot', networkTimeoutMs?: number) {
  const c = createChecker({ fetch: f, indexedDB: factory ?? new IDBFactory(), clock: () => NOW, waitMs: 5000, snapshot, networkTimeoutMs })
  open.push(c)
  return c
}

describe('withSnapshot', () => {
  const ok = (t: string) => new Response(t, { status: 200 })
  const SHA = (c: string) => c.repeat(64)
  const listed = (...paths: string[]) => new Response(JSON.stringify(paths), { status: 200 })
  const wrap = (f: (u: string) => Response | Promise<Response>, timeoutMs = 40) =>
    withSnapshot((async (u: RequestInfo | URL) => f(String(u))) as typeof fetch, 'https://d', '/snap', { timeoutMs })

  it('network first; snapshot only for listed paths on error or non-2xx; other URLs untouched', async () => {
    const seen: string[] = []
    const f = wrap((u) => {
      seen.push(u)
      if (u === '/snap/files.json') return listed('manifest.json', 'x2')
      if (u === '/snap/manifest.json') return ok('snap')
      if (u === 'https://d/x') return ok('net')
      if (u === 'https://d/manifest.json') return new Response('', { status: 503 })
      if (u === 'https://other/x') return new Response('', { status: 500 })
      throw new TypeError('offline')
    })
    expect(await (await f('https://d/x')).text()).toBe('net')
    expect(await (await f('https://d/manifest.json')).text()).toBe('snap')
    expect((await f('https://other/x')).status).toBe(500)
    await expect(f('https://d/unlisted')).rejects.toThrow('offline') // not in files.json: the network failure stands
    expect(seen).not.toContain('/snap/unlisted')
  })

  it('an unlisted path keeps the original non-2xx answer (no HTML from the app host)', async () => {
    const f = wrap((u) => (u.startsWith('/snap/files.json') ? listed() : u.startsWith('/snap/') ? HTML() : new Response('busy', { status: 503 })))
    expect((await f('https://d/y')).status).toBe(503)
  })

  it('a files.json the app answers with HTML is no list: nothing is read from the snapshot', async () => {
    const f = wrap((u) => (u.startsWith('/snap/') ? HTML() : new Response('', { status: 503 })))
    expect((await f(`https://d/blobs/${SHA('a')}`)).status).toBe(503)
  })

  it('a hanging network falls back to the snapshot within the timeout', async () => {
    const body = 'blob-bytes'
    const sha = await sha256Hex(new TextEncoder().encode(body))
    const f = wrap((u) => (u === '/snap/files.json' ? listed(`blobs/${sha}`) : u === `/snap/blobs/${sha}` ? ok(body) : hang()))
    const t0 = Date.now()
    expect(await (await f(`https://d/blobs/${sha}`)).text()).toBe(body)
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('captive portal: a 200 whose bytes fail the digest (blob, index) or are no pointer (current.json) -> snapshot copy', async () => {
    const blob = 'real-blob'
    const idx = '{"set":"uas","files":{}}'
    const bsha = await sha256Hex(new TextEncoder().encode(blob))
    const isha = await sha256Hex(new TextEncoder().encode(idx))
    const ptr = JSON.stringify({ schema: 2, generated_at: 'x', sets: {} })
    const snap: Record<string, string> = {
      [`blobs/${bsha}`]: blob, [`index/uas/${isha}.json`]: idx, 'current.json': ptr,
    }
    const f = wrap((u) => {
      if (u === '/snap/files.json') return listed(...Object.keys(snap))
      if (u.startsWith('/snap/')) return ok(snap[u.slice(6)])
      return HTML() // the portal answers 200 HTML to everything
    })
    expect(await (await f(`https://d/blobs/${bsha}`)).text()).toBe(blob)
    expect(await (await f(`https://d/index/uas/${isha}.json`)).text()).toBe(idx)
    expect(await (await f('https://d/current.json')).text()).toBe(ptr)
  })

  it('a good network answer is returned as is (digest checked)', async () => {
    const body = 'fine'
    const sha = await sha256Hex(new TextEncoder().encode(body))
    const f = wrap((u) => (u.startsWith('/snap/') ? new Response('', { status: 404 }) : ok(body)))
    expect(await (await f(`https://d/blobs/${sha}`)).text()).toBe(body)
  })

  it('a bad snapshot copy (wrong digest) is not handed on; the network failure stands', async () => {
    const sha = SHA('b')
    const f = wrap((u) => (u === '/snap/files.json' ? listed(`blobs/${sha}`) : u.startsWith('/snap/') ? ok('corrupt') : new Response('', { status: 503 })))
    expect((await f(`https://d/blobs/${sha}`)).status).toBe(503)
  })
})

describe('snapshot in the checker', () => {
  it('snapshot_fallback_offline_first_start: no network, no stored data -> country sets from the snapshot, grid sets stale, a verdict', async () => {
    const net = mockNet()
    net.offline = true
    const snap = snapshotOf('v1')
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/snapshot/') ? routed(net, snap)(input, init) : net.fetch(input, init)) as typeof fetch
    const c = make(f, undefined)
    await c.ready()
    const st = c.status()
    expect(st.version).toBe(net.versionOf('v1'))
    expect(st.stale).not.toContain('airspace')
    expect(st.stale).not.toContain('uas')
    const r = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(r.shared.stale).toContain('population')
    expect(r.shared.verdict).not.toBe('voit') // unavailable is never green
    expect(r.rows.length).toBeGreaterThan(0)
    expect(r.shared.stale).toEqual(expect.arrayContaining(['population']))
  })

  it('current.json from the snapshot is only read after the network attempt failed', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    const calls: string[] = []
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input))
      return routed(net, snap)(input, init)
    }) as typeof fetch
    const c = make(f, undefined)
    await c.ready()
    expect(calls.filter((u) => u === '/snapshot/current.json')).toEqual([])
    expect(calls).toContain('/data/current.json')
    expect(c.status().version).toBe(net.versionOf('v1'))
  })

  it('snapshot_never_downgrades: a stored version at least as new as the snapshot wins when the network fails', async () => {
    const net = mockNet()
    net.current = 'v2'
    const snap = snapshotOf('v1')
    const factory = new IDBFactory()
    const first = make(routed(net, snap), factory)
    await first.ready()
    const online = await first.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(first.status().version).toBe(net.versionOf('v2'))
    first.dispose()
    net.offline = true
    const again = make(routed(net, snap), factory)
    await again.ready()
    expect(again.status().version).toBe(net.versionOf('v2'))
    expect(await again.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).toEqual(online)
  })

  it('a stored version OLDER than the snapshot gives way to it when offline', async () => {
    const net = mockNet()
    const snap = snapshotOf('v2')
    const pointer = JSON.parse(snap.pointerText('v2')) as { generated_at: string }
    pointer.generated_at = '2027-01-01T00:00:00Z'
    snap.use((u) => (u === '/data/current.json' ? new Response(JSON.stringify(pointer), { status: 200 }) : undefined))
    const factory = new IDBFactory()
    const first = make(routed(net, snap, 'v2'), factory)
    await first.ready()
    expect(first.status().version).toBe(net.versionOf('v1'))
    first.dispose()
    net.offline = true
    const again = make(routed(net, snap, 'v2'), factory)
    await again.ready()
    expect(again.status().version).not.toBe(net.versionOf('v1'))
    expect((await again.checkMulti(GREEN.lat, GREEN.lon, ALL, true)).shared.stale).toContain('population')
  })

  it('a cell the snapshot lacks (the app answers 200 HTML) stays unavailable-and-retried, never a digest mismatch', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    const cells = (u: string) => net.blobRels(u).some((r) => r.startsWith('population/'))
    let blocked = true
    net.use((u) => (blocked && cells(u) ? new Response('offline', { status: 503 }) : undefined))
    const c = make(routed(net, snap), undefined)
    await c.ready()
    const first = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(first.shared.stale).toContain('population')
    blocked = false
    const again = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(again.shared.stale).not.toContain('population') // the set survived the outage
  })

  it('a hanging network on first start: the snapshot serves the country sets within the timeouts', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    const r = routed(net, snap)
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/snapshot/') ? r(input, init) : String(input).startsWith('/data/') ? hang() : r(input, init)) as typeof fetch
    const c = make(f, undefined, '/snapshot', 60)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).not.toContain('airspace')
    expect(c.status().stale).not.toContain('uas')
  })

  it('hanging network on first start: data is served by 1.5x the network timeout (listed content-addressed files are snapshot-first)', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    const r = routed(net, snap)
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/data/') ? hang() : r(input, init)) as typeof fetch
    const T = 400
    const c = make(f, undefined, '/snapshot', T)
    const t0 = Date.now()
    await c.ready()
    expect(Date.now() - t0).toBeLessThan(1.5 * T)
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).not.toContain('uas')
  })

  it('an online newer pointer still wins: its new indexes (not in the snapshot) come from the network', async () => {
    const net = mockNet()
    net.current = 'v2'
    const snap = snapshotOf('v1')
    const calls: string[] = []
    const r = routed(net, snap)
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input))
      return r(input, init)
    }) as typeof fetch
    const c = make(f, undefined)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v2'))
    expect(calls.some((u) => u.startsWith('/data/index/'))).toBe(true)
  })

  it('captive portal on first start (200 HTML for every data URL): the snapshot serves the country sets', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    const r = routed(net, snap)
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/data/') ? HTML() : r(input, init)) as typeof fetch
    const c = make(f, undefined)
    await c.ready()
    expect(c.status().version).toBe(net.versionOf('v1'))
    expect(c.status().stale).not.toContain('airspace')
  })

  it('a sha mismatch from the network: the verified snapshot copy is used; a cell it lacks stays unavailable', async () => {
    const net = mockNet()
    const snap = snapshotOf('v1')
    net.use((u) => (net.blobRels(u).includes('uas.json') || net.blobRels(u).some((r) => r.startsWith('population/'))
      ? new Response('{"tampered":true}', { status: 200 }) : undefined))
    const c = make(routed(net, snap), undefined)
    await c.ready()
    expect(c.status().stale).not.toContain('uas') // the snapshot's bytes verify against the same digest
    const r = await c.checkMulti(GREEN.lat, GREEN.lon, ALL, true)
    expect(r.shared.stale).toContain('population') // tampered, not in the snapshot: unavailable, never data
  })
})
