import { describe, expect, it } from 'vitest'
import ruleCases from './fixtures/rule_cases.json'
import { CATEGORIES, nominalMaxM, profileOf } from '../src/categories'
import { profileLimits, validateProfile } from '../src/rules'
import type { Profile } from '../src/models'

const P = (o: Partial<Profile> & Pick<Profile, 'ruleSet' | 'aircraft'>): Profile => ({
  subcategory: null, uasClass: null, vlosException: false, massKg: null, ...o,
})
const prof = (j: any): Profile => ({
  ruleSet: j.rule_set, aircraft: j.aircraft, subcategory: j.subcategory, uasClass: j.uas_class,
  vlosException: j.vlos_exception, massKg: j.mass_kg,
})

describe('categories vs Python', () => {
  it('ids, labels, profiles in order', () => {
    expect(Object.keys(CATEGORIES)).toEqual(ruleCases.map((c) => c.id))
    for (const c of ruleCases) {
      expect(CATEGORIES[c.id].label).toBe(c.label)
      expect(CATEGORIES[c.id].profile).toEqual(prof(c.profile))
    }
  })
  it('profileOf, nominalMaxM and limits for all categories x spotter x density', () => {
    for (const c of ruleCases) for (const v of c.variants) {
      const p = profileOf(c.id, v.spotter)
      expect(p).toEqual(prof(v.profile))
      expect(nominalMaxM(p)).toBe(v.nominal_max_m)
      for (const [k, dense] of [['dense', true], ['sparse', false]] as const) {
        const l = profileLimits(p, dense), e = v.limits[k]
        expect(l.allowed).toBe(e.allowed)
        expect(l.maxAglM).toBe(e.max_agl_m)
        expect(l.maxKg).toBe(e.max_kg)
        expect(l.observerAboveM).toBe(e.observer_above_m)
        expect(l.lineM).toBe(e.line_m)
        expect(l.noteReasons).toEqual(e.note_reasons)
        expect(l.notAllowedReason).toEqual(e.not_allowed_reason)
      }
    }
  })
  it('unknown category throws', () => {
    expect(() => profileOf('nope', true)).toThrow()
  })
})

describe('profile rules', () => {
  const rows: [string, boolean, boolean, number | null, number | null][] = [
    ['free_flight', true, true, 120, 1], ['free_flight', false, true, 300, 1],
    ['control_line', true, true, null, 3], ['control_line', false, true, null, 3],
    ['rc', true, true, 120, 1.5], ['rc', false, true, 300, 10],
    ['multirotor_fpv', true, true, 120, 1.5], ['multirotor_fpv', false, true, 120, 5],
    ['fixed_wing_fpv', true, true, 120, 1.5], ['fixed_wing_fpv', false, true, 120, 5],
    ['rocket', true, false, null, null], ['rocket', false, true, 300, 1],
  ]
  for (const [a, dense, allowed, agl, kg] of rows) {
    it(`sil16 ${a} dense=${dense}`, () => {
      const l = profileLimits(P({ ruleSet: 'sil16', aircraft: a }), dense)
      expect([l.allowed, l.maxAglM, l.maxKg]).toEqual([allowed, agl, kg])
    })
  }
  it('line length, observer', () => {
    expect(profileLimits(P({ ruleSet: 'sil16', aircraft: 'control_line' }), true).lineM).toBe(25)
    expect(profileLimits(P({ ruleSet: 'sil16', aircraft: 'multirotor_fpv' }), false).observerAboveM).toBe(50)
    expect(profileLimits(P({ ruleSet: 'sil16', aircraft: 'rc' }), false).observerAboveM).toBeNull()
  })
  it('open A1-A3, weights, notes', () => {
    const o = (s: any, c: string) => P({ ruleSet: 'open', aircraft: 'drone', subcategory: s, uasClass: c })
    for (const [s, c, kg] of [['A1', 'C0', 0.25], ['A1', 'C1', 0.9], ['A1', 'legacy250', 0.25],
      ['A2', 'C2', 4], ['A3', 'C3', 25], ['A3', 'C4', 25], ['A3', 'legacy25kg', 25]] as const) {
      const l = profileLimits(o(s, c), false)
      expect([l.maxKg, l.maxAglM, l.allowed]).toEqual([kg, 120, true])
    }
    expect(profileLimits(o('A2', 'C2'), true).noteReasons).toEqual([{ code: 'a2_note', params: {} }])
    expect(profileLimits(o('A3', 'C3'), false).noteReasons).toEqual([{ code: 'a3_note', params: {} }])
  })
  it('A3 dense not allowed', () => {
    const l = profileLimits(P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A3', uasClass: 'C3' }), true)
    expect(l.allowed).toBe(false)
    expect(l.maxAglM).toBeNull()
    expect(l.maxKg).toBe(25)
    expect(l.notAllowedReason).toEqual({ code: 'a3_dense', params: {} })
  })
  it('vlos exception caps at 50', () => {
    for (const a of ['multirotor_fpv', 'fixed_wing_fpv']) for (const dense of [true, false]) {
      const l = profileLimits(P({ ruleSet: 'sil16', aircraft: a, vlosException: true }), dense)
      expect(l.maxAglM).toBe(50)
      expect(l.observerAboveM).toBeNull()
      expect(l.noteReasons).toEqual([{ code: 'vlos_exception_note', params: {} }])
    }
  })
  it('invalid combos throw', () => {
    const bad: Profile[] = [
      P({ ruleSet: 'open', aircraft: 'rocket' }),
      P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A1', uasClass: 'C3' }),
      P({ ruleSet: 'open', aircraft: 'drone' }),
      P({ ruleSet: 'sil16', aircraft: 'unknown' }),
      P({ ruleSet: 'sil16', aircraft: 'rc', vlosException: true }),
      P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A1', uasClass: 'C0', vlosException: true }),
      P({ ruleSet: 'sil16', aircraft: 'rc', massKg: 0 }),
      P({ ruleSet: 'sil16', aircraft: 'rc', massKg: -1 }),
      P({ ruleSet: 'sil16', aircraft: 'rc', massKg: 1000 }),
      P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A1', uasClass: 'C0', massKg: 0.2 }),
    ]
    for (const p of bad) {
      expect(() => validateProfile(p)).toThrow()
      expect(() => profileLimits(p, false)).toThrow()
    }
  })
})
