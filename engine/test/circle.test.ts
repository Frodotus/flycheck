import { describe, expect, it } from 'vitest'
import { checkCircle } from '../src/circle'
import { evaluate, nearestEdges, zoneEdges } from '../src/verdict'
import type { PolygonGeom } from '../src/geo'
import type { Alt, Announcement, Area, AreaKind, Context, LanduseHit, Profile } from '../src/models'

const LAT = 62.0
const LON = 25.0
const NOW = new Date('2026-12-07T12:00:00Z')
const SFC: Alt = { valueM: 0, ref: 'SFC' }
const UNL: Alt = { valueM: Infinity, ref: 'UNL' }
const P = (o: Partial<Profile> & Pick<Profile, 'ruleSet' | 'aircraft'>): Profile => ({
  subcategory: null, uasClass: null, vlosException: false, massKg: null, ...o,
})
const RC = P({ ruleSet: 'sil16', aircraft: 'rc' })
const A3 = P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A3', uasClass: 'C3' })
const M_LAT = 111_320
const M_LON = 111_320 * Math.cos((LAT * Math.PI) / 180)

/** A 1 km square whose near (south) edge is `northM` metres north of the centre. */
function squareNorth(northM: number, sizeM = 1000): PolygonGeom {
  const y0 = LAT + northM / M_LAT, y1 = LAT + (northM + sizeM) / M_LAT
  const dx = sizeM / 2 / M_LON
  return { type: 'Polygon', coordinates: [[[LON + dx, y0], [LON + dx, y1], [LON - dx, y1], [LON - dx, y0], [LON + dx, y0]]] }
}
/** A square centred on the centre (the centre is inside). */
function around(sizeM = 1000): PolygonGeom {
  const dy = sizeM / 2 / M_LAT, dx = sizeM / 2 / M_LON
  return { type: 'Polygon', coordinates: [[[LON + dx, LAT - dy], [LON + dx, LAT + dy], [LON - dx, LAT + dy], [LON - dx, LAT - dy], [LON + dx, LAT - dy]]] }
}
function area(kind: AreaKind, name: string, geom: PolygonGeom): Area {
  return {
    id: `id-${name}`, name, kind, geom, floor: SFC, ceiling: UNL, source: 'test', activation: 'permanent', conditions: null,
    uasMaxAglM: null, temporary: false, code: null, becomingActive: false, start: null, end: null,
  }
}
function ctx(areas: Area[] = [], o: { ann?: Announcement[]; landuse?: LanduseHit[] | null } = {}): Context {
  return {
    areas, density: { gridId: 'g', residents: 10 }, terrainM: 100, announcements: o.ann ?? [], traffic: [],
    stale: new Set(), now: NOW, reservations: null, areaStatus: null, temporaryUnreadable: [], aerial: [], aerodromes: [],
    landuse: o.landuse === undefined ? [] : o.landuse,
  }
}
function ann(northM: number, radiusM: number): Announcement {
  return {
    id: 'a1', start: new Date(NOW.getTime() - 3600_000), end: new Date(NOW.getTime() + 3600_000),
    lat: LAT + northM / M_LAT, lon: LON, maxAltM: 120, radiusM, type: 'drone', description: '',
  }
}

describe('checkCircle', () => {
  it('a zone 1 km away is not hit by a 900 m circle and is hit by a 1100 m circle', () => {
    const c = ctx([area('P', 'EFP1', squareNorth(1000))])
    expect(checkCircle(LAT, LON, 900, RC, c).hits).toHaveLength(0)
    const r = checkCircle(LAT, LON, 1100, RC, c)
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0].edge.name).toBe('EFP1')
    expect(r.radiusM).toBe(1100)
  })

  it('the circle verdict is the worst of the centre and the touched zones', () => {
    const c = ctx([area('UAS_PROHIBITING', 'Z1', squareNorth(1000))])
    expect(checkCircle(LAT, LON, 900, RC, c).verdict).toBe('voit')
    const r = checkCircle(LAT, LON, 1500, RC, c)
    expect(r.verdict).toBe('ei')
    expect(r.hits[0].verdict).toBe('ei')
  })

  it('centre inside a zone: listed as inside and counted', () => {
    const c = ctx([area('R', 'EFR1', around())])
    const r = checkCircle(LAT, LON, 200, RC, c)
    expect(r.hits[0].edge.inside).toBe(true)
    expect(r.hits[0].edge.name).toBe('EFR1')
    expect(r.verdict).toBe(evaluate(LAT, LON, RC, c).verdict)
    expect(r.verdict).toBe('ei')
  })

  it('announcements overlap by centre distance < r + their radius', () => {
    const c = ctx([], { ann: [ann(1500, 600)] })
    expect(checkCircle(LAT, LON, 1000, RC, c).announcements.map((a) => a.id)).toEqual(['a1'])
    expect(checkCircle(LAT, LON, 800, RC, c).announcements).toEqual([])
  })

  it('A3 beyond the loaded residential data is never green', () => {
    const c = ctx([], { landuse: [] })
    const far = checkCircle(LAT, LON, 2500, A3, c)
    expect(far.landuseShort).toBe(true)
    expect(far.verdict).toBe('tarkista')
    const near = checkCircle(LAT, LON, 1500, A3, c)
    expect(near.landuseShort).toBe(false)
    expect(near.verdict).toBe('voit')
  })

  it('A3: a circle reaching into the 150 m of a residential area is ei (probe ctx is the centre\'s)', () => {
    const hit: LanduseHit = { kind: 'residential', name: 'Väinölä', distanceM: 600, inside: false, point: [LON, LAT + 600 / M_LAT] }
    const c = ctx([], { landuse: [hit] })
    expect(checkCircle(LAT, LON, 400, A3, c).verdict).toBe('voit')
    const r = checkCircle(LAT, LON, 1000, A3, c)
    expect(r.hits.map((h) => [h.edge.kind, h.verdict])).toEqual([['LANDUSE', 'ei']])
    expect(r.verdict).toBe('ei')
  })

  it('radius is clamped to 10 km', () => {
    expect(checkCircle(LAT, LON, 25_000, RC, ctx()).radiusM).toBe(10_000)
  })

  it("zoneEdges keeps nearestEdges' answer", () => {
    const c = ctx([
      area('P', 'A', squareNorth(500)), area('R', 'B', squareNorth(3000)),
      area('UAS_PROHIBITING', 'C', squareNorth(1200)), area('TSA', 'D', squareNorth(2000)),
    ])
    const all = [...zoneEdges(LAT, LON, c, RC)].sort((x, y) => x.distanceM - y.distanceM)
    expect(nearestEdges(LAT, LON, c, RC, 3)).toEqual(all.slice(0, 3))
    expect(all).toHaveLength(4)
  })
})
