import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMulti, makeRow } from '../test/fixtures'

const dataChange = vi.hoisted(() => ({ cbs: new Set<(what: string) => void>() }))
vi.mock('./local/app', () => ({
  checkMulti: vi.fn(),
  checkCircle: vi.fn(),
  getTraffic: vi.fn(),
  getContact: vi.fn(),
  getLayer: vi.fn(),
  onDataChange: vi.fn((cb: (what: string) => void) => {
    dataChange.cbs.add(cb)
    return () => dataChange.cbs.delete(cb)
  }),
}))

import { checkCircle, checkMulti, getTraffic } from './local/app'
import {
  AppState, CHECK_INTERVAL_MS, deriveView, distanceM, pickRow, requestKey, rowColor, type CheckRecord,
} from './state.svelte'
import type { MultiResult } from './types'

const flush = () => vi.advanceTimersByTimeAsync(0)
// ~0.00009° lat ≈ 10 m, 0.0003° ≈ 33 m
const P0 = { lat: 60.0, lon: 24.0 }
const KEY = requestKey(['fpv_1_5'], true)
const NOW = 1_000_000

/** A promise the test resolves/rejects by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('distanceM', () => {
  it('is ~111 km per degree of latitude', () => {
    expect(distanceM({ lat: 60, lon: 24 }, { lat: 61, lon: 24 })).toBeCloseTo(111_195, -2)
  })
})

describe('deriveView', () => {
  const rec = (over: Partial<CheckRecord> = {}, r: Parameters<typeof makeMulti>[0] = {}): CheckRecord => ({
    mode: 'gps', target: P0, reqKey: KEY, at: NOW, seq: 1, result: makeMulti(r), ...over,
  })
  const base = {
    mode: 'gps' as const, gpsStatus: 'ok' as const, target: P0, reqKey: KEY,
    record: rec(), failure: null, now: NOW,
  }

  it('shows the verdict and result when fresh and matching', () => {
    const v = deriveView(base)
    expect(v.status).toMatchObject({ verdict: 'voit', label: 'Voit lentää', detail: '' })
    expect(v.result?.rows[0].verdict).toBe('voit')
  })
  it('stale sources → Tarkista + Tietoja puuttuu, never green', () => {
    const v = deriveView({ ...base, record: rec({}, { stale: ['uas'] }) })
    expect(v.status).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', detail: 'Tietoja puuttuu' })
  })
  it('stale non-required source (aerial/aerodromes/flyk) does not override a "voit" (I1)', () => {
    for (const stale of [['aerial'], ['aerodromes'], ['flyk'], ['aerial', 'aerodromes', 'flyk']]) {
      const v = deriveView({ ...base, record: rec({}, { stale }) })
      expect(v.status).toMatchObject({ verdict: 'voit', label: 'Voit lentää', detail: '' })
      expect(v.result?.shared.stale).toEqual(stale)
    }
  })
  it('stale non-required source keeps a backend "tarkista" as is', () => {
    const v = deriveView({ ...base, record: rec({}, { verdict: 'tarkista', stale: ['aerial'] }) })
    expect(v.status).toMatchObject({ verdict: 'tarkista', detail: '' })
  })
  it('each required source (airspace, uas, population, temporary) forces Tarkista + Tietoja puuttuu', () => {
    for (const src of ['airspace', 'uas', 'population', 'temporary']) {
      const v = deriveView({ ...base, record: rec({}, { stale: ['aerial', src] }) })
      expect(v.status).toMatchObject({ verdict: 'tarkista', detail: 'Tietoja puuttuu' })
    }
  })
  it('stale with an "ei" verdict keeps the stricter "ei"', () => {
    const v = deriveView({ ...base, record: rec({}, { verdict: 'ei', stale: ['uas'] }) })
    expect(v.status).toMatchObject({ verdict: 'ei', detail: 'Tietoja puuttuu' })
  })
  it('failed re-check of the same target → Tarkista + Tietoja puuttuu, no result shown', () => {
    const v = deriveView({ ...base, failure: { mode: 'gps', target: P0, reqKey: KEY, at: NOW + 1, seq: 2, error: 1 } })
    expect(v.status).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', detail: 'Tietoja puuttuu' })
    expect(v.result).toBeNull()
  })
  it('failed re-check where the last matching result was "ei" → Ei + Tietoja puuttuu', () => {
    const v = deriveView({
      ...base, record: rec({}, { verdict: 'ei' }),
      failure: { mode: 'gps', target: P0, reqKey: KEY, at: NOW + 1, seq: 2, error: 1 },
    })
    expect(v.status).toMatchObject({ verdict: 'ei', label: 'Ei', detail: 'Tietoja puuttuu' })
  })
  it('a failure older than the matching result is ignored', () => {
    const v = deriveView({ ...base, failure: { mode: 'gps', target: P0, reqKey: KEY, at: NOW - 1, seq: 0, error: 1 } })
    expect(v.status.verdict).toBe('voit')
  })
  it('result for another mode is not shown', () => {
    const v = deriveView({ ...base, record: rec({ mode: 'point' }) })
    expect(v.status).toMatchObject({ verdict: null, label: 'Tarkistetaan…' })
    expect(v.result).toBeNull()
  })
  it('gps result > 25 m from the current position is not shown', () => {
    const v = deriveView({ ...base, target: { lat: P0.lat + 0.0003, lon: P0.lon } })
    expect(v.status.verdict).toBeNull()
    expect(v.result).toBeNull()
  })
  it('gps result within 25 m is shown', () => {
    const v = deriveView({ ...base, target: { lat: P0.lat + 0.00009, lon: P0.lon } })
    expect(v.status.verdict).toBe('voit')
  })
  it('point result for a different point is not shown', () => {
    const v = deriveView({
      ...base, mode: 'point', target: { lat: 61, lon: 25 },
      record: rec({ mode: 'point', target: { lat: 61.0001, lon: 25 } }),
    })
    expect(v.result).toBeNull()
  })
  it('result for other categories is not shown', () => {
    const v = deriveView({ ...base, reqKey: requestKey(['rc_1_5'], true) })
    expect(v.result).toBeNull()
  })
  it('result older than 2 × check interval → Tarkista + Tietoja puuttuu, never green', () => {
    const v = deriveView({ ...base, now: NOW + 2 * CHECK_INTERVAL_MS + 1 })
    expect(v.status).toMatchObject({ verdict: 'tarkista', detail: 'Tietoja puuttuu' })
    expect(v.result).toBeNull()
  })
  describe('offline', () => {
    const fail = (error: unknown, at = NOW + 1) => ({ mode: 'gps' as const, target: P0, reqKey: KEY, at, seq: 2, error })
    it('network failure after a result → greyed last result, offline banner, never green', () => {
      const v = deriveView({ ...base, failure: fail(new TypeError('Failed to fetch')) })
      expect(v.offline).toBe(true)
      expect(v.result?.rows[0].verdict).toBe('voit')
      expect(v.status).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', detail: 'Ei yhteyttä – tieto voi olla vanhentunut' })
    })
    it('timeout (AbortError) counts as offline', () => {
      const v = deriveView({ ...base, failure: fail(new DOMException('x', 'AbortError')) })
      expect(v.offline).toBe(true)
    })
    it('navigator offline without any failure → offline too; "ei" stays "ei"', () => {
      const v = deriveView({ ...base, online: false, record: rec({}, { verdict: 'ei' }) })
      expect(v.offline).toBe(true)
      expect(v.status).toMatchObject({ verdict: 'ei', detail: 'Ei yhteyttä – tieto voi olla vanhentunut' })
      expect(v.result?.rows[0].verdict).toBe('ei')
    })
    it('offline result older than max age is still shown (greyed), not green', () => {
      const v = deriveView({ ...base, online: false, now: NOW + 10 * 60_000 })
      expect(v.status.verdict).toBe('tarkista')
      expect(v.result).not.toBeNull()
    })
    it('offline without a matching result → plain missing, no result', () => {
      const v = deriveView({ ...base, online: false, record: null })
      expect(v.result).toBeNull()
      expect(v.status.verdict).not.toBe('voit')
    })
    it('non-network failure (an engine error) is not offline', () => {
      const v = deriveView({ ...base, failure: fail(new Error('engine failed')) })
      expect(v.offline).toBe(false)
      expect(v.result).toBeNull()
    })
  })
  it('gps unavailable and no point', () => {
    const v = deriveView({ ...base, gpsStatus: 'unavailable', target: null, record: null })
    expect(v.status).toMatchObject({ verdict: null, label: 'Sijainti ei käytössä – napauta karttaa' })
  })
})

describe('deriveView (multi)', () => {
  const rec = (m: MultiResult): CheckRecord =>
    ({ mode: 'gps', target: P0, reqKey: KEY, at: NOW, seq: 1, result: m })
  const base = { mode: 'gps' as const, gpsStatus: 'ok' as const, target: P0, reqKey: KEY, failure: null, now: NOW }

  it('required source stale in shared: Tarkista + Tietoja puuttuu, voit rows are never green', () => {
    const v = deriveView({ ...base, record: rec(makeMulti({ verdict: 'voit', stale: ['population'] })) })
    expect(v.status).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', detail: 'Tietoja puuttuu' })
    expect(v.degraded).toBe(true)
    expect(rowColor(makeRow({ verdict: 'voit' }), v)).toBe('#facc15')
    expect(rowColor(makeRow({ verdict: 'ei' }), v)).toBe('#f87171')
  })
  it('healthy view keeps green rows', () => {
    const v = deriveView({ ...base, record: rec(makeMulti({ verdict: 'voit' })) })
    expect(v.degraded).toBe(false)
    expect(rowColor(makeRow({ verdict: 'voit' }), v)).toBe('#4ade80')
  })
  it('offline view is degraded', () => {
    const v = deriveView({ ...base, online: false, record: rec(makeMulti({ verdict: 'voit' })) })
    expect(v.offline).toBe(true)
    expect(rowColor(makeRow({ verdict: 'voit' }), v)).toBe('#facc15')
  })
  it('status uses the shared verdict, never greener than the best row; ei when every row is ei', () => {
    const rows = [makeRow({ verdict: 'ei' }), makeRow({ category: 'rc_1_5', verdict: 'tarkista' })]
    expect(deriveView({ ...base, record: rec(makeMulti({ rows, shared: 'voit' })) }).status.verdict).toBe('tarkista')
    const allEi = rows.map((r) => ({ ...r, verdict: 'ei' as const }))
    expect(deriveView({ ...base, record: rec(makeMulti({ rows: allEi, shared: 'tarkista' })) }).status.verdict).toBe('ei')
  })
  it('pickRow fallback order', () => {
    const rows = [makeRow({ category: 'a', verdict: 'ei' }), makeRow({ category: 'b', verdict: 'voit' })]
    expect(pickRow(rows, 'a')?.category).toBe('a') // a tapped blocked category stays selected (to see why)
    expect(pickRow(rows, null)?.category).toBe('b') // default: first flyable
    expect(pickRow(rows, 'zzz')?.category).toBe('b')
    expect(pickRow([rows[0]], 'zzz')?.category).toBe('a')
    expect(pickRow([], null)).toBeNull()
  })
})

describe('AppState', () => {
  let s: AppState
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    vi.mocked(checkMulti).mockReset().mockResolvedValue(makeMulti())
    vi.mocked(getTraffic).mockReset().mockResolvedValue({ available: true, aircraft: [] })
    s = new AppState()
  })
  afterEach(() => { s.stop(); vi.useRealTimers() })

  it('offline then online event re-checks immediately', async () => {
    s.start()
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.view.offline).toBe(false)
    window.dispatchEvent(new Event('offline')); await flush()
    expect(s.online).toBe(false)
    expect(s.view.offline).toBe(true)
    expect(s.status.verdict).not.toBe('voit')
    const n = vi.mocked(checkMulti).mock.calls.length
    window.dispatchEvent(new Event('online')); await flush()
    expect(s.online).toBe(true)
    expect(vi.mocked(checkMulti).mock.calls.length).toBe(n + 1)
    expect(s.view.offline).toBe(false)
  })

  it('a successful check clears a spurious offline flag', async () => {
    s.start()
    s.setGps(P0.lat, P0.lon); await flush()
    window.dispatchEvent(new Event('offline'))
    expect(s.online).toBe(false)
    await s.check()
    expect(s.online).toBe(true)
    expect(s.view.offline).toBe(false)
    expect(s.status.verdict).toBe('voit')
  })

  it('first GPS fix checks; < 25 m move does not refetch; > 25 m does', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(1)
    s.setGps(P0.lat + 0.00009, P0.lon); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(1)
    s.setGps(P0.lat + 0.0003, P0.lon); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(2)
  })

  it('tap switches to point mode and checks the point; locate returns to gps', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.tapPoint(61, 25); await flush()
    expect(s.mode).toBe('point')
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([61, 25])
    // GPS moves do not re-check while in point mode
    s.setGps(P0.lat + 0.01, P0.lon); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(2)
    s.locate(); await flush()
    expect(s.mode).toBe('gps')
    expect(s.point).toBeNull()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([P0.lat + 0.01, P0.lon])
  })

  it('regression: tap → locate without GPS → point response → GPS fix never shows the point verdict', async () => {
    const point = deferred<MultiResult>()
    const gps = deferred<MultiResult>()
    vi.mocked(checkMulti)
      .mockImplementationOnce(() => point.promise)
      .mockImplementationOnce(() => gps.promise)
    s.tapPoint(61, 25); await flush()
    s.locate(); await flush()
    point.resolve(makeMulti({ verdict: 'voit' })); await flush()
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.status.verdict).not.toBe('voit')
    expect(s.view.result).toBeNull()
    gps.resolve(makeMulti({ verdict: 'ei' })); await flush()
    expect(s.status.verdict).toBe('ei')
  })

  it('move > 25 m while the new check is pending → not green', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.status.verdict).toBe('voit')
    vi.mocked(checkMulti).mockImplementation(() => new Promise(() => {}))
    s.setGps(P0.lat + 0.0003, P0.lon); await flush()
    expect(s.status.verdict).not.toBe('voit')
    expect(s.view.result).toBeNull()
  })

  it('a timed-out (aborted) check → Tarkista + Tietoja puuttuu', async () => {
    vi.mocked(checkMulti).mockRejectedValueOnce(new DOMException('timeout', 'AbortError'))
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.status).toMatchObject({ verdict: 'tarkista', detail: 'Tietoja puuttuu' })
  })

  it('category change saves and refetches; old-selection result is not shown meanwhile', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    vi.mocked(checkMulti).mockImplementationOnce(() => new Promise(() => {}))
    s.setCategories(['rc_1_5', 'fpv_1_5']); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(2)
    expect(vi.mocked(checkMulti).mock.calls[1].slice(2)).toEqual([['fpv_1_5', 'rc_1_5'], true])
    expect(JSON.parse(localStorage.getItem('lennatys.categories')!)).toEqual(['fpv_1_5', 'rc_1_5'])
    expect(s.view.result).toBeNull()
  })

  it('toggling the spotter mid-flight discards the late result and rechecks with the new flag', async () => {
    const late = deferred<MultiResult>()
    s.setGps(P0.lat, P0.lon); await flush()
    vi.mocked(checkMulti).mockReset()
      .mockImplementationOnce(() => late.promise)
      .mockResolvedValueOnce(makeMulti({ verdict: 'tarkista' }))
    s.setCategories(['rc_1_5']); await flush() // in flight (spotter on)
    s.toggleSpotter(); await flush()
    expect(vi.mocked(checkMulti).mock.calls[1][3]).toBe(false)
    expect(localStorage.getItem('lennatys.spotter')).toBe('false')
    expect(s.status.verdict).toBe('tarkista')
    late.resolve(makeMulti({ verdict: 'voit' })); await flush()
    expect(s.status.verdict).toBe('tarkista') // late (spotter on) result never shown
    expect(s.view.result?.rows[0].verdict).toBe('tarkista')
  })

  it('selectedRow: explicit selection (blocked too), else first flyable, else first', async () => {
    const rows = [
      makeRow({ category: 'fpv_1_5', verdict: 'ei' }),
      makeRow({ category: 'rc_1_5', verdict: 'tarkista' }),
      makeRow({ category: 'free_1', verdict: 'voit' }),
    ]
    vi.mocked(checkMulti).mockResolvedValue(makeMulti({ rows }))
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.selectedRow?.category).toBe('rc_1_5') // none selected → first flyable
    s.select('free_1')
    expect(s.selectedRow?.category).toBe('free_1')
    s.select('fpv_1_5') // blocked: still selectable, so the panel can say why
    expect(s.selectedRow?.category).toBe('fpv_1_5')
    s.select(null)
    expect(s.selectedRow?.category).toBe('rc_1_5')
    vi.mocked(checkMulti).mockResolvedValue(makeMulti({ rows: rows.map((r) => ({ ...r, verdict: 'ei' as const })) }))
    await s.check()
    expect(s.selectedRow?.category).toBe('fpv_1_5') // nothing flyable → first
  })

  it('empty or unknown category lists are ignored by setCategories', async () => {
    s.setCategories([]); s.setCategories(['bogus'])
    expect(s.categories).toEqual(['a1_c0', 'a1_c1', 'a3_c3']) // the default stays
  })

  it('re-checks every 60 s', async () => {
    s.start()
    s.setGps(P0.lat, P0.lon); await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(checkMulti).toHaveBeenCalledTimes(2)
  })

  it('a result older than 2 × interval (re-checks hanging) is no longer green', async () => {
    s.start()
    s.tapPoint(61, 25); await flush() // point mode: a GPS fix would itself age out
    vi.mocked(checkMulti).mockImplementation(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(2 * CHECK_INTERVAL_MS + 10_000)
    expect(s.status).toMatchObject({ verdict: 'tarkista', detail: 'Tietoja puuttuu' })
  })

  it('becoming visible re-checks (point mode) and refreshes traffic', async () => {
    s.start()
    s.tapPoint(61, 25); await flush()
    const c0 = vi.mocked(checkMulti).mock.calls.length
    const t0 = vi.mocked(getTraffic).mock.calls.length
    document.dispatchEvent(new Event('visibilitychange')); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(c0 + 1)
    expect(getTraffic).toHaveBeenCalledTimes(t0 + 1)
  })

  it('failed check → Tietoja puuttuu; no sign-in gate: polling goes on after any failure', async () => {
    s.start()
    vi.mocked(checkMulti).mockRejectedValueOnce(new Error('engine failed'))
    s.setGps(P0.lat, P0.lon); await flush()
    expect(s.status.detail).toBe('Tietoja puuttuu')
    expect('unauthorized' in s).toBe(false)
    vi.mocked(checkMulti).mockRejectedValue(new Error('engine failed'))
    vi.mocked(getTraffic).mockRejectedValue(new Error('relay down'))
    s.tapPoint(61, 25); await flush()
    const c = vi.mocked(checkMulti).mock.calls.length
    const t = vi.mocked(getTraffic).mock.calls.length
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(vi.mocked(checkMulti).mock.calls.length).toBeGreaterThan(c)
    expect(vi.mocked(getTraffic).mock.calls.length).toBeGreaterThan(t)
  })

  it('a local answer does not clear the offline flag while the browser reports offline', async () => {
    s.start()
    s.setGps(P0.lat, P0.lon); await flush()
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      window.dispatchEvent(new Event('offline'))
      await s.check()
      expect(s.online).toBe(false)
      expect(s.view.offline).toBe(true)
      expect(s.status.verdict).not.toBe('voit')
    } finally {
      spy.mockRestore()
    }
  })

  it('ignores out-of-order check responses', async () => {
    const first = deferred<MultiResult>()
    vi.mocked(checkMulti)
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(makeMulti({ verdict: 'ei' }))
    s.setGps(P0.lat, P0.lon)
    s.tapPoint(61, 25); await flush()
    first.resolve(makeMulti({ verdict: 'voit' })); await flush()
    expect(s.status.verdict).toBe('ei')
  })

  it('traffic polls every 30 s only while visible', async () => {
    let vis = 'visible'
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => vis as DocumentVisibilityState)
    try {
      s.start()
      s.setGps(P0.lat, P0.lon); await flush()
      const n0 = vi.mocked(getTraffic).mock.calls.length
      await vi.advanceTimersByTimeAsync(30_000)
      expect(getTraffic).toHaveBeenCalledTimes(n0 + 1)
      vis = 'hidden'
      await vi.advanceTimersByTimeAsync(60_000)
      expect(getTraffic).toHaveBeenCalledTimes(n0 + 1)
    } finally {
      spy.mockRestore()
    }
  })

  it('the 60 s check timer does nothing while hidden: no check (relay/terrain) and no position request', async () => {
    let vis = 'visible'
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => vis as DocumentVisibilityState)
    const getCur = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      value: { watchPosition: vi.fn(() => 1), clearWatch: vi.fn(), getCurrentPosition: getCur }, configurable: true,
    })
    try {
      s.start()
      s.setGps(P0.lat, P0.lon); await flush()
      s.tapPoint(61, 25); await flush()
      vis = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      const n = vi.mocked(checkMulti).mock.calls.length
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 3)
      expect(checkMulti).toHaveBeenCalledTimes(n)
      expect(getCur).not.toHaveBeenCalled()
      s.setGps(P0.lat, P0.lon) // GPS mode, stale fix: still no request while hidden
      s.mode = 'gps'
      const m = vi.mocked(checkMulti).mock.calls.length
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 5)
      expect(checkMulti).toHaveBeenCalledTimes(m)
      expect(getCur).not.toHaveBeenCalled()
      s.mode = 'point'
      vis = 'visible'
      document.dispatchEvent(new Event('visibilitychange')); await flush()
      expect(vi.mocked(checkMulti).mock.calls.length).toBe(m + 1)
    } finally {
      spy.mockRestore()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (navigator as any).geolocation
    }
  })

  it('traffic in point mode polls around the point', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.tapPoint(61, 25); await flush()
    await s.refreshTraffic()
    expect(vi.mocked(getTraffic).mock.calls.at(-1)).toEqual([61, 25])
  })

  it('out-of-order traffic responses are dropped', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    const ac = (hex: string) => ({ hex, callsign: hex, lat: 60, lon: 24, alt_ft: 1, gs_kt: 1, track: 1, seen_s: 1 })
    const slow = deferred<{ available: boolean; aircraft: ReturnType<typeof ac>[] }>()
    vi.mocked(getTraffic)
      .mockImplementationOnce(() => slow.promise)
      .mockResolvedValueOnce({ available: true, aircraft: [ac('new')] })
    const p1 = s.refreshTraffic()
    await s.refreshTraffic()
    slow.resolve({ available: true, aircraft: [ac('old')] }); await p1
    expect(s.aircraft.map((a) => a.hex)).toEqual(['new'])
  })

  it('unavailable traffic clears aircraft', async () => {
    vi.mocked(getTraffic).mockResolvedValueOnce({ available: false } as never)
    await s.refreshTraffic() // no position yet → no call
    expect(getTraffic).not.toHaveBeenCalled()
    s.setGps(P0.lat, P0.lon); await flush()
    await s.refreshTraffic()
    expect(s.aircraft).toEqual([])
  })
})

describe('AppState: toimintailmoitus circle', () => {
  let s: AppState
  const wire = (radius_m: number) => ({ radius_m, verdict: 'tarkista' as const, hits: [], announcements: [], landuse_short: false })
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    vi.mocked(checkMulti).mockReset().mockResolvedValue(makeMulti())
    vi.mocked(getTraffic).mockReset().mockResolvedValue({ available: true, aircraft: [] })
    vi.mocked(checkCircle).mockReset().mockImplementation(async (_la, _lo, r) => wire(r))
    s = new AppState()
  })
  afterEach(() => { s.stop(); vi.useRealTimers() })

  it('setCircle while dragging checks at most every 100 ms and always on done', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(500, false); s.setCircle(600, false); s.setCircle(700, false); await flush()
    expect(checkCircle).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100)
    s.setCircle(800, false); await flush()
    expect(checkCircle).toHaveBeenCalledTimes(2)
    s.setCircle(900, true); await flush()
    expect(checkCircle).toHaveBeenCalledTimes(3)
    expect(vi.mocked(checkCircle).mock.calls.at(-1)!.slice(0, 3)).toEqual([P0.lat, P0.lon, 900])
    expect(s.circleRadius).toBe(900)
    expect(s.circle?.radius_m).toBe(900)
  })

  it('moving GPS position re-checks with the same radius', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(1200, true); await flush()
    s.setGps(P0.lat + 0.0003, P0.lon); await flush()
    expect(vi.mocked(checkCircle).mock.calls.at(-1)!.slice(0, 3)).toEqual([P0.lat + 0.0003, P0.lon, 1200])
  })

  it('a failing checkCircle sets circleFailed and keeps verdict null', async () => {
    vi.mocked(checkCircle).mockRejectedValue(new Error('no data'))
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(1000, true); await flush()
    expect(s.circleFailed).toBe(true)
    expect(s.circle).toBeNull()
  })

  it('clearCircle clears radius and result; a late answer is dropped', async () => {
    const late = deferred<ReturnType<typeof wire>>()
    vi.mocked(checkCircle).mockReturnValueOnce(late.promise)
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(1000, true)
    s.clearCircle()
    late.resolve(wire(1000)); await flush()
    expect(s.circleRadius).toBeNull()
    expect(s.circle).toBeNull()
  })

  it('the circle is never greener than the point answer (inaccurate fix caps it; no answer greys it)', async () => {
    vi.mocked(checkCircle).mockImplementation(async (_la, _lo, r) => ({ ...wire(r), verdict: 'voit' as const }))
    s.setGps(P0.lat, P0.lon, 10); await flush()
    s.setCircle(1000, true); await flush()
    expect(s.circleVerdict).toBe('voit')
    s.setGps(P0.lat, P0.lon, 300); await flush() // accuracy worse than 100 m: the view is degraded
    expect(s.view.degraded).toBe(true)
    expect(s.circleVerdict).toBe('tarkista')
    s.record = null // no answer for the point
    expect(s.circleVerdict).toBeNull()
  })

  it('a new point drops the old circle answer at once and re-checks without waiting for the point check', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(1000, true); await flush()
    expect(s.circle).not.toBeNull()
    const slow = deferred<ReturnType<typeof makeMulti>>()
    vi.mocked(checkMulti).mockReturnValueOnce(slow.promise)
    s.tapPoint(61, 25)
    expect(s.circle).toBeNull()
    await flush()
    expect(vi.mocked(checkCircle).mock.calls.at(-1)!.slice(0, 3)).toEqual([61, 25, 1000])
    expect(s.circle?.radius_m).toBe(1000)
    slow.resolve(makeMulti())
  })

  it('uses the selected category', async () => {
    s.setGps(P0.lat, P0.lon); await flush()
    s.setCircle(1000, true); await flush()
    expect(vi.mocked(checkCircle).mock.calls.at(-1)![3]).toBe(s.selectedRow?.category ?? s.categories[0])
  })
})
