import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  CATEGORY_IDS, CATEGORY_LABELS, FPV_CATEGORIES, loadCategories, loadSpotter, migrateFromProfile,
  saveCategories, saveSpotter,
} from './categories'
import type { Profile } from './types'

beforeEach(() => localStorage.clear())

describe('category table', () => {
  it('mirrors lennatys/categories.py (ids, labels, order, FPV set)', () => {
    const py = readFileSync(resolve(process.cwd(), '../lennatys/categories.py'), 'utf8')
    const rows = [...py.matchAll(/^\s+"(\w+)": \("([^"]+)", Profile/gm)].map((m) => [m[1], m[2]])
    expect(rows).toHaveLength(13)
    expect([...CATEGORY_IDS]).toEqual(rows.map((r) => r[0]))
    expect(CATEGORY_IDS.map((id) => CATEGORY_LABELS[id])).toEqual(rows.map((r) => r[1]))
    const fpv = /FPV_CATEGORIES = frozenset\(\{([^}]*)\}\)/.exec(py)![1].match(/\w+/g)
    expect([...FPV_CATEGORIES].sort()).toEqual(fpv!.sort())
  })
})

describe('migrateFromProfile', () => {
  const sil = (aircraft: string, mass_kg?: number): Profile => ({ rule_set: 'sil16', aircraft, mass_kg })
  const open = (subcategory: 'A1' | 'A2' | 'A3', uas_class: string): Profile =>
    ({ rule_set: 'open', aircraft: 'drone', subcategory, uas_class })
  it.each([
    [null, ['fpv_1_5']],
    [sil('multirotor_fpv'), ['fpv_1_5']],
    [sil('multirotor_fpv', 1.5), ['fpv_1_5']],
    [sil('multirotor_fpv', 2), ['fpv_5']],
    [sil('fixed_wing_fpv', 3), ['wing_fpv_5']],
    [sil('rc', 8), ['rc_10']],
    [sil('rc'), ['rc_1_5']],
    [sil('free_flight', 5), ['free_1']],
    [sil('control_line'), ['line_3']],
    [sil('rocket'), ['rocket_1']],
    [open('A1', 'legacy250'), ['a1_c0']],
    [open('A1', 'C0'), ['a1_c0']],
    [open('A1', 'C1'), ['a1_c1']],
    [open('A2', 'C2'), ['a2_c2']],
    [open('A3', 'C4'), ['a3_c3']],
    [open('A3', 'legacy25kg'), ['a3_c3']],
  ])('%j → %j', (p, ids) => expect(migrateFromProfile(p as Profile | null)).toEqual(ids))
})

describe('loadCategories', () => {
  it('absent → migrated from the stored profile, and saved once', () => {
    localStorage.setItem('lennatys.profile', JSON.stringify({ rule_set: 'sil16', aircraft: 'rc', mass_kg: 8 }))
    expect(loadCategories()).toEqual(['rc_10'])
    expect(JSON.parse(localStorage.getItem('lennatys.categories')!)).toEqual(['rc_10'])
    expect(localStorage.getItem('lennatys.profile')).not.toBeNull()
  })
  it('absent and no profile → fpv_1_5', () => expect(loadCategories()).toEqual(['fpv_1_5']))
  it.each(['not json', '[]', '["bogus","nope"]', '{"a":1}', '"fpv_1_5"', 'null'])(
    'garbage %s → migrated default, never empty', (raw) => {
      localStorage.setItem('lennatys.categories', raw)
      localStorage.setItem('lennatys.profile', JSON.stringify({ rule_set: 'open', aircraft: 'drone', subcategory: 'A2', uas_class: 'C2' }))
      expect(loadCategories()).toEqual(['a2_c2'])
    })
  it('keeps known ids in canonical order, dropping unknown and duplicates', () => {
    localStorage.setItem('lennatys.categories', '["rc_1_5","x","fpv_1_5","rc_1_5"]')
    expect(loadCategories()).toEqual(['fpv_1_5', 'rc_1_5'])
  })
  it('round-trips save/load', () => {
    saveCategories(['a1_c0', 'fpv_5'])
    expect(loadCategories()).toEqual(['fpv_5', 'a1_c0'])
  })
})

describe('spotter', () => {
  it('defaults to true; persists false', () => {
    expect(loadSpotter()).toBe(true)
    saveSpotter(false)
    expect(loadSpotter()).toBe(false)
    saveSpotter(true)
    expect(loadSpotter()).toBe(true)
  })
})
