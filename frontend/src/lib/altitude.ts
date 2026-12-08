import { AIRSPACE_COLOURS, TEMPORARY_COLOURS, UAS_COLOURS } from './layers'
import type { ZoneBand } from './types'

/** Map colours per zone kind, for the altitude bar. */
export const ZONE_BAR_COLOURS: Record<string, string> = {
  P: AIRSPACE_COLOURS.P, R: AIRSPACE_COLOURS.R, D: AIRSPACE_COLOURS.D, TSA: AIRSPACE_COLOURS.TSA,
  OTHER: TEMPORARY_COLOURS.other,
  UAS_PROHIBITING: UAS_COLOURS.UAS_PROHIBITING, UAS_RESTRICTIVE: UAS_COLOURS.UAS_RESTRICTIVE,
  UAS_ALLOWING: UAS_COLOURS.UAS_ALLOWING,
}

/** Most restrictive first: wins where zones overlap. */
const PRIORITY = ['P', 'R', 'UAS_PROHIBITING', 'OTHER', 'TSA', 'UAS_RESTRICTIVE', 'D', 'UAS_ALLOWING']
const rank = (k: string) => { const i = PRIORITY.indexOf(k); return i < 0 ? PRIORITY.length : i }

export interface BarSegment { from: number; to: number; colour: string; name: string }

/** Top of the altitude bar (m AGL): covers model airfields with permits up to ~600 m. */
export const BAR_SCALE_M = 700

/** Position (0–100 %) of a height on the bar: square-root scale, so the low heights
 *  where people actually fly get more room (120 m ≈ 41 %, 300 m ≈ 65 %). */
export function barPct(m: number, scale = BAR_SCALE_M): number {
  return Math.sqrt(Math.max(0, Math.min(1, m / scale))) * 100
}

export function zoneSegments(zones: ZoneBand[], scale: number): BarSegment[] {
  const cuts = new Set<number>([0, scale])
  for (const z of zones) {
    for (const v of [z.floor_m, z.ceiling_m ?? scale]) if (v > 0 && v < scale) cuts.add(v)
  }
  const pts = [...cuts].sort((a, b) => a - b)
  const out: BarSegment[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b] = [pts[i], pts[i + 1]]
    const mid = (a + b) / 2
    const here = zones.filter((z) => z.floor_m <= mid && (z.ceiling_m ?? Infinity) > mid)
    if (!here.length) continue
    const top = here.reduce((p, c) => (rank(c.kind) < rank(p.kind) ? c : p))
    const colour = ZONE_BAR_COLOURS[top.kind] ?? TEMPORARY_COLOURS.other
    const prev = out[out.length - 1]
    if (prev && prev.to === a && prev.colour === colour && prev.name === top.name) prev.to = b
    else out.push({ from: a, to: b, colour, name: top.name })
  }
  return out
}

/** The zones overlapping the height band [from, to), most restrictive first (what a tap on a bar segment shows). */
export function zonesAt(zones: ZoneBand[], from: number, to: number): ZoneBand[] {
  return zones
    .filter((z) => z.floor_m < to && (z.ceiling_m ?? Infinity) > from)
    .sort((a, b) => rank(a.kind) - rank(b.kind))
}

/** Heights (m) to label on the bar: zone floors/ceilings strictly inside the scale,
 *  skipping ones closer than 6 % of the bar height to the max marker or to a lower label. */
export function zoneLabels(zones: ZoneBand[], scale: number, maxAgl: number | null): number[] {
  const GAP_PCT = 6
  const at = (m: number) => barPct(m, scale)
  const vals = [...new Set(zones.flatMap((z) => [z.floor_m, z.ceiling_m ?? scale]))]
    .filter((v) => v > 0 && v < scale).sort((a, b) => a - b)
  const out: number[] = []
  for (const v of vals) {
    if (maxAgl != null && Math.abs(at(v) - at(maxAgl)) < GAP_PCT) continue
    if (out.length && at(v) - at(out[out.length - 1]) < GAP_PCT) continue
    out.push(v)
  }
  return out
}

/** Gap (px) between the category panel and the altitude bar. */
export const BAR_GAP = 8
/** The bar never shrinks below this (px): room for the ✈︎ and the max marker. */
export const BAR_MIN_H = 96
const BAR_MAX_H = 240
const BAR_MAX_VH = 0.34

/**
 * Height (px) of the bottom-anchored altitude bar so its top stays below the panel:
 * the room between the panel bottom and the bar bottom (minus a gap), capped at
 * min(240 px, 34 % of the viewport). Less room than BAR_MIN_H → 0: the bar is hidden
 * (row values outrank it; it is drawn below the panel and must never cover it).
 * barBottomY / panelBottomY are viewport y coordinates; null = not laid out (use the CSS default).
 */
export function barHeight(barBottomY: number, panelBottomY: number, viewportH: number): number | null {
  if (barBottomY <= 0 || viewportH <= 0) return null
  const room = barBottomY - panelBottomY - BAR_GAP
  if (room < BAR_MIN_H) return 0 // panel too tall: hide the bar rather than cover row values
  return Math.min(Math.min(BAR_MAX_H, BAR_MAX_VH * viewportH), room)
}
