/**
 * Toimintailmoitus circle: which limiting zones and Flyk announcements a circle of radius r around the
 * checked point touches, and the worst verdict among them for one profile. A touched zone's verdict is the
 * point check just inside it (CIRCLE_PROBE_M past its nearest boundary point).
 */
import { fromXY, toXY } from './geo'
import type { Announcement, Context, Edge, Profile } from './models'
import { LANDUSE_RADIUS_M } from './staticData'
import { ANNOUNCEMENT_HORIZON_MS, distM, evaluate, zoneEdges, type Verdict } from './verdict'

export const CIRCLE_MAX_M = 10_000
export const CIRCLE_PROBE_M = 5

export interface CircleHit { edge: Edge; verdict: Verdict }
export interface CircleResult {
  radiusM: number
  verdict: Verdict
  /** nearest first */
  hits: CircleHit[]
  announcements: Announcement[]
  /** A3: the circle reaches past the loaded residential data, so it is never shown clear. */
  landuseShort: boolean
}

const RANK: Record<Verdict, number> = { voit: 0, tarkista: 1, ei: 2 }
const worse = (a: Verdict, b: Verdict): Verdict => (RANK[b] > RANK[a] ? b : a)

export function checkCircle(lat: number, lon: number, radiusM: number, profile: Profile, ctx: Context): CircleResult {
  const r = Math.min(Math.max(radiusM, 0), CIRCLE_MAX_M)
  const centre = evaluate(lat, lon, profile, ctx).verdict
  let verdict = centre
  const [cx, cy] = toXY(lat, lon)
  const hits: CircleHit[] = []
  for (const edge of zoneEdges(lat, lon, ctx, profile).sort((a, b) => a.distanceM - b.distanceM)) {
    if (!edge.inside && edge.distanceM >= r) continue
    let v = centre
    if (edge.kind === 'LANDUSE' && !edge.inside) {
      // the circle enters the A3 150 m of a residential area: no (the probe's land-use distances would be
      // the centre's, as ctx.landuse is measured from the centre)
      v = 'ei'
    } else if (!edge.inside) {
      const [ex, ey] = toXY(edge.point[1], edge.point[0])
      const len = Math.hypot(ex - cx, ey - cy) || 1
      const k = (len + CIRCLE_PROBE_M) / len
      const [plon, plat] = fromXY(cx + (ex - cx) * k, cy + (ey - cy) * k)
      v = evaluate(plat, plon, profile, ctx).verdict
    }
    hits.push({ edge, verdict: v })
    verdict = worse(verdict, v)
  }
  const landuseShort = profile.subcategory === 'A3' && r > LANDUSE_RADIUS_M
  if (landuseShort) verdict = worse(verdict, 'tarkista')
  const now = ctx.now.getTime()
  const announcements = ctx.announcements.filter((n) => n.end.getTime() >= now
    && n.start.getTime() <= now + ANNOUNCEMENT_HORIZON_MS && distM(lat, lon, n.lat, n.lon) < r + n.radiusM)
  return { radiusM: r, verdict, hits, announcements, landuseShort }
}
