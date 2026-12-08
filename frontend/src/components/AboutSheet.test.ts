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
]
const NAMED = [/Traficom/, /Fintraffic/, /Puolustusvoimat/, /Flyk/, /Open-Meteo/, /adsb\.lol/]

describe('AboutSheet', () => {
  it.each(['fi', 'en'] as const)('lists every source with its licence (%s)', (l) => {
    lang.set(l)
    open()
    const items = sources()
    expect(items).toHaveLength(9)
    for (const [name, licence] of LICENSED) {
      const item = items.find((x) => name.test(x))
      expect(item, String(name)).toBeDefined()
      expect(item).toContain(licence)
    }
    for (const name of NAMED) {
      const item = items.find((x) => name.test(x))
      expect(item, String(name)).toBeDefined()
      // a licence or the provider's terms, never nothing
      expect(item).toMatch(/CC BY|ODbL|käyttöehdo|terms of use/)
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
    expect(p).toContain('analytiikka')
    expect(p).toMatch(/Tarkka sijaintisi lähtee laitteelta vain kahteen paikkaan: Open-Meteo/)
    expect(p).toContain('api.flycheck.fi')
    expect(p).toMatch(/Välittäjä ei kirjaa sijaintiasi/)
    expect(p).toMatch(/ei ole omaa palvelinta.*data\.flycheck\.fi.*Cloudflare.*flycheck\.fi.*Cloudflare Pages/s)
    expect(p).toMatch(/data\.flycheck\.fi, Cloudflare\) näkee suunnilleen/)
    expect(p).toMatch(/karttatiil.*näkee suunnilleen, mitä aluetta/s)
    expect(p).toMatch(/Aineistopalvelin.*näkee suunnilleen.*katsomasi alueen.*tarkistamiesi paikkojen alueen.*GPS-sijaintisi/s)
    expect(p).toMatch(/Flyk.*ilman sijaintiasi/s)
    expect(p).toMatch(/yhteystied.*ei tallenneta/s)
    expect(p).not.toMatch(/eväste|seuran linkki/i) // public app: no club link, no cookie
  })

  it('privacy (en) says the same', () => {
    lang.set('en')
    open()
    const p = screen.getByRole('region', { name: 'Privacy' }).textContent ?? ''
    expect(p).toMatch(/no accounts/i)
    expect(p).toContain('analytics')
    expect(p).toMatch(/Your exact position leaves the device only to two places: Open-Meteo/)
    expect(p).toContain('api.flycheck.fi')
    expect(p).toMatch(/relay does not log your position/)
    expect(p).toMatch(/no server of its own.*data\.flycheck\.fi.*Cloudflare.*flycheck\.fi.*Cloudflare Pages/s)
    expect(p).toMatch(/data server \(data\.flycheck\.fi, Cloudflare\) sees roughly/)
    expect(p).toMatch(/map tile.*sees roughly which area/s)
    expect(p).toMatch(/data server.*sees roughly.*the area you are viewing.*the area of the places you check.*GPS position/s)
    expect(p).toMatch(/Flyk.*without your position/s)
    expect(p).toMatch(/contact details.*never stored/s)
    expect(p).not.toMatch(/cookie|club link/i)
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
