// Regression tests for the final whole-branch review (resume/GPS staleness,
// seq ordering, clock steps, GPS accuracy, traffic expiry).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMulti, makeRow } from '../test/fixtures'

const dataChange = vi.hoisted(() => ({ cbs: new Set<(what: string) => void>() }))
vi.mock('./local/app', () => ({
  checkMulti: vi.fn(),
  getTraffic: vi.fn(),
  getContact: vi.fn(),
  getLayer: vi.fn(),
  onDataChange: vi.fn((cb: (what: string) => void) => {
    dataChange.cbs.add(cb)
    return () => dataChange.cbs.delete(cb)
  }),
}))

import { checkMulti, getTraffic } from './local/app'
import { AppState, deriveView, requestKey, type CheckRecord } from './state.svelte'
import type { MultiResult } from './types'

const flush = () => vi.advanceTimersByTimeAsync(0)
const A = { lat: 60.0, lon: 24.0 }
const B = { lat: 60.01, lon: 24.0 } // ~1.1 km away
const KEY = requestKey(['fpv_1_5'], true)
const NOW = 1_000_000

function fakeGeo() {
  let ok: PositionCallback | null = null
  let err: PositionErrorCallback | null = null
  const geo = {
    watchPosition: vi.fn((s: PositionCallback, e?: PositionErrorCallback | null) => { ok = s; err = e ?? null; return 1 }),
    clearWatch: vi.fn(),
    getCurrentPosition: vi.fn(),
  }
  return {
    geo,
    fix(p: { lat: number; lon: number }, o: { accuracy?: number; timestamp?: number } = {}) {
      ok!({
        coords: { latitude: p.lat, longitude: p.lon, accuracy: o.accuracy ?? 10 },
        timestamp: o.timestamp ?? Date.now(),
      } as unknown as GeolocationPosition)
    },
    error(code: number) { err!({ code } as GeolocationPositionError) },
  }
}

describe('deriveView: seq ordering, clock steps, accuracy, stale fix', () => {
  const rec = (over: Partial<CheckRecord> = {}, r: Parameters<typeof makeMulti>[0] = {}): CheckRecord => ({
    mode: 'gps', target: A, reqKey: KEY, at: NOW, seq: 1, result: makeMulti(r), ...over,
  })
  const base = {
    mode: 'gps' as const, gpsStatus: 'ok' as const, target: A, reqKey: KEY,
    record: rec(), failure: null, now: NOW,
  }
  const fail = (seq: number, at: number) => ({ mode: 'gps' as const, target: A, reqKey: KEY, at, seq, error: new Error('engine failed') })

  it('a newer failure (higher seq) wins even if its wall-clock time is earlier', () => {
    const v = deriveView({ ...base, failure: fail(2, NOW - 3_600_000) })
    expect(v.status.verdict).not.toBe('voit')
    expect(v.result).toBeNull()
  })
  it('an older failure (lower seq) is ignored even if its wall-clock time is later', () => {
    const v = deriveView({ ...base, failure: fail(0, NOW + 5_000) })
    expect(v.status.verdict).toBe('voit')
  })
  it('negative age (clock stepped back) → expired, not green', () => {
    const v = deriveView({ ...base, now: NOW - 1_000 })
    expect(v.status.verdict).not.toBe('voit')
    expect(v.result).toBeNull()
  })
  it('gps accuracy > 100 m → Tarkista + Sijainti epätarkka, details kept', () => {
    const v = deriveView({ ...base, accuracy: 150 })
    expect(v.status).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', detail: 'Sijainti epätarkka' })
    expect(v.result?.rows[0].verdict).toBe('voit')
  })
  it('gps accuracy ≤ 100 m stays green', () => {
    expect(deriveView({ ...base, accuracy: 100 }).status.verdict).toBe('voit')
  })
  it('accuracy is irrelevant in point mode', () => {
    const v = deriveView({
      ...base, mode: 'point', accuracy: 500, record: rec({ mode: 'point' }),
    })
    expect(v.status.verdict).toBe('voit')
  })
  it('stale gps fix → neutral Haetaan sijaintia…, no result', () => {
    const v = deriveView({ ...base, gpsFresh: false })
    expect(v.status).toMatchObject({ verdict: null, label: 'Haetaan sijaintia…' })
    expect(v.result).toBeNull()
  })
  it('stale gps fix while offline → still neutral, no result', () => {
    const v = deriveView({ ...base, gpsFresh: false, online: false })
    expect(v.status.verdict).toBeNull()
    expect(v.result).toBeNull()
  })
  it('stale gps fix does not affect point mode', () => {
    const v = deriveView({ ...base, mode: 'point', gpsFresh: false, record: rec({ mode: 'point' }) })
    expect(v.status.verdict).toBe('voit')
  })
})

