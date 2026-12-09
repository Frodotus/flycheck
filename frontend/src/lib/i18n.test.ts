import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { CODES } from '@flycheck/engine'
import CategoryPanel from '../components/CategoryPanel.svelte'
import CategorySheet from '../components/CategorySheet.svelte'
import DetailsSheet from '../components/DetailsSheet.svelte'
import LayerMenu from '../components/LayerMenu.svelte'
import MainMenu from '../components/MainMenu.svelte'
import SpotterToggle from '../components/SpotterToggle.svelte'
import { DEFAULT_LAYER_SETTINGS } from './layerSettings'
import { deriveView } from './state.svelte'
import { CATEGORY_IDS } from './categories'
import { EN, FI, LANG_KEY, detectLang, lang, reasonText, setLang, t } from './i18n'
import { makeMulti, makeRow } from '../test/fixtures'
import type { View } from './state.svelte'

afterEach(cleanup)
beforeEach(() => localStorage.clear())

describe('language choice', () => {
  it('<html lang> follows the language switch', () => {
    setLang('en')
    expect(document.documentElement.lang).toBe('en')
    setLang('fi')
    expect(document.documentElement.lang).toBe('fi')
  })

  it('fi for fi* devices, en for everything else, stored choice wins', () => {
    expect(detectLang('fi-FI')).toBe('fi')
    expect(detectLang('fi')).toBe('fi')
    expect(detectLang('sv-FI')).toBe('en')
    expect(detectLang('en-GB')).toBe('en')
    expect(detectLang('')).toBe('en')
    expect(detectLang('fi-FI', 'en')).toBe('en')
    expect(detectLang('en-GB', 'fi')).toBe('fi')
    expect(detectLang('en-GB', 'garbage')).toBe('en')
  })
  it('setLang stores the choice in flycheck.lang', () => {
    setLang('en')
    expect(get(lang)).toBe('en')
    expect(localStorage.getItem(LANG_KEY)).toBe('en')
  })
  it('t substitutes params and falls back to Finnish, then the key', () => {
    expect(t('panel.line', { n: 5 }, 'en')).toBe('line 5')
    expect(t('nope.key', {}, 'en')).toBe('nope.key')
  })
})

