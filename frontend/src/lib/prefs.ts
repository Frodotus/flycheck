// User preferences: colour theme and base map, remembered in localStorage.
import { derived, writable, type Readable } from 'svelte/store'

export type ThemePref = 'auto' | 'dark' | 'light'
export type Theme = 'dark' | 'light'
export type Basemap = 'street' | 'topo' | 'aerial'

const THEME_KEY = 'flycheck.theme'
const BASEMAP_KEY = 'flycheck.basemap'
const THEMES: ThemePref[] = ['auto', 'dark', 'light']
const BASEMAPS: Basemap[] = ['street', 'topo', 'aerial']

export function effectiveTheme(pref: ThemePref, prefersDark: boolean): Theme {
  return pref === 'auto' ? (prefersDark ? 'dark' : 'light') : pref
}

/** MML maps need an API key; without one only the street map is offered. */
export function availableBasemaps(hasKey: boolean): Basemap[] {
  return hasKey ? BASEMAPS : ['street']
}

type MediaListener = (e: { matches: boolean }) => void
interface MediaLike {
  matches: boolean
  addEventListener?(type: 'change', f: MediaListener): void
  /** Safari < 14 */
  addListener?(f: MediaListener): void
}
export interface PrefsDeps {
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void }
  matchMedia: (q: string) => MediaLike
  root: { dataset: Record<string, string | undefined> }
}

export interface Prefs {
  theme: Readable<ThemePref>
  effective: Readable<Theme>
  basemap: Readable<Basemap>
  setTheme(t: ThemePref): void
  setBasemap(b: Basemap): void
}

function read<T extends string>(deps: PrefsDeps, key: string, allowed: readonly T[], fallback: T): T {
  let v: string | null = null
  try { v = deps.storage.getItem(key) } catch { /* private mode */ }
  return allowed.includes(v as T) ? (v as T) : fallback
}
function write(deps: PrefsDeps, key: string, v: string) {
  try { deps.storage.setItem(key, v) } catch { /* private mode */ }
}

export function createPrefs(deps: PrefsDeps, hasMmlKey: boolean): Prefs {
  const mq = deps.matchMedia('(prefers-color-scheme: dark)')
  const dark = writable(mq.matches)
  const follow: MediaListener = (e) => dark.set(e.matches)
  if (mq.addEventListener) mq.addEventListener('change', follow)
  else mq.addListener?.(follow)
  const theme = writable(read(deps, THEME_KEY, THEMES, 'auto'))
  const basemap = writable(read(deps, BASEMAP_KEY, availableBasemaps(hasMmlKey), 'street'))
  const effective = derived([theme, dark], ([t, d]) => effectiveTheme(t, d))
  effective.subscribe((t) => { deps.root.dataset.theme = t })
  return {
    theme, effective, basemap,
    setTheme(t) { theme.set(t); write(deps, THEME_KEY, t) },
    setBasemap(b) { basemap.set(b); write(deps, BASEMAP_KEY, b) },
  }
}

export const MML_KEY: string = (import.meta.env.VITE_MML_KEY as string | undefined) ?? ''

const noMedia: MediaLike = { matches: true }

/** window.localStorage, or an in-memory stand-in when merely touching it throws (storage blocked). */
export function safeStorage(w: Window): PrefsDeps['storage'] {
  try {
    const s = w.localStorage
    if (s) return s
  } catch { /* SecurityError */ }
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

export const prefs: Prefs = createPrefs(
  {
    storage: safeStorage(window),
    matchMedia: (q) => (typeof window.matchMedia === 'function' ? window.matchMedia(q) : noMedia),
    root: document.documentElement,
  },
  MML_KEY !== '',
)
