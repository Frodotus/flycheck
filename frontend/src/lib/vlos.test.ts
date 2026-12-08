import { describe, expect, it, vi, afterEach } from 'vitest'
import { loadProfile, profileLabel, profileNominalMax, saveProfile, validProfile } from './profile'

const fpvEx = { rule_set: 'sil16' as const, aircraft: 'multirotor_fpv', vlos_exception: true }

describe('SIL16 FPV VLOS exception', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

  it('valid only for SIL16 FPV aircraft', () => {
    expect(validProfile(fpvEx)).toBe(true)
    expect(validProfile({ ...fpvEx, aircraft: 'fixed_wing_fpv' })).toBe(true)
    expect(validProfile({ ...fpvEx, aircraft: 'rc' })).toBe(false)
    expect(validProfile({ rule_set: 'open', aircraft: 'drone', subcategory: 'A1', uas_class: 'C0', vlos_exception: true })).toBe(false)
  })
  it('label and nominal max', () => {
    expect(profileLabel(fpvEx)).toBe('SIL16 · Monikopteri / FPV · ilman tarkkailijaa')
    expect(profileNominalMax(fpvEx)).toBe(50)
    expect(profileNominalMax({ rule_set: 'sil16', aircraft: 'multirotor_fpv' })).toBe(120)
  })
  it('persists', () => {
    saveProfile(fpvEx)
    expect(loadProfile()).toEqual(fpvEx)
  })
})
