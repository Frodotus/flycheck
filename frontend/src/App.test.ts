import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte'
import { tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeMulti, makeRow } from './test/fixtures'

vi.mock('maplibre-gl', () => import('./test/maplibre-mock'))
vi.mock('./lib/local/app', () => ({
  checkMulti: vi.fn(),
  checkCircle: vi.fn(async (_a: number, _b: number, r: number) => ({ radius_m: r, verdict: 'voit', hits: [], announcements: [], landuse_short: false })),
  getTraffic: vi.fn(),
  getContact: vi.fn(),
  getLayer: vi.fn(async () => ({ type: 'FeatureCollection', features: [] })),
  onDataChange: vi.fn(() => () => {}),
  disposeAppChecker: vi.fn(),
}))

import { h } from './test/maplibre-mock'
import { checkMulti, disposeAppChecker, getLayer, getTraffic } from './lib/local/app'
import App from './App.svelte'

type Ok = (p: { coords: { latitude: number; longitude: number } }) => void
type Err = (e: { code: number }) => void
let geo: { ok?: Ok; err?: Err }

function installGeo() {
  geo = {}
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition: vi.fn((ok: Ok, err: Err) => { geo.ok = ok; geo.err = err; return 1 }),
      clearWatch: vi.fn(),
    },
  })
}
const fix = (lat: number, lon: number) => geo.ok!({ coords: { latitude: lat, longitude: lon } })
const flush = () => vi.advanceTimersByTimeAsync(0)

