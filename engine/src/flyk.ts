// Flyk feed parsers: announcements, TSA/TRA reservations and the supplements (temporary areas)
// feed. Ports of lennatys/sources/{flyk,reservations,temporary}.py. Pure functions: the caller
// fetches the body and passes the text (or the parsed JSON) in.
import type { AreaGeom, LinealPuntalGeom, PolygonalGeom } from './geo'
import { AREA_CODE, normaliseName } from './verdict'
import type { Alt, Announcement, Area, AreaKind, AreaStatus, Reservation } from './models'

export const LAT_RANGE: [number, number] = [58.5, 70.5] // sanity box for Finland
export const LON_RANGE: [number, number] = [18.5, 32.5]
const FT = 0.3048
const KIND: Record<string, AreaKind> = { 'TEMPO R': 'R', 'TEMPO D': 'D', Other: 'OTHER' }
const ALT_RE = /^(\d+(?:\.\d+)?)\s*(FT|M)\s*(AGL|AMSL|MSL)$/
export const USED_CLASSES: readonly string[] = ['TSA', 'TRA', 'Local TRA']
export const MAX_RESERVATION_SKIP_RATIO = 0.01

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number'
/** A finite number from a number or a numeric string (numpy coerces strings), else null. */
function coord(v: unknown): number | null {
  if (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v)) return Number(v)
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** JSON.parse that also tolerates the bare NaN/Infinity tokens Python's json accepts. */
function parseJson(body: unknown): unknown {
  if (typeof body !== 'string') return body
  try {
    return JSON.parse(body)
  } catch {
    // replace bare NaN / Infinity tokens outside strings by null, then retry
    const fixed = body.replace(/"(?:[^"\\]|\\.)*"|-?\bInfinity\b|\bNaN\b/g, (m) => (m[0] === '"' ? m : 'null'))
    return JSON.parse(fixed)
  }
}

/** Python datetime.fromisoformat (+ "Z"), naive = UTC. Returns null if unparseable. */
export function parseIsoTime(v: unknown): Date | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(?::(\d\d)(?:[.,](\d+))?)?)?(Z|[+-]\d\d(?::?\d\d)?)?$/.exec(v)
  if (!m) return null
  const [, date, hm, sec, frac, tz] = m
  if (!hm && tz) return null
  let s = `${date}T${hm ?? '00:00'}:${sec ?? '00'}`
  if (frac) s += `.${frac.slice(0, 3).padEnd(3, '0')}`
  let zone = 'Z'
  if (tz && tz !== 'Z') {
    const d = tz.replace(':', '')
    zone = `${d.slice(0, 3)}:${d.length > 3 ? d.slice(3) : '00'}`
  }
  const t = new Date(s + zone)
  if (Number.isNaN(t.getTime())) return null
  const [y, mo, d] = date.split('-').map(Number) // reject calendar rollover (Feb 30)
  const local = new Date(Date.UTC(y, mo - 1, d))
  if (local.getUTCFullYear() !== y || local.getUTCMonth() !== mo - 1 || local.getUTCDate() !== d) return null
  return t
}

// --- announcements ---------------------------------------------------------------------------

const pyStr = (v: unknown): string => (v === null ? 'None' : v === true ? 'True' : v === false ? 'False' : String(v))

function pyFloat(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v)) return Number(v)
  throw new TypeError('not a float')
}

/**
 * Drone flight announcements. Features that lack a field or hold a bad value are skipped.
 * Contact details (name, phone) are deliberately NOT kept: the engine never sees them.
 */
export function parseAnnouncements(json: unknown): Announcement[] {
  const doc = parseJson(json)
  if (!isObj(doc)) throw new Error('flyk: not a GeoJSON object')
  const features = doc.features === undefined ? [] : doc.features
  if (!Array.isArray(features)) throw new Error('flyk: features is not a list')
  const out: Announcement[] = []
  for (const f of features) {
    try {
      if (!isObj(f) || !isObj(f.properties)) continue
      const p = f.properties
      for (const k of ['_id', 'start', 'end', 'latitude', 'longitude', 'maxAltitude', 'type'])
        if (!(k in p)) throw new Error('missing')
      const start = parseIsoTime(p.start)
      const end = parseIsoTime(p.end)
      if (start === null || end === null) throw new Error('bad time')
      out.push({
        id: pyStr(p._id),
        start,
        end,
        lat: pyFloat(p.latitude),
        lon: pyFloat(p.longitude),
        maxAltM: pyFloat(p.maxAltitude),
        radiusM: p.radius ? pyFloat(p.radius) : 0,
        type: pyStr(p.type),
        description: p.description ? (typeof p.description === 'string' ? p.description : pyStr(p.description)) : '',
      })
    } catch {
      continue
    }
  }
  return out
}

