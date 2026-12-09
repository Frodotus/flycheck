import { get } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUpdater, type RegisterSW } from './update'

type Opts = Parameters<RegisterSW>[0]

function fakeWin() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
  return { win: { document: doc } as unknown as Window, doc }
}

describe('createUpdater', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a waiting new version raises the flag; apply activates it and reloads; dismiss hides it', () => {
    let opts!: Opts
    const updateSW = vi.fn(async () => {})
    const u = createUpdater((o) => { opts = o; return updateSW }, fakeWin().win)
    expect(get(u.needRefresh)).toBe(false)
    opts.onNeedRefresh!()
    expect(get(u.needRefresh)).toBe(true)
    u.apply()
    expect(updateSW).toHaveBeenCalledWith(true)
    u.dismiss()
    expect(get(u.needRefresh)).toBe(false)
  })

  it('an open app checks for a new version hourly and when it comes back to the foreground', () => {
    let opts!: Opts
    const { win, doc } = fakeWin()
    createUpdater((o) => { opts = o; return async () => {} }, win)
    const reg = { update: vi.fn(async () => {}) }
    opts.onRegisteredSW!('/sw.js', reg as unknown as ServiceWorkerRegistration)
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(reg.update).toHaveBeenCalledTimes(1)
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
    expect(reg.update).toHaveBeenCalledTimes(1)
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'))
    expect(reg.update).toHaveBeenCalledTimes(2)
  })

  it('no registration (unsupported, or offline update check failing) is harmless', async () => {
    let opts!: Opts
    const { win, doc } = fakeWin()
    createUpdater((o) => { opts = o; return async () => {} }, win)
    expect(() => opts.onRegisteredSW!('/sw.js', undefined)).not.toThrow()
    const reg = { update: vi.fn(async () => { throw new Error('offline') }) }
    opts.onRegisteredSW!('/sw.js', reg as unknown as ServiceWorkerRegistration)
    doc.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(reg.update).toHaveBeenCalled()
  })
})
