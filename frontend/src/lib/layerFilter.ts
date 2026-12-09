// Pure MapLibre filter expressions implementing design.md §13 (smart filtering).
// Features carry flattened `floor_m` / `floor_ref` (see flattenFloor in layers.ts).
import type { LayerSettings } from './layerSettings'

type Expr = unknown[]
export const MSL_ALLOWANCE_M = 300

const kind: Expr = ['get', 'kind']
const NONE: Expr = ['==', kind, '__none__']

/** True when the area's floor does not exceed the profile max (null max: never hides). */
export function floorOk(max: number | null): Expr | null {
  if (max == null || !Number.isFinite(max)) return null
  const floor: Expr = ['coalesce', ['get', 'floor_m'], 0]
  return [
    'case',
    ['==', ['get', 'floor_ref'], 'MSL'], ['<=', ['-', floor, MSL_ALLOWANCE_M], max],
    ['<=', floor, max],
  ]
}

const all = (...p: Array<Expr | null>): Expr => {
  const parts = p.filter((x): x is Expr => x !== null)
  return parts.length === 1 ? parts[0] : ['all', ...parts]
}

/** TSA that is not confirmed active: drawn faint and dashed. */
export const FAINT_TSA: Expr = ['all', ['==', kind, 'TSA'], ['!=', ['get', 'reservation'], 'active']]
/** Restricted area the live feed reports inactive: drawn faint and dashed, never hidden. */
const INACTIVE_R: Expr = ['all', ['==', kind, 'R'], ['==', ['get', 'reservation'], 'inactive']]
/** Dashed outline: unconfirmed TSA or inactive R. */
export const DASHED_AREA: Expr = ['any', FAINT_TSA, INACTIVE_R]
/** Features drawn faint (D, unconfirmed TSA, inactive R). */
export const FAINT: Expr = ['any', ['==', kind, 'D'], DASHED_AREA]

/** Visibility filter for the airspace source. */
export function airspaceVisible(s: LayerSettings, max: number | null): Expr {
  const fl = s.showAll ? null : floorOk(max)
  const clauses: Expr[] = []
  if (s.pr) clauses.push(all(['in', kind, ['literal', ['P', 'R']]]))
  if (s.d) clauses.push(all(['==', kind, 'D'], fl))
  if (s.tsa) {
    // inactive TSA hidden; unknown/becoming stay (faint) so a stale feed never hides one
    clauses.push(all(['==', kind, 'TSA'], s.showAll ? null : ['!=', ['get', 'reservation'], 'inactive'], fl))
  }
  if (s.ctr) clauses.push(all(['==', kind, 'CTR'], fl))
  if (s.showAll) clauses.push(['==', kind, 'RMZ'])
  return clauses.length ? ['any', ...clauses] : NONE
}

/** UAS zones: a restrictive/prohibiting zone whose AGL floor is at or above the profile max
 *  is hidden (you may fly up to its floor, so it does not restrict you). MSL floors and
 *  allowing zones are always shown. */
export function uasVisible(s: LayerSettings, max: number | null = null): Expr {
  if (!s.uas) return NONE
  if (s.showAll || max == null || !Number.isFinite(max)) return ['has', 'kind']
  return ['!', ['all',
    ['match', kind, ['UAS_RESTRICTIVE', 'UAS_PROHIBITING'], true, false],
    ['==', ['get', 'floor_ref'], 'AGL'],
    ['>=', ['coalesce', ['get', 'floor_m'], 0], max],
  ]]
}

/** Temporary-area `activity` ("active" | "becoming" | "unknown" | "inactive" | "unreadable");
 *  features without it (older backend) fall back to the `active` / `becomingActive` booleans. */
const ACTIVITY: Expr = ['coalesce', ['get', 'activity'], ['case',
  ['==', ['get', 'active'], true], 'active',
  ['==', ['get', 'becomingActive'], true], 'becoming',
  'inactive']]
