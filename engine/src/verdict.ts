/**
 * Verdict engine: pure evaluation of "can I fly here?". Line-by-line port of lennatys/verdict.py
 * (the reference), plus temporary_activity (sources/temporary.py) and normalise_name
 * (sources/reservations.py). Geometry is planar EPSG:3067 like the Python (shapely) code.
 */
import {
  bearing8, distanceToBoundary, distanceToGeometry, fromXY, nearestBoundaryPoint, projectGeometry,
  roundHalfEven, toLonLat, toXY, type AreaGeom, type PlanarGeom, type PolygonalGeom, type XY,
} from './geo'
import type {
  Aircraft, Alt, Announcement, Area, AreaStatus, CheckResult, PlaceArea, Context, Edge, LanduseHit, Limits, NearestLimit, Profile,
  ZoneBand,
} from './models'
import { render, type Reason } from './reasons'
import { profileLimits } from './rules'

export const A3_LANDUSE_DISTANCE_M = 150
export const REQUIRED_SOURCES = ['airspace', 'uas', 'population', 'temporary'] as const
export const DENSE_RESIDENTS = 800
export const CONTROL_LINE_MAX_M = 25
export const RAISED_FLOOR_MIN_M = 10 // UAS zone floor ≥ this + 1 m counts as raised: fly up to the floor
export const CONTAINS_TOLERANCE_M = 10 // geo.contains default
export const ANNOUNCEMENT_RANGE_M = 10_000
export const ANNOUNCEMENT_HORIZON_MS = 24 * 3600_000
export const AERODROME_RANGE_M = 5_000
export const TRAFFIC_RANGE_M = 20_000
export const TRAFFIC_MAX_FT = 5_000

export type Verdict = CheckResult['verdict']
export type Row = [Verdict, Reason]
const RANK: Record<Verdict, number> = { voit: 0, tarkista: 1, ei: 2 }
const UAS_KINDS: ReadonlySet<string> = new Set(['UAS_RESTRICTIVE', 'UAS_PROHIBITING', 'UAS_ALLOWING'])
const UAS_LIMITING_KINDS: ReadonlySet<string> = new Set(['UAS_RESTRICTIVE', 'UAS_PROHIBITING'])
const BAND_KINDS: ReadonlySet<string> = new Set(['P', 'R', 'TSA', 'OTHER',
  'UAS_RESTRICTIVE', 'UAS_PROHIBITING', 'UAS_ALLOWING'])
const LIMIT_KINDS: ReadonlySet<string> = new Set(['P', 'R', 'UAS_PROHIBITING', 'UAS_RESTRICTIVE', 'TSA']) // CTR, D: info only

// --- helpers shared with the feed code -----------------------------------------------------

export type TemporaryActivity = 'active' | 'becoming' | 'unknown' | 'inactive' | 'unreadable' | 'expired'

/**
 * One activity rule for verdict and map (port of sources/temporary.temporary_activity):
 * - an area (active or becoming) whose end is in the past is "expired" (ignored everywhere);
 * - becomingActive with start <= now is "active" (the feed lags the schedule);
 * - a missing/odd active flag stays "unknown" even after its end (conservative: tarkista).
 */
export function temporaryActivity(a: Area, now: Date): TemporaryActivity {
  if (a.activation === 'unknown' || a.activation === 'unreadable') return a.activation
  if (a.end != null && a.end.getTime() <= now.getTime()) return 'expired'
  if (a.activation === 'active') return 'active'
  if (a.becomingActive) return a.start != null && a.start.getTime() <= now.getTime() ? 'active' : 'becoming'
  return 'inactive'
}

/** Reservation feed key (port of sources/reservations.normalise_name). */
export function normaliseName(name: string): string {
  return name.toUpperCase().replaceAll(' ', '')
}

// --- geometry (mirrors lennatys/geo.py on planar EPSG:3067) ----------------------------------

const planarCache = new WeakMap<AreaGeom, PlanarGeom>()
function planar(g: AreaGeom): PlanarGeom {
  let p = planarCache.get(g)
  if (p === undefined) {
    p = projectGeometry(g)
    planarCache.set(g, p)
  }
  return p
}

/** geo.distance_to_boundary_m: metres from the point to the area (0 when inside). */
function distanceToAreaM(a: Area, lat: number, lon: number): number {
  return distanceToGeometry(toXY(lat, lon), planar(a.geom))
}