// --- reservations ----------------------------------------------------------------------------


/** name (normalised) -> Reservation. Throws if the body is not a usable feed. */
export function parseReservations(json: unknown): Record<string, Reservation> {
  let features: unknown
  try {
    const doc = parseJson(json)
    features = isObj(doc) ? doc.features : undefined
  } catch (e) {
    throw new Error(`reservations: not a GeoJSON feed: ${e}`)
  }
  if (!Array.isArray(features)) throw new Error('reservations: no features list')
  const flagsBy = new Map<string, [boolean, boolean, boolean]>()
  const used = new Set<string>()
  const bad = new Set<string>()
  let considered = 0
  let skipped = 0
  for (const f of features) {
    const p = isObj(f) ? f.properties : undefined
    if (!isObj(p) || typeof p.name !== 'string' || p.name.trim() === '') {
      considered++
      skipped++
      continue
    }
    const key = normaliseName(p.name)
    const isUsed = typeof p.airspaceclass === 'string' && USED_CLASSES.includes(p.airspaceclass)
    if (isUsed) {
      considered++
      used.add(key)
    }
    const flags = [p.active, p.becomingActive, p.alwaysActive]
    if (!flags.every((v) => typeof v === 'boolean')) {
      bad.add(key)
      if (isUsed) skipped++
      continue
    }
    const prev = flagsBy.get(key) ?? [false, false, false]
    flagsBy.set(key, [prev[0] || (flags[0] as boolean), prev[1] || (flags[1] as boolean), prev[2] || (flags[2] as boolean)])
  }
  const out: Record<string, Reservation> = {}
  for (const [k, v] of flagsBy)
    if (used.has(k) && !bad.has(k)) out[k] = { active: v[0], becomingActive: v[1], alwaysActive: v[2] }
  if (Object.keys(out).length === 0) throw new Error('reservations: no parseable features')
  if (skipped / considered > MAX_RESERVATION_SKIP_RATIO)
    throw new Error(`reservations: ${skipped}/${considered} features unusable (> 1%)`)
  return out
}

// --- R / D / P activity (airspaces feed) -----------------------------------------------------

const STATUS_CLASSES = ['Restricted', 'Danger', 'Prohibited']
function statusKey(p: Record<string, unknown>): string | null {
  const c = typeof p.code === 'string' ? p.code.replaceAll(' ', '').toUpperCase() : ''
  if (AREA_CODE.test(c)) return c
  const first = typeof p.name === 'string' ? p.name.trim().split(/\s+/)[0].toUpperCase() : ''
  return AREA_CODE.test(first) ? first : null
}

/** area code -> AreaStatus. Throws if the body is not a usable feed (same acceptance as reservations). */
export function parseAreaStatus(json: unknown): Record<string, AreaStatus> {
  let features: unknown
  try {
    const doc = parseJson(json)
    features = isObj(doc) ? doc.features : undefined
  } catch (e) {
    throw new Error(`airspaces: not a GeoJSON feed: ${e}`)
  }
  if (!Array.isArray(features)) throw new Error('airspaces: no features list')
  const by = new Map<string, AreaStatus>()
  const bad = new Set<string>()
  let considered = 0
  let skipped = 0
  for (const f of features) {
    const p = isObj(f) ? f.properties : undefined
    if (!isObj(p) || typeof p.airspaceclass !== 'string' || !STATUS_CLASSES.includes(p.airspaceclass)) continue
    const key = statusKey(p)
    if (key === null) continue // no code to match by: ignored, never a reason to reject the feed
    considered++
    const flags = [p.active, p.becomingActive, p.alwaysActive]
    if (!flags.every((v) => typeof v === 'boolean')) {
      bad.add(key)
      skipped++
      continue
    }
    const prev = by.get(key)
    by.set(key, {
      active: (prev?.active ?? false) || (flags[0] as boolean),
      becomingActive: (prev?.becomingActive ?? false) || (flags[1] as boolean),
      alwaysActive: (prev?.alwaysActive ?? false) || (flags[2] as boolean),
      activity: prev?.activity ?? (typeof p.activity === 'string' && p.activity.trim() ? p.activity.trim() : null),
    })
  }
  for (const k of bad) by.delete(k)
  if (by.size === 0) throw new Error('airspaces: no parseable features')
  if (skipped / considered > MAX_RESERVATION_SKIP_RATIO)
    throw new Error(`airspaces: ${skipped}/${considered} features unusable (> 1%)`)
  return Object.fromEntries(by)
}

