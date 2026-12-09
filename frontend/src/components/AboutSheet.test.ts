// About sheet: privacy (fi/en, spec 7.6 + the Stage 4 ruling) and every data source with its licence.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AboutSheet from './AboutSheet.svelte'
import { lang } from '../lib/i18n'

afterEach(cleanup)

const open = () => render(AboutSheet, { onClose: vi.fn() })
const sources = () => within(screen.getByRole('list', { name: /Aineistot|Data/ }))
  .getAllByRole('listitem').map((li) => li.textContent ?? '')

const LICENSED: [RegExp, string][] = [
  [/OpenAIP/, 'CC BY-NC 4.0'], [/OpenStreetMap/, 'ODbL 1.0'], [/Tilastokeskus|Statistics Finland/, 'CC BY 4.0'],
  [/Maanmittauslaitos.*(Maastokartta|Topographic)/, 'CC BY 4.0'],
]
const NAMED = [/Traficom/, /Fintraffic/, /Puolustusvoimat/, /Flyk/, /Open-Meteo/, /adsb\.lol/]

const TERMS = {
  fi: [
    [/^Traficom/, 'Aineistolle ei ole ilmoitettu lisenssiä · © Traficom'],
    [/^Fintraffic/, 'Vapaasti jalostettavissa, ei jälleenmyyntiä (eAIP GEN 0.1) · © Fintraffic ANS'],
    [/^Puolustusvoimat/, 'Ei julkaistuja käyttöehtoja; julkaistu ilmakuvaajille'],
    [/^Flyk/, 'Ei julkaistuja käyttöehtoja; julkinen kartta-aineisto'],
  ],
  en: [
    [/^Traficom/, 'No licence stated for this dataset · © Traficom'],
    [/^Fintraffic/, 'Free for further refining, no resale (eAIP GEN 0.1) · © Fintraffic ANS'],
    [/^(Finnish Defence Forces|Puolustusvoimat)/, 'No published terms; published for aerial photographers'],
    [/^Flyk/, 'No published terms; public map data'],
  ],
} as const