/** geo.contains: within 10 m of the area counts as inside. */
function containsArea(a: Area, lat: number, lon: number, tol = CONTAINS_TOLERANCE_M): boolean {
  return distanceToAreaM(a, lat, lon) <= tol
}

/** geo.nearest_point_bearing: "N" when inside, else the bearing to the nearest boundary point. */
function nearestPointBearing(a: Area, lat: number, lon: number): string {
  const p = toXY(lat, lon)
  const g = planar(a.geom)
  if (distanceToGeometry(p, g) === 0) return 'N'
  const [nx, ny] = nearestBoundaryPoint(p, g)
  return bearing8(p[0], p[1], nx, ny)
}

export function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const [x1, y1] = toXY(lat1, lon1)
  const [x2, y2] = toXY(lat2, lon2)
  return Math.hypot(x1 - x2, y1 - y2)
}

/** shapely covers() on lon/lat coordinates: inside or on the boundary. */
function coversLonLat(g: PolygonalGeom, lat: number, lon: number): boolean {
  return distanceToGeometry([lon, lat], g as PlanarGeom) === 0
}

// --- verdict ---------------------------------------------------------------------------------

/** Altitude as metres AGL at the position; null if MSL and terrain unknown. */
function agl(alt: Alt, terrainM: number | null): number | null {
  if (alt.ref === 'AGL') return alt.valueM
  if (alt.ref === 'SFC') return 0.0
  if (alt.ref === 'UNL') return Infinity
  return terrainM == null ? null : alt.valueM - terrainM
}

function notAllowedParams(p: Profile): Reason['params'] {
  return { rule_set: p.ruleSet, aircraft: p.aircraft, subcategory: p.subcategory, uas_class: p.uasClass }
}

/** Restrictive/prohibiting UAS zone flown under (design §11): floor at least 1 m above
 * RAISED_FLOOR_MIN_M; the pilot may fly up to the floor. */
function raisedFloor(a: Area, floorAgl: number): boolean {
  return UAS_LIMITING_KINDS.has(a.kind) && floorAgl - RAISED_FLOOR_MIN_M >= 1
}

/** Floor within reach of the profile (no margin below floors). */
function applies(floorAgl: number, effMax: number): boolean {
  return floorAgl <= effMax
}

/** Area can affect the verdict now. */
function inEffect(a: Area, now: Date): boolean {
  if (a.temporary) {
    const act = temporaryActivity(a, now)
    return act !== 'inactive' && act !== 'expired'
  }
  return a.activation !== 'inactive'
}

/** Area matters for this profile: in effect (not becoming) and floor within reach.
 * Unknown floor (MSL, no terrain) counts as relevant (conservative). */
function relevant(a: Area, floorAgl: number | null, effMax: number, now: Date): boolean {
  if (a.temporary && temporaryActivity(a, now) === 'becoming') return false
  return inEffect(a, now) && (floorAgl == null || applies(floorAgl, effMax))
}

/** [inactive, becoming] of a TSA per the Flyk reservation feed. */
function tsaReservation(a: Area, ctx: Context): [boolean, boolean] {
  if (a.kind !== 'TSA' || ctx.reservations == null) return [false, false]
  const key = normaliseName(a.name)
  if (!Object.hasOwn(ctx.reservations, key)) return [false, false]
  const res = ctx.reservations[key]
  if (!(res.active || res.alwaysActive || res.becomingActive)) return [true, false]
  return [false, res.becomingActive && !(res.active || res.alwaysActive)]
}

/** An area code such as EFR95, EFD555D or EFP35. */
export const AREA_CODE = /^EF[RDP]\d+[A-Z]?$/

/** The area's code (EFR95) from `code` or the first word of the name; null for other areas. */
export function areaCode(a: Area): string | null {
  for (const c of [a.code, a.name.trim().split(/\s+/)[0]]) {
    const u = (c ?? '').replaceAll(' ', '').toUpperCase()
    if (AREA_CODE.test(u)) return u
  }
  return null
}

/** Live state of a static R / D area per the Flyk airspaces feed; null = not known. */
function rdStatus(a: Area, ctx: Context): { state: 'active' | 'becoming' | 'inactive'; s: AreaStatus } | null {
  if ((a.kind !== 'R' && a.kind !== 'D') || a.temporary || ctx.areaStatus == null) return null
  const code = areaCode(a)
  if (code === null || !Object.hasOwn(ctx.areaStatus, code)) return null
  const s = ctx.areaStatus[code]
  const state = s.active || s.alwaysActive ? 'active' : s.becomingActive ? 'becoming' : 'inactive'
  return { state, s }
}

