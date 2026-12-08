/** Category table: category id -> (label, base profile). Order is the canonical display order. */
import type { Profile } from './models'
import { profileLimits } from './rules'

export const CONTROL_LINE_MAX_M = 25

const sil = (aircraft: string, massKg: number): Profile => ({
  ruleSet: 'sil16', aircraft, subcategory: null, uasClass: null, vlosException: false, massKg,
})
const open = (subcategory: 'A1' | 'A2' | 'A3', uasClass: string): Profile => ({
  ruleSet: 'open', aircraft: 'drone', subcategory, uasClass, vlosException: false, massKg: null,
})

export const CATEGORIES: Record<string, { label: string; profile: Profile }> = {
  fpv_1_5: { label: 'FPV / monikopteri ≤ 1,5 kg', profile: sil('multirotor_fpv', 1.5) },
  fpv_5: { label: 'FPV / monikopteri 1,5–5 kg', profile: sil('multirotor_fpv', 5) },
  wing_fpv_1_5: { label: 'Kiinteäsiipinen FPV ≤ 1,5 kg', profile: sil('fixed_wing_fpv', 1.5) },
  wing_fpv_5: { label: 'Kiinteäsiipinen FPV 1,5–5 kg', profile: sil('fixed_wing_fpv', 5) },
  rc_1_5: { label: 'RC-lennokki / helikopteri ≤ 1,5 kg', profile: sil('rc', 1.5) },
  rc_10: { label: 'RC-lennokki / helikopteri 1,5–10 kg', profile: sil('rc', 10) },
  free_1: { label: 'Vapaasti lentävä ≤ 1 kg', profile: sil('free_flight', 1) },
  line_3: { label: 'Siimaohjattava ≤ 3 kg', profile: sil('control_line', 3) },
  rocket_1: { label: 'Pienoisraketti ≤ 1 kg', profile: sil('rocket', 1) },
  a1_c0: { label: 'Avoin A1 · C0 / < 250 g', profile: open('A1', 'C0') },
  a1_c1: { label: 'Avoin A1 · C1', profile: open('A1', 'C1') },
  a2_c2: { label: 'Avoin A2 · C2', profile: open('A2', 'C2') },
  a3_c3: { label: 'Avoin A3 · C3 / C4 / < 25 kg', profile: open('A3', 'C3') },
}
export const FPV_CATEGORIES: ReadonlySet<string> = new Set(['fpv_1_5', 'fpv_5', 'wing_fpv_1_5', 'wing_fpv_5'])

/** Profile for a category id; FPV without a spotter gets the VLOS exception. Throws if unknown. */
export function profileOf(category: string, spotter: boolean): Profile {
  if (!Object.hasOwn(CATEGORIES, category)) throw new Error(`unknown category: ${category}`)
  const profile = CATEGORIES[category].profile
  return FPV_CATEGORIES.has(category) && !spotter ? { ...profile, vlosException: true } : { ...profile }
}

/** Largest height the profile can reach (dense or sparse); null if never allowed. */
export function nominalMaxM(profile: Profile): number | null {
  let best: number | null = null
  for (const dense of [true, false]) {
    const l = profileLimits(profile, dense)
    if (!l.allowed) continue
    const m = l.maxAglM ?? (l.lineM || CONTROL_LINE_MAX_M)
    best = best === null ? m : Math.max(best, m)
  }
  return best
}
