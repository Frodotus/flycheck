/**
 * The /api/check/multi assembly (port of lennatys/multi.py check_multi): one row per category in
 * canonical order, plus the reasons shared by every row and the worst verdict among them.
 * Edges are codes (nearestEdges); the UI renders their label with reasons.edgeLabel.
 */
import { CATEGORIES, nominalMaxM, profileOf } from './categories'
import type {
  Aircraft, Announcement, CheckResult, Context, DensityCell, Edge, PlaceArea, Reason, ZoneBand,
} from './models'
import { render } from './reasons'
import { profileLimits } from './rules'
import { DENSE_RESIDENTS, areasHere, evaluateRanked, nearestEdges, type Row, type Verdict } from './verdict'

const RANK: Record<Verdict, number> = { voit: 0, tarkista: 1, ei: 2 }

export interface MultiRow {
  category: string
  label: string
  verdict: Verdict
  reasons: string[]
  reasonCodes: Reason[]
  reason: string | null // fi text of the reason that drove the verdict
  reasonCode: Reason | null
  maxAglM: number | null
  maxKg: number | null
  observerAboveM: number | null
  lineM: number | null
  nominalMaxM: number | null
  zones: ZoneBand[]
  edges: Edge[]
}

export interface MultiResult {
  place: { density: DensityCell | null; dense: boolean; areas: PlaceArea[] }
  shared: { verdict: Verdict; reasons: string[]; reasonCodes: Reason[]; stale: string[] }
  rows: MultiRow[]
  announcementsNear: Announcement[]
  trafficNear: Aircraft[]
  trafficAvailable: boolean
}

/** `ids`: known category ids (1..13, any order; unknown ids throw). */
export function checkMulti(lat: number, lon: number, ids: string[], spotter: boolean, ctx: Context): MultiResult {
  for (const id of ids) if (!Object.hasOwn(CATEGORIES, id)) throw new Error(`unknown category: ${id}`)
  if (ids.length === 0) throw new Error('no categories')
  const dense = ctx.density == null || ctx.density.residents >= DENSE_RESIDENTS
  const rows: MultiRow[] = []
  const ranked: Row[][] = []
  const results: CheckResult[] = []
  for (const cid of Object.keys(CATEGORIES).filter((c) => ids.includes(c))) { // canonical order
    const profile = profileOf(cid, spotter)
    const [res, driving] = evaluateRanked(lat, lon, profile, ctx)
    results.push(res)
    ranked.push(driving)
    rows.push({
      category: cid, label: CATEGORIES[cid].label, verdict: res.verdict,
      reasons: res.reasons, reasonCodes: res.reasonCodes,
      reason: driving.length ? render(driving[0][1], 'fi') : null,
      reasonCode: driving.length ? driving[0][1] : null,
      maxAglM: res.maxAglM, maxKg: res.maxKg, observerAboveM: res.observerAboveM,
      lineM: profileLimits(profile, dense).lineM,
      nominalMaxM: nominalMaxM(profile), zones: res.zones,
      edges: nearestEdges(lat, lon, ctx, profile),
    })
  }
  const first = results[0]
  const sharedPairs: [string, Reason][] = []
  first.reasons.forEach((t, i) => {
    if (results.slice(1).every((x) => x.reasons.includes(t))) sharedPairs.push([t, first.reasonCodes[i]])
  })
  const shared = sharedPairs.map(([t]) => t)
  let worst: Verdict = 'voit'
  for (const r of shared) {
    for (const driving of ranked) {
      for (const [v, rsn] of driving) {
        if (render(rsn, 'fi') === r && RANK[v] > RANK[worst]) worst = v
      }
    }
  }
  return {
    place: { density: first.density, dense, areas: areasHere(lat, lon, ctx) },
    shared: { verdict: worst, reasons: shared, reasonCodes: sharedPairs.map(([, c]) => c), stale: first.stale },
    rows,
    announcementsNear: first.announcementsNear,
    trafficNear: first.trafficNear,
    trafficAvailable: first.trafficAvailable,
  }
}
