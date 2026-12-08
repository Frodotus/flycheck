import { describe, expect, it, vi, afterEach } from 'vitest'
import { parseMass, profileLabel, validProfile } from './profile'

const p = { rule_set: 'sil16' as const, aircraft: 'multirotor_fpv', mass_kg: 2 }

describe('aircraft mass (SIL16)', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('parses Finnish and dot decimals; blank → null; junk/out of range → undefined', () => {
    expect(parseMass('1,5')).toBe(1.5)
    expect(parseMass(' 2.25 ')).toBe(2.25)
    expect(parseMass('')).toBeNull()
    expect(parseMass('abc')).toBeUndefined()
    expect(parseMass('0')).toBeUndefined()
    expect(parseMass('151')).toBeUndefined()
  })
  it('valid only for SIL16 and in range', () => {
    expect(validProfile(p)).toBe(true)
    expect(validProfile({ ...p, mass_kg: 0 })).toBe(false)
    expect(validProfile({ ...p, mass_kg: '2' })).toBe(false)
    expect(validProfile({ rule_set: 'open', aircraft: 'drone', subcategory: 'A1', uas_class: 'C0', mass_kg: 0.2 })).toBe(false)
  })
  it('label shows the mass with a decimal comma', () => {
    expect(profileLabel({ ...p, mass_kg: 1.5 })).toBe('SIL16 · Monikopteri / FPV · 1,5 kg')
  })
})
