// checkMulti (port of lennatys/multi.py); the differential test compares it with Python at scale.
import { describe, expect, it } from 'vitest'
import { checkMulti } from '../src/multi'
import { CATEGORIES } from '../src/categories'
import type { Context } from '../src/models'

const ctx = (over: Partial<Context> = {}): Context => ({
  areas: [], density: { gridId: 'c1', residents: 10 }, terrainM: null, announcements: [], traffic: null,
  stale: new Set(['temporary']), now: new Date('2026-12-08T10:00:00Z'), reservations: null,
  temporaryUnreadable: [], aerial: [], aerodromes: [], landuse: [], ...over,
})

describe('checkMulti', () => {
  it('rows in canonical order, shared reasons and their worst verdict', () => {
    const r = checkMulti(62, 25, ['a3_c3', 'fpv_1_5', 'a1_c0'], true, ctx())
    expect(r.rows.map((x) => x.category)).toEqual(['fpv_1_5', 'a1_c0', 'a3_c3'])
    expect(r.shared.reasonCodes.map((c) => c.code)).toEqual(['stale_source', 'sparse'])
    expect(r.shared.verdict).toBe('tarkista') // stale temporary drives every row
    expect(r.shared.stale).toEqual(['temporary'])
    expect(r.place).toEqual({ density: { gridId: 'c1', residents: 10 }, dense: false, areas: [] })
    expect(r.rows[2].edges).toEqual([])
  })

  it('shared verdict voit when no shared reason drives a verdict', () => {
    const r = checkMulti(62, 25, Object.keys(CATEGORIES), false, ctx({ stale: new Set() }))
    expect(r.rows).toHaveLength(13)
    expect(r.shared.verdict).toBe('voit')
    expect(r.rows.find((x) => x.category === 'fpv_1_5')!.reasonCodes.some((c) => c.code === 'vlos_exception_note')).toBe(true)
  })

  it('rejects unknown or no categories', () => {
    expect(() => checkMulti(62, 25, ['nope'], true, ctx())).toThrow()
    expect(() => checkMulti(62, 25, [], true, ctx())).toThrow()
  })
  it('place lists the areas in effect at the point', () => {
    const r = checkMulti(62, 25, ['fpv_1_5'], true, ctx({ aerial: [{ name: 'A', geom: { type: 'Polygon', coordinates: [[[24.9, 61.9], [25.1, 61.9], [25.1, 62.1], [24.9, 62.1], [24.9, 61.9]]] } }] }))
    expect(r.place.areas).toEqual([{ name: 'A', kind: 'AERIAL' }])
  })
})
