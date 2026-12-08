import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tauri = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  watchPosition: vi.fn(),
  clearWatch: vi.fn(),
  getCurrentPosition: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-geolocation', () => tauri)

import { isApp, watchPosition } from './geo'

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('geo adapter: browser', () => {
  let watch: ReturnType<typeof vi.fn>
  let clear: ReturnType<typeof vi.fn>
  beforeEach(() => {
    vi.stubEnv('VITE_APP', '')
    watch = vi.fn(() => 7)
    clear = vi.fn()
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { watchPosition: watch, clearWatch: clear } })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (navigator as any).geolocation
  })

  it('isApp is false without VITE_APP=1', () => {
    expect(isApp()).toBe(false)
  })

  it('uses navigator.geolocation.watchPosition and maps fixes', () => {
    const onFix = vi.fn()
    watchPosition(onFix, vi.fn())
    expect(watch).toHaveBeenCalledTimes(1)
    watch.mock.calls[0][0]({ coords: { latitude: 60, longitude: 24, accuracy: 12 }, timestamp: 5 })
    expect(onFix).toHaveBeenCalledWith(expect.objectContaining({ lat: 60, lon: 24, accuracy: 12 }))
  })

  it('maps PERMISSION_DENIED to denied, other errors to unavailable', () => {
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    watch.mock.calls[0][1]({ code: 1 })
    expect(onError).toHaveBeenLastCalledWith('denied')
    watch.mock.calls[0][1]({ code: 2 })
    expect(onError).toHaveBeenLastCalledWith('unavailable')
  })

  it('browser timeout (code 3) maps to timeout', () => {
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    watch.mock.calls[0][1]({ code: 3 })
    expect(onError).toHaveBeenLastCalledWith('timeout')
  })

  it('stop clears the watch', () => {
    const stop = watchPosition(vi.fn(), vi.fn())
    stop()
    expect(clear).toHaveBeenCalledWith(7)
  })

  it('no geolocation → unavailable', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (navigator as any).geolocation
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    expect(onError).toHaveBeenCalledWith('unavailable')
  })
})

describe('geo adapter: app (Tauri plugin)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_APP', '1')
    Object.values(tauri).forEach((f) => f.mockReset())
    tauri.checkPermissions.mockResolvedValue({ location: 'prompt', coarseLocation: 'prompt' })
    tauri.requestPermissions.mockResolvedValue({ location: 'granted', coarseLocation: 'granted' })
    tauri.watchPosition.mockResolvedValue(42)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('isApp is true with VITE_APP=1', () => {
    expect(isApp()).toBe(true)
  })

  it('requests permission once, then watches and maps fixes', async () => {
    const onFix = vi.fn()
    watchPosition(onFix, vi.fn())
    await flush()
    expect(tauri.requestPermissions).toHaveBeenCalledTimes(1)
    expect(tauri.requestPermissions).toHaveBeenCalledWith(['location'])
    expect(tauri.watchPosition).toHaveBeenCalledTimes(1)
    tauri.watchPosition.mock.calls[0][1]({ timestamp: 9, coords: { latitude: 61, longitude: 25, accuracy: 8 } })
    expect(onFix).toHaveBeenCalledWith(expect.objectContaining({ lat: 61, lon: 25, accuracy: 8 }))
  })

  it('does not ask again when already granted', async () => {
    tauri.checkPermissions.mockResolvedValue({ location: 'granted', coarseLocation: 'granted' })
    watchPosition(vi.fn(), vi.fn())
    await flush()
    expect(tauri.requestPermissions).not.toHaveBeenCalled()
    expect(tauri.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('coarse-only permission is accepted', async () => {
    tauri.requestPermissions.mockResolvedValue({ location: 'denied', coarseLocation: 'granted' })
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    await flush()
    expect(onError).not.toHaveBeenCalled()
    expect(tauri.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('plugin timeout errors map to timeout; the watch itself has an effectively unlimited timeout', async () => {
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    await flush()
    expect(tauri.watchPosition.mock.calls[0][0].timeout).toBeGreaterThanOrEqual(3_600_000)
    tauri.watchPosition.mock.calls[0][1](null, 'Location request timed out')
    expect(onError).toHaveBeenLastCalledWith('timeout')
    tauri.watchPosition.mock.calls[0][1](null, 'no signal')
    expect(onError).toHaveBeenLastCalledWith('unavailable')
  })

  it('fix timestamps pass through as milliseconds (plugin Position.timestamp is ms since epoch)', async () => {
    const onFix = vi.fn()
    watchPosition(onFix, vi.fn())
    await flush()
    tauri.watchPosition.mock.calls[0][1]({ timestamp: 1_700_000_000_000, coords: { latitude: 60, longitude: 24, accuracy: 5 } })
    expect(onFix.mock.calls[0][0].timestamp).toBe(1_700_000_000_000)
  })

  it('denied permission → denied, no watch', async () => {
    tauri.requestPermissions.mockResolvedValue({ location: 'denied', coarseLocation: 'denied' })
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    await flush()
    expect(onError).toHaveBeenCalledWith('denied')
    expect(tauri.watchPosition).not.toHaveBeenCalled()
  })

  it('watch errors map to unavailable', async () => {
    const onError = vi.fn()
    watchPosition(vi.fn(), onError)
    await flush()
    tauri.watchPosition.mock.calls[0][1](null, 'no signal')
    expect(onError).toHaveBeenCalledWith('unavailable')
  })

  it('stop clears the watch', async () => {
    const stop = watchPosition(vi.fn(), vi.fn())
    await flush()
    stop()
    await flush()
    expect(tauri.clearWatch).toHaveBeenCalledWith(42)
  })

  it('stop before the permission answer starts no watch', async () => {
    const stop = watchPosition(vi.fn(), vi.fn())
    stop()
    await flush()
    expect(tauri.watchPosition).not.toHaveBeenCalled()
  })
})