/** Area with no effect now: an inactive TSA (reservations) or an inactive R / D (airspaces feed). */
function feedInactive(a: Area, ctx: Context): boolean {
  return tsaReservation(a, ctx)[0] || rdStatus(a, ctx)?.state === 'inactive'
}

/** Place chips: most restrictive kinds first; kinds not listed after these. */
const PLACE_ORDER = ['P', 'R', 'UAS_PROHIBITING', 'UAS_RESTRICTIVE', 'TSA', 'OTHER', 'NOTAM', 'CTR', 'RMZ', 'D', 'UAS_ALLOWING']

/** Every area in effect at the point (any height), then the aerial photography restrictions covering it.
 *  Areas the live feeds report inactive, and temporary areas not yet started, are left out. */
export function areasHere(lat: number, lon: number, ctx: Context): PlaceArea[] {
  const rank = (k: string) => (PLACE_ORDER.includes(k) ? PLACE_ORDER.indexOf(k) : PLACE_ORDER.length)
  const inside = ctx.areas
    .filter((a) => inEffect(a, ctx.now) && !feedInactive(a, ctx) && !(a.temporary && temporaryActivity(a, ctx.now) === 'becoming'))
    .filter((a) => containsArea(a, lat, lon))
    .sort((x, y) => rank(x.kind) - rank(y.kind))
  const out: PlaceArea[] = []
  const seen = new Set<string>()
  const add = (name: string, kind: string) => {
    if (seen.has(`${kind}|${name}`)) return
    seen.add(`${kind}|${name}`)
    out.push({ name, kind })
  }
  for (const a of inside) add(a.name, a.kind)
  for (const z of ctx.aerial) if (coversLonLat(z.geom, lat, lon)) add(z.name, 'AERIAL')
  return out
}

function uasReason(a: Area): Reason {
  return a.kind === 'UAS_RESTRICTIVE'
    ? { code: 'uas_restrictive', params: { name: a.name } }
    : { code: 'uas_prohibiting', params: { name: a.name } }
}

/** UTC ISO timestamp, seconds precision, "Z" suffix (Python isoformat(timespec="seconds")). */
function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function becomingReason(a: Area): Reason {
  return { code: 'temp_becoming', params: { name: a.name, start: a.start ? isoSeconds(a.start) : null } }
}

/** Height the profile can reach here: Infinity when not allowed (every area relevant). */
function effMaxOf(limits: Limits): number {
  if (!limits.allowed) return Infinity
  if (limits.maxAglM == null) return limits.lineM || CONTROL_LINE_MAX_M
  return limits.maxAglM
}

const isDense = (ctx: Context) => ctx.density == null || ctx.density.residents >= DENSE_RESIDENTS
const isA3 = (p: Profile) => p.ruleSet === 'open' && p.subcategory === 'A3'

export function evaluate(lat: number, lon: number, profile: Profile, ctx: Context): CheckResult {
  return evaluateRanked(lat, lon, profile, ctx)[0]
}

