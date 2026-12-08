import type { Profile } from './types'

export const SIL16_AIRCRAFT: Record<string, string> = {
  free_flight: 'Vapaasti lentävä',
  control_line: 'Siimaohjattava',
  rc: 'Radio-ohjattu lennokki/helikopteri',
  multirotor_fpv: 'Monikopteri / FPV',
  fixed_wing_fpv: 'Kiinteäsiipinen FPV',
  rocket: 'Pienoisraketti',
}

export const OPEN_CLASSES: Record<'A1' | 'A2' | 'A3', string[]> = {
  A1: ['C0', 'C1', 'legacy250'],
  A2: ['C2'],
  A3: ['C3', 'C4', 'legacy25kg'],
}

const CLASS_LABELS: Record<string, string> = {
  legacy250: 'Vanha < 250 g',
  legacy25kg: 'Vanha < 25 kg',
}

export const FPV_AIRCRAFT = new Set(['multirotor_fpv', 'fixed_wing_fpv'])
export const VLOS_EXCEPTION_MAX_M = 50

export const MAX_MASS_KG = 150

/** Parse a weight typed by the user ("1,5" or "1.5"). Blank → null (no weight);
 *  unparseable or outside (0, 150] → undefined. */
export function parseMass(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.')
  if (t === '') return null
  const v = Number(t)
  return Number.isFinite(v) && v > 0 && v <= MAX_MASS_KG ? v : undefined
}

const kgText = (v: number) => String(Math.round(v * 100) / 100).replace('.', ',')

/** SIL16 profile with only the optional fields that are set. */
export function silProfile(aircraft: string, vlosException = false, mass: number | null = null): Profile {
  const p: Profile = { rule_set: 'sil16', aircraft }
  if (vlosException && FPV_AIRCRAFT.has(aircraft)) p.vlos_exception = true
  if (mass != null) p.mass_kg = mass
  return p
}

export const classLabel = (cls: string): string => CLASS_LABELS[cls] ?? cls

export const DEFAULT_PROFILE: Profile = { rule_set: 'sil16', aircraft: 'multirotor_fpv' }
const KEY = 'lennatys.profile'

export function validProfile(p: unknown): p is Profile {
  if (!p || typeof p !== 'object') return false
  const x = p as Profile
  if (x.vlos_exception != null && typeof x.vlos_exception !== 'boolean') return false
  if (x.vlos_exception && !(x.rule_set === 'sil16' && FPV_AIRCRAFT.has(x.aircraft))) return false
  if (x.mass_kg != null) {
    if (x.rule_set !== 'sil16' || typeof x.mass_kg !== 'number') return false
    if (!(x.mass_kg > 0 && x.mass_kg <= MAX_MASS_KG)) return false
  }
  if (x.rule_set === 'sil16') {
    return (
      Object.hasOwn(SIL16_AIRCRAFT, x.aircraft) && x.subcategory == null && x.uas_class == null
    )
  }
  if (x.rule_set === 'open') {
    if (x.aircraft !== 'drone' || !x.subcategory || !Object.hasOwn(OPEN_CLASSES, x.subcategory))
      return false
    return !!x.uas_class && OPEN_CLASSES[x.subcategory].includes(x.uas_class)
  }
  return false
}

export function profileLabel(p: Profile): string {
  if (p.rule_set === 'sil16')
    return `SIL16 · ${SIL16_AIRCRAFT[p.aircraft] ?? p.aircraft}${p.vlos_exception ? ' · ilman tarkkailijaa' : ''}` +
      (p.mass_kg != null ? ` · ${kgText(p.mass_kg)} kg` : '')
  return `Avoin ${p.subcategory ?? ''} · ${classLabel(p.uas_class ?? '')}`
}

export function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw)
      if (validProfile(p)) return p
    }
  } catch {
    // fall through to default
  }
  return { ...DEFAULT_PROFILE }
}

export function saveProfile(p: Profile): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    // storage full/blocked (e.g. private mode): keep the choice for this session only
  }
}

const SIL16_NOMINAL_MAX_M: Record<string, number> = {
  free_flight: 300, control_line: 25, rc: 300, multirotor_fpv: 120, fixed_wing_fpv: 120, rocket: 300,
}

/** Profile's nominal max altitude (m AGL): larger of its dense/elsewhere limits. Drives map floor filtering. */
export function profileNominalMax(p: Profile): number {
  if (p.rule_set === 'open') return 120
  if (p.vlos_exception) return VLOS_EXCEPTION_MAX_M
  return SIL16_NOMINAL_MAX_M[p.aircraft] ?? 120
}
