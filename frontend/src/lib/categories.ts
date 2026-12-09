// Category table (mirrors lennatys/categories.py: ids, labels, canonical order) and
// the stored selection (categories + spotter). Verdicts are never computed here.
import { loadProfile } from './profile'
import type { Profile } from './types'

export const CATEGORY_LABELS: Record<string, string> = {
  fpv_1_5: 'FPV / monikopteri ≤ 1,5 kg',
  fpv_5: 'FPV / monikopteri 1,5–5 kg',
  wing_fpv_1_5: 'Kiinteäsiipinen FPV ≤ 1,5 kg',
  wing_fpv_5: 'Kiinteäsiipinen FPV 1,5–5 kg',
  rc_1_5: 'RC-lennokki / helikopteri ≤ 1,5 kg',
  rc_10: 'RC-lennokki / helikopteri 1,5–10 kg',
  free_1: 'Vapaasti lentävä ≤ 1 kg',
  line_3: 'Siimaohjattava ≤ 3 kg',
  rocket_1: 'Pienoisraketti ≤ 1 kg',
  a1_c0: 'Avoin A1 · C0 / < 250 g',
  a1_c1: 'Avoin A1 · C1',
  a2_c2: 'Avoin A2 · C2',
  a3_c3: 'Avoin A3 · C3 / C4 / < 25 kg',
}

/** Canonical display order (SIL16 first). */
/** Short chip names (top panel). */
/** Finnish (reference) wording; the language-aware ones are in i18n.ts (`categoryLabel`, `categoryShort`). */
export const CATEGORY_SHORT: Record<string, string> = {
  fpv_1_5: 'FPV ≤1,5', fpv_5: 'FPV 1,5–5', wing_fpv_1_5: 'Siipi-FPV ≤1,5', wing_fpv_5: 'Siipi-FPV 1,5–5',
  rc_1_5: 'RC ≤1,5', rc_10: 'RC 1,5–10', free_1: 'Vapaa ≤1', line_3: 'Siima ≤3', rocket_1: 'Raketti ≤1',
  a1_c0: 'A1 C0', a1_c1: 'A1 C1', a2_c2: 'A2', a3_c3: 'A3',
}

export const CATEGORY_IDS: readonly string[] = Object.keys(CATEGORY_LABELS)
export const FPV_CATEGORIES: Set<string> = new Set(['fpv_1_5', 'fpv_5', 'wing_fpv_1_5', 'wing_fpv_5'])

const CATEGORIES_KEY = 'lennatys.categories'
const SPOTTER_KEY = 'lennatys.spotter'
/** New users (and unmappable old profiles): A1 and A3; no A2 or SIL16 type until chosen. */
const DEFAULT_CATEGORIES = ['a1_c0', 'a1_c1', 'a3_c3']

/** [lower-mass category, upper-mass category, lower bound kg] per SIL16 aircraft. */
const SIL16_MAP: Record<string, [string, string | null, number]> = {
  multirotor_fpv: ['fpv_1_5', 'fpv_5', 1.5],
  fixed_wing_fpv: ['wing_fpv_1_5', 'wing_fpv_5', 1.5],
  rc: ['rc_1_5', 'rc_10', 1.5],
  free_flight: ['free_1', null, 1],
  control_line: ['line_3', null, 3],
  rocket: ['rocket_1', null, 1],
}

/** One-time migration of the old single profile to a category list (spec §9.7). */
export function migrateFromProfile(p: Profile | null): string[] {
  if (!p) return [...DEFAULT_CATEGORIES]
  if (p.rule_set === 'sil16') {
    const m = SIL16_MAP[p.aircraft]
    if (!m) return [...DEFAULT_CATEGORIES]
    const [lower, upper, bound] = m
    return [upper && p.mass_kg != null && p.mass_kg > bound ? upper : lower]
  }
  if (p.rule_set === 'open') {
    if (p.subcategory === 'A2') return ['a2_c2']
    if (p.subcategory === 'A3') return ['a3_c3']
    if (p.subcategory === 'A1') return [p.uas_class === 'C1' ? 'a1_c1' : 'a1_c0']
  }
  return [...DEFAULT_CATEGORIES]
}

/** Known ids only, de-duplicated, in canonical order. */
export function normalizeCategories(ids: unknown): string[] {
  if (!Array.isArray(ids)) return []
  return CATEGORY_IDS.filter((id) => ids.includes(id))
}

function legacyProfile(): Profile | null {
  try {
    return localStorage.getItem('lennatys.profile') ? loadProfile() : null
  } catch {
    return null
  }
}

export function saveCategories(ids: string[]): void {
  try {
    localStorage.setItem(CATEGORIES_KEY, JSON.stringify(normalizeCategories(ids)))
  } catch {
    // storage blocked: keep the choice for this session only
  }
}

/** Stored categories; absent / garbage / all unknown → migrated from the old profile. Never empty. */
export function loadCategories(): string[] {
  try {
    const raw = localStorage.getItem(CATEGORIES_KEY)
    if (raw) {
      const ids = normalizeCategories(JSON.parse(raw))
      if (ids.length) return ids
    }
  } catch {
    // fall through to migration
  }
  const ids = migrateFromProfile(legacyProfile())
  saveCategories(ids)
  return ids
}

/**
 * Stored spotter flag; default true. First load after the migration: a legacy profile that had
 * "no observer" (vlos_exception) carries over as spotter off, and is saved.
 */
export function loadSpotter(): boolean {
  try {
    const raw = localStorage.getItem(SPOTTER_KEY)
    if (raw != null) return raw !== 'false'
    if (legacyProfile()?.vlos_exception === true) {
      saveSpotter(false)
      return false
    }
    return true
  } catch {
    return true
  }
}

export function saveSpotter(b: boolean): void {
  try {
    localStorage.setItem(SPOTTER_KEY, String(b))
  } catch {
    // keep for this session only
  }
}
