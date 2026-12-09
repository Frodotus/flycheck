// Final whole-branch review fixes (I-1..I-4, M-2, M-3, M-6, M-9, M-10).
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CategoryPanel from './components/CategoryPanel.svelte'
import DetailsSheet from './components/DetailsSheet.svelte'
import AltitudeBar from './components/AltitudeBar.svelte'
import { makeMulti, makeRow } from './test/fixtures'
import { barHeight, BAR_MIN_H, BAR_GAP } from './lib/altitude'
import { loadSpotter } from './lib/categories'
import {
  deriveView, detailsStatus, overallVerdict, requestKey, type CheckRecord, type View,
} from './lib/state.svelte'
import type { MultiResult } from './lib/types'

afterEach(cleanup)
beforeEach(() => localStorage.clear())

const P = { lat: 60, lon: 24 }
const NOW = 1_000_000
const ei = makeRow({ category: 'fpv_5', label: 'FPV 1,5–5 kg', verdict: 'ei', max_agl_m: null, reason: 'Paino' })
const tark = makeRow({ category: 'rc_1_5', label: 'RC ≤ 1,5 kg', verdict: 'tarkista', max_agl_m: 80,
  reason: 'TSA X alaraja 80 m – max 80 m' })
const mixed = (): MultiResult => makeMulti({ rows: [ei, tark], shared: 'voit' })
const rec = (result: MultiResult, reqKey = requestKey(['fpv_5', 'rc_1_5'], false)): CheckRecord =>
  ({ mode: 'gps', target: P, reqKey, at: NOW, seq: 1, result })
const viewOf = (result: MultiResult, over = {}): View => deriveView({
  mode: 'gps', gpsStatus: 'ok', target: P, reqKey: requestKey(['fpv_5', 'rc_1_5'], false),
  record: rec(result), failure: null, now: NOW, ...over,
})

describe('I-1: dot never greener than the best row', () => {
  it('[ei, tarkista] with shared voit → tarkista', () => {
    expect(overallVerdict(mixed())).toBe('tarkista')
    expect(viewOf(mixed()).status.verdict).toBe('tarkista')
  })
  it('any voit row and shared voit → voit; all ei → ei', () => {
    expect(overallVerdict(makeMulti({ rows: [ei, makeRow()], shared: 'voit' }))).toBe('voit')
    expect(overallVerdict(makeMulti({ rows: [ei], shared: 'voit' }))).toBe('ei')
  })
  it('the panel dot is the tarkista colour', () => {
    const v = viewOf(mixed())
    render(CategoryPanel, {
      view: v, mode: 'gps', spotter: false, selectedId: 'rc_1_5', onSelect: vi.fn(),
      onToggleSpotter: vi.fn(), onOpenDetails: vi.fn(), onOpenCategories: vi.fn(), onOpenMenu: vi.fn(),
    })
    expect(screen.getByTestId('status-dot').getAttribute('style')).toContain('#facc15')
  })
  it('details heading follows the selected row (degraded-aware)', () => {
    const v = viewOf(mixed())
    expect(detailsStatus(tark, v)).toMatchObject({ verdict: 'tarkista', label: 'Tarkista', color: '#facc15' })
    // a voit row in a degraded view is shown as tarkista, never green
    const ok = makeRow({ category: 'rc_1_5' })
    const stale = viewOf(makeMulti({ rows: [ok], stale: ['uas'] }))
    expect(detailsStatus(ok, stale).verdict).toBe('tarkista')
    expect(detailsStatus(ok, stale).detail).toBe('Tietoja puuttuu')
    // no row / no result → the view status
    expect(detailsStatus(null, v)).toEqual(v.status)
  })
  it('DetailsSheet renders that heading', () => {
    const v = viewOf(mixed())
    render(DetailsSheet, { result: v.result, row: tark, status: detailsStatus(tark, v), onClose: vi.fn() })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Tarkista')
  })
})

describe('I-3: legacy "no observer" profile migrates to spotter off', () => {
  const legacy = (vlos: boolean) => localStorage.setItem('lennatys.profile', JSON.stringify(
    { rule_set: 'sil16', aircraft: 'multirotor_fpv', vlos_exception: vlos, mass_kg: null }))
  it('vlos_exception=true and no stored spotter → false, saved', () => {
    legacy(true)
    expect(loadSpotter()).toBe(false)
    expect(localStorage.getItem('lennatys.spotter')).toBe('false')
  })
  it('stored spotter wins over the legacy profile', () => {
    legacy(true)
    localStorage.setItem('lennatys.spotter', 'true')
    expect(loadSpotter()).toBe(true)
  })
  it('vlos_exception=false → default true', () => {
    legacy(false)
    expect(loadSpotter()).toBe(true)
  })
})

