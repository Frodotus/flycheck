import { render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import ZonePopup from './ZonePopup.svelte'

describe('ZonePopup', () => {
  it('lists each zone with its type and vertical limits above ground', () => {
    render(ZonePopup, {
      zones: [
        { name: 'TSA 9', kind: 'TSA', floor_m: 150, ceiling_m: null },
        { name: 'EFD 123', kind: 'D', floor_m: 60.4, ceiling_m: 299.6 },
      ],
      onClose: vi.fn(),
    })
    expect(screen.getByText('EFD 123')).toBeTruthy()
    expect(screen.getByText('Vaara-alue (D)')).toBeTruthy()
    expect(screen.getByText('60–300 m maanpinnasta')).toBeTruthy()
    expect(screen.getByText('TSA 9')).toBeTruthy()
    expect(screen.getByText('150 m maanpinnasta ylöspäin')).toBeTruthy()
  })
  it('unknown kind still shows the name', () => {
    render(ZonePopup, { zones: [{ name: 'X', kind: 'WEIRD', floor_m: 0, ceiling_m: 50 }], onClose: vi.fn() })
    expect(screen.getByText('X')).toBeTruthy()
    expect(screen.getByText('0–50 m maanpinnasta')).toBeTruthy()
  })

  const KELJO = {
    name: 'Keljonrannan lennokkikenttä UAS', kind: 'UAS_ALLOWING', floor_m: 0, ceiling_m: 430.2,
    id: 'FIN194', code: null, source: 'traficom', floor: { value_m: 0, ref: 'SFC' as const }, ceiling: { value_m: 609.6, ref: 'MSL' as const },
    activation: 'permanent', conditions: 'Vapautukset ovat mahdollisia ainoastaan…', uas_max_agl_m: null,
    temporary: false, start: null, end: null,
  }
  it('shows the zone as published: limits with references, validity, conditions, source', () => {
    render(ZonePopup, { zones: [KELJO], onClose: vi.fn() })
    expect(screen.getByText('Keljonrannan lennokkikenttä UAS')).toBeTruthy()
    expect(screen.getByText('UAS-vyöhyke: sallittu ehdoin')).toBeTruthy()
    expect(screen.getByText('Alaraja')).toBeTruthy()
    expect(screen.getByText('SFC')).toBeTruthy()
    expect(screen.getByText('Yläraja')).toBeTruthy()
    expect(screen.getByText('610 m MSL (2000 ft)')).toBeTruthy()
    expect(screen.getByText('0–430 m maanpinnasta')).toBeTruthy()
    expect(screen.getByText('Pysyvästi')).toBeTruthy()
    expect(screen.getByText('Vapautukset ovat mahdollisia ainoastaan…')).toBeTruthy()
    expect(screen.getByText('Traficom')).toBeTruthy()
    expect(screen.queryByText('Lennokin enimmäiskorkeus')).toBeNull()
  })
  it('UAS height limit, AGL / UNL limits, a temporary area\'s times and code', () => {
    render(ZonePopup, {
      zones: [
        { ...KELJO, name: 'Rajoitus UAS', kind: 'UAS_RESTRICTIVE', uas_max_agl_m: 60,
          floor: { value_m: 120, ref: 'AGL' as const }, ceiling: { value_m: 0, ref: 'UNL' as const } },
        { ...KELJO, name: 'Harjoitus', kind: 'R', code: 'EFR123A', source: 'flyk', conditions: null, temporary: true,
          activation: 'active', start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z' },
      ],
      onClose: vi.fn(),
    })
    expect(screen.getByText('Lennokin enimmäiskorkeus')).toBeTruthy()
    expect(screen.getByText('60 m')).toBeTruthy()
    expect(screen.getByText('120 m AGL')).toBeTruthy()
    expect(screen.getByText('UNL')).toBeTruthy()
    expect(screen.getByText('EFR123A')).toBeTruthy()
    expect(screen.getByText(/7\.12\. 10:00–12:00/)).toBeTruthy()
    expect(screen.getByText('Flyk')).toBeTruthy()
  })
  it('restricted area with live activity: state and the activation rule', () => {
    const R = { ...KELJO, name: 'EFR95 HÄLVÄLÄ', kind: 'R', source: 'openaip', conditions: null, activation: 'becoming', activity: 'NOTAM' }
    render(ZonePopup, { zones: [R], onClose: vi.fn() })
    expect(screen.getByText('Aktivoitumassa')).toBeTruthy()
    expect(screen.getByText('Aktivointi')).toBeTruthy()
    expect(screen.getByText('NOTAM')).toBeTruthy()
  })
  it('activation not known (TSA without a reservation feed) says so', () => {
    render(ZonePopup, { zones: [{ ...KELJO, kind: 'TSA', activation: 'unknown', source: 'openaip', conditions: null }], onClose: vi.fn() })
    expect(screen.getByText('Ei tiedossa')).toBeTruthy()
    expect(screen.getByText('OpenAIP')).toBeTruthy()
  })
})
