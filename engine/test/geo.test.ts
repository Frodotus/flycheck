import fixture from './round-fixture.json'
import { describe, expect, it } from 'vitest'
import {
  bearing8,
  contains,
  distanceToBoundary,
  distanceToGeometry,
  nearestBoundaryPoint,
  type AreaGeom,
  projectGeometry,
  roundHalfEven,
  toLonLat,
  toXY,
} from '../src/geo'

// Expected values from Python: lennatys.geo.to_xy / to_lonlat (pyproj, EPSG:4326 -> EPSG:3067).
describe('projection', () => {
  it('toXY matches pyproj to 1 mm', () => {
    const cases: [number, number, number, number][] = [
      [60.1699, 24.9384, 385611.3166849422, 6672118.380202087],
      [62.0, 25.0, 395257.320143905, 6875794.504846462],
      [65.5, 27.3, 513881.9794567592, 7264213.530713592],
    ]
    for (const [lat, lon, x, y] of cases) {
      const [px, py] = toXY(lat, lon)
      expect(Math.abs(px - x)).toBeLessThan(0.001)
      expect(Math.abs(py - y)).toBeLessThan(0.001)
    }
  })

  it('toLonLat rounds to 6 dp like Python', () => {
    expect(toLonLat(395257.320143905, 6875794.504846462)).toEqual([25.0, 62.0])
    expect(toLonLat(385000.0, 6900000.0)).toEqual([24.788546, 62.214143])
  })
})

const outer = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]]
const hole = [[400, 400], [600, 400], [600, 600], [400, 600], [400, 400]]
const holed = { type: 'Polygon' as const, coordinates: [outer, hole] }
const multi = {
  type: 'MultiPolygon' as const,
  coordinates: [
    [outer],
    [[[3000, 0], [4000, 0], [4000, 1000], [3000, 1000], [3000, 0]]],
  ],
}

// Expected values from shapely (distance / nearest_points) on the same planar shapes.
describe('planar distance', () => {
  it('is 0 inside the shell and outside holes', () => {
    expect(distanceToGeometry([100, 100], holed)).toBe(0)
  })
  it('point in hole is outside; distance to hole edge', () => {
    expect(distanceToGeometry([500, 450], holed)).toBeCloseTo(50, 9)
    expect(distanceToBoundary([500, 450], holed)).toBeCloseTo(50, 9)
    expect(nearestBoundaryPoint([500, 450], holed)).toEqual([500, 400])
  })
  it('outside points', () => {
    expect(distanceToGeometry([1100, 500], holed)).toBeCloseTo(100, 9)
    expect(distanceToGeometry([500, -30], holed)).toBeCloseTo(30, 9)
    expect(distanceToGeometry([1200, 1300], holed)).toBeCloseTo(360.5551275463989, 9)
    expect(nearestBoundaryPoint([1200, 1300], holed)).toEqual([1000, 1000])
  })
  it('boundary distance of an inside point', () => {
    expect(distanceToGeometry([500, 100], holed)).toBe(0)
    expect(distanceToBoundary([500, 100], holed)).toBeCloseTo(100, 9)
  })
  it('MultiPolygon uses the nearest part', () => {
    expect(distanceToGeometry([2600, 500], multi)).toBeCloseTo(400, 9)
    expect(nearestBoundaryPoint([2600, 500], multi)).toEqual([3000, 500])
    expect(distanceToGeometry([1500, 500], multi)).toBeCloseTo(500, 9)
    expect(nearestBoundaryPoint([1500, 500], multi)).toEqual([1000, 500])
    expect(distanceToGeometry([3500, 500], multi)).toBe(0)
  })
})

describe('contains (tolerance, ported from tests/test_geo.py)', () => {
  const DLAT = 0.0045
  const DLON = 0.0095
  const lonOffset = (m: number) => m / (111_320 * 0.4695)
  const ring = [
    [25.0 - DLON, 62.0 - DLAT], [25.0 + DLON, 62.0 - DLAT],
    [25.0 + DLON, 62.0 + DLAT], [25.0 - DLON, 62.0 + DLAT], [25.0 - DLON, 62.0 - DLAT],
  ]
  const area = projectGeometry({ type: 'Polygon', coordinates: [ring] })
  const edge = 25.0 + DLON

  it('inside and within 10 m', () => {
    expect(contains(area, 62.0, 25.0)).toBe(true)
    expect(contains(area, 62.0, edge + lonOffset(5))).toBe(true)
    expect(contains(area, 62.0, edge + lonOffset(50))).toBe(false)
  })
  it('exactly on a vertex', () => {
    expect(contains(area, 62.0 + DLAT, edge)).toBe(true)
  })
  it('distance matches Python test', () => {
    const [x, y] = toXY(62.0, edge + lonOffset(2000))
    expect(Math.abs(distanceToGeometry([x, y], area) - 2000)).toBeLessThan(20)
    expect(distanceToGeometry(toXY(62.0, 25.0), area)).toBe(0)
  })
  it('nearest point bearing is W', () => {
    const p = toXY(62.0, edge + lonOffset(2000))
    const n = nearestBoundaryPoint(p, area)
    expect(bearing8(p[0], p[1], n[0], n[1])).toBe('W')
  })
  it('custom tolerance and polygon with hole', () => {
    const h = projectGeometry({
      type: 'Polygon',
      coordinates: [ring, [[24.999, 61.999], [25.001, 61.999], [25.001, 62.001], [24.999, 62.001], [24.999, 61.999]]],
    })
    expect(contains(h, 62.0, 25.0)).toBe(false)
    expect(contains(h, 62.0, 25.0, 200)).toBe(true)
  })
})