describe('catalogue', () => {
  it('every key exists in both languages', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(FI).sort())
    for (const id of CATEGORY_IDS) { expect(FI[`cat.${id}`]).toBeTruthy(); expect(FI[`short.${id}`]).toBeTruthy() }
  })
  it('placeholders match between languages', () => {
    for (const k of Object.keys(FI)) {
      expect((EN[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual((FI[k].match(/\{\w+\}/g) ?? []).sort())
    }
  })
  it('reasons render through the engine in both languages', () => {
    const rc = { code: 'a3_dense', params: {} }
    expect(reasonText(rc, 'x', 'fi')).toMatch(/^A3 ei sallittu/)
    expect(reasonText(rc, 'x', 'en')).toMatch(/^A3 not allowed/)
    expect(reasonText({ code: 'zzz', params: {} }, 'fallback', 'en')).toBe('fallback')
    expect(CODES.has('a3_dense')).toBe(true)
  })
})

const FINNISH_WORDS = /\b(Voit|lentää|Tarkista|Sijaintisi|Valittu|piste|Kategoriat|Tiedot|Sulje|Avoin|ei sallittu|Tarkkailija|Karttatasot|Ilmatila|Maksimi\w*|Asukkaita|Puuttuvat|Lentoliikenne\w*|havaittua|Ilmoitetut|lähellä|tiheästi|haja-asutus|asukastiheys|tiedossa|Väliaikaiset|vyöhykkeet|Lentopaikat|Esteet|Voimalinjat|Liikenne|Näytä|alueet)\b/i

function view(result: ReturnType<typeof makeMulti> | null): View {
  return {
    status: { verdict: 'voit', label: t('verdict.voit'), detail: '', color: '#4ade80' },
    result, offline: false, degraded: false,
  }
}
const rc = (code: string, params = {}) => ({ code, params })

describe('English screens', () => {
  beforeEach(() => lang.set('en'))

  it('CategoryPanel has no Finnish', () => {
    const row = makeRow({
      category: 'fpv_1_5', label: 'FPV / monikopteri ≤ 1,5 kg', verdict: 'tarkista',
      reasons: ['Rajoittava UAS-vyöhyke X – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää'],
      reason_codes: [rc('uas_restrictive', { name: 'X' })],
      reason: 'Rajoittava UAS-vyöhyke X – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää', reason_code: rc('uas_restrictive', { name: 'X' }),
    })
    const blocked = makeRow({ category: 'rc_1_5', label: 'RC', verdict: 'ei', max_agl_m: null, reason: 'Kieltoalue Y', reason_code: rc('prohibited', { name: 'Y' }), reasons: ['Kieltoalue Y'] })
    const r = makeMulti({ rows: [row, blocked] })
    r.place = { density: { grid_id: 'g', residents: 5000 }, dense: true }
    const { container } = render(CategoryPanel, {
      view: view(r), mode: 'gps', spotter: true, selectedId: 'fpv_1_5',
      onSelect: vi.fn(), onToggleSpotter: vi.fn(), onOpenDetails: vi.fn(), onOpenCategories: vi.fn(), onOpenMenu: vi.fn(),
    })
    const text = container.textContent + [...container.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ')
    expect(text).not.toMatch(FINNISH_WORDS)
    expect(screen.getByText('Your position')).toBeTruthy()
    expect(screen.getByText('densely populated')).toBeTruthy()
    expect(text).toContain('Restrictive UAS geographical zone X')
    expect(screen.getByRole('button', { name: '1 not allowed' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Menu' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Types' }).textContent?.trim()).toBe('Types')
    expect(screen.getByRole('button', { name: 'FPV / multirotor ≤ 1.5 kg: check, 120 m' })).toBeTruthy()
  })

  it('DetailsSheet has no Finnish', () => {
    const row = makeRow({
      reasons: ['Haja-asutusalue (asukastiheyden perusteella)'], reason_codes: [rc('sparse')],
      observer_above_m: 50, max_kg: 25,
    })
    const result = makeMulti({ rows: [row], stale: ['uas', 'population'] })
    result.shared.reasons = ['Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse']
    result.shared.reason_codes = [rc('landuse_missing')]
    result.place = { density: { grid_id: 'x', residents: 12 }, dense: false }
    result.traffic_available = false
    const { container } = render(DetailsSheet, {
      result, row, status: { verdict: 'voit', label: t('verdict.voit'), detail: '', color: '#fff' }, onClose: vi.fn(),
    })
    const text = container.textContent + (container.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? '')
    expect(text.replace(/FPV \/ monikopteri ≤ 1,5 kg/, '')).not.toMatch(FINNISH_WORDS)
    expect(screen.getAllByTestId('reason').map((l) => l.textContent)).toEqual([
      'Built-up area data missing – check the 150 m distance yourself',
      'Sparsely populated (based on population density)',
    ])
    expect(screen.getByText('You can fly')).toBeTruthy()
    expect(screen.getByText('UAS zones, Population density')).toBeTruthy()
    expect(screen.getByText('An observer is required above 50 m')).toBeTruthy()
  })

  it('LayerMenu and CategorySheet have no Finnish; English category labels', () => {
    const a = render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn() })
    expect(a.container.textContent).not.toMatch(FINNISH_WORDS)
    expect(screen.getByLabelText('Power lines')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    a.unmount()
    const b = render(CategorySheet, { selected: ['fpv_1_5'], onChange: vi.fn(), onClose: vi.fn() })
    expect(b.container.textContent).not.toMatch(FINNISH_WORDS)
    expect(b.container.textContent).toContain('Fixed-wing FPV ≤ 1.5 kg')
  })

  it('status texts and the spotter flash are English', async () => {
    const base = { mode: 'gps' as const, gpsStatus: 'ok' as const, target: null, reqKey: 'k', record: null, failure: null, now: 0 }
    expect(deriveView({ ...base }).status.label).toBe('Finding your position…')
    expect(deriveView({ ...base, gpsStatus: 'unavailable' }).status.label).toBe('Location off – tap the map')
    render(SpotterToggle, { on: true, onToggle: vi.fn() })
    await fireEvent.click(screen.getByRole('button', { name: 'Observer' }))
    expect(screen.getByText('No observer')).toBeTruthy()
  })
})

describe('switching language', () => {
  it('re-renders reasons and UI strings in place', async () => {
    const row = makeRow({ reasons: ['Haja-asutusalue (asukastiheyden perusteella)'], reason_codes: [rc('sparse')] })
    const result = makeMulti({ rows: [row] })
    render(DetailsSheet, {
      result, row, status: { verdict: 'voit', label: 'Voit lentää', detail: '', color: '#fff' }, onClose: vi.fn(),
    })
    expect(screen.getByText('Haja-asutusalue (asukastiheyden perusteella)')).toBeTruthy()
    lang.set('en')
    expect(await screen.findByText('Sparsely populated (based on population density)')).toBeTruthy()
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Details')
  })

  it('the main menu switches the language and stores it; the layer menu follows', async () => {
    render(MainMenu, { theme: 'auto', onTheme: vi.fn(), onClose: vi.fn(), onAbout: vi.fn() })
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn() })
    await fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    expect(get(lang)).toBe('en')
    expect(localStorage.getItem(LANG_KEY)).toBe('en')
    expect(await screen.findByLabelText('Power lines')).toBeTruthy()
    await fireEvent.click(screen.getByRole('radio', { name: 'Suomi' }))
    expect(localStorage.getItem(LANG_KEY)).toBe('fi')
    expect(await screen.findByLabelText('Voimalinjat')).toBeTruthy()
  })
})