/** evaluate plus the (verdict, reason) rows that drove the verdict, worst first. */
export function evaluateRanked(lat: number, lon: number, profile: Profile, ctx: Context): [CheckResult, Row[]] {
  const dense = isDense(ctx)
  const limits = profileLimits(profile, dense)

  const rows: Row[] = []
  const info: Reason[] = []
  const zones: ZoneBand[] = []
  const effMax = effMaxOf(limits)
  if (!limits.allowed) {
    rows.push(['ei', limits.notAllowedReason ?? { code: 'not_allowed', params: notAllowedParams(profile) }])
  }
  let maxAgl = effMax
  if (isA3(profile) && limits.allowed && ctx.landuse == null) {
    rows.push(['tarkista', { code: 'landuse_missing', params: {} }]) // the 150 m distance is unchecked
  }
  if (isA3(profile) && limits.allowed && ctx.landuse != null && ctx.landuse.length > 0) {
    const near = ctx.landuse.find((h) => h.inside || h.distanceM < A3_LANDUSE_DISTANCE_M)
    if (near !== undefined) {
      const lu = { land_kind: near.kind, name: near.name }
      rows.push(['ei', near.inside
        ? { code: 'a3_landuse_inside', params: lu }
        : { code: 'a3_landuse_near', params: { ...lu, distance_m: near.distanceM } }])
    }
  }
  if (profile.massKg != null && limits.maxKg != null && profile.massKg > limits.maxKg) {
    rows.push(['ei', { code: 'weight_over', params: { mass_kg: profile.massKg, limit_kg: limits.maxKg, dense } }])
  }

  const inside = ctx.areas.filter((a) => inEffect(a, ctx.now) && containsArea(a, lat, lon))
  // Restrictive zones exempt model-flying sites / allowing zones (Traficom's zone texts): there, check
  const inAllowing = inside.some((a) => a.kind === 'UAS_ALLOWING')

  for (const a of inside) {
    if (a.kind === 'NOTAM') continue // unclassified temporary item: map only
    if (a.activation === 'unreadable') { // hull of an active area we could not read
      rows.push(['tarkista', { code: 'temp_unreadable_area', params: { name: a.name } }])
      continue
    }
    if (a.temporary && temporaryActivity(a, ctx.now) === 'becoming') { // not started: info only
      const floor = agl(a.floor, ctx.terrainM)
      if ((a.kind === 'R' || a.kind === 'OTHER') && (floor == null || floor <= effMax)) {
        info.push(becomingReason(a))
      }
      continue
    }
    const [tsaInactive, becoming] = tsaReservation(a, ctx)
    if (tsaInactive) continue // feed says: not active, not about to be
    const rd = rdStatus(a, ctx)
    const floorOrNull = agl(a.floor, ctx.terrainM)
    if (rd?.state === 'inactive') { // no effect now; say so for a restricted area the pilot could reach
      if (a.kind === 'R' && (floorOrNull == null || floorOrNull <= effMax)) {
        info.push({ code: 'r_inactive', params: { name: a.name, activity: rd.s.activity } })
      }
      continue
    }
    if (BAND_KINDS.has(a.kind) && floorOrNull != null) {
      const top = agl(a.ceiling, ctx.terrainM)
      if (top == null || top > 0) {
        zones.push({
          name: a.name, kind: a.kind, floorM: Math.max(0.0, floorOrNull),
          ceilingM: top == null || !Number.isFinite(top) ? null : top,
          id: a.id, code: a.code ?? null, source: a.source, floor: a.floor, ceiling: a.ceiling,
          activation: rd == null ? a.activation : rd.state === 'becoming' ? 'becoming' : rd.s.alwaysActive ? 'permanent' : 'active',
          activity: rd?.s.activity ?? null, conditions: a.conditions ?? null, uasMaxAglM: a.uasMaxAglM ?? null,
          temporary: a.temporary ?? false, start: a.start ?? null, end: a.end ?? null,
        })
      }
    }
    if (a.kind === 'CTR') { // design §11: no verdict effect, info only
      if (floorOrNull != null && floorOrNull <= effMax) info.push({ code: 'ctr_info', params: { name: a.name } })
      continue
    }
    if (a.kind === 'D') { // danger areas do not restrict unmanned flight: info only
      if (floorOrNull == null || floorOrNull <= effMax) info.push({ code: a.temporary ? 'temp_d' : 'd_area', params: { name: a.name } })
      continue
    }
    if (ctx.terrainM == null && (a.floor.ref === 'MSL' || a.ceiling.ref === 'MSL')) {
      rows.push(['tarkista', { code: 'terrain_missing', params: { name: a.name } }])
      if (floorOrNull == null) continue
    }
    const floor = floorOrNull as number // known here: an MSL floor needs terrain (handled above)
    if (!applies(floor, effMax)) continue
    if (becoming) info.push({ code: 'tsa_becoming', params: { name: a.name } })
    const k = a.kind
    if (raisedFloor(a, floor)) {
      // Raised-floor restrictive/prohibiting zone (design §11): fly below it.
      const zoneMax = floor
      maxAgl = Math.min(maxAgl, zoneMax)
      info.push({ code: 'uas_raised_floor', params: { kind: a.kind, name: a.name, floor_m: floor, max_m: zoneMax } })
      continue
    }
    if (UAS_KINDS.has(k)) {
      // Zone's vertical band: its ceiling caps the height (above it the pilot leaves the zone).
      const ceiling = agl(a.ceiling, ctx.terrainM)
      if (ceiling != null) {
        if (ceiling <= 0) continue // zone entirely below ground level here
        maxAgl = Math.min(maxAgl, ceiling)
      }
    }
    const n = { name: a.name }
    if (k === 'P') rows.push(['ei', { code: 'prohibited', params: n }])
    else if (a.temporary && a.activation === 'unknown') rows.push(['tarkista', { code: 'temp_unknown', params: n }])
    else if (a.temporary && k === 'R') rows.push(['ei', { code: 'temp_r', params: n }])
    else if (a.temporary && k === 'OTHER') rows.push(['tarkista', { code: 'temp_other', params: n }])
    else if (k === 'R') {
      if (rd?.state === 'becoming') rows.push(['tarkista', { code: 'r_becoming', params: n }])
      else if (rd?.state === 'active') rows.push(['ei', { code: 'r_area', params: n }])
      else if (a.activation === 'unknown') rows.push(['tarkista', { code: 'r_unknown', params: n }])
      else rows.push(['ei', { code: 'r_area', params: n }])
    } else if (k === 'TSA') {
      const tsaMax = Math.max(0.0, floor)
      maxAgl = Math.min(maxAgl, tsaMax)
      rows.push(['tarkista', { code: 'tsa_floor', params: { name: a.name, floor_m: floor, max_m: tsaMax } }])
    } else if (k === 'RMZ') info.push({ code: 'rmz', params: n })
    else if (k === 'UAS_RESTRICTIVE') {
      if (a.uasMaxAglM != null) maxAgl = Math.min(maxAgl, a.uasMaxAglM)
      // needs permission: a "no" by default (the reason says permission makes it possible)
      rows.push([inAllowing ? 'tarkista' : 'ei', uasReason(a)])
    } else if (k === 'UAS_PROHIBITING') rows.push(['ei', uasReason(a)])
    else if (k === 'UAS_ALLOWING') info.push({ code: 'uas_allowing', params: n })
    else rows.push(['tarkista', { code: 'unknown_area', params: { kind: String(a.kind), name: a.name } }]) // never green
  }

  if (ctx.temporaryUnreadable.length > 0) {
    info.push({ code: 'temp_unreadable_list', params: { names: [...ctx.temporaryUnreadable] } })
  }

  for (const z of ctx.aerial) {
    if (coversLonLat(z.geom, lat, lon)) info.push({ code: 'aerial_photo', params: { name: z.name } })
  }
  const near = ctx.aerodromes.map((ap) => [distM(lat, lon, ap.lat, ap.lon), ap] as const)
    .sort((x, y) => x[0] - y[0])
  for (const [d, ap] of near) {
    if (d > AERODROME_RANGE_M) break
    info.push({ code: 'aerodrome_near', params: { icao: ap.icao, name: ap.name, distance_m: d } })
  }

  const stale = [...ctx.stale].sort()
  for (const src of stale) {
    const reason: Reason = { code: 'stale_source', params: { source: src } }
    if ((REQUIRED_SOURCES as readonly string[]).includes(src)) rows.push(['tarkista', reason])
    else info.push(reason)
  }

  if (ctx.density == null) info.push({ code: 'density_unknown', params: {} })
  else info.push({ code: dense ? 'dense' : 'sparse', params: {} })
  info.push(...limits.noteReasons)

  rows.sort((x, y) => RANK[y[0]] - RANK[x[0]]) // stable: insertion order within a rank
  const verdict: Verdict = rows.length ? rows[0][0] : 'voit'

  let resultMax: number | null
  if (!limits.allowed) resultMax = null
  else if (limits.maxAglM == null && maxAgl === effMax) resultMax = null // control line: no height limit
  else resultMax = maxAgl

  const codes = [...rows.map(([, r]) => r), ...info]
  const result: CheckResult = {
    verdict,
    reasons: codes.map((r) => render(r, 'fi')),
    reasonCodes: codes,
    maxAglM: resultMax,
    maxKg: limits.maxKg,
    observerAboveM: limits.observerAboveM,
    nearestLimit: nearestLimit(lat, lon, ctx, effMax),
    density: ctx.density,
    announcementsNear: announcementsNear(lat, lon, ctx),
    trafficNear: trafficNear(lat, lon, ctx.traffic),
    trafficAvailable: ctx.traffic != null,
    zones,
    stale,
  }
  return [result, rows]
}