// --- temporary areas (supplements feed) ------------------------------------------------------

/** '', 'GND'/'SFC', '700 FT MSL', '1300FT AMSL', '120M AGL' -> Alt; null if unparseable. */
export function parseAlt(text: unknown): Alt | null {
  if (typeof text !== 'string') return null
  const t = text.trim().toUpperCase()
  if (t === 'GND' || t === 'SFC') return { valueM: 0, ref: 'SFC' }
  if (t === 'UNL') return { valueM: Infinity, ref: 'UNL' }
  const m = ALT_RE.exec(t)
  if (!m) return null
  return { valueM: parseFloat(m[1]) * (m[2] === 'FT' ? FT : 1), ref: m[3] === 'AGL' ? 'AGL' : 'MSL' }
}

type Pos = [number, number]

/** Finite (lon, lat) pairs found anywhere in a (possibly malformed) coordinates tree. */
function vertices(coords: unknown, out: Pos[], depth = 0): void {
  if (depth > 6 || !Array.isArray(coords)) return
  if (coords.length >= 2 && isNum(coords[0]) && isNum(coords[1])) {
    if (Number.isFinite(coords[0]) && Number.isFinite(coords[1])) out.push([coords[0], coords[1]])
    return
  }
  for (const c of coords) vertices(c, out, depth + 1)
}

const inBox = (lon: number, lat: number): boolean =>
  LON_RANGE[0] <= lon && lon <= LON_RANGE[1] && LAT_RANGE[0] <= lat && lat <= LAT_RANGE[1]

function cross(o: Pos, a: Pos, b: Pos): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

/** Convex hull of the vertices inside the sanity box; null if fewer than 3 or degenerate. */
function hull(geometry: unknown): PolygonalGeom | null {
  if (!isObj(geometry)) return null
  const all: Pos[] = []
  vertices(geometry.coordinates, all)
  const seen = new Set<string>()
  const pts = all.filter((p) => {
    const k = `${p[0]},${p[1]}`
    if (!inBox(p[0], p[1]) || seen.has(k)) return false
    seen.add(k)
    return true
  })
  if (pts.length < 3) return null
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: Pos[]): Pos[] => {
    const h: Pos[] = []
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop()
      h.push(p)
    }
    h.pop()
    return h
  }
  const ring = [...half(pts), ...half([...pts].reverse())]
  if (ring.length < 3) return null
  return { type: 'Polygon', coordinates: [[...ring, ring[0]].map((p) => [p[0], p[1]])] }
}

/** A [lon, lat] position (a third value is dropped), or null if malformed. */
function position(p: unknown): number[] | null {
  if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3)) return null
  const xs = p.map(coord)
  return xs.some((v) => v === null) ? null : [xs[0]!, xs[1]!]
}

/** A list of positions (at least `min`), or null if malformed. */
function positions(ps: unknown, min: number): number[][] | null {
  if (!Array.isArray(ps) || ps.length < min) return null
  const out: number[][] = []
  for (const p of ps) {
    const q = position(p)
    if (q === null) return null
    out.push(q)
  }
  return out
}

/** Point / LineString / MultiPoint / MultiLineString, or null if malformed or empty. */
function readPuntalLineal(g: Obj): LinealPuntalGeom | null {
  if (g.type === 'Point') {
    const p = position(g.coordinates)
    return p && { type: 'Point', coordinates: p }
  }
  if (g.type === 'MultiPoint') {
    const ps = positions(g.coordinates, 1)
    return ps && { type: 'MultiPoint', coordinates: ps }
  }
  if (g.type === 'LineString') {
    const ps = positions(g.coordinates, 2)
    return ps && { type: 'LineString', coordinates: ps }
  }
  if (g.type === 'MultiLineString') {
    if (!Array.isArray(g.coordinates) || g.coordinates.length === 0) return null
    const ls: number[][][] = []
    for (const l of g.coordinates) {
      const ps = positions(l, 2)
      if (ps === null) return null
      ls.push(ps)
    }
    return { type: 'MultiLineString', coordinates: ls }
  }
  return null
}

