import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PROFILE, classLabel, loadProfile, profileLabel, saveProfile, validProfile,
} from './profile'
import type { Profile } from './types'

beforeEach(() => localStorage.clear())

describe('profileLabel', () => {
  const sil: Array<[string, string]> = [
    ['free_flight', 'Vapaasti lentävä'],
    ['control_line', 'Siimaohjattava'],
    ['rc', 'Radio-ohjattu lennokki/helikopteri'],
    ['multirotor_fpv', 'Monikopteri / FPV'],
    ['fixed_wing_fpv', 'Kiinteäsiipinen FPV'],
    ['rocket', 'Pienoisraketti'],
  ]
  it.each(sil)('SIL16 %s', (aircraft, label) => {
    expect(profileLabel({ rule_set: 'sil16', aircraft })).toBe(`SIL16 · ${label}`)
  })
  const open: Array<[string, string, string]> = [
    ['A1', 'C0', 'C0'],
    ['A1', 'C1', 'C1'],
    ['A1', 'legacy250', 'Vanha < 250 g'],
    ['A2', 'C2', 'C2'],
    ['A3', 'C3', 'C3'],
    ['A3', 'C4', 'C4'],
    ['A3', 'legacy25kg', 'Vanha < 25 kg'],
  ]
  it.each(open)('open %s %s', (sub, cls, label) => {
    expect(
      profileLabel({ rule_set: 'open', aircraft: 'drone', subcategory: sub as 'A1', uas_class: cls }),
    ).toBe(`Avoin ${sub} · ${label}`)
  })
})

describe('validProfile', () => {
  it('accepts all valid combos', () => {
    expect(validProfile(DEFAULT_PROFILE)).toBe(true)
    for (const a of ['free_flight', 'control_line', 'rc', 'multirotor_fpv', 'fixed_wing_fpv', 'rocket'])
      expect(validProfile({ rule_set: 'sil16', aircraft: a })).toBe(true)
    expect(validProfile({ rule_set: 'open', aircraft: 'drone', subcategory: 'A3', uas_class: 'legacy25kg' })).toBe(true)
  })
  it('rejects invalid combos', () => {
    const bad: unknown[] = [
      null, 'x', 42, {},
      { rule_set: 'sil16', aircraft: 'drone' },
      { rule_set: 'sil16', aircraft: 'rc', subcategory: 'A1' },
      { rule_set: 'sil16', aircraft: 'rc', uas_class: 'C0' },
      { rule_set: 'open', aircraft: 'rc', subcategory: 'A1', uas_class: 'C0' },
      { rule_set: 'open', aircraft: 'drone' },
      { rule_set: 'open', aircraft: 'drone', subcategory: 'A1' },
      { rule_set: 'open', aircraft: 'drone', subcategory: 'A1', uas_class: 'C2' },
      { rule_set: 'open', aircraft: 'drone', subcategory: 'A2', uas_class: 'C0' },
      { rule_set: 'open', aircraft: 'drone', subcategory: 'A3', uas_class: 'legacy250' },
      { rule_set: 'open', aircraft: 'drone', subcategory: 'A4', uas_class: 'C0' },
      { rule_set: 'foo', aircraft: 'rc' },
    ]
    for (const b of bad) expect(validProfile(b as Profile)).toBe(false)
  })
})

describe('storage', () => {
  it('round-trips', () => {
    const p: Profile = { rule_set: 'open', aircraft: 'drone', subcategory: 'A2', uas_class: 'C2' }
    saveProfile(p)
    expect(localStorage.getItem('lennatys.profile')).toBe(JSON.stringify(p))
    expect(loadProfile()).toEqual(p)
  })
  it('defaults when missing', () => {
    expect(loadProfile()).toEqual(DEFAULT_PROFILE)
  })
  it('defaults on garbage', () => {
    localStorage.setItem('lennatys.profile', '{not json')
    expect(loadProfile()).toEqual(DEFAULT_PROFILE)
  })
  it('defaults on invalid value', () => {
    localStorage.setItem('lennatys.profile', JSON.stringify({ rule_set: 'sil16', aircraft: 'tank' }))
    expect(loadProfile()).toEqual(DEFAULT_PROFILE)
  })
  it('default is sil16 multirotor_fpv', () => {
    expect(DEFAULT_PROFILE).toEqual({ rule_set: 'sil16', aircraft: 'multirotor_fpv' })
  })
})

describe('saveProfile resilience', () => {
  it('does not throw when localStorage.setItem throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    try {
      expect(() => saveProfile(DEFAULT_PROFILE)).not.toThrow()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('classLabel', () => {
  it('labels legacy classes in Finnish, others verbatim', () => {
    expect(classLabel('legacy250')).toBe('Vanha < 250 g')
    expect(classLabel('legacy25kg')).toBe('Vanha < 25 kg')
    expect(classLabel('C2')).toBe('C2')
  })
})

import { profileNominalMax } from './profile'
describe('profileNominalMax', () => {
  it.each([
    ['free_flight', 300], ['control_line', 25], ['rc', 300],
    ['multirotor_fpv', 120], ['fixed_wing_fpv', 120], ['rocket', 300],
  ])('sil16 %s = %i', (aircraft, v) => {
    expect(profileNominalMax({ rule_set: 'sil16', aircraft })).toBe(v)
  })
  it('open category is 120', () => {
    expect(profileNominalMax({ rule_set: 'open', aircraft: 'drone', subcategory: 'A2', uas_class: 'C2' })).toBe(120)
  })
})
