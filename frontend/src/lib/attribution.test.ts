import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fadeAttribution, ATTRIB_FADE_MS } from './attribution'

function mapRoot() {
  const root = document.createElement('div')
  root.innerHTML = '<canvas></canvas><div class="maplibregl-ctrl maplibregl-ctrl-attrib">© OpenStreetMap contributors</div>'
  return { root, attrib: () => root.querySelector('.maplibregl-ctrl-attrib')! }
}

describe('fadeAttribution (OSMF guidelines: shown on load, may fade on map interaction or after five seconds)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows the credits at first, fades them after five seconds', () => {
    const { root, attrib } = mapRoot()
    fadeAttribution(root)
    expect(ATTRIB_FADE_MS).toBe(5000)
    vi.advanceTimersByTime(4999)
    expect(attrib().classList.contains('faded')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(attrib().classList.contains('faded')).toBe(true)
  })

  it('fades them at once on the first touch or scroll of the map', () => {
    for (const ev of ['pointerdown', 'wheel']) {
      const { root, attrib } = mapRoot()
      fadeAttribution(root)
      root.querySelector('canvas')!.dispatchEvent(new Event(ev, { bubbles: true }))
      expect(attrib().classList.contains('faded')).toBe(true)
    }
  })

  it('the returned cleanup cancels a pending fade', () => {
    const { root, attrib } = mapRoot()
    const stop = fadeAttribution(root)
    stop()
    vi.advanceTimersByTime(10000)
    root.dispatchEvent(new Event('pointerdown'))
    expect(attrib().classList.contains('faded')).toBe(false)
  })
})