describe('bearing8', () => {
  it('sectors', () => {
    const o: [number, number] = [0, 0]
    const dirs: [number, number, string][] = [
      [0, 1, 'N'], [1, 1, 'NE'], [1, 0, 'E'], [1, -1, 'SE'],
      [0, -1, 'S'], [-1, -1, 'SW'], [-1, 0, 'W'], [-1, 1, 'NW'],
    ]
    for (const [dx, dy, l] of dirs) expect(bearing8(o[0], o[1], dx, dy)).toBe(l)
  })
  it('sector edges: 22.5 deg goes to NE, just below stays N', () => {
    expect(bearing8(0, 0, Math.tan((22.5 * Math.PI) / 180) + 1e-9, 1)).toBe('NE')
    expect(bearing8(0, 0, Math.tan((22.4 * Math.PI) / 180), 1)).toBe('N')
    expect(bearing8(0, 0, -0.1, 1)).toBe('N')
  })
  it('W and N from lat/lon (Python test)', () => {
    const a = toXY(62.0, 25.0)
    const w = toXY(62.0, 24.0)
    const n = toXY(63.0, 25.0)
    expect(bearing8(a[0], a[1], w[0], w[1])).toBe('W')
    expect(bearing8(a[0], a[1], n[0], n[1])).toBe('N')
  })
})

describe('roundHalfEven', () => {
  it('matches Python round', () => {
    expect(roundHalfEven(2.5)).toBe(2)
    expect(roundHalfEven(3.5)).toBe(4)
    expect(roundHalfEven(-2.5)).toBe(-2)
    expect(roundHalfEven(0.125, 2)).toBe(0.12)
    expect(roundHalfEven(0.375, 2)).toBe(0.38)
    expect(roundHalfEven(1.2345, 2)).toBe(1.23)
    expect(roundHalfEven(2.7)).toBe(3)
  })
  it('decides ties on the exact binary value', () => {
    expect(roundHalfEven(1.15, 1)).toBe(1.1)
    expect(roundHalfEven(2.675, 2)).toBe(2.67)
    expect(roundHalfEven(0.35, 1)).toBe(0.3)
    expect(roundHalfEven(0.45, 1)).toBe(0.5)
    expect(roundHalfEven(-0.125, 2)).toBe(-0.12)
  })
  it('matches Python round on 2000 random cases', () => {
    for (const [x, dp, want] of fixture as [number, number, number][])
      expect(roundHalfEven(x, dp), `${x},${dp}`).toBe(want)
  })
})

describe('point and line geometries', () => {
  it('Point: planar distance', () => {
    const g: AreaGeom = { type: 'Point', coordinates: [10, 20] }
    expect(distanceToGeometry([13, 24], g)).toBeCloseTo(5, 9)
    expect(distanceToGeometry([10, 20], g)).toBe(0)
    expect(distanceToBoundary([13, 24], g)).toBeCloseTo(5, 9)
    expect(nearestBoundaryPoint([13, 24], g)).toEqual([10, 20])
  })
  it('LineString: segment distance (perpendicular and endpoint)', () => {
    const g: AreaGeom = { type: 'LineString', coordinates: [[0, 0], [100, 0], [100, 100]] }
    expect(distanceToGeometry([50, 30], g)).toBeCloseTo(30, 9)
    expect(distanceToGeometry([130, -40], g)).toBeCloseTo(50, 9)
    expect(distanceToGeometry([100, 50], g)).toBe(0)
    expect(nearestBoundaryPoint([50, 30], g)).toEqual([50, 0])
  })
  it('Multi* and GeometryCollection take the nearest member', () => {
    expect(distanceToGeometry([0, 0], { type: 'MultiPoint', coordinates: [[3, 4], [30, 40]] })).toBeCloseTo(5, 9)
    expect(distanceToGeometry([0, 5], { type: 'MultiLineString', coordinates: [[[10, 0], [20, 0]], [[-3, 0], [-3, 10]]] })).toBeCloseTo(3, 9)
    expect(distanceToGeometry([0, 0], { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [6, 8] }] })).toBeCloseTo(10, 9)
  })
  it('contains uses the 10 m tolerance on lon/lat Point and projected LineString', () => {
    const [x, y] = toXY(62, 25)
    expect(contains({ type: 'Point', coordinates: [x, y + 8] }, 62, 25)).toBe(true)
    expect(contains({ type: 'Point', coordinates: [x, y + 12] }, 62, 25)).toBe(false)
    expect(contains(projectGeometry({ type: 'LineString', coordinates: [[24.99, 62.00007], [25.01, 62.00007]] }), 62, 25)).toBe(true)
    expect(contains(projectGeometry({ type: 'LineString', coordinates: [[24.99, 62.00045], [25.01, 62.00045]] }), 62, 25)).toBe(false)
  })
})
