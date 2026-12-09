import { fireEvent, render, screen } from '@testing-library/svelte'
import { get } from 'svelte/store'
import { describe, expect, it, vi } from 'vitest'
import MainMenu from './MainMenu.svelte'
import { lang, setLang } from '../lib/i18n'

const base = () => ({ theme: 'auto' as const, onTheme: vi.fn(), onClose: vi.fn(), onAbout: vi.fn() })

describe('MainMenu', () => {
  it('theme choice: Auto / Tumma / Vaalea, the current one checked', async () => {
    const p = { ...base(), theme: 'dark' as const }
    render(MainMenu, p)
    const group = screen.getByRole('radiogroup', { name: 'Teema' })
    const radios = Array.from(group.querySelectorAll('[role=radio]')).map((b) => [b.textContent?.trim(), b.getAttribute('aria-checked')])
    expect(radios).toEqual([['Auto', 'false'], ['Tumma', 'true'], ['Vaalea', 'false']])
    await fireEvent.click(screen.getByRole('radio', { name: 'Vaalea' }))
    expect(p.onTheme).toHaveBeenCalledWith('light')
  })
  it('language choice switches the language', async () => {
    render(MainMenu, base())
    await fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    expect(get(lang)).toBe('en')
    setLang('fi')
  })
  it('About and privacy opens the about sheet', async () => {
    const p = base()
    render(MainMenu, p)
    await fireEvent.click(screen.getByRole('button', { name: 'Tietoja ja tietosuoja' }))
    expect(p.onAbout).toHaveBeenCalled()
  })
  it('install: no row without an offer; offer opens the dialog; iPhone shows the hint', async () => {
    const r = render(MainMenu, base())
    expect(screen.queryByRole('button', { name: 'Asenna sovellus' })).toBeNull()
    r.unmount()
    const onInstall = vi.fn()
    const r2 = render(MainMenu, { ...base(), install: 'prompt', onInstall })
    await fireEvent.click(screen.getByRole('button', { name: 'Asenna sovellus' }))
    expect(onInstall).toHaveBeenCalled()
    r2.unmount()
    render(MainMenu, { ...base(), install: 'ios' })
    await fireEvent.click(screen.getByRole('button', { name: 'Asenna sovellus' }))
    expect(screen.getByText(/lisää sivu kotinäytölle/)).toBeTruthy()
  })
  it('install on Android without an offer: the button shows the browser-menu hint', async () => {
    const onInstall = vi.fn()
    render(MainMenu, { ...base(), install: 'android', onInstall })
    await fireEvent.click(screen.getByRole('button', { name: 'Asenna sovellus' }))
    expect(onInstall).not.toHaveBeenCalled()
    expect(screen.getByText(/⋮-valikko.*Asenna sovellus.*Avaa sovelluksessa/)).toBeTruthy()
  })
  it('holds no map layers', () => {
    render(MainMenu, base())
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })
})
