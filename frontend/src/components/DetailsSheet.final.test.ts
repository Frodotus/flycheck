import { render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import DetailsSheet from './DetailsSheet.svelte'
import { makeMulti } from '../test/fixtures'
import type { Announcement, MultiResult } from '../lib/types'

const status = { verdict: 'tarkista' as const, label: 'Tarkista', detail: 'Tietoja puuttuu', color: '#facc15' }
const ann = (over: Partial<Announcement>): Announcement => ({
  id: 'a', start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z', lat: 60, lon: 24,
  max_alt_m: 150, radius_m: 500, type: 'drone', description: 'Kuvauslento', ...over,
})
const show = (result: MultiResult) => render(DetailsSheet, { result, row: result.rows[0], status, onClose: vi.fn() })

describe('DetailsSheet (final review)', () => {
  it('stale source ids are shown with Finnish names', () => {
    show(makeMulti({ stale: ['airspace', 'uas', 'population', 'flyk', 'reservations'] }))
    expect(screen.getByText('Ilmatila, UAS-vyöhykkeet, Väestötiheys, Flyk-ilmoitukset, Varaukset')).toBeTruthy()
  })
  it('unknown stale ids fall back to the id', () => {
    show(makeMulti({ stale: ['foo'] }))
    expect(screen.getByText('foo')).toBeTruthy()
  })
  it('traffic unavailable text', () => {
    const r = makeMulti(); r.traffic_available = false
    show(r)
    expect(screen.getByText('Liikennetietoja ei saatavilla')).toBeTruthy()
  })
  it('announcement with null alt/radius shows "–", not "0 m"', () => {
    const r = makeMulti(); r.announcements_near = [ann({ max_alt_m: null, radius_m: null })]
    show(r)
    const line = screen.getByTestId('announcement-meta').textContent!
    expect(line).toBe('Kuvauslento · max – · r –')
    expect(line).not.toMatch(/0 m/)
  })
  it('announcement without description has no leading separator', () => {
    const r = makeMulti(); r.announcements_near = [ann({ description: null })]
    show(r)
    expect(screen.getByTestId('announcement-meta').textContent).toBe('max 150 m · r 500 m')
  })
})