describe('App', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    history.replaceState(null, '', '/') // a link from an earlier test must not open the next app on a point
    localStorage.clear()
    installGeo()
    vi.mocked(checkMulti).mockReset().mockResolvedValue(makeMulti())
    vi.mocked(getTraffic).mockReset().mockResolvedValue({ available: true, aircraft: [] })
  })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  describe('location links', () => {
    it('a link opens on its point: checked, map centred there, no GPS asked', async () => {
      history.replaceState(null, '', '/#61.01360,25.46500,13')
      render(App); await flush()
      expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([61.0136, 25.465])
      expect(navigator.geolocation.watchPosition).not.toHaveBeenCalled()
      expect(h.options).toMatchObject({ center: [25.465, 61.0136], zoom: 13 })
      expect(screen.getByRole('button', { name: /^Valittu piste/ })).toBeTruthy()
      expect(location.hash).toBe('#61.01360,25.46500')
    })
    it('a link with a circle opens with that circle drawn and keeps it in the address bar', async () => {
      history.replaceState(null, '', '/#61.01360,25.46500,r1300')
      render(App); await flush()
      expect(screen.getByTestId('circle-text').textContent).toBe('1,3 km – ei rajoittavia alueita')
      expect(location.hash).toBe('#61.01360,25.46500,r1300')
      screen.getByRole('button', { name: 'Poista ympyrä' }).click(); await flush()
      expect(location.hash).toBe('#61.01360,25.46500')
    })
    it('a new link while the app is open (only the #hash changes): moves to that point', async () => {
      history.replaceState(null, '', '/#61.01360,25.46500')
      render(App); await flush()
      h.easeTo = []
      history.replaceState(null, '', '/#62.39962,25.60970,11')
      window.dispatchEvent(new HashChangeEvent('hashchange')); await flush()
      expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([62.39962, 25.6097])
      expect(h.easeTo.at(-1)).toMatchObject({ center: [25.6097, 62.39962], zoom: 11 })
      expect(location.hash).toBe('#62.39962,25.60970')
    })
    it('a hash change that is not a location (or the app\'s own) does nothing', async () => {
      history.replaceState(null, '', '/#61.01360,25.46500')
      render(App); await flush()
      const n = vi.mocked(checkMulti).mock.calls.length
      h.easeTo = []
      window.dispatchEvent(new HashChangeEvent('hashchange')); await flush() // same point
      history.replaceState(null, '', '/#about'); window.dispatchEvent(new HashChangeEvent('hashchange')); await flush()
      expect(h.easeTo).toEqual([])
      expect(vi.mocked(checkMulti).mock.calls.length).toBe(n)
    })
    it('an announcement link opens its sheet once the feed has it; the address bar keeps the point', async () => {
      vi.mocked(getLayer).mockImplementation(async (name) => ({ type: 'FeatureCollection', features: name !== 'announcements' ? [] : [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [25.465, 61.0136] }, properties: {
          id: 'n1', start: '2026-01-01T08:00:00Z', end: '2099-01-01T10:00:00Z', lat: 61.0136, lon: 25.465,
          max_alt_m: 150, radius_m: 500, description: 'Kuvauslento', type: 'drone' } }] }) as never)
      onTestFinished(() => { vi.mocked(getLayer).mockReset().mockResolvedValue({ type: 'FeatureCollection', features: [] } as never) })
      history.replaceState(null, '', '/#61.01360,25.46500,an1')
      render(App); await flush(); await flush()
      expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([61.0136, 25.465])
      expect(screen.getByText('Kuvauslento')).toBeTruthy()
      expect(location.hash).toBe('#61.01360,25.46500')
    })
    it('an announcement link whose announcement has ended: the place, and a note', async () => {
      history.replaceState(null, '', '/#61.01360,25.46500,agone')
      render(App); await flush()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(screen.getByText('Ilmoitus on päättynyt')).toBeTruthy()
      expect(screen.queryByText('Kuvauslento')).toBeNull()
      expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([61.0136, 25.465])
    })
    it('a new announcement link while one is open: the old sheet closes; an ended one leaves a note and a clean address', async () => {
      vi.mocked(getLayer).mockImplementation(async (name) => ({ type: 'FeatureCollection', features: name !== 'announcements' ? [] : [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [25.465, 61.0136] }, properties: {
          id: 'n1', start: '2026-01-01T08:00:00Z', end: '2099-01-01T10:00:00Z', lat: 61.0136, lon: 25.465,
          max_alt_m: 150, radius_m: 500, description: 'Kuvauslento', type: 'drone' } }] }) as never)
      onTestFinished(() => { vi.mocked(getLayer).mockReset().mockResolvedValue({ type: 'FeatureCollection', features: [] } as never) })
      history.replaceState(null, '', '/#61.01360,25.46500,an1')
      render(App); await flush(); await flush()
      expect(screen.getByText('Kuvauslento')).toBeTruthy()
      history.replaceState(null, '', '/#61.02000,25.47000,agone')
      window.dispatchEvent(new HashChangeEvent('hashchange')); await flush()
      expect(screen.queryByText('Kuvauslento')).toBeNull()
      expect(location.hash).toBe('#61.02000,25.47000')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(screen.getByText('Ilmoitus on päättynyt')).toBeTruthy()
    })
    it('a tapped point goes into the address bar; back to GPS clears it', async () => {
      render(App)
      fix(60, 24); await flush()
      expect(location.hash).toBe('')
      h.handlers.click({ lngLat: { lat: 61.5, lng: 25.25 }, point: { x: 0, y: 0 } }); await flush()
      expect(location.hash).toBe('#61.50000,25.25000')
      await fireEvent.click(screen.getByRole('button', { name: 'Palaa omaan sijaintiin' })); await flush()
      expect(location.hash).toBe('')
    })
    it('share copies the link where there is no share sheet, and says so', async () => {
      const writeText = vi.fn(async () => {})
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
      onTestFinished(() => { delete (navigator as unknown as Record<string, unknown>).clipboard })
      render(App)
      fix(60, 24); await flush()
      h.handlers.click({ lngLat: { lat: 61.5, lng: 25.25 }, point: { x: 0, y: 0 } }); await flush()
      await fireEvent.click(screen.getByRole('button', { name: 'Jaa sijainti' })); await flush()
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/#61.50000,25.25000`)
      expect(screen.getByText('Linkki kopioitu')).toBeTruthy()
    })
  })

  it('tearing the app down disposes the local checker (timers, listeners)', async () => {
    vi.mocked(disposeAppChecker).mockClear()
    const r = render(App)
    expect(disposeAppChecker).not.toHaveBeenCalled()
    r.unmount()
    expect(disposeAppChecker).toHaveBeenCalledTimes(1)
  })

  it('drawing from the marker shows the circle line; ✕ removes it', async () => {
    render(App)
    fix(60, 24); await flush()
    h.handlers.load?.(); await flush()
    const dotEl = h.markerEls.filter((e) => e.classList.contains('me-dot')).at(-1)!
    const ev = (t: string, y: number) => new MouseEvent(t, { clientX: 0, clientY: y, bubbles: true })
    dotEl.dispatchEvent(ev('pointerdown', 0))
    window.dispatchEvent(ev('pointermove', 133))
    window.dispatchEvent(ev('pointerup', 133))
    await flush()
    expect(screen.getByTestId('circle-text').textContent).toBe('1,3 km – ei rajoittavia alueita')
    screen.getByRole('button', { name: 'Poista ympyrä' }).click()
    await flush()
    expect(screen.queryByTestId('circle-line')).toBeNull()
  })

  it('always renders the category rows', async () => {
    render(App)
    fix(60, 24); await flush()
    expect(screen.getByRole('button', { name: /FPV \/ monikopteri ≤ 1,5 kg/ })).toBeTruthy()
  })

  it('GPS fix → check → row verdict and altitude bar shown', async () => {
    render(App)
    fix(60, 24); await flush()
    expect(screen.getByRole('button', { name: /: 120 m$/ })).toBeTruthy()
    expect(screen.getByTestId('alt-marker').textContent).toContain('120 m')
  })

  it('position move < 25 m does not refetch, > 25 m does', async () => {
    render(App)
    fix(60, 24); await flush()
    expect(checkMulti).toHaveBeenCalledTimes(1)
    fix(60.0001, 24); await flush() // ~11 m
    expect(checkMulti).toHaveBeenCalledTimes(1)
    fix(60.0004, 24); await flush() // ~44 m from last checked
    expect(checkMulti).toHaveBeenCalledTimes(2)
  })

  it('geolocation denied → hint text; tap still checks the point', async () => {
    render(App)
    geo.err!({ code: 1 }); await flush()
    expect(screen.getByText('Sijainti ei käytössä – napauta karttaa')).toBeTruthy()
    h.handlers.click({ lngLat: { lat: 61, lng: 25 }, point: { x: 0, y: 0 } }); await flush()
    expect(vi.mocked(checkMulti).mock.calls[0].slice(0, 2)).toEqual([61, 25])
    expect(screen.getByRole('button', { name: /: 120 m$/ })).toBeTruthy()
  })

  it('stale result → Tarkista + Tietoja puuttuu', async () => {
    vi.mocked(checkMulti).mockResolvedValue(makeMulti({ stale: ['uas'] }))
    render(App)
    fix(60, 24); await flush()
    expect(screen.getByText('Tietoja puuttuu')).toBeTruthy()
    // never green and never ✓ while a required source is missing
    expect(screen.queryByRole('button', { name: /: 120 m$/ })).toBeNull()
    expect(screen.getByRole('button', { name: /: tarkista, 120 m$/ }).getAttribute('style')).not.toContain('74, 222, 128')
  })

  it('failed re-check never leaves the old green verdict as current', async () => {
    render(App)
    fix(60, 24); await flush()
    expect(screen.getByRole('button', { name: /: 120 m$/ })).toBeTruthy()
    vi.mocked(checkMulti).mockRejectedValue(new Error('engine failed'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(screen.queryByRole('button', { name: /: 120 m$/ })).toBeNull()
    expect(screen.getByText('Tietoja puuttuu')).toBeTruthy()
  })

  it('offline after a result → greyed last result, offline banner, never green', async () => {
    render(App)
    fix(60, 24); await flush()
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => spy.mockRestore())
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(60_000) // the local re-check answers, the browser is still offline
    expect(screen.getByText('Ei yhteyttä – tieto voi olla vanhentunut')).toBeTruthy()
    expect(document.querySelector('.panel.greyed')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /: 120 m$/ })).toBeNull()
    const v = screen.getByRole('button', { name: /: tarkista, 120 m$/ }) // last result still shown, but not OK
    expect(v.getAttribute('style')).not.toContain('74, 222, 128')
  })

  it('tapping the panel header opens details with reasons in order', async () => {
    render(App)
    fix(60, 24); await flush()
    await fireEvent.click(screen.getByRole('button', { name: /Sijaintisi/ }))
    expect(screen.getAllByTestId('reason').map((r) => r.textContent))
      .toEqual(['Ei rajoittavia ilmatiloja', 'Haja-asutusalue'])
  })

  it('checks the stored categories and spotter; the first migrates the old profile', async () => {
    localStorage.setItem('lennatys.profile', JSON.stringify({ rule_set: 'sil16', aircraft: 'rc' }))
    localStorage.setItem('lennatys.spotter', 'false')
    render(App)
    fix(60, 24); await flush()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(2)).toEqual([['rc_1_5'], false])
  })

  it('announcement click opens the popup with its contact shown (or the not-available note)', async () => {
    render(App)
    h.query = [{ layer: { id: 'announcements-point' }, properties: {
      id: 'n1', start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z',
      max_alt_m: 150, radius_m: 500, description: 'Kuvauslento', type: 'drone',
    } }]
    h.handlers.click({ lngLat: { lat: 61, lng: 25 }, point: { x: 0, y: 0 } }); await flush()
    h.query = []
    expect(screen.getByText('Kuvauslento')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Näytä yhteystiedot' })).toBeNull()
    expect(screen.getByText('Yhteystietoja ei saatu')).toBeTruthy() // the test app has no Flyk feed in memory
  })

  it('no sign-in gate: failing check, traffic and layers keep the map and panel', async () => {
    vi.mocked(checkMulti).mockRejectedValue(new Error('engine failed'))
    vi.mocked(getTraffic).mockRejectedValue(new Error('relay down'))
    vi.mocked(getLayer).mockRejectedValueOnce(new Error('cell unavailable'))
    render(App)
    fix(60, 24)
    h.handlers.load?.()
    await vi.advanceTimersByTimeAsync(500)
    expect(screen.queryByText('Avaa sovellus seuran linkillä')).toBeNull()
    expect(screen.getByText('Tietoja puuttuu')).toBeTruthy()
    expect(document.querySelector('.map')).toBeTruthy()
  })

  it('regression: tap → locate without GPS → point answer → GPS fix: point verdict never shown', async () => {
    let resolvePoint!: (v: unknown) => void
    vi.mocked(checkMulti)
      .mockImplementationOnce(() => new Promise((res) => { resolvePoint = res }) as never)
      .mockImplementationOnce(() => new Promise(() => {}) as never)
    render(App)
    h.handlers.click({ lngLat: { lat: 61, lng: 25 }, point: { x: 0, y: 0 } }); await flush()
    await fireEvent.click(screen.getByRole('button', { name: 'Palaa omaan sijaintiin' }))
    resolvePoint(makeMulti()); await flush()
    fix(60, 24); await flush()
    expect(screen.queryByRole('button', { name: /: 120 m$/ })).toBeNull()
    expect(screen.queryByTestId('alt-marker')).toBeNull()
    expect(screen.getByText('Tarkistetaan…')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: /Sijaintisi/ }))
    expect(screen.queryAllByTestId('reason')).toHaveLength(0)
  })

  it('locate button returns to GPS mode and recentres', async () => {
    render(App)
    fix(60, 24); await flush()
    h.handlers.click({ lngLat: { lat: 61, lng: 25 }, point: { x: 0, y: 0 } }); await flush()
    const before = h.easeTo.length
    await fireEvent.click(screen.getByRole('button', { name: 'Palaa omaan sijaintiin' }))
    await flush()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(0, 2)).toEqual([60, 24])
    expect(h.easeTo.length).toBe(before + 1)
  })

  it('layer button opens the menu; toggles persist and survive remount; garbage falls back', async () => {
    const { unmount } = render(App)
    await fireEvent.click(screen.getByRole('button', { name: 'Karttatasot' }))
    expect((screen.getByLabelText('Vaara-alueet (D)') as HTMLInputElement).checked).toBe(true)
    await fireEvent.click(screen.getByLabelText('Vaara-alueet (D)'))
    expect(JSON.parse(localStorage.getItem('lennatys.layers')!).d).toBe(false)
    unmount(); cleanup()
    render(App)
    await fireEvent.click(screen.getByRole('button', { name: 'Karttatasot' }))
    expect((screen.getByLabelText('Vaara-alueet (D)') as HTMLInputElement).checked).toBe(false)
    cleanup()
    localStorage.setItem('lennatys.layers', '{garbage')
    render(App)
    await fireEvent.click(screen.getByRole('button', { name: 'Karttatasot' }))
    expect((screen.getByLabelText('Vaara-alueet (D)') as HTMLInputElement).checked).toBe(true)
  })

  it('map profileMax is the profile nominal max, unaffected by a capped check result', async () => {
    const flt = () => JSON.stringify(h.filters['airspace-line'])
    const want = '"<=",["coalesce",["get","floor_m"],0],120'
    render(App)
    h.handlers.load(); await flush()
    expect(flt()).toContain(want)
    vi.mocked(checkMulti).mockResolvedValue(makeMulti({ max_agl_m: 30 }))
    fix(60, 24); await flush()
    expect(screen.getByTestId('alt-marker').textContent).toContain('30 m')
    expect(flt()).toContain(want)
  })

  it('selecting a row drives the altitude bar: its max, zones, nominal max and colour', async () => {
    const a = makeRow({ category: 'fpv_1_5', label: 'FPV A', max_agl_m: 120, nominal_max_m: 120 })
    const b = makeRow({
      category: 'a2_c2', label: 'A2 B', verdict: 'tarkista', max_agl_m: 60, nominal_max_m: 120,
      reason: 'UAS-vyöhyke',
      zones: [{ name: 'Z', kind: 'UAS_RESTRICTIVE', floor_m: 60, ceiling_m: 200 }],
    })
    vi.mocked(checkMulti).mockResolvedValue(makeMulti({ rows: [a, b] }))
    render(App)
    fix(60, 24); await flush()
    expect(screen.getByTestId('alt-marker').textContent).toContain('120 m')
    expect(screen.queryAllByTestId('zone-seg')).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: /A2 B/ }))
    expect(screen.getByTestId('alt-marker').textContent).toContain('60 m')
    expect(screen.getAllByTestId('zone-seg')).toHaveLength(1)
    expect(screen.getByTestId('free').getAttribute('style')).toContain('250, 204, 21') // yellow row
  })

  it('spotter toggle refetches with the new flag; categories sheet changes the request', async () => {
    localStorage.setItem('lennatys.categories', '["fpv_1_5"]') // an FPV pilot (the eye shows for FPV types)
    render(App)
    fix(60, 24); await flush()
    await fireEvent.click(screen.getByRole('button', { name: 'Tarkkailija' })); await flush()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(2)).toEqual([['fpv_1_5'], false])
    expect(localStorage.getItem('lennatys.spotter')).toBe('false')
    await fireEvent.click(screen.getByRole('button', { name: 'Tyypit' }))
    await fireEvent.click(screen.getByLabelText('RC-lennokki / helikopteri ≤ 1,5 kg')); await flush()
    expect(vi.mocked(checkMulti).mock.calls.at(-1)!.slice(2)).toEqual([['fpv_1_5', 'rc_1_5'], false])
  })
})