/**
 * A feature geometry as a closed 2D area geometry, or null if malformed/empty. Polygon,
 * MultiPolygon and a GeometryCollection with polygons (flattened to one MultiPolygon) are
 * polygonal; Point, LineString, their Multi variants and a GeometryCollection of those are kept
 * as is (the rules' 10 m tolerance applies; the caller flags them unreadable too).
 */
function readGeometry(g: unknown): AreaGeom | null {
  if (!isObj(g)) return null
  const ring = (r: unknown): number[][] | null => {
    if (!Array.isArray(r) || r.length < 3) return null
    const pts: number[][] = []
    for (const p of r) {
      if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3)) return null
      const xs = p.map(coord)
      if (xs.some((v) => v === null)) return null
      pts.push([xs[0]!, xs[1]!])
    }
    const a = pts[0]
    const b = pts[pts.length - 1]
    if (a[0] !== b[0] || a[1] !== b[1]) pts.push([a[0], a[1]])
    return pts.length >= 4 ? pts : null
  }
  const poly = (rs: unknown): number[][][] | null => {
    if (!Array.isArray(rs) || rs.length === 0) return null
    const out: number[][][] = []
    for (const r of rs) {
      const rr = ring(r)
      if (rr === null) return null
      out.push(rr)
    }
    return out
  }
  if (g.type === 'Polygon') {
    const p = poly(g.coordinates)
    return p && { type: 'Polygon', coordinates: p }
  }
  if (g.type === 'MultiPolygon') {
    if (!Array.isArray(g.coordinates) || g.coordinates.length === 0) return null
    const ps: number[][][][] = []
    for (const c of g.coordinates) {
      const p = poly(c)
      if (p === null) return null
      ps.push(p)
    }
    return { type: 'MultiPolygon', coordinates: ps }
  }
  if (g.type === 'GeometryCollection') {
    // polygonal members only, flattened to one MultiPolygon; a malformed polygonal member voids it
    if (!Array.isArray(g.geometries)) return null
    const ps: number[][][][] = []
    for (const m of g.geometries) {
      if (!isObj(m) || (m.type !== 'Polygon' && m.type !== 'MultiPolygon')) continue
      const r = readGeometry(m) as PolygonalGeom | null // m is Polygon/MultiPolygon
      if (r === null) return null
      if (r.type === 'Polygon') ps.push(r.coordinates)
      else ps.push(...r.coordinates)
    }
    if (ps.length) return { type: 'MultiPolygon', coordinates: ps }
    // no polygons: kept whole if every member is a point/line geometry (an empty one is dropped)
    const ms: LinealPuntalGeom[] = []
    for (const m of g.geometries) {
      const r = isObj(m) ? readPuntalLineal(m) : null
      if (r === null) return null
      ms.push(r)
    }
    return ms.length ? { type: 'GeometryCollection', geometries: ms } : null
  }
  return readPuntalLineal(g)
}

const isPolygonal = (g: AreaGeom): g is PolygonalGeom => g.type === 'Polygon' || g.type === 'MultiPolygon'

function allVertices(g: AreaGeom): number[][] {
  switch (g.type) {
    case 'Polygon': return g.coordinates.flat()
    case 'MultiPolygon': return g.coordinates.flat(2)
    case 'Point': return [g.coordinates]
    case 'MultiPoint': case 'LineString': return g.coordinates
    case 'MultiLineString': return g.coordinates.flat()
    case 'GeometryCollection': return g.geometries.flatMap(allVertices)
  }
}

function inFinland(g: AreaGeom): boolean {
  return allVertices(g).every(([lon, lat]) => inBox(lon, lat))
}

/** Dropped feature that could have been an active/possibly active R/D/Other area. */
function relevantUnreadable(p: Obj): boolean {
  if (typeof p.airspaceclass !== 'string' || !Object.hasOwn(KIND, p.airspaceclass)) return false
  return p.active !== false || p.becomingActive === true
}