function nearestLimit(lat: number, lon: number, ctx: Context, effMax: number): NearestLimit | null {
  let best: [number, Area] | null = null
  for (const a of ctx.areas) {
    if (!LIMIT_KINDS.has(a.kind)) continue
    if (feedInactive(a, ctx)) continue // inactive TSA / R: no effect, no edge
    if (!relevant(a, agl(a.floor, ctx.terrainM), effMax, ctx.now)) continue
    const d = distanceToAreaM(a, lat, lon)
    if (d <= CONTAINS_TOLERANCE_M) continue
    if (best === null || d < best[0]) best = [d, a]
  }
  if (best === null) return null
  const [d, a] = best
  return { name: a.name, kind: a.kind, distanceM: d, bearing: nearestPointBearing(a, lat, lon) }
}

function announcementsNear(lat: number, lon: number, ctx: Context): Announcement[] {
  const now = ctx.now.getTime()
  const horizon = now + ANNOUNCEMENT_HORIZON_MS
  return ctx.announcements.filter((n) => n.end.getTime() >= now && n.start.getTime() <= horizon
    && distM(lat, lon, n.lat, n.lon) <= ANNOUNCEMENT_RANGE_M + n.radiusM)
}

function trafficNear(lat: number, lon: number, traffic: Aircraft[] | null): Aircraft[] {
  if (traffic == null) return []
  return traffic.filter((t) => (t.altFt == null || t.altFt <= TRAFFIC_MAX_FT)
    && distM(lat, lon, t.lat, t.lon) <= TRAFFIC_RANGE_M)
}

