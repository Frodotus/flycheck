import type { Limits, Profile } from './models'
import type { Reason } from './reasons'

type Row = [boolean, number | null, number | null] // allowed, max_agl_m, max_kg

// aircraft -> [dense, elsewhere]
const SIL16: Record<string, [Row, Row]> = {
  free_flight: [[true, 120, 1.0], [true, 300, 1.0]],
  control_line: [[true, null, 3.0], [true, null, 3.0]],
  rc: [[true, 120, 1.5], [true, 300, 10.0]],
  multirotor_fpv: [[true, 120, 1.5], [true, 120, 5.0]],
  fixed_wing_fpv: [[true, 120, 1.5], [true, 120, 5.0]],
  rocket: [[false, null, null], [true, 300, 1.0]],
}
const FPV = new Set(['multirotor_fpv', 'fixed_wing_fpv'])
const LINE_M: Record<string, number> = { control_line: 25 }
export const FPV_OBSERVER_ABOVE_M = 50
const rc = (code: string): Reason => ({ code, params: {} })

export const OPEN_MAX_AGL_M = 120
const OPEN_CLASS_KG: Record<string, number> = {
  C0: 0.25, C1: 0.9, C2: 4.0, C3: 25.0, C4: 25.0, legacy25kg: 25.0, legacy250: 0.25,
}
const OPEN_SUBCATEGORY_CLASSES: Record<string, string[]> = {
  A1: ['C0', 'C1', 'legacy250'],
  A2: ['C2'],
  A3: ['C3', 'C4', 'legacy25kg'],
}
export const MAX_MASS_KG = 150

export function validateProfile(p: Profile): void {
  if (p.massKg != null) {
    if (p.ruleSet !== 'sil16') throw new Error('mass_kg is only for SIL16 (open category: the C class sets the mass)')
    if (!(p.massKg > 0 && p.massKg <= MAX_MASS_KG)) throw new Error(`mass_kg must be > 0 and ≤ ${MAX_MASS_KG}`)
  }
  if (p.vlosException && !(p.ruleSet === 'sil16' && FPV.has(p.aircraft))) {
    throw new Error('vlos_exception is only for SIL16 FPV aircraft')
  }
  if (p.ruleSet === 'sil16') {
    if (!Object.hasOwn(SIL16, p.aircraft)) throw new Error(`unknown SIL16 aircraft: ${p.aircraft}`)
  } else if (p.ruleSet === 'open') {
    if (p.aircraft !== 'drone') throw new Error("open category requires aircraft 'drone'")
    if (p.subcategory == null || !Object.hasOwn(OPEN_SUBCATEGORY_CLASSES, p.subcategory)) {
      throw new Error('open category requires subcategory A1, A2 or A3')
    }
    if (p.uasClass == null || !OPEN_SUBCATEGORY_CLASSES[p.subcategory].includes(p.uasClass)) {
      throw new Error(`class ${p.uasClass} not valid for ${p.subcategory}`)
    }
  } else {
    throw new Error(`unknown rule set: ${p.ruleSet}`)
  }
}

export function profileLimits(p: Profile, dense: boolean): Limits {
  validateProfile(p)
  if (p.ruleSet === 'sil16') {
    const [allowed, agl, kg] = SIL16[p.aircraft][dense ? 0 : 1]
    if (p.vlosException) {
      // no observer: stay at or below the observer limit
      return {
        allowed, maxAglM: agl == null ? null : Math.min(agl, FPV_OBSERVER_ABOVE_M), maxKg: kg,
        observerAboveM: null, lineM: null, noteReasons: [rc('vlos_exception_note')], notAllowedReason: null,
      }
    }
    return {
      allowed, maxAglM: agl, maxKg: kg,
      observerAboveM: FPV.has(p.aircraft) ? FPV_OBSERVER_ABOVE_M : null,
      lineM: LINE_M[p.aircraft] ?? null,
      noteReasons: [], notAllowedReason: null,
    }
  }
  const kg = OPEN_CLASS_KG[p.uasClass as string]
  if (p.subcategory === 'A3' && dense) {
    // A3 must stay 150 m from built-up areas; a dense 1 km cell (>= 800 residents) counts as one.
    return {
      allowed: false, maxAglM: null, maxKg: kg, observerAboveM: null, lineM: null,
      noteReasons: [], notAllowedReason: rc('a3_dense'),
    }
  }
  const notes = p.subcategory === 'A2' ? [rc('a2_note')] : p.subcategory === 'A3' ? [rc('a3_note')] : []
  return {
    allowed: true, maxAglM: OPEN_MAX_AGL_M, maxKg: kg, observerAboveM: null, lineM: null,
    noteReasons: notes, notAllowedReason: null,
  }
}