/**
 * Flyk sometimes garbles a feature's shape while the NOTAM it came from carries the right polygon
 * (seen: "AREA LATERAL LIMITS" read as an area named LATERAL with text coordinates). The first NOTAM
 * polygon that is a usable ring in Finland, with that NOTAM's id as the name; else null.
 */
function notamPolygon(p: Obj): { geom: PolygonalGeom; name: string | null } | null {
  if (!Array.isArray(p.notams)) return null
  for (const n of p.notams) {
    if (!isObj(n) || !Array.isArray(n.coordinates)) continue
    const g = readGeometry({ type: 'Polygon', coordinates: [n.coordinates] })
    if (g !== null && isPolygonal(g) && inFinland(g))
      return { geom: g, name: typeof n.id === 'string' && n.id.trim() ? n.id : null }
  }
  return null
}

/** Feed identity of a parsed area (its code, or #n for a feature without one). */
export function temporaryIdent(a: Area): string {
  return a.code || a.id.replace(/^temp-unreadable-/, '').replace(/^temp-/, '')
}

export interface ParsedTemporary {
  areas: Area[]
  unreadable: string[]
  considered: number
  skipped: [string, string][] // [ident, reason]
  idents: string[]
}

/**
 * Areas from the supplements feed. Throws if the body is not a GeoJSON FeatureCollection.
 * A feature with a vertex outside Finland (or otherwise unusable) is dropped and recorded in
 * `skipped`; the others are kept. Unknown fields (notams, activity text, urls) are not retained.
 */
export function parseTemporary(json: unknown): ParsedTemporary {
  let features: unknown = null
  try {
    const doc = parseJson(json)
    if (isObj(doc) && doc.type === 'FeatureCollection') features = doc.features
  } catch {
    features = null
  }
  if (!Array.isArray(features)) throw new Error('temporary: not a GeoJSON FeatureCollection')
  const areas: Area[] = []
  const skipped: [string, string][] = []
  const unreadable: string[] = []
  const idents: string[] = []
  features.forEach((f, n) => {
    const rawProps = isObj(f) ? f.properties : undefined
    const badProps = rawProps !== undefined && rawProps !== null && !isObj(rawProps)
    const p: Obj = isObj(rawProps) ? rawProps : {}
    const code = typeof p.code === 'string' ? p.code : null
    const ident = code || `#${n}`
    idents.push(ident)
    let geom = isObj(f) && !badProps ? readGeometry(f.geometry) : null
    if (geom !== null && !inFinland(geom)) geom = null
    let notamName: string | null = null
    if (geom === null && !badProps) {
      const n = notamPolygon(p)
      if (n !== null) [geom, notamName] = [n.geom, n.name]
    }
    if (geom === null) {
      skipped.push([ident, 'unreadable'])
      if (relevantUnreadable(p)) {
        unreadable.push(ident)
        const h = isObj(f) ? hull(f.geometry) : null
        if (h !== null) {
          const name = typeof p.name === 'string' && p.name.trim() ? p.name : ident
          areas.push({
            id: `temp-unreadable-${ident}`, name, kind: 'OTHER', geom: h,
            floor: { valueM: 0, ref: 'SFC' }, ceiling: { valueM: Infinity, ref: 'UNL' }, source: 'temporary',
            activation: 'unreadable', temporary: true, code,
          })
        }
      }
      return
    }
    // a point/line cannot bound an area: kept (10 m tolerance) but the answer must still warn
    if (!isPolygonal(geom) && relevantUnreadable(p)) unreadable.push(ident)
    const cls = p.airspaceclass
    const name = notamName ?? (typeof p.name === 'string' && p.name.trim() ? p.name : ident)
    areas.push({
      id: `temp-${ident}`, name,
      kind: typeof cls === 'string' && Object.hasOwn(KIND, cls) ? KIND[cls] : 'NOTAM',
      geom,
      floor: parseAlt(p.lower) ?? { valueM: 0, ref: 'SFC' },
      ceiling: parseAlt(p.upper) ?? { valueM: Infinity, ref: 'UNL' },
      source: 'temporary',
      activation: typeof p.active !== 'boolean' ? 'unknown' : p.active ? 'active' : 'inactive',
      temporary: true, code, becomingActive: p.becomingActive === true,
      start: parseIsoTime(p.start), end: parseIsoTime(p.end),
    })
  })
  return { areas, unreadable, considered: features.length, skipped, idents }
}