const activityIn = (...v: string[]): Expr => ['match', ACTIVITY, v, true, false]
/** Possibly active: unknown activity and unreadable hulls are drawn like active (never hidden). */
const ACTIVE_LIKE: Expr = activityIn('active', 'unknown', 'unreadable')
/** Temporary-area styling states (static layer constraints). */
export const TEMP_ACTIVE: Expr = ACTIVE_LIKE
export const TEMP_BECOMING: Expr = activityIn('becoming')
const NOTAM: Expr = ['==', kind, 'notam']
export const TEMP_FILLED: Expr = ['in', kind, ['literal', ['R', 'D', 'other']]]
/** Solid outline: active or unknown; unreadable hulls (shape uncertain), becoming,
 *  inactive and NOTAM items are dashed. */
const SOLID: Expr = ['all', activityIn('active', 'unknown'), ['!', NOTAM]]
export const TEMP_SOLID: Expr = SOLID
export const TEMP_DASHED: Expr = ['!', SOLID]

/** Temporary areas: own toggle; inactive and too-high areas hidden unless show-all.
 *  Unknown activity and unreadable hulls stay visible (the verdict says "tarkista" there). */
export function temporaryVisible(s: LayerSettings, max: number | null): Expr {
  if (!s.temporary) return NONE
  if (s.showAll) return ['all']
  const fl = floorOk(max)
  // R is never floor-hidden (like permanent P/R); D/other/notam follow the floor rule
  // unreadable hulls are kind 'other' with a GND floor, so the floor rule never hides them
  return all(['any', ACTIVE_LIKE, TEMP_BECOMING], fl && ['any', ['==', kind, 'R'], fl])
}

export const LAYER_IDS = {
  fill: 'airspace-fill', line: 'airspace-line', dashed: 'airspace-line-dashed',
  uasFill: 'uas-fill', uasLine: 'uas-line',
  tempFill: 'temp-fill', tempLine: 'temp-line', tempDashed: 'temp-line-dashed',
} as const

/** Filters per layer id (static layer constraints folded in). */
export function layerFilters(s: LayerSettings, max: number | null): Record<string, Expr> {
  const a = airspaceVisible(s, max)
  const u = uasVisible(s, max)
  const t = temporaryVisible(s, max)
  return {
    [LAYER_IDS.fill]: ['all', a, ['!=', kind, 'CTR']], // CTR: outline only
    [LAYER_IDS.line]: ['all', a, ['!', DASHED_AREA]],
    [LAYER_IDS.dashed]: ['all', a, DASHED_AREA],
    [LAYER_IDS.uasFill]: u,
    [LAYER_IDS.uasLine]: u,
    [LAYER_IDS.tempFill]: ['all', t, TEMP_FILLED],
    [LAYER_IDS.tempLine]: ['all', t, TEMP_SOLID],
    [LAYER_IDS.tempDashed]: ['all', t, TEMP_DASHED],
  }
}

/** Layers toggled wholesale via layout visibility. */
/** `a3Selected`: the A3 areas are only drawn for a selected A3 category (or with show-all). */
export function layerVisibility(s: LayerSettings, a3Selected = false): Record<string, boolean> {
  const landuse = s.landuse && (a3Selected || s.showAll)
  return {
    'landuse-fill': landuse,
    'landuse-outline': landuse,
    'landuse-buffer': landuse,
    'density-fill': s.density,
    'announcements-fill': s.announcements,
    'announcements-line': s.announcements,
    'announcements-point': s.announcements,
    'announcements-focus': s.announcements,
    'announcements-focus-line': s.announcements,
    'traffic-plane': s.traffic,
    'aerial-fill': s.aerial,
    'aerial-line': s.aerial,
    'aerial-icon': s.aerial,
    'aerodromes-icon': s.aerodromes,
    'aerodromes-label': s.aerodromes,
    'obstacles-point': s.obstacles,
    'obstacles-label': s.obstacles,
    'powerlines-line': s.powerlines,
  }
}
