import { describe, expect, it } from 'vitest'
import cases from './fixtures/reason_cases.json'
import { CODES, render, type Reason } from '../src/reasons'

describe('render vs Python fixture', () => {
  for (const c of cases) {
    it(`${c.code} ${JSON.stringify(c.params)}`, () => {
      const r: Reason = { code: c.code, params: c.params }
      expect(render(r, 'fi')).toBe(c.fi)
      expect(render(r, 'en')).toBe(c.en)
    })
  }
  it('covers every code', () => {
    expect(new Set(cases.map((c) => c.code))).toEqual(new Set(CODES))
  })
  it('names with braces render literally', () => {
    expect(render({ code: 'r_area', params: { name: 'X{0}%s' } })).toBe('Rajoitusalue X{0}%s')
  })
  it('unknown code / lang throw', () => {
    expect(() => render({ code: 'nope', params: {} })).toThrow()
    expect(() => render({ code: 'dense', params: {} }, 'xx' as never)).toThrow()
  })
  it('temp_becoming en', () => {
    expect(render({ code: 'temp_becoming', params: { name: 'EFR9', start: '2026-12-08T08:00:00Z' } }, 'en')).toBe(
      'Temporary area EFR9 activating 8 Dec 10:00 (Finnish time)',
    )
  })
  it('rounding is half-even like Python', () => {
    const d = (m: number) => render({ code: 'aerodrome_near', params: { icao: null, name: 'X', distance_m: m } })
    expect(d(0.5)).toBe('Lentopaikka X 0 m')
    expect(d(2.5)).toBe('Lentopaikka X 2 m')
    expect(d(999.6)).toBe('Lentopaikka X 1,0 km')
    expect(render({ code: 'weight_over', params: { mass_kg: 0.125, limit_kg: 1, dense: true } })).toContain('0,12 kg')
  })
})