describe('AboutSheet', () => {
  it.each(['fi', 'en'] as const)('sources without an open licence say exactly what is published (%s)', (l) => {
    lang.set(l)
    open()
    const items = sources()
    for (const [name, text] of TERMS[l]) {
      const item = items.find((x) => name.test(x.trim()))
      expect(item, String(name)).toBeDefined()
      expect(item).toContain(text)
    }
    // never the unverified catch-all
    expect(items.join('\n')).not.toMatch(/käyttöehdoin|terms of use/)
    const gen = screen.getByRole('link', { name: 'eAIP GEN 0.1' }) as HTMLAnchorElement
    expect(gen.href).toBe('https://www.ais.fi/en/about-website')
    lang.set('fi')
  })

  it.each(['fi', 'en'] as const)('lists every source with its licence (%s)', (l) => {
    lang.set(l)
    open()
    const items = sources()
    expect(items).toHaveLength(10)
    for (const [name, licence] of LICENSED) {
      const item = items.find((x) => name.test(x))
      expect(item, String(name)).toBeDefined()
      expect(item).toContain(licence)
    }
    for (const name of NAMED) {
      const item = items.find((x) => name.test(x))
      expect(item, String(name)).toBeDefined()
      // a licence or a statement of what is (not) published, never nothing
      expect(item).toMatch(/CC BY|ODbL|lisenssiä|licence stated|jalostettavissa|further refining|julkaistuja|published terms/)
    }
    if (l === 'en') expect(items.join('\n')).toContain('Statistics Finland')
  })

  it('licence links open the licence text', () => {
    open()
    const odbl = screen.getAllByRole('link', { name: 'ODbL 1.0' })[0] as HTMLAnchorElement
    expect(odbl.href).toBe('https://opendatacommons.org/licenses/odbl/1-0/')
    const nc = screen.getByRole('link', { name: 'CC BY-NC 4.0' }) as HTMLAnchorElement
    expect(nc.href).toBe('https://creativecommons.org/licenses/by-nc/4.0/')
    expect(nc.target).toBe('_blank')
    expect(nc.rel).toContain('noopener')
  })

  it('privacy (fi): exact position only to Open-Meteo and the traffic relay; data and map hosts see the area', () => {
    open()
    const p = screen.getByRole('region', { name: 'Yksityisyys' }).textContent ?? ''
    expect(p).toMatch(/Ei käyttäjätiliä|ei käyttäjätilejä/i)
    expect(p).toMatch(/Verkkosivusto flycheck\.fi laskee käynnit Cloudflare Web Analyticsilla.*ei evästeitä.*sovelluksissa ei ole analytiikkaa/s)
    expect(p).toMatch(/Tarkka sijaintisi \(.*\) lähtee laitteelta vain kahteen paikkaan: Open-Meteo/)
    expect(p).toMatch(/FlyCheck itse ei tallenna.*kolmannen osapuolen palvelut.*voivat säilyttää palvelinlokeja/s)
    expect(p).toMatch(/30 vuorokautta.*poistaa ne/s)
    expect(p).not.toMatch(/ei tallenna sijaintiasi millekään/)
    expect(p).toContain('api.flycheck.fi')
    expect(p).toMatch(/Välittäjä ei kirjaa sijaintiasi/)
    expect(p).not.toMatch(/ei ole omaa palvelinta/)
    expect(p).toMatch(/ei ole käyttäjätilejä eikä tietokantaa.*flycheck\.fi.*data\.flycheck\.fi.*Cloudflare.*välittäjä.*api\.flycheck\.fi.*kirjaamatta/s)
    expect(p).toMatch(/adsb\.lolille vain pyöristetyn pisteen, ei IP-osoitettasi/)
    expect(p).toMatch(/data\.flycheck\.fi, Cloudflare\) näkee suunnilleen/)
    expect(p).toMatch(/karttatiil.*näkee suunnilleen, mitä aluetta/s)
    expect(p).toMatch(/Aineistopalvelin.*näkee suunnilleen.*katsomasi alueen.*tarkistamiesi paikkojen alueen.*GPS-sijaintisi/s)
    expect(p).toMatch(/Flyk.*ilman sijaintiasi/s)
    expect(p).toMatch(/yhteystied.*ei tallenneta/s)
    expect(p.replace('ei evästeitä', '')).not.toMatch(/eväste|seuran linkki/i) // public app: no club link, no cookie (only "no cookies")
  })

  it('privacy (en) says the same', () => {
    lang.set('en')
    open()
    const p = screen.getByRole('region', { name: 'Privacy' }).textContent ?? ''
    expect(p).toMatch(/no accounts/i)
    expect(p).toMatch(/website flycheck\.fi counts visits with Cloudflare Web Analytics.*no cookies.*apps have no analytics/s)
    expect(p).toMatch(/Your exact position \(.*\) leaves the device only to two places: Open-Meteo/)
    expect(p).toMatch(/FlyCheck itself stores your position on no server, but third-party services.*may keep server logs/s)
    expect(p).toMatch(/up to 30 days.*removes them/s)
    expect(p).toContain('api.flycheck.fi')
    expect(p).toMatch(/relay does not log your position/)
    expect(p).not.toMatch(/no server of its own/)
    expect(p).toMatch(/no user accounts and no database.*flycheck\.fi.*data\.flycheck\.fi.*served from Cloudflare.*relay.*api\.flycheck\.fi.*without logging/s)
    expect(p).toMatch(/adsb\.lol only the rounded point, never your IP address/)
    expect(p).toMatch(/data server \(data\.flycheck\.fi, Cloudflare\) sees roughly/)
    expect(p).toMatch(/map tile.*sees roughly which area/s)
    expect(p).toMatch(/data server.*sees roughly.*the area you are viewing.*the area of the places you check.*GPS position/s)
    expect(p).toMatch(/Flyk.*without your position/s)
    expect(p).toMatch(/contact details.*never stored/s)
    expect(p.replace('no cookies', '')).not.toMatch(/cookie|club link/i)
  })

  it('links to the privacy policy: relative on the web, absolute in the app', () => {
    open()
    const a = screen.getByRole('link', { name: /Tietosuojaseloste|Privacy policy/ }) as HTMLAnchorElement
    expect(a.getAttribute('href')).toBe('/privacy/')
    cleanup()
    vi.stubEnv('VITE_APP', '1')
    try {
      open()
      const b = screen.getByRole('link', { name: /Tietosuojaseloste|Privacy policy/ }) as HTMLAnchorElement
      expect(b.getAttribute('href')).toBe('https://flycheck.fi/privacy/')
      expect(b.rel).toContain('noopener')
    } finally { vi.unstubAllEnvs() }
  })

  it('privacy link text follows the language', () => {
    lang.set('en')
    open()
    expect(screen.getByRole('link', { name: 'Privacy policy' })).toBeTruthy()
  })

  it('switching the language re-renders the sheet', async () => {
    open()
    expect(screen.getByRole('heading', { name: 'Tietoja' })).toBeTruthy()
    lang.set('en')
    await Promise.resolve()
    expect(await screen.findByRole('heading', { name: 'About' })).toBeTruthy()
  })

  it('closes', async () => {
    const onClose = vi.fn()
    render(AboutSheet, { onClose })
    await fireEvent.click(screen.getByRole('button', { name: 'Sulje' }))
    expect(onClose).toHaveBeenCalled()
  })
})
