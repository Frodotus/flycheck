import { get } from 'svelte/store'
import { describe, expect, it } from 'vitest'
import { availableBasemaps, createPrefs, effectiveTheme, safeStorage } from './prefs'

function env(stored: Record<string, string> = {}, dark = true) {
  const store = new Map(Object.entries(stored))
  let listener: ((e: { matches: boolean }) => void) | null = null
  const mq = { matches: dark, addEventListener: (_: string, f: (e: { matches: boolean }) => void) => { listener = f } }
  const root = { dataset: {} as Record<string, string> }
  return {
    store, root, flip: (d: boolean) => { mq.matches = d; listener?.({ matches: d }) },
    deps: {
      storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      matchMedia: () => mq, root,
    },
  }
}

describe('prefs', () => {
  it('defaults: auto theme, street map; garbage is ignored', () => {
    const p = createPrefs(env({ 'flycheck.theme': 'purple', 'flycheck.basemap': 'moon' }).deps, true)
    expect([get(p.theme), get(p.basemap)]).toEqual(['auto', 'street'])
  })
  it('auto follows the phone, live; the html element carries the effective theme', () => {
    const e = env({}, true)
    const p = createPrefs(e.deps, true)
    expect([get(p.effective), e.root.dataset.theme]).toEqual(['dark', 'dark'])
    e.flip(false)
    expect([get(p.effective), e.root.dataset.theme]).toEqual(['light', 'light'])
  })
  it('a fixed theme ignores the phone and is remembered', () => {
    const e = env({}, true)
    const p = createPrefs(e.deps, true)
    p.setTheme('light')
    e.flip(true)
    expect([get(p.effective), e.store.get('flycheck.theme')]).toEqual(['light', 'light'])
  })
  it('base map is remembered; a stored MML map without a key falls back to the street map', () => {
    const e = env({ 'flycheck.basemap': 'topo' })
    expect(get(createPrefs(e.deps, false).basemap)).toBe('street')
    const p = createPrefs(e.deps, true)
    expect(get(p.basemap)).toBe('topo')
    p.setBasemap('aerial')
    expect(e.store.get('flycheck.basemap')).toBe('aerial')
  })
  it('effectiveTheme and availableBasemaps', () => {
    expect([effectiveTheme('auto', true), effectiveTheme('auto', false), effectiveTheme('light', true)]).toEqual(['dark', 'light', 'light'])
    expect(availableBasemaps(false)).toEqual(['street'])
    expect(availableBasemaps(true)).toEqual(['street', 'topo', 'aerial'])
  })
})

describe('prefs: hostile environments', () => {
  it('storage that throws on every call: defaults, and setting still works for the session', () => {
    const bad = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('SecurityError') } }
    const e = env()
    const p = createPrefs({ ...e.deps, storage: bad }, true)
    p.setBasemap('topo')
    expect([get(p.theme), get(p.basemap)]).toEqual(['auto', 'topo'])
  })
  it('old Safari MediaQueryList (addListener only) still follows the phone', () => {
    let l: ((e: { matches: boolean }) => void) | null = null
    const mq = { matches: true, addListener: (f: (e: { matches: boolean }) => void) => { l = f } }
    const e = env()
    const p = createPrefs({ ...e.deps, matchMedia: () => mq as never }, true)
    l!({ matches: false })
    expect(get(p.effective)).toBe('light')
  })
  it('safeStorage: a window whose localStorage getter throws gives a working in-memory store', () => {
    const w = {} as Window
    Object.defineProperty(w, 'localStorage', { get() { throw new Error('SecurityError') } })
    const s = safeStorage(w)
    s.setItem('k', 'v')
    expect(s.getItem('k')).toBe('v')
  })
})
