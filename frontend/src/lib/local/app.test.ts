import { afterEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  checkMulti: vi.fn(async () => ({ shared: {} })), layer: vi.fn(async () => ({ type: 'FeatureCollection', features: [] })),
  contact: vi.fn(() => ({ name: 'N', phone: '1' })), traffic: vi.fn(async () => ({ available: false, aircraft: [] })),
  onChange: vi.fn(() => () => {}), dispose: vi.fn(),
}))
vi.mock('./checker', () => ({ createChecker: vi.fn(() => fake) }))

import { createChecker } from './checker'
import { appChecker, checkMulti, disposeAppChecker, getContact, getLayer, getTraffic, onDataChange } from './app'

describe('the app checker', () => {
  afterEach(() => vi.clearAllMocks())
  it('one checker, created on first use with auto refresh; the app calls go to it', async () => {
    expect(createChecker).not.toHaveBeenCalled()
    await checkMulti(60, 24, ['a'], true)
    await getTraffic(60, 24)
    await getLayer('airspace', [24, 60, 25, 61])
    expect(getContact('x')).toEqual({ name: 'N', phone: '1' })
    expect(appChecker()).toBe(fake)
    expect(createChecker).toHaveBeenCalledTimes(1)
    expect(createChecker).toHaveBeenCalledWith({ autoRefresh: true })
    expect(fake.checkMulti).toHaveBeenCalledWith(60, 24, ['a'], true)
    expect(fake.traffic).toHaveBeenCalledWith(60, 24)
    expect(fake.layer).toHaveBeenCalledWith('airspace', [24, 60, 25, 61])
  })

  it('onDataChange subscribes to the checker; disposeAppChecker disposes it (a later use makes a new one)', () => {
    const cb = () => {}
    onDataChange(cb)
    expect(fake.onChange).toHaveBeenCalledWith(cb)
    disposeAppChecker()
    expect(fake.dispose).toHaveBeenCalledTimes(1)
    disposeAppChecker() // none left: no-op
    expect(fake.dispose).toHaveBeenCalledTimes(1)
    appChecker()
    expect(createChecker).toHaveBeenCalledTimes(1) // cleared mocks above: a fresh creation
  })
})
