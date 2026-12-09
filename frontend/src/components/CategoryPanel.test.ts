import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CategoryPanel from './CategoryPanel.svelte'
import { makeMulti, makeRow } from '../test/fixtures'
import type { View } from '../lib/state.svelte'
import type { MultiResult } from '../lib/types'

afterEach(cleanup)

const voit = makeRow({ category: 'rc_1_5', label: 'RC ≤ 1,5 kg', max_agl_m: 120 })
const fpv = makeRow({ category: 'fpv_1_5', label: 'FPV ≤ 1,5 kg', max_agl_m: 120 })
const warn = makeRow({
  category: 'a2_c2', label: 'A2 · C2', verdict: 'tarkista', max_agl_m: 110, reason: 'UAS-vyöhyke',
})
const no = makeRow({
  category: 'fpv_5', label: 'FPV 1,5–5 kg', verdict: 'ei', max_agl_m: null,
  reason: 'Paino yli 1,5 kg (tiheästi asuttu)',
})

function view(result: MultiResult | null, over: Partial<View> = {}): View {
  return {
    status: { verdict: 'voit', label: 'Voit lentää', detail: '', color: '#4ade80' },
    result, offline: false, degraded: false, ...over,
  }
}
function props(result: MultiResult | null, over: Record<string, unknown> = {}) {
  return {
    view: view(result), mode: 'gps' as const, spotter: true, selectedId: 'rc_1_5',
    onSelect: vi.fn(), onToggleSpotter: vi.fn(), onOpenDetails: vi.fn(), onOpenCategories: vi.fn(), onOpenMenu: vi.fn(), ...over,
  }
}

