import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DetailsSheet from './DetailsSheet.svelte'
import { makeMulti, makeRow } from '../test/fixtures'

afterEach(cleanup)
const status = { verdict: 'voit' as const, label: 'Voit lentää', detail: '', color: '#4ade80' }

describe('DetailsSheet', () => {
  it('shows shared reasons first, then the selected row reasons, limits and extras', () => {
    const row = makeRow({
      reasons: ['Yhteinen', 'Oma yksi', 'Oma kaksi'], max_agl_m: 120, max_kg: 25, observer_above_m: 50,
    })
    const result = makeMulti({ rows: [row], stale: ['uas'] })
    result.shared.reasons = ['Yhteinen']
    result.place = { density: { grid_id: 'x', residents: 1234 }, dense: true }
    result.announcements_near = [{
      id: 'a', start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z', lat: 60, lon: 24,
      max_alt_m: 150, radius_m: 500, type: 'drone', description: 'Kuvauslento',
    }]
    result.traffic_near = [{ hex: 'abc', callsign: 'OHXYZ', lat: 60, lon: 24, alt_ft: 1500, gs_kt: 90, track: 10, seen_s: 2 }]
    render(DetailsSheet, { result, row, status, onClose: vi.fn() })
    expect(screen.getByRole('heading', { name: 'Voit lentää' })).toBeTruthy()
    expect(screen.getAllByTestId('reason').map((li) => li.textContent))
      .toEqual(['Yhteinen', 'Oma yksi', 'Oma kaksi'])
    expect(screen.getByText('120 m')).toBeTruthy()
    expect(screen.getByText('25 kg')).toBeTruthy()
    expect(screen.getByText(/Tarkkailija.*50 m/)).toBeTruthy()
    expect(screen.getByText(/1234/)).toBeTruthy()
    expect(screen.getByText(/Kuvauslento/)).toBeTruthy()
    expect(screen.getByText(/7\.12\. 10:00–12:00/)).toBeTruthy()
    expect(screen.getByText(/OHXYZ/)).toBeTruthy()
    expect(screen.getByText('UAS-vyöhykkeet')).toBeTruthy()
  })

  it('the aerial photography restriction comes first, whatever its place in the codes', () => {
    const aerial = 'Ilmakuvausrajoitusalue X – älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)'
    const row = makeRow({ reasons: ['EFJY CTR', aerial, 'Oma'], reason_codes: [
      { code: 'ctr_info', params: { name: 'EFJY' } }, { code: 'aerial_photo', params: { name: 'X' } }, { code: 'sparse', params: {} },
    ] })
    const result = makeMulti({ rows: [row] })
    result.shared.reasons = []
    result.shared.reason_codes = []
    render(DetailsSheet, { result, row, status, onClose: vi.fn() })
    expect(screen.getAllByTestId('reason')[0].textContent).toBe(aerial)
  })

  it('names the selected category', () => {
    const row = makeRow({ label: 'RC ≤ 1,5 kg' })
    render(DetailsSheet, { result: makeMulti({ rows: [row] }), row, status, onClose: vi.fn() })
    expect(screen.getByText('RC ≤ 1,5 kg')).toBeTruthy()
  })

  it('no duplicate when the row repeats a shared reason', () => {
    const row = makeRow({ reasons: ['A', 'B'] })
    const result = makeMulti({ rows: [row] })
    result.shared.reasons = ['A']
    render(DetailsSheet, { result, row, status, onClose: vi.fn() })
    expect(screen.getAllByTestId('reason').map((li) => li.textContent)).toEqual(['A', 'B'])
  })

  it('null limits show "–"; no observer note when not needed', () => {
    const row = makeRow({ max_agl_m: null, max_kg: null })
    render(DetailsSheet, { result: makeMulti({ rows: [row] }), row, status, onClose: vi.fn() })
    expect(screen.getAllByText('–').length).toBe(2)
    expect(screen.queryByText(/Tarkkailija/)).toBeNull()
  })

  it('without a result shows the status only', () => {
    render(DetailsSheet, {
      result: null, row: null, onClose: vi.fn(),
      status: { verdict: 'tarkista', label: 'Tarkista', detail: 'Tietoja puuttuu', color: '#facc15' },
    })
    expect(screen.getByText('Tietoja puuttuu')).toBeTruthy()
    expect(screen.queryAllByTestId('reason')).toHaveLength(0)
  })

  it('new sources have Finnish names in Puuttuvat tiedot', () => {
    const result = makeMulti({ stale: ['temporary', 'aerial', 'aerodromes'] })
    render(DetailsSheet, { result, row: result.rows[0], status, onClose: vi.fn() })
    expect(screen.getByText('Väliaikaiset alueet, Ilmakuvausrajoitukset, Lentopaikat')).toBeTruthy()
  })
})
