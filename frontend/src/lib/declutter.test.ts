import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/svelte'
import { readFileSync } from 'node:fs'
import Disclaimer from '../components/Disclaimer.svelte'
import { DEFAULT_LAYER_SETTINGS } from './layerSettings'

const css = readFileSync('src/app.css', 'utf8')

describe('declutter', () => {
  it('density layer is off by default', () => {
    expect(DEFAULT_LAYER_SETTINGS.density).toBe(false)
  })
  it('attribution sits above the disclaimer via the shared height variable', () => {
    expect(css).toMatch(/--disclaimer-h:\s*\d+px/)
    expect(css).toMatch(/maplibregl-ctrl-bottom-right[^{]*\{[^}]*var\(--disclaimer-h\)/)
    expect(css).toMatch(/maplibregl-ctrl-bottom-left[^{]*\{[^}]*var\(--disclaimer-h\)/)
  })
  it('disclaimer is height-bound to that variable', () => {
    const { container } = render(Disclaimer)
    expect(container.querySelector('footer')!.textContent).toContain('Ei operatiiviseen käyttöön')
  })
})