describe('CategoryPanel', () => {
  it('the place line lists the areas in effect there as chips (photo restriction marked)', () => {
    const r = makeMulti({ rows: [voit] })
    r.place = { density: { grid_id: 'g', residents: 0 }, dense: false, areas: [
      { name: 'UAS-ilmatilavyöhyke B Jyväskylä', kind: 'UAS_RESTRICTIVE' }, { name: 'EFJY CTR', kind: 'CTR' },
      { name: 'ILMASK Tikkakoski', kind: 'AERIAL' },
    ] }
    render(CategoryPanel, props(r, { mode: 'point' }))
    const chips = screen.getAllByTestId('area-chip')
    expect(chips.map((c) => c.textContent?.trim())).toEqual(['UAS B Jyväskylä', 'EFJY CTR', 'ILMASK Tikkakoski'])
    expect(chips[0].getAttribute('title')).toBe('UAS-vyöhyke: rajoituksia – UAS-ilmatilavyöhyke B Jyväskylä')
    expect(chips[2].getAttribute('title')).toBe('Ilmakuvausrajoitusalue – ILMASK Tikkakoski')
    expect(chips[2].querySelector('svg')).toBeTruthy() // crossed-out camera
  })
  it('no result yet: no chips', () => {
    render(CategoryPanel, props(null))
    expect(screen.queryAllByTestId('area-chip')).toHaveLength(0)
    expect(screen.queryByTestId('density-chip')).toBeNull()
  })
  it('density chip is an icon only: sparse / dense / unknown, text in the tooltip and for screen readers', () => {
    const r = makeMulti({ rows: [voit] })
    for (const [place, kind, text] of [
      [{ density: { grid_id: 'g', residents: 10 }, dense: false }, 'sparse', 'haja-asutus'],
      [{ density: { grid_id: 'g', residents: 2000 }, dense: true }, 'dense', 'tiheästi asuttu'],
      [{ density: null, dense: true }, 'unknown', 'asukastiheys ei tiedossa'],
    ] as const) {
      r.place = place
      const { unmount } = render(CategoryPanel, props(r))
      const chip = screen.getByTestId('density-chip')
      expect(chip.getAttribute('data-density')).toBe(kind)
      expect(chip.getAttribute('title')).toBe(text)
      expect(chip.querySelector('svg')).toBeTruthy()
      expect(screen.queryByText(text, { selector: ':not(.sr)' })).toBeNull() // no visible text
      expect(screen.getByRole('button', { name: new RegExp(text) })).toBeTruthy()
      unmount()
    }
  })
  it('share button: shown with onShare, calls it; absent without', async () => {
    const onShare = vi.fn()
    const { unmount } = render(CategoryPanel, props(null, { onShare }))
    await fireEvent.click(screen.getByRole('button', { name: 'Jaa sijainti' }))
    expect(onShare).toHaveBeenCalledTimes(1)
    unmount()
    render(CategoryPanel, props(null))
    expect(screen.queryByRole('button', { name: 'Jaa sijainti' })).toBeNull()
  })

  it('header: gps → "Sijaintisi"; point → no visible label (screen readers still told); density as the first chip', () => {
    const r = makeMulti({ rows: [voit] })
    r.place = { density: { grid_id: 'g', residents: 2000 }, dense: true, areas: [{ name: 'EFJY CTR', kind: 'CTR' }] }
    const { unmount } = render(CategoryPanel, props(r))
    // gps: an icon instead of the word (screen readers still hear "Sijaintisi")
    expect(screen.queryByText('Sijaintisi', { selector: ':not(.sr)' })).toBeNull()
    expect(screen.getByTestId('gps-icon')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Sijaintisi/ })).toBeTruthy()
    expect(screen.getByTestId('density-chip').nextElementSibling).toBe(screen.getByTestId('area-chip')) // density first
    unmount()
    r.place = { density: { grid_id: 'g', residents: 10 }, dense: false }
    render(CategoryPanel, props(r, { mode: 'point' }))
    expect(screen.queryByText('Valittu piste', { selector: ':not(.sr)' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Valittu piste/ })).toBeTruthy()
    expect(screen.queryByTestId('gps-icon')).toBeNull()
    expect(screen.getByTestId('density-chip').getAttribute('data-density')).toBe('sparse')
  })

  it('flyable chips first; blocked ones folded into one "✗ n" chip that expands', async () => {
    render(CategoryPanel, props(makeMulti({ rows: [no, voit, warn] })))
    const txt = () => screen.getAllByTestId('chip').map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
    expect(txt()).toEqual(['RC ≤1,5 120', 'A2 ! 110'])
    const fold = screen.getByRole('button', { name: '1 ei sallittu' })
    expect(fold.textContent!.trim()).toBe('✗ 1')
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    await fireEvent.click(fold)
    expect(txt()).toEqual(['RC ≤1,5 120', 'A2 ! 110', 'FPV 1,5–5 ✗'])
    expect(fold.getAttribute('aria-expanded')).toBe('true')
  })

  it('a selected blocked category stays visible even when folded', () => {
    render(CategoryPanel, props(makeMulti({ rows: [voit, no] }), { selectedId: 'fpv_5' }))
    expect(screen.getAllByTestId('chip').map((c) => c.textContent!.replace(/\s+/g, ' ').trim()))
      .toEqual(['RC ≤1,5 120', 'FPV 1,5–5 ✗'])
  })

  it('chips carry the full label and answer for screen readers', () => {
    render(CategoryPanel, props(makeMulti({ rows: [voit, no] }), { selectedId: 'fpv_5' }))
    expect(screen.getByRole('button', { name: 'RC ≤ 1,5 kg: 120 m' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'FPV 1,5–5 kg: ei sallittu' })).toBeTruthy()
  })

  it('selected chip explains itself on one line below the chips', () => {
    const { unmount } = render(CategoryPanel, props(makeMulti({ rows: [voit, no] }), { selectedId: 'fpv_5' }))
    expect(screen.getByTestId('why').textContent).toBe('FPV 1,5–5 kg: ✗ Paino yli 1,5 kg (tiheästi asuttu)')
    unmount()
    render(CategoryPanel, props(makeMulti({ rows: [voit, warn] }), { selectedId: 'a2_c2' }))
    expect(screen.getByTestId('why').textContent).toBe('A2 · C2: ! UAS-vyöhyke')
  })

  it('plain voit selection: no explanation line', () => {
    render(CategoryPanel, props(makeMulti({ rows: [voit] })))
    expect(screen.queryByTestId('why')).toBeNull()
  })

  it('nothing flyable: the first blocked chip explains why', () => {
    render(CategoryPanel, props(makeMulti({ rows: [no] }), { selectedId: null }))
    expect(screen.getByTestId('why').textContent).toBe('FPV 1,5–5 kg: ✗ Paino yli 1,5 kg (tiheästi asuttu)')
  })

  it('tapping a chip selects it (also blocked ones); tapping the header opens details', async () => {
    const p = props(makeMulti({ rows: [voit, no] }))
    render(CategoryPanel, p)
    await fireEvent.click(screen.getByRole('button', { name: '1 ei sallittu' }))
    await fireEvent.click(screen.getByRole('button', { name: /FPV 1,5–5 kg/ }))
    expect(p.onSelect).toHaveBeenCalledWith('fpv_5')
    await fireEvent.click(screen.getByRole('button', { name: /Sijaintisi/ }))
    expect(p.onOpenDetails).toHaveBeenCalled()
  })

  it('selected chip is marked aria-pressed', () => {
    render(CategoryPanel, props(makeMulti({ rows: [voit, warn] })))
    expect(screen.getByRole('button', { name: /RC ≤ 1,5 kg/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: /A2 · C2/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('spotter off: selected FPV chip explains "ilman tarkkailijaa"', () => {
    const f = { ...fpv, max_agl_m: 50 }
    render(CategoryPanel, props(makeMulti({ rows: [f, voit] }), { spotter: false, selectedId: 'fpv_1_5' }))
    expect(screen.getByTestId('why').textContent).toBe('FPV ≤ 1,5 kg: ilman tarkkailijaa – max 50 m')
  })

  it('degraded (stale) → chip shows ! and explanation Tietoja puuttuu, never ✓ or green', () => {
    const v = view(makeMulti({ rows: [voit], stale: ['uas'] }), {
      degraded: true,
      status: { verdict: 'tarkista', label: 'Tarkista', detail: 'Tietoja puuttuu', color: '#facc15' },
    })
    const { container } = render(CategoryPanel, props(v.result, { view: v }))
    const chip = screen.getByTestId('chip')
    expect(chip.textContent!.replace(/\s+/g, ' ').trim()).toBe('RC ≤1,5 ! 120')
    expect(chip.getAttribute('style')).toContain('250, 204, 21')
    expect(chip.getAttribute('style')).not.toContain('74, 222, 128')
    expect(container.textContent).not.toContain('✓')
    expect(screen.getByTestId('why').textContent).toBe('RC ≤ 1,5 kg: ! Tietoja puuttuu')
  })

  it('offline → greyed, chip ! and Ei yhteyttä', () => {
    const v = view(makeMulti({ rows: [voit] }), {
      offline: true, degraded: true,
      status: { verdict: 'tarkista', label: 'Tarkista', detail: 'Ei yhteyttä – tieto voi olla vanhentunut', color: '#facc15', offline: true },
    })
    const { container } = render(CategoryPanel, props(v.result, { view: v }))
    expect(container.querySelector('.panel.greyed')).not.toBeNull()
    expect(screen.getByTestId('why').textContent).toBe('RC ≤ 1,5 kg: ! Ei yhteyttä')
  })

  it('control line chip shows the line length', () => {
    const line = makeRow({ category: 'line_3', label: 'Siimaohjattava ≤ 3 kg', max_agl_m: null, line_m: 25 })
    render(CategoryPanel, props(makeMulti({ rows: [line] }), { selectedId: 'line_3' }))
    expect(screen.getByTestId('chip').textContent!.replace(/\s+/g, ' ').trim()).toBe('Siima ≤3 siima 25')
  })

  it('no result → status label only, no rows', () => {
    const v = view(null, { status: { verdict: null, label: 'Tarkistetaan…', detail: '', color: '#9aa4b2' } })
    render(CategoryPanel, props(null, { view: v }))
    expect(screen.getByText('Tarkistetaan…')).toBeTruthy()
  })

  it('the ☰ button in the header opens the main menu', async () => {
    const p = props(makeMulti({ rows: [voit] }))
    const { container } = render(CategoryPanel, p)
    const btn = screen.getByRole('button', { name: 'Valikko' })
    expect(container.querySelector('.hd')!.contains(btn)).toBe(true)
    // the eye comes first, ☰ sits in the corner
    const eye = screen.getByRole('button', { name: 'Tarkkailija' })
    expect(eye.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('.hd .tools')!.lastElementChild).toBe(btn)
    await fireEvent.click(btn)
    expect(p.onOpenMenu).toHaveBeenCalled()
    expect(p.onOpenCategories).not.toHaveBeenCalled()
  })

  it('a "Tyypit" chip after the category chips opens the type picker', async () => {
    const p = props(makeMulti({ rows: [voit] }))
    const { container } = render(CategoryPanel, p)
    const btn = screen.getByRole('button', { name: 'Tyypit' })
    expect(btn.textContent?.trim()).toBe('Tyypit')
    expect(container.querySelector('.chips')!.lastElementChild).toBe(btn)
    await fireEvent.click(btn)
    expect(p.onOpenCategories).toHaveBeenCalled()
  })

  it('the "Tyypit" chip is there before the first answer too', () => {
    render(CategoryPanel, props(null))
    expect(screen.getByRole('button', { name: 'Tyypit' })).toBeTruthy()
  })

  it('spotter toggle is wired', async () => {
    const p = props(makeMulti({ rows: [voit] }))
    render(CategoryPanel, p)
    await fireEvent.click(screen.getByRole('button', { name: 'Tarkkailija' }))
    expect(p.onToggleSpotter).toHaveBeenCalled()
  })

  it('verdict colours used as text go through the theme ink (readable on the light theme)', () => {
    const t = makeRow({ category: 'fpv_1_5', verdict: 'tarkista', reason: 'X', reasons: ['X'] })
    render(CategoryPanel, props(makeMulti({ rows: [t] }), { selectedId: 'fpv_1_5' }))
    expect(screen.getByTestId('why').getAttribute('style')).toContain('var(--warn-ink)')
    expect(screen.getAllByTestId('chip')[0].getAttribute('style')).toContain('color: var(--warn-ink)')
  })
})
