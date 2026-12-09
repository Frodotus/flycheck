// @vitest-environment node
// Every Flyk fetch, HTTP or parse failure of the supplements feed goes through
// updateTemporary(prev, {ok: false}, now, interval) (Global Constraints).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as engine from '@flycheck/engine'
import { Feeds } from './feeds'
import { DEFAULTS, FEED_INTERVAL_S } from './config'
import { memoryDb } from './idb'
import { NOW, fixture, json, mockNet } from './testkit'

vi.mock('@flycheck/engine', async (importOriginal) => {
  const m = await importOriginal<typeof import('@flycheck/engine')>()
  return { ...m, updateTemporary: vi.fn(m.updateTemporary) }
})
const update = vi.mocked(engine.updateTemporary)

beforeEach(() => {
  update.mockClear()
})

async function feedsAfter(supplements: () => Response | Promise<Response>) {
  const net = mockNet()
  const db = memoryDb()
  const f = new Feeds({ config: DEFAULTS, fetch: net.fetch, db, clock: () => NOW })
  await f.load()
  await f.refresh() // good feed first: two areas accepted
  expect(f.live().temporary).toHaveLength(2)
  update.mockClear()
  net.use((u) => (u === DEFAULTS.supplementsUrl ? supplements() : undefined))
  await f.refresh()
  return f
}

describe('supplements feed failures', () => {
  it.each([
    ['HTTP 500', () => new Response('oops', { status: 500 })],
    ['HTTP 404 with a valid body', () => json(fixture.feeds.supplements, 404)],
    ['network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['invalid JSON', () => new Response('{"type": "Feature', { status: 200 })],
    ['not a FeatureCollection', () => json({ type: 'Feature' })],
  ])('%s -> updateTemporary(prev, {ok: false}, now, interval)', async (_name, resp) => {
    const f = await feedsAfter(resp)
    expect(update).toHaveBeenCalledTimes(1)
    const [prev, outcome, now, interval] = update.mock.calls[0]
    expect(prev!.areas).toHaveLength(2)
    expect(outcome).toEqual({ ok: false })
    expect(now).toEqual(NOW)
    expect(interval).toBe(FEED_INTERVAL_S)
    expect(f.live().temporary).toHaveLength(2) // last good kept
  })

  it('a good body goes through updateTemporary with the parsed feed', async () => {
    await feedsAfter(() => json(fixture.feeds.supplements))
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][1]).toMatchObject({ ok: true })
  })
})

describe('announcements and reservations', () => {
  it('failures keep the last good data, which ages toward stale', async () => {
    const net = mockNet()
    let now = NOW
    const f = new Feeds({ config: DEFAULTS, fetch: net.fetch, db: memoryDb(), clock: () => now })
    await f.refresh()
    expect([...f.fresh(now)].sort()).toEqual(['areaStatus', 'flyk', 'reservations', 'temporary'])
    net.offline = true
    now = new Date(NOW.getTime() + 3 * FEED_INTERVAL_S * 1000)
    await f.refresh()
    expect([...f.fresh(now)].sort()).toEqual(['areaStatus', 'flyk', 'reservations', 'temporary']) // 3 x interval: still fresh
    now = new Date(NOW.getTime() + 3 * FEED_INTERVAL_S * 1000 + 1000)
    expect([...f.fresh(now)]).toEqual([])
    expect(f.live().announcements).toHaveLength(1)
    expect(f.contact('ann-1')).toEqual({ name: 'Testi Lentäjä', phone: '0400000009' })
  })

  it('persisted state (no contacts) is restored by a new instance', async () => {
    const net = mockNet()
    const db = memoryDb()
    const a = new Feeds({ config: DEFAULTS, fetch: net.fetch, db, clock: () => NOW })
    await a.refresh()
    const b = new Feeds({ config: DEFAULTS, fetch: net.fetch, db, clock: () => NOW })
    await b.load()
    expect([...b.fresh(NOW)].sort()).toEqual(['areaStatus', 'flyk', 'reservations', 'temporary'])
    expect(b.live().announcements.map((x) => x.id)).toEqual(['ann-1'])
    expect(b.live().temporary).toHaveLength(2)
    expect(b.live().areaStatus).toMatchObject({ EFR999: { active: true } })
    expect(b.contact('ann-1')).toBeNull() // contacts are never persisted
  })
})

describe('Flyk responses never reach the disk cache (names and phone numbers)', () => {
  it('every Flyk request is made with cache: no-store', async () => {
    const seen: [string, RequestInit | undefined][] = []
    const net = mockNet()
    const f = new Feeds({
      config: DEFAULTS, db: memoryDb(), clock: () => NOW,
      fetch: ((u: RequestInfo | URL, init?: RequestInit) => {
        seen.push([String(u), init])
        return net.fetch(u, init)
      }) as typeof fetch,
    })
    await f.refresh()
    const urls = [DEFAULTS.supplementsUrl, DEFAULTS.announcementsUrl, DEFAULTS.reservationsUrl, DEFAULTS.areaStatusUrl]
    expect(seen.map(([u]) => u).sort()).toEqual([...urls].sort())
    for (const [, init] of seen) expect(init?.cache).toBe('no-store')
  })
})
