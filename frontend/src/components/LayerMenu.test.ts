import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import LayerMenu from './LayerMenu.svelte'
import { DEFAULT_LAYER_SETTINGS } from '../lib/layerSettings'

const SHOW_ALL = 'Näytä myös korkeutesi yläpuolella olevat alueet'
const GROUPS: [string, string[]][] = [
  ['Ilmatila', ['UAS-vyöhykkeet', 'P/R-alueet', 'Vaara-alueet (D)', 'Varatut TSA/TRA', 'Lennonjohtoalueet (CTR)', 'Väliaikaiset alueet']],
  ['Maassa', ['Lentopaikat', 'Esteet', 'Voimalinjat', 'Asutusalueet (A3 150 m)', 'Tiheästi asutut', 'Ilmakuvausrajoitukset']],
  ['Lennot', ['Lennätysilmoitukset', 'Liikenne']],
]
const base = (more = {}) => ({
  settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn(),
  basemap: 'street' as const, basemaps: ['street', 'topo', 'aerial'] as const, onBasemap: vi.fn(), ...more,
})

describe('LayerMenu', () => {
  it('layers sit under three group headings, in order, with default states', () => {
    render(LayerMenu, base())
    for (const [heading, labels] of GROUPS) {
      const section = screen.getByRole('group', { name: heading })
      const inside = Array.from(section.querySelectorAll('label')).map((l) => l.textContent?.trim())
      expect(inside).toEqual(labels)
      for (const l of labels) {
        expect((screen.getByLabelText(l) as HTMLInputElement).checked).toBe(l !== 'Tiheästi asutut')
      }
    }
    expect((screen.getByLabelText(SHOW_ALL) as HTMLInputElement).checked).toBe(false)
    expect(screen.getAllByRole('checkbox')).toHaveLength(15)
  })
  it('shows the aerial note right under Ilmakuvausrajoitukset', () => {
    render(LayerMenu, base())
    const row = screen.getByLabelText('Ilmakuvausrajoitukset').closest('label')!
    expect(row.nextElementSibling?.textContent).toBe('Kartta ei sisällä kaikkia kuvauskieltokohteita')
  })
  it('emits updated settings on toggle', async () => {
    const p = base()
    render(LayerMenu, p)
    await fireEvent.click(screen.getByLabelText('Vaara-alueet (D)'))
    expect(p.onChange).toHaveBeenCalledWith({ ...DEFAULT_LAYER_SETTINGS, d: false })
    await fireEvent.click(screen.getByLabelText(SHOW_ALL))
    expect(p.onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LAYER_SETTINGS, showAll: true })
  })
  it('base map choice on top: the offered maps, the current one checked', async () => {
    const p = base({ basemap: 'topo' })
    render(LayerMenu, p)
    const group = screen.getByRole('radiogroup', { name: 'Taustakartta' })
    const radios = Array.from(group.querySelectorAll('[role=radio]')).map((b) => [b.textContent?.trim(), b.getAttribute('aria-checked')])
    expect(radios).toEqual([['Katukartta', 'false'], ['Maastokartta', 'true'], ['Ilmakuva', 'false']])
    await fireEvent.click(screen.getByRole('radio', { name: 'Ilmakuva' }))
    expect(p.onBasemap).toHaveBeenCalledWith('aerial')
  })
  it('only the street map available: no base map choice', () => {
    render(LayerMenu, base({ basemaps: ['street'] }))
    expect(screen.queryByRole('radiogroup', { name: 'Taustakartta' })).toBeNull()
  })
  it('holds only map things: no language, about or install', () => {
    render(LayerMenu, base())
    expect(screen.queryByRole('radiogroup', { name: 'Kieli' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Tietoja/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Asenna sovellus' })).toBeNull()
  })
})
