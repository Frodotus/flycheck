import proj4 from 'proj4'

// Same definition pyproj reports for EPSG:3067 (ETRS-TM35FIN).
export const EPSG3067 = '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs'
const WGS84 = '+proj=longlat +datum=WGS84 +no_defs'
const fwd = proj4(WGS84, EPSG3067)

export type XY = [number, number]
type Ring = number[][]
export type PolygonGeom = { type: 'Polygon'; coordinates: Ring[] }
export type MultiPolygonGeom = { type: 'MultiPolygon'; coordinates: Ring[][] }
export type PolygonalGeom = PolygonGeom | MultiPolygonGeom
export type PointGeom = { type: 'Point'; coordinates: number[] }
export type MultiPointGeom = { type: 'MultiPoint'; coordinates: number[][] }
export type LineStringGeom = { type: 'LineString'; coordinates: number[][] }
export type MultiLineStringGeom = { type: 'MultiLineString'; coordinates: number[][][] }
export type LinealPuntalGeom = PointGeom | MultiPointGeom | LineStringGeom | MultiLineStringGeom
/** A collection without polygons (members are Point/LineString and their Multi variants). */
export type CollectionGeom = { type: 'GeometryCollection'; geometries: LinealPuntalGeom[] }
/** Any geometry a temporary area can carry: polygonal, or point/line (distance only). */
export type AreaGeom = PolygonalGeom | LinealPuntalGeom | CollectionGeom
/** Planar geometry: same shape as GeoJSON, coordinates in EPSG:3067 metres. */
export type PlanarGeom = AreaGeom

export function toXY(lat: number, lon: number): XY {
  const [x, y] = fwd.forward([lon, lat])
  return [x, y]
}

/** EPSG:3067 metres -> [lon, lat], unrounded (pyproj inverse transform). */
export function fromXY(x: number, y: number): [number, number] {
  const [lon, lat] = fwd.inverse([x, y])
  return [lon, lat]
}

/** EPSG:3067 metres -> [lon, lat], rounded to 6 dp (~0.1 m). */
export function toLonLat(x: number, y: number): [number, number] {
  const [lon, lat] = fwd.inverse([x, y])
  return [roundHalfEven(lon, 6), roundHalfEven(lat, 6)]
}

/** Project a GeoJSON (lon/lat) geometry to planar EPSG:3067. */
export function projectGeometry(g: AreaGeom): PlanarGeom {
  const pt = ([lon, lat]: number[]) => toXY(lat, lon) as number[]
  const ring = (r: Ring) => r.map(pt)
  switch (g.type) {
    case 'Polygon': return { type: 'Polygon', coordinates: g.coordinates.map(ring) }
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map(ring)) }
    case 'Point': return { type: 'Point', coordinates: pt(g.coordinates) }
    case 'MultiPoint': return { type: 'MultiPoint', coordinates: g.coordinates.map(pt) }
    case 'LineString': return { type: 'LineString', coordinates: ring(g.coordinates) }
    case 'MultiLineString': return { type: 'MultiLineString', coordinates: g.coordinates.map(ring) }
    case 'GeometryCollection':
      return { type: 'GeometryCollection', geometries: g.geometries.map((m) => projectGeometry(m) as LinealPuntalGeom) }
  }
}

function polygons(g: PlanarGeom): Ring[][] {
  switch (g.type) {
    case 'Polygon': return [g.coordinates]
    case 'MultiPolygon': return g.coordinates
    default: return []
  }
}

/** Open polylines of a non-polygonal geometry; a point is a degenerate one-vertex line. */
function lines(g: PlanarGeom): number[][][] {
  switch (g.type) {
    case 'Point': return [[g.coordinates]]
    case 'MultiPoint': return g.coordinates.map((p) => [p])
    case 'LineString': return [g.coordinates]
    case 'MultiLineString': return g.coordinates
    case 'GeometryCollection': return g.geometries.flatMap(lines)
    default: return []
  }
}

function segDist2(px: number, py: number, a: number[], b: number[]): [number, number, number] {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  let t = len2 === 0 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  const qx = a[0] + t * dx
  const qy = a[1] + t * dy
  return [(px - qx) ** 2 + (py - qy) ** 2, qx, qy]
}

function inRing(px: number, py: number, r: Ring): boolean {
  let inside = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]
    const [xj, yj] = r[j]
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function inPolygon(px: number, py: number, rings: Ring[]): boolean {
  if (!inRing(px, py, rings[0])) return false
  for (let i = 1; i < rings.length; i++) if (inRing(px, py, rings[i])) return false
  return true
}

function nearestOnBoundary([px, py]: XY, g: PlanarGeom): { d2: number; pt: XY } {
  let best = { d2: Infinity, pt: [NaN, NaN] as XY }
  const scan = (r: Ring) => {
    if (r.length === 1) r = [r[0], r[0]]
    for (let i = 0; i + 1 < r.length; i++) {
      const [d2, qx, qy] = segDist2(px, py, r[i], r[i + 1])
      if (d2 < best.d2) best = { d2, pt: [qx, qy] }
    }
  }
  for (const rings of polygons(g)) rings.forEach(scan)
  lines(g).forEach(scan)
  return best
}

/** Metres from a planar point to the geometry (point/line: plain distance); 0 when inside (holes excluded). */
export function distanceToGeometry(pt: XY, g: PlanarGeom): number {
  for (const rings of polygons(g)) if (inPolygon(pt[0], pt[1], rings)) return 0
  return Math.sqrt(nearestOnBoundary(pt, g).d2)
}

/** Metres from a planar point to the nearest ring edge (also for inside points). */
export function distanceToBoundary(pt: XY, g: PlanarGeom): number {
  return Math.sqrt(nearestOnBoundary(pt, g).d2)
}

/**
 * Nearest point on the ring edges. For a point inside the area this is still a
 * boundary point (Python's nearest_point_bearing returns "N" when inside;
 * callers must handle the inside case themselves).
 */
export function nearestBoundaryPoint(pt: XY, g: PlanarGeom): XY {
  return nearestOnBoundary(pt, g).pt
}

/** Planar distance to the area <= tolerance (default 10 m); inside counts. */
export function contains(g: PlanarGeom, lat: number, lon: number, tol = 10): boolean {
  return distanceToGeometry(toXY(lat, lon), g) <= tol
}

const LABELS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const
export type Bearing8 = (typeof LABELS)[number]

export function bearing8(x1: number, y1: number, x2: number, y2: number): Bearing8 {
  const deg = (((Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI) % 360 + 360) % 360
  return LABELS[Math.floor((deg + 22.5) / 45) % 8]
}

/** Python-style round(): ties are decided on the exact binary value (half-even). */
export function roundHalfEven(x: number, dp = 0): number {
  if (!Number.isFinite(x)) return x
  const neg = x < 0
  // toFixed with enough digits is the exact decimal expansion of a double
  const str = Math.abs(x).toFixed(Math.min(100, dp + 60))
  const dot = str.indexOf('.')
  const intDigits = str.slice(0, dot) + str.slice(dot + 1, dot + 1 + dp)
  const rest = str.slice(dot + 1 + dp)
  let n = BigInt(intDigits)
  const first = rest.charCodeAt(0) - 48
  const tail = /[1-9]/.test(rest.slice(1))
  if (first > 5 || (first === 5 && (tail || n % 2n === 1n))) n += 1n
  const r = Number(`${n}e-${dp}`)
  return neg ? -r : r
}
