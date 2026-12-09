import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import CircleLine from './CircleLine.svelte'
import { lang } from '../lib/i18n'
import type { CircleWire } from '../lib/types'

const res = (o: Partial<CircleWire> = {}): CircleWire => ({
  radius_m: 1300, verdict: 'voit', hits: [], announcements: [], landuse_short: false, ...o,
})
const text = (c: HTMLElement) => c.querySelector('[data-testid="circle-text"]')!.textContent!.trim()

describe('CircleLine', () => {
  beforeEach(() => lang.set('fi'))

  it('lists touched zones with their verdicts', () => {
    const { container } = render(CircleLine, {
      radiusM: 1300, failed: false, onRemove: vi.fn(),
      result: res({ verdict: 'tarkista', hits: [{ name: 'UAS A Jyväskylä', kind: 'UAS_RESTRICTIVE', distance_m: 400, inside: false, verdict: 'tarkista' }] }),
    })
    expect(text(container)).toBe('1,3 km – osuu: UAS A Jyväskylä (tarkista)')
  })
  it('long UAS zone names are shortened like the area chips', () => {
    const { container } = render(CircleLine, {
      radiusM: 500, failed: false, onRemove: vi.fn(),
      result: res({ verdict: 'ei', hits: [{ name: 'UAS-ilmatilavyöhyke A Jyväskylä', kind: 'UAS_RESTRICTIVE', distance_m: 0, inside: true, verdict: 'ei' }] }),
    })
    expect(text(container)).toBe('500 m – osuu: UAS A Jyväskylä (ei)')
  })
  it('no hits', () => {
    const { container } = render(CircleLine, { radiusM: 1300, failed: false, onRemove: vi.fn(), result: res() })
    expect(text(container)).toBe('1,3 km – ei rajoittavia alueita')
  })
  it('overlapping announcements are listed', () => {
    const { container } = render(CircleLine, {
      radiusM: 1300, failed: false, onRemove: vi.fn(),
      result: res({ announcements: [{ id: 'a', lat: 62, lon: 25, radius_m: 500 }] }),
    })
    expect(text(container)).toBe('1,3 km – osuu: toimintailmoitus')
  })
  it('residential data short (A3) is said', () => {
    const { container } = render(CircleLine, { radiusM: 2500, failed: false, onRemove: vi.fn(), result: res({ radius_m: 2500, verdict: 'tarkista', landuse_short: true }) })
    expect(text(container)).toBe('2,5 km – ei rajoittavia alueita · asuinaluetieto ei ulotu koko ympyrään')
  })
  it('failed', () => {
    const { container } = render(CircleLine, { radiusM: 1300, failed: true, onRemove: vi.fn(), result: null })
    expect(text(container)).toBe('1,3 km – aluetta ei voitu tarkistaa')
  })
  it('no result yet', () => {
    const { container } = render(CircleLine, { radiusM: 1300, failed: false, onRemove: vi.fn(), result: null })
    expect(text(container)).toBe('1,3 km')
  })
  it('✕ calls onRemove', async () => {
    const onRemove = vi.fn()
    render(CircleLine, { radiusM: 1300, failed: false, onRemove, result: null })
    screen.getByRole('button', { name: 'Poista ympyrä' }).click()
    expect(onRemove).toHaveBeenCalled()
  })
  it('English', () => {
    lang.set('en')
    const { container } = render(CircleLine, {
      radiusM: 1300, failed: false, onRemove: vi.fn(),
      result: res({ hits: [{ name: 'EFP1', kind: 'P', distance_m: 400, inside: false, verdict: 'ei' }] }),
    })
    expect(text(container)).toBe('1.3 km – touches: EFP1 (no)')
  })
})