describe('I-4: altitude bar sits below the panel', () => {
  it('shrinks to fit between the panel bottom and its own bottom', () => {
    // 548 px screen: bar bottom at 438, panel bottom at 303
    expect(barHeight(438, 303, 548)).toBe(438 - 303 - BAR_GAP)
  })
  it('never taller than min(240, 34 % of viewport)', () => {
    expect(barHeight(790, 150, 900)).toBe(240)
    expect(barHeight(530, 100, 640)).toBeCloseTo(0.34 * 640)
  })
  it('exactly the minimum room → minimum height', () => {
    expect(barHeight(438, 438 - BAR_GAP - BAR_MIN_H, 548)).toBe(BAR_MIN_H)
  })
  it('panel too tall (room below the minimum) → 0: hidden, never overlapping', () => {
    expect(barHeight(438, 420, 548)).toBe(0)
    expect(barHeight(438, 438 - BAR_GAP - BAR_MIN_H + 1, 548)).toBe(0)
  })
  it('AltitudeBar with height 0 is not rendered (anchor only)', () => {
    const { container } = render(AltitudeBar, { maxAgl: 50, traffic: true, color: '#4ade80', height: 0 })
    expect(container.querySelector('.gauge')).toBeNull()
    expect(screen.queryByText('✈︎')).toBeNull()
    expect(container.querySelector('[data-testid="bar-anchor"]')).not.toBeNull()
  })
  it('not laid out yet → null (CSS default)', () => {
    expect(barHeight(0, 0, 768)).toBeNull()
  })
  it('AltitudeBar applies a given height', () => {
    const { container } = render(AltitudeBar, { maxAgl: 50, traffic: true, color: '#4ade80', height: 120 })
    expect((container.querySelector('.gauge') as HTMLElement).style.height).toBe('120px')
  })
  it('the bar is drawn below the panel (row values outrank it)', () => {
    const z = (f: string, sel: string) =>
      Number(new RegExp(`${sel}\\s*\\{[^}]*z-index:\\s*(\\d+)`).exec(readFileSync(f, 'utf8'))![1])
    expect(z('src/components/AltitudeBar.svelte', '\\.gauge'))
      .toBeLessThan(z('src/components/CategoryPanel.svelte', '\\.panel'))
  })
})

describe('M-10: a spotter-only change discards a matching-seq result', () => {
  it('result for spotter on is not shown when spotter is off', () => {
    const v = deriveView({
      mode: 'gps', gpsStatus: 'ok', target: P, reqKey: requestKey(['fpv_1_5'], false),
      record: rec(makeMulti(), requestKey(['fpv_1_5'], true)), failure: null, now: NOW,
    })
    expect(v.result).toBeNull()
    expect(v.status.verdict).toBeNull()
  })
})

const panel = (result: MultiResult, over: Record<string, unknown> = {}) => render(CategoryPanel, {
  view: { status: { verdict: 'voit', label: 'Voit lentää', detail: '', color: '#4ade80' }, result, offline: false, degraded: false },
  mode: 'gps', spotter: true, selectedId: null, onSelect: vi.fn(), onToggleSpotter: vi.fn(),
  onOpenDetails: vi.fn(), onOpenCategories: vi.fn(), onOpenMenu: vi.fn(), ...over,
})

describe('M-3: control-line row shows the line limit', () => {
  it('✓ siima 20 m', () => {
    panel(makeMulti({ rows: [makeRow({ category: 'line_3', label: 'Siima', max_agl_m: null, line_m: 20 })] }))
    expect(screen.getByRole('button', { name: 'Siima: siima 20 m' })).toBeTruthy()
  })
})

describe('M-2: spotter toggle only with an FPV category', () => {
  it('hidden without FPV categories', () => {
    panel(makeMulti({ rows: [makeRow({ category: 'rc_1_5' })] }), { categories: ['rc_1_5', 'a1_c0'] })
    expect(screen.queryByRole('button', { name: 'Tarkkailija' })).toBeNull()
  })
  it('shown with an FPV category', async () => {
    const onToggleSpotter = vi.fn()
    panel(makeMulti(), { categories: ['fpv_1_5', 'rc_1_5'], onToggleSpotter })
    await fireEvent.click(screen.getByRole('button', { name: 'Tarkkailija' }))
    expect(onToggleSpotter).toHaveBeenCalledOnce()
  })
})

describe('M-6 / M-9: header label and text sizes', () => {
  it('unknown density → "asukastiheys ei tiedossa"', () => {
    const r = makeMulti()
    r.place = { density: null, dense: true }
    panel(r)
    expect(screen.getByText('Sijaintisi · asukastiheys ei tiedossa')).toBeTruthy()
  })
  it('known dense density → tiheästi asuttu', () => {
    const r = makeMulti()
    r.place = { density: { grid_id: 'x', residents: 2000 }, dense: true } as MultiResult['place']
    panel(r)
    expect(screen.getByText('Sijaintisi · tiheästi asuttu')).toBeTruthy()
  })
  it('row and reason text are at least 14 px', () => {
    const src = readFileSync('src/components/CategoryPanel.svelte', 'utf8')
    const style = src.slice(src.indexOf('<style>'))
    const sizes = [...style.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(14)
  })
})