describe('App: about', () => {
  beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); installGeo() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('the main menu opens the About sheet (privacy and licences)', async () => {
    render(App)
    await fireEvent.click(screen.getByRole('button', { name: 'Valikko' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Tietoja ja tietosuoja' }))
    expect(screen.getByRole('heading', { name: 'Tietoja' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Yksityisyys' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Teema' })).toBeNull() // replaced the main menu
  })
})

describe('App: new version', () => {
  it('shows the banner only when a new version waits; Päivitä applies it, ✕ dismisses', async () => {
    const { writable } = await import('svelte/store')
    const needRefresh = writable(false)
    const updater = { needRefresh, apply: vi.fn(), dismiss: vi.fn(() => needRefresh.set(false)) }
    render(App, { updater })
    expect(screen.queryByText('Uusi versio saatavilla')).toBeNull()
    needRefresh.set(true)
    await tick()
    await fireEvent.click(screen.getByRole('button', { name: 'Päivitä' }))
    expect(updater.apply).toHaveBeenCalled()
    const banner = screen.getByText('Uusi versio saatavilla').closest('[role=status]') as HTMLElement
    await fireEvent.click(within(banner).getByRole('button', { name: 'Sulje' }))
    expect(updater.dismiss).toHaveBeenCalled()
    await tick()
    expect(screen.queryByText('Uusi versio saatavilla')).toBeNull()
  })
})
