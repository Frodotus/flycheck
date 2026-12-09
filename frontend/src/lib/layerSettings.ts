export interface LayerSettings {
  uas: boolean
  pr: boolean
  d: boolean
  tsa: boolean
  ctr: boolean
  temporary: boolean
  aerial: boolean
  aerodromes: boolean
  obstacles: boolean
  powerlines: boolean
  landuse: boolean
  density: boolean
  announcements: boolean
  traffic: boolean
  showAll: boolean
}

export const KEY = 'lennatys.layers'

export const DEFAULT_LAYER_SETTINGS: LayerSettings = {
  uas: true, pr: true, d: true, tsa: true, ctr: true,
  temporary: true, aerial: true, aerodromes: true, obstacles: true, powerlines: true, landuse: true,
  density: false, announcements: true, traffic: true, showAll: false,
}

/** Menu rows in display order; labels are fixed by design.md §13/§14. */
/** Layer menu sections (i18n key `layers.group.<id>`); showAll sits below them. */
export const LAYER_GROUPS: Array<['air' | 'ground' | 'flights', Array<keyof LayerSettings>]> = [
  ['air', ['uas', 'pr', 'd', 'tsa', 'ctr', 'temporary']],
  ['ground', ['aerodromes', 'obstacles', 'powerlines', 'landuse', 'density', 'aerial']],
  ['flights', ['announcements', 'traffic']],
]

export const LAYER_LABELS: Array<[keyof LayerSettings, string]> = [
  ['uas', 'UAS-vyöhykkeet'],
  ['pr', 'P/R-alueet'],
  ['d', 'Vaara-alueet (D)'],
  ['tsa', 'Varatut TSA/TRA'],
  ['ctr', 'Lennonjohtoalueet (CTR)'],
  ['temporary', 'Väliaikaiset alueet'],
  ['aerial', 'Ilmakuvausrajoitukset'],
  ['aerodromes', 'Lentopaikat'],
  ['obstacles', 'Esteet'],
  ['powerlines', 'Voimalinjat'],
  ['landuse', 'Asutusalueet (A3 150 m)'],
  ['density', 'Tiheästi asutut'],
  ['announcements', 'Lennätysilmoitukset'],
  ['traffic', 'Liikenne'],
  ['showAll', 'Näytä myös korkeutesi yläpuolella olevat alueet'],
]

export function loadLayerSettings(): LayerSettings {
  const out = { ...DEFAULT_LAYER_SETTINGS }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return out
    const p = JSON.parse(raw)
    if (!p || typeof p !== 'object' || Array.isArray(p)) return out
    for (const k of Object.keys(out) as Array<keyof LayerSettings>) {
      if (typeof p[k] === 'boolean') out[k] = p[k]
    }
  } catch {
    // garbage or storage unavailable: defaults
  }
  return out
}

export function saveLayerSettings(s: LayerSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    // storage unavailable: choice just isn't persisted
  }
}
