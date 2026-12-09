import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import LayerMenu from './LayerMenu.svelte'
import { DEFAULT_LAYER_SETTINGS } from '../lib/layerSettings'

const LABELS = [
  'UAS-vyöhykkeet', 'P/R-alueet', 'Vaara-alueet (D)', 'Varatut TSA/TRA', 'Lennonjohtoalueet (CTR)',
  'Väliaikaiset alueet', 'Ilmakuvausrajoitukset', 'Lentopaikat', 'Esteet', 'Voimalinjat', 'Asutusalueet (A3 150 m)', 'Tiheästi asutut', 'Lennätysilmoitukset', 'Liikenne', 'Näytä kaikki alueet',
]

describe('LayerMenu', () => {
  it('renders exact labels with default states', () => {
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn() })
    for (const l of LABELS) {
      const box = screen.getByLabelText(l) as HTMLInputElement
      expect(box.checked).toBe(l !== 'Näytä kaikki alueet' && l !== 'Tiheästi asutut')
    }
    expect(screen.getAllByRole('checkbox')).toHaveLength(15)
  })
  it('shows the aerial note under Ilmakuvausrajoitukset', () => {
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn() })
    const note = screen.getByText('Kartta ei sisällä kaikkia kuvauskieltokohteita')
    const row = screen.getByLabelText('Ilmakuvausrajoitukset').closest('label')!
    expect(row.nextElementSibling).toBe(note)
  })
  it('emits updated settings on toggle', async () => {
    const onChange = vi.fn()
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange, onClose: vi.fn() })
    await fireEvent.click(screen.getByLabelText('Vaara-alueet (D)'))
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_LAYER_SETTINGS, d: false })
    await fireEvent.click(screen.getByLabelText('Näytä kaikki alueet'))
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LAYER_SETTINGS, showAll: true })
  })
})

describe('LayerMenu: about', () => {
  it('has an About and licences entry', async () => {
    const onAbout = vi.fn()
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn(), onAbout })
    await fireEvent.click(screen.getByRole('button', { name: 'Tietoja ja lisenssit' }))
    expect(onAbout).toHaveBeenCalled()
  })
})

describe('LayerMenu: install', () => {
  it('no offer: no install row', () => {
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Asenna sovellus' })).toBeNull()
  })
  it('browser offer: the button opens the install dialog', async () => {
    const onInstall = vi.fn()
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn(), install: 'prompt', onInstall })
    await fireEvent.click(screen.getByRole('button', { name: 'Asenna sovellus' }))
    expect(onInstall).toHaveBeenCalled()
  })
  it('iPhone: the button shows how to add it to the home screen', async () => {
    render(LayerMenu, { settings: DEFAULT_LAYER_SETTINGS, onChange: vi.fn(), onClose: vi.fn(), install: 'ios' })
    await fireEvent.click(screen.getByRole('button', { name: 'Asenna sovellus' }))
    expect(screen.getByText(/lisää sivu kotinäytölle/)).toBeTruthy()
  })
})