describe('AppState: resume, GPS staleness, accuracy, clock, traffic', () => {
  let s: AppState
  let g: ReturnType<typeof fakeGeo>
  let vis: DocumentVisibilityState
  let visSpy: { mockRestore(): void }
  const setVis = async (v: DocumentVisibilityState) => {
    vis = v
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
  }
  const calls = () => vi.mocked(checkMulti).mock.calls.length

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000_000)
    localStorage.clear()
    vi.mocked(checkMulti).mockReset().mockResolvedValue(makeMulti({ verdict: 'voit' }))
    vi.mocked(getTraffic).mockReset().mockResolvedValue({ available: true, aircraft: [] })
    g = fakeGeo()
    Object.defineProperty(navigator, 'geolocation', { value: g.geo, configurable: true })
    vis = 'visible'
    visSpy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => vis)
    s = new AppState()
    s.start()
  })
  afterEach(() => {
    s.stop()
    visSpy.mockRestore()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (navigator as any).geolocation
    vi.useRealTimers()
  })

  it('re-checks at once when the checker reports new data (feeds or static), not only on the 60 s tick', async () => {
    vi.mocked(checkMulti).mockResolvedValueOnce(makeMulti({ verdict: 'voit', stale: ['temporary'] }))
    g.fix(A); await flush()
    expect(s.status.label).not.toBe('Voit lentää')
    const n = calls()
    dataChange.cbs.forEach((cb) => cb('feeds'))
    await flush()
    expect(calls()).toBe(n + 1)
    expect(s.status.verdict).toBe('voit')
    dataChange.cbs.forEach((cb) => cb('static'))
    await flush()
    expect(calls()).toBe(n + 2)
    s.stop()
    expect(dataChange.cbs.size).toBe(0)
  })

  it('resume: no green and no check with the pre-sleep fix; a new fix at B checks B', async () => {
    g.fix(A); await flush()
    expect(s.status.verdict).toBe('voit')
    const n = calls()
    await setVis('hidden')
    await vi.advanceTimersByTimeAsync(5_000)
    await setVis('visible')
    expect(s.status.verdict).not.toBe('voit')
    expect(s.status.label).toBe('Haetaan sijaintia…')
    expect(s.view.result).toBeNull()
    expect(calls()).toBe(n)
    // a cached fix from before sleep (timestamp ≤ hiddenAt) does not count
    g.fix(A, { timestamp: Date.now() - 6_000 }); await flush()
    expect(calls()).toBe(n)
    expect(s.status.verdict).not.toBe('voit')
    // the interval does not check the frozen fix either
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls()).toBe(n)
    vi.mocked(checkMulti).mockResolvedValueOnce(makeMulti({ verdict: 'ei' }))
    g.fix(B); await flush()
    expect(calls()).toBe(n + 1)
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([B.lat, B.lon])
    expect(s.status.verdict).toBe('ei')
  })

  it('resume after a fix delivered while hidden: still no green until a new fix', async () => {
    g.fix(A); await flush()
    await setVis('hidden')
    await vi.advanceTimersByTimeAsync(1_000)
    g.fix(A); await flush() // some browsers deliver a fix while hidden
    await vi.advanceTimersByTimeAsync(30_000)
    const n = calls()
    await setVis('visible')
    expect(s.status.verdict).not.toBe('voit')
    expect(calls()).toBe(n)
  })

  it('resume asks for a fresh position', async () => {
    g.fix(A); await flush()
    await setVis('hidden')
    await setVis('visible')
    expect(g.geo.getCurrentPosition).toHaveBeenCalled()
  })

  it('a new fix after resume at the same place re-checks', async () => {
    g.fix(A); await flush()
    const n = calls()
    await setVis('hidden')
    await vi.advanceTimersByTimeAsync(1_000)
    await setVis('visible')
    g.fix(A); await flush()
    expect(calls()).toBe(n + 1)
    expect(s.status.verdict).toBe('voit')
  })

  it('GPS error code 2 after a fix → stale: neutral and no re-checks', async () => {
    g.fix(A); await flush()
    expect(s.status.verdict).toBe('voit')
    const n = calls()
    g.error(2); await flush()
    expect(s.status.verdict).toBeNull()
    expect(s.status.label).toBe('Haetaan sijaintia…')
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(calls()).toBe(n)
    g.fix(A); await flush()
    expect(calls()).toBe(n + 1)
    expect(s.status.verdict).toBe('voit')
  })

  it('GPS timeout (code 3) after a fix keeps the fix and the verdict', async () => {
    g.fix(A); await flush()
    const n = calls()
    g.error(3); await flush()
    expect(s.status.verdict).toBe('voit')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((s as any).lastChecked).not.toBeNull()
  })

  it('started at a linked point: checks it without asking for GPS; locate starts GPS', async () => {
    s.stop()
    g.geo.watchPosition.mockClear()
    s = new AppState()
    s.start({ point: B })
    await flush()
    expect(s.mode).toBe('point')
    expect(s.point).toEqual(B)
    expect(g.geo.watchPosition).not.toHaveBeenCalled()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([B.lat, B.lon])
    s.locate(); await flush()
    expect(g.geo.watchPosition).toHaveBeenCalledTimes(1)
    expect(s.mode).toBe('gps')
    s.locate(); await flush() // already watching: no second watch
    expect(g.geo.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('after a denial a user-initiated locate restarts the watch (permission asked again)', async () => {
    g.error(1); await flush()
    expect(g.geo.watchPosition).toHaveBeenCalledTimes(1)
    s.locate(); await flush()
    expect(g.geo.watchPosition).toHaveBeenCalledTimes(2)
    expect(g.geo.clearWatch).toHaveBeenCalledTimes(1)
    s.locate(); await flush() // no denial in between: no restart
    expect(g.geo.watchPosition).toHaveBeenCalledTimes(2)
  })

  it('a fix older than 120 s is stale: not checked, neutral', async () => {
    g.fix(A, { timestamp: Date.now() - 121_000 }); await flush()
    expect(calls()).toBe(0)
    expect(s.status.verdict).toBeNull()
    expect(s.status.label).toBe('Haetaan sijaintia…')
  })

  it('a fix ages out after 120 s without updates', async () => {
    g.fix(A); await flush()
    expect(s.status.verdict).toBe('voit')
    await vi.advanceTimersByTimeAsync(125_000)
    expect(s.status.verdict).toBeNull()
    expect(s.view.result).toBeNull()
  })

  it('point mode is unaffected by resume', async () => {
    g.fix(A); await flush()
    s.tapPoint(61, 25); await flush()
    const n = calls()
    await setVis('hidden')
    await setVis('visible')
    expect(calls()).toBe(n + 1)
    expect(s.status.verdict).toBe('voit')
  })

  it('inaccurate fix (> 100 m) → Tarkista + Sijainti epätarkka', async () => {
    g.fix(A, { accuracy: 250 }); await flush()
    expect(s.status).toMatchObject({ verdict: 'tarkista', detail: 'Sijainti epätarkka' })
    expect(s.view.result).not.toBeNull()
    g.fix(A, { accuracy: 20 }); await flush()
    expect(s.status.verdict).toBe('voit')
  })

  it('clock stepped back after a voit result, then a failure → not green', async () => {
    s.tapPoint(61, 25); await flush()
    expect(s.status.verdict).toBe('voit')
    vi.setSystemTime(Date.now() - 3_600_000)
    vi.mocked(checkMulti).mockRejectedValueOnce(new Error('engine failed'))
    await s.check()
    expect(s.status.verdict).not.toBe('voit')
    expect(s.view.result).toBeNull()
  })

  it('clock stepped back after a voit result (no new check) → not green', async () => {
    s.tapPoint(61, 25); await flush()
    vi.mocked(checkMulti).mockImplementation(() => new Promise(() => {}))
    vi.setSystemTime(Date.now() - 3_600_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(s.status.verdict).not.toBe('voit')
  })

  it('each plane is stamped with when its position was current (arrival time − its age)', async () => {
    const ac = { hex: 'x', callsign: 'X', lat: 60, lon: 24, alt_ft: 1, gs_kt: 1, track: 1, seen_s: 4.5 }
    vi.mocked(getTraffic).mockResolvedValue({ available: true, aircraft: [ac] })
    s.tapPoint(61, 25); await flush()
    expect(s.aircraft[0].seen_at_ms).toBe(Date.now() - 4500)
  })

  it('traffic aircraft are cleared after 120 s without a successful response', async () => {
    const ac = { hex: 'x', callsign: 'X', lat: 60, lon: 24, alt_ft: 1, gs_kt: 1, track: 1, seen_s: 1 }
    vi.mocked(getTraffic).mockResolvedValue({ available: true, aircraft: [ac] })
    s.tapPoint(61, 25); await flush()
    expect(s.aircraft).toHaveLength(1)
    vi.mocked(getTraffic).mockRejectedValue(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(90_000)
    expect(s.aircraft).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(s.aircraft).toEqual([])
  })
})