// --- edges -----------------------------------------------------------------------------------

/** Line to the A3 150 m boundary around the nearest area: outside it, how much room is left
 * (towards the area); inside it (or inside the area), the shortest way out. */
function a3BoundaryEdge(p: XY, h: LanduseHit): Edge | null {
  const [px, py] = p
  const [hx, hy] = toXY(h.point[1], h.point[0])
  const dx = hx - px
  const dy = hy - py
  const dist = Math.hypot(dx, dy)
  if (dist === 0) return null
  const ux = dx / dist // unit vector point -> nearest area edge
  const uy = dy / dist
  const gap = A3_LANDUSE_DISTANCE_M
  let d: number, tx: number, ty: number, inside: boolean
  if (h.inside) { // cross the area edge, then 150 m more
    [d, tx, ty, inside] = [h.distanceM + gap, hx + ux * gap, hy + uy * gap, true]
  } else if (h.distanceM > gap) {
    d = h.distanceM - gap;
    [tx, ty, inside] = [px + ux * d, py + uy * d, false]
  } else { // within 150 m: step away from the area
    d = gap - h.distanceM;
    [tx, ty, inside] = [px - ux * d, py - uy * d, true]
  }
  // name/landKind are codes; the label ("Asuinalue Väinölä") comes from reasons.edgeLabel
  return {
    name: h.name ?? '', kind: 'LANDUSE', distanceM: roundHalfEven(d, 1), bearing: bearing8(px, py, tx, ty),
    inside, point: toLonLat(tx, ty), landKind: h.kind,
  }
}

/** Up to n nearest limiting-zone edges relevant to the profile, nearest first.
 * Inside a zone the distance is to the way out (boundary), not 0. */
export function nearestEdges(lat: number, lon: number, ctx: Context, profile: Profile, n = 3): Edge[] {
  return zoneEdges(lat, lon, ctx, profile).sort((x, y) => x.distanceM - y.distanceM).slice(0, n)
}

/** Every limiting-zone edge relevant to the profile (plus the A3 land-use edge), in no particular order. */
export function zoneEdges(lat: number, lon: number, ctx: Context, profile: Profile): Edge[] {
  const effMax = effMaxOf(profileLimits(profile, isDense(ctx)))
  const p = toXY(lat, lon)
  const found: Edge[] = []
  for (const a of ctx.areas) {
    if (!LIMIT_KINDS.has(a.kind)) continue
    if (feedInactive(a, ctx)) continue // inactive TSA / R: no effect, no edge
    if (!relevant(a, agl(a.floor, ctx.terrainM), effMax, ctx.now)) continue
    const g = planar(a.geom)
    // shapely: contains() is strict; a point on the boundary has d == 0 either way and is skipped
    const inside = distanceToGeometry(p, g) === 0
    const d = distanceToBoundary(p, g)
    if (d === 0) continue
    const [nx, ny] = nearestBoundaryPoint(p, g)
    found.push({
      name: a.name, kind: a.kind, distanceM: d, bearing: bearing8(p[0], p[1], nx, ny), inside,
      point: fromXY(nx, ny), landKind: null,
    })
  }
  if (isA3(profile) && ctx.landuse != null && ctx.landuse.length > 0) {
    const edge = a3BoundaryEdge(p, ctx.landuse[0]) // nearest area (inside first)
    if (edge !== null) found.push(edge)
  }
  return found
}
