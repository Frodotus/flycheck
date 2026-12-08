import type { CheckResult } from '../lib/types'

export function makeResult(over: Partial<CheckResult> = {}): CheckResult {
  return {
    verdict: 'voit',
    reasons: ['Ei rajoittavia ilmatiloja', 'Haja-asutusalue'],
    max_agl_m: 120,
    max_kg: 25,
    observer_above_m: null,
    nearest_limit: { name: 'EFJY CTR', kind: 'CTR', distance_m: 2800, bearing: 'W' },
    density: null,
    announcements_near: [],
    traffic_near: [],
    traffic_available: true,
    stale: [],
    ...over,
  }
}

import type { CategoryRow, MultiResult, Verdict } from '../lib/types'

export function makeRow(over: Partial<CategoryRow> = {}): CategoryRow {
  return {
    category: 'fpv_1_5', label: 'FPV / monikopteri ≤ 1,5 kg', verdict: 'voit',
    reasons: ['Ei rajoittavia ilmatiloja', 'Haja-asutusalue'], reason: null,
    max_agl_m: 120, max_kg: 25, observer_above_m: null, nominal_max_m: 120, line_m: null, zones: [],
    edges: [{ name: 'EFJY CTR', kind: 'CTR', distance_m: 2800, bearing: 'W', inside: false, point: [24, 60] }],
    ...over,
  }
}

/** Multi result; `verdict`/`reasons`/... shortcuts configure a single row, `stale` the shared stale list. */
export function makeMulti(
  over: Partial<CategoryRow> & { stale?: string[]; rows?: CategoryRow[]; shared?: Verdict } = {},
): MultiResult {
  const { stale = [], rows, shared, ...rowOver } = over
  const rs = rows ?? [makeRow(rowOver)]
  return {
    place: { density: null, dense: false },
    shared: { verdict: shared ?? rs[0].verdict, reasons: [], stale },
    rows: rs,
    announcements_near: [], traffic_near: [], traffic_available: true,
  }
}
