import { broken, feat, fc, one, ring, LAT, LON, type Obj } from './feedHelpers'
import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/verdict'
import type { Context, Profile } from '../src/models'
import { parseAreaStatus, parseIsoTime, parseAlt, parseAnnouncements, parseReservations, parseTemporary, temporaryIdent } from '../src/flyk'
import { temporaryActivity } from '../src/verdict'

import supplements from './fixtures/supplements_sample.json'
import flykAnns from './fixtures/flyk_announcements.json'
import reservationsSample from './fixtures/reservations_sample.json'

const NOW = new Date('2026-12-07T12:00:00Z')

const STRAY = [[LON - 0.01, LAT - 0.01], [LON + 0.01, LAT - 0.01], [LON, LAT + 0.01]]

describe('parseTemporary', () => {
  it('maps classes', () => {
    const r = parseTemporary(fc(feat('A', 'TEMPO R'), feat('B', 'TEMPO D'), feat('C', 'Other'), feat('D', null)))
    expect(r.areas.map((a) => a.kind)).toEqual(['R', 'D', 'OTHER', 'NOTAM'])
    expect(r.areas.every((a) => a.temporary && a.source === 'temporary')).toBe(true)
    expect(r.areas[0].code).toBe('A')
    expect(r.areas[0].activation).toBe('active')
  })

  it.each([
    ['GND', 0, 'SFC'], ['SFC', 0, 'SFC'], ['700 FT MSL', 700 * 0.3048, 'MSL'], ['1300FT AMSL', 1300 * 0.3048, 'MSL'],
    ['120M AGL', 120, 'AGL'], ['100 FT AGL', 100 * 0.3048, 'AGL'], [' unl ', Infinity, 'UNL'],
  ])('parseAlt %s', (t, v, ref) => {
    const a = parseAlt(t)!
    expect(a.ref).toBe(ref)
    expect(a.valueM).toBeCloseTo(v as number, 9)
  })

  it.each(['000', '999', '', null, 'FL95', 5])('parseAlt unparseable %s', (t) => expect(parseAlt(t)).toBeNull())

  it('unparseable altitudes are conservative', () => {
    let a = one('T1', 'TEMPO D', { lower: '000', upper: '999' })
    expect(a.floor).toEqual({ valueM: 0, ref: 'SFC' })
    expect(a.ceiling.ref).toBe('UNL')
    a = one('T1', 'TEMPO D', { lower: 'GND', upper: '30M AGL' })
    expect(a.ceiling).toEqual({ valueM: 30, ref: 'AGL' })
  })

  it('times and flags', () => {
    let a = one('T1', 'TEMPO D', { active: false, becomingActive: true, start: '2026-12-08T08:00:00Z', end: '2026-12-09T08:00:00+00:00' })
    expect(a.activation).toBe('inactive')
    expect(a.becomingActive).toBe(true)
    expect(a.start!.toISOString()).toBe('2026-12-08T08:00:00.000Z')
    expect(a.end!.toISOString()).toBe('2026-12-09T08:00:00.000Z')
    a = one()
    expect(a.start).toBeNull()
    expect(a.end).toBeNull()
    const f = feat()
    const p = f.properties as Obj
    delete p.active
    delete p.becomingActive
    a = parseTemporary(fc(f)).areas[0]
    expect(a.activation).toBe('unknown')
    expect(a.becomingActive).toBe(false)
  })

  it('naive times are UTC, offsets and fractions work', () => {
    expect(one('T', 'TEMPO D', { start: '2026-12-08T08:00:00' }).start!.toISOString()).toBe('2026-12-08T08:00:00.000Z')
    expect(one('T', 'TEMPO D', { start: '2026-12-08T10:00:00+02:00' }).start!.toISOString()).toBe('2026-12-08T08:00:00.000Z')
    expect(one('T', 'TEMPO D', { start: '2026-12-08T08:00:00.123456Z' }).start!.getUTCMilliseconds()).toBe(123)
    expect(one('T', 'TEMPO D', { start: 'garbage' }).start).toBeNull()
  })

  it('drops a stray vertex feature but keeps the others', () => {
    const bad = ring()
    bad[2] = [10.0, 0.0]
    const r = parseTemporary(fc(feat('OK1'), feat('EFR1919', 'TEMPO R', { coords: bad }), feat('OK2')))
    expect(r.areas.filter((a) => a.activation !== 'unreadable').map((a) => a.code)).toEqual(['OK1', 'OK2'])
    expect(r.skipped.map((s) => s[0])).toEqual(['EFR1919'])
    expect(r.unreadable).toEqual(['EFR1919'])
  })

  it('does not retain unknown fields', () => {
    const a = one('T1', 'TEMPO D', { notams: [{ text: 'SECRET NOTAM' }], activity: 'private text', url: 'http://x' })
    const s = JSON.stringify(a)
    expect(s).not.toMatch(/SECRET|private|http/)
  })

  it.each(['not json', '[]', '{"features": 3}', '{"type":"Feature"}'])('invalid body throws: %s', (b) => {
    expect(() => parseTemporary(b)).toThrow()
  })

  it('empty FeatureCollection is fine', () => {
    expect(parseTemporary(fc()).areas).toEqual([])
  })

  it('fixture sample (live feed ships malformed string/NaN coordinates)', () => {
    const r = parseTemporary(supplements)
    expect(new Set(r.areas.map((a) => a.kind))).toEqual(new Set(['R', 'D', 'OTHER', 'NOTAM']))
    expect(r.areas.some((a) => a.name === 'LATERAL')).toBe(false)
    expect(r.considered).toBe(8)
    expect(JSON.stringify(r.areas)).not.toContain('notams')
  })

  it('malformed geometry dropped, others kept', () => {
    const b = feat('BAD')
    ;(b.geometry as Obj).coordinates = [['1,2NaN', '3,4']]
    expect(parseTemporary(fc(b, feat('OK'))).areas.map((a) => a.code)).toEqual(['OK'])
  })

  it('accepts bare NaN tokens like Python json', () => {
    const body = '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[NaN,1],[2,3],[4,5],[NaN,1]]]},"properties":{"code":"N","airspaceclass":"TEMPO R","active":true}}]}'
    const r = parseTemporary(body)
    expect(r.skipped).toEqual([['N', 'unreadable']])
    expect(r.unreadable).toEqual(['N'])
  })

  it('feature without code gets #n identity', () => {
    const r = parseTemporary(fc(feat('A'), feat(null)))
    expect(r.idents).toEqual(['A', '#1'])
    expect(r.areas.map(temporaryIdent)).toEqual(['A', '#1'])
  })

  it('polygons with holes and multipolygons survive', () => {
    const f = feat('H')
    ;(f.geometry as Obj).coordinates = [ring(), ring(LON, LAT, 0.002)]
    expect(parseTemporary(fc(f)).areas[0].geom.type).toBe('Polygon')
    const m = feat('M')
    m.geometry = { type: 'MultiPolygon', coordinates: [[ring()], [ring(LON + 1, LAT)]] }
    expect(parseTemporary(fc(m)).areas[0].geom.type).toBe('MultiPolygon')
  })
})

describe('temporaryActivity over parsed areas', () => {
  const PAST = new Date(NOW.getTime() - 3600_000).toISOString()
  const FUTURE = new Date(NOW.getTime() + 3600_000).toISOString()
  const act = (o: Obj) => temporaryActivity(one('T1', 'TEMPO D', o), NOW)
  it('rules', () => {
    expect(act({})).toBe('active')
    expect(act({ end: FUTURE })).toBe('active')
    expect(act({ end: PAST })).toBe('expired')
    expect(act({ active: false, becomingActive: true, start: FUTURE })).toBe('becoming')
    expect(act({ active: false, becomingActive: true, start: null })).toBe('becoming')
    expect(act({ active: false, becomingActive: true, start: PAST })).toBe('active')
    expect(act({ active: false, becomingActive: true, start: PAST, end: PAST })).toBe('expired')
    expect(act({ active: false })).toBe('inactive')
    expect(act({ active: null })).toBe('unknown')
    expect(act({ active: null, end: PAST })).toBe('unknown')
    const [hull] = parseTemporary(fc(broken('H', 'TEMPO R', {}, STRAY))).areas
    expect(temporaryActivity(hull, NOW)).toBe('unreadable')
  })
})

describe('unreadable features fail safe', () => {
  it("broken shape, but the NOTAM's own polygon is good: a normal area named after the NOTAM, no warning", () => {
    const notamRing = ring().slice(0, 4) // open ring: closed by the parser
    const f = broken('LATERAL', 'Other', { notams: [{ id: 'B2064/26', coordinates: notamRing }] })
    const r = parseTemporary(fc(f))
    expect(r.unreadable).toEqual([])
    expect(r.skipped).toEqual([])
    expect(r.areas.map((a) => [a.id, a.name, a.kind, a.activation, a.geom.type]))
      .toEqual([['temp-LATERAL', 'B2064/26', 'OTHER', 'active', 'Polygon']])
    expect((r.areas[0].geom as { coordinates: number[][][] }).coordinates[0]).toEqual([...notamRing, notamRing[0]])
  })
  it('a NOTAM polygon that is broken too (or outside Finland) still fails safe', () => {
    for (const coordinates of [[[LON, LAT], [LON + 0.01, LAT]], [[10, 0], [11, 0], [11, 1], [10, 0]], 'x']) {
      const r = parseTemporary(fc(broken('LATERAL', 'Other', { notams: [{ id: 'B1', coordinates }] })))
      expect(r.unreadable).toEqual(['LATERAL'])
    }
  })
  it('records code and builds hull', () => {
    const stray = [...STRAY, [10.0, 0.0]]
    const r = parseTemporary(fc(broken('EFR1919', 'TEMPO R', {}, stray), feat('OK')))
    expect(r.areas.filter((a) => a.activation !== 'unreadable').map((a) => a.code)).toEqual(['OK'])
    expect(r.unreadable).toEqual(['EFR1919'])
    const hull = r.areas.find((a) => a.activation === 'unreadable')!
    expect(hull.id).toBe('temp-unreadable-EFR1919')
    expect(hull.kind).toBe('OTHER')
    expect(hull.ceiling.ref).toBe('UNL')
    const ring0 = ((hull.geom as { coordinates: unknown }).coordinates as number[][][])[0]
    expect(ring0.length).toBe(4)
    expect(ring0[0]).toEqual(ring0[3])
  })

  it('relevance', () => {
    const r = parseTemporary(fc(
      broken('A', 'TEMPO D'), broken('B', 'Other', { active: false }), broken('C', null),
      broken('D', 'TEMPO R', { active: false, becomingActive: true })))
    expect(r.unreadable).toEqual(['A', 'D'])
  })

  it('too few vertices: info only, no hull', () => {
    const r = parseTemporary(fc(broken('TWO', 'TEMPO R', {}, [[LON, LAT], [LON + 0.01, LAT]])))
    expect(r.unreadable).toEqual(['TWO'])
    expect(r.areas).toEqual([])
  })

  it('collinear vertices: no hull', () => {
    const r = parseTemporary(fc(broken('COL', 'TEMPO R', {}, [[LON, LAT], [LON + 0.01, LAT], [LON + 0.02, LAT]])))
    expect(r.unreadable).toEqual(['COL'])
    expect(r.areas).toEqual([])
  })

  it('hull name', () => {
    const r = parseTemporary(fc(broken('H', 'TEMPO R', { name: 'Hullo' }, STRAY)))
    expect(r.areas[0].name).toBe('Hullo')
  })
})

describe('parseReservations', () => {
  const feed = (...props: Obj[]) => JSON.stringify({ type: 'FeatureCollection', features: props.map((properties) => ({ type: 'Feature', properties })) })
  const rf = (name: string, cls: string | null | undefined = 'TSA', flags: Obj = {}): Obj => {
    const base: Obj = { name, airspaceclass: cls, active: false, becomingActive: false, alwaysActive: false, ...flags }
    return Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined))
  }
  const GOOD = Array.from({ length: 120 }, (_, n) => rf(`EFTSAX${String(n).padStart(2, '0')}`))

  it('fixture', () => {
    const r = parseReservations(reservationsSample)
    expect(r.EFTSAH51).toEqual({ active: true, becomingActive: false, alwaysActive: false })
    expect(r.EFTSAA07).toEqual({ active: false, becomingActive: false, alwaysActive: false })
    expect(r.EFTRAJY41).toEqual({ active: false, becomingActive: true, alwaysActive: false })
    expect(r.EFTSAM58).toEqual({ active: false, becomingActive: false, alwaysActive: true })
  })

  it('rejects html / empty', () => {
    expect(() => parseReservations('<html><body>Service unavailable</body></html>')).toThrow()
    expect(() => parseReservations('{"type":"FeatureCollection","features":[{"properties":{}}]}')).toThrow()
    expect(() => parseReservations('{"type":"FeatureCollection"}')).toThrow()
  })

  it('missing / null flags leave the feature unmatched', () => {
    expect(parseReservations(feed(...GOOD, rf('EFTSAM58', 'TSA', { active: undefined }))).EFTSAM58).toBeUndefined()
    expect(parseReservations(feed(...GOOD, rf('EFTSAM58', 'TSA', { active: null }))).EFTSAM58).toBeUndefined()
  })

  it('feed without flags fails', () => {
    expect(() => parseReservations(feed(...Array.from({ length: 5 }, (_, n) => ({ name: `EFTSAX${n}`, airspaceclass: 'TSA' }))))).toThrow()
  })

  it('too many skipped fails', () => {
    expect(() => parseReservations(feed(...GOOD.slice(0, 50), rf('EFTSAM58', 'TSA', { active: null }), rf('EFTSAM59', 'TSA', { active: null })))).toThrow()
  })

  it('skipped duplicate name is not inactive', () => {
    const r = parseReservations(feed(...GOOD, rf('EFTSAM58'), rf('EFTSA M58', 'TSA', { active: null })))
    expect(r.EFTSAM58).toBeUndefined()
  })

  it('only TSA/TRA classes used', () => {
    const r = parseReservations(feed(...GOOD, rf('FBZ1', 'FBZ', { active: true }), rf('CBA1', 'CBA'), rf('EFTRAL', 'Local TRA'), rf('EFTRAX', 'TRA')))
    expect(r.FBZ1).toBeUndefined()
    expect(r.CBA1).toBeUndefined()
    expect(r.EFTRAL).toBeDefined()
    expect(r.EFTRAX).toBeDefined()
  })

  it('same name, other class: active wins', () => {
    let r = parseReservations(feed(...GOOD, rf('EFTSA X'), rf('EFTSAX', 'FBZ', { active: true })))
    expect(r.EFTSAX.active).toBe(true)
    r = parseReservations(feed(...GOOD, rf('EFTSAX', 'FBZ', { active: true }), rf('EFTSA X')))
    expect(r.EFTSAX.active).toBe(true)
  })

  it('same name, odd class: active wins', () => {
    for (const odd of ['tsa ', null, undefined]) {
      const r = parseReservations(feed(...GOOD, rf('EFTSAX'), rf('EFTSA X', odd, { active: true })))
      expect(r.EFTSAX.active).toBe(true)
    }
  })
})

describe('parseAnnouncements', () => {
  it('fixture parses, no contact fields', () => {
    const anns = parseAnnouncements(flykAnns)
    expect(anns.length).toBeGreaterThan(0)
    const a = anns[0]
    expect(a.start).toBeInstanceOf(Date)
    expect(typeof a.id).toBe('string')
    expect(typeof a.maxAltM).toBe('number')
    expect(Object.keys(a).sort()).toEqual(['description', 'end', 'id', 'lat', 'lon', 'maxAltM', 'radiusM', 'start', 'type'])
    expect(JSON.stringify(anns)).not.toContain('0400000001')
  })

  it('skips bad features, keeps good', () => {
    const good = { properties: { _id: 7, start: '2026-12-07T05:00:00Z', end: '2026-12-07T06:00:00Z', latitude: 60.1, longitude: 25.1, maxAltitude: 120, type: 'rpas', name: 'X', phonenumber: '1' } }
    const body = JSON.stringify({ features: [good, { properties: { _id: 'x' } }, null, { properties: { ...good.properties, start: 'nope' } }] })
    const r = parseAnnouncements(body)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ id: '7', radiusM: 0, description: '', lat: 60.1 })
    expect(parseAnnouncements('{}')).toEqual([])
  })
})

describe('geometry handling (fix round 1)', () => {
  const RCP: Profile = { ruleSet: 'sil16', aircraft: 'rc', subcategory: null, uasClass: null, vlosException: false, massKg: null }
  const evAt = (areas: Context['areas'], unreadable: string[] = []) =>
    evaluate(LAT, LON, RCP, {
      areas, density: { gridId: 'g', residents: 10 }, terrainM: 100, announcements: [], traffic: [], stale: new Set(),
      now: NOW, reservations: null, temporaryUnreadable: unreadable, aerial: [], aerodromes: [], landuse: [],
    })
  const withGeom = (code: string, geometry: unknown, o: Obj = {}) => {
    const f = feat(code, 'TEMPO R', o)
    f.geometry = geometry
    return f
  }

  it('numeric-string coordinates are accepted', () => {
    const g = { type: 'Polygon', coordinates: [ring().map(([x, y]) => [String(x), String(y)])] }
    const r = parseTemporary(fc(withGeom('STR', g)))
    expect(r.skipped).toEqual([])
    expect(r.areas[0].activation).toBe('active')
    expect(evAt(r.areas).verdict).toBe('ei')
  })

  it('non-numeric strings stay unreadable', () => {
    const g = { type: 'Polygon', coordinates: [[['x', '1'], ['2', '3'], ['4', '5'], ['x', '1']]] }
    expect(parseTemporary(fc(withGeom('BAD', g))).unreadable).toEqual(['BAD'])
  })

  it('GeometryCollection polygons are flattened to a MultiPolygon', () => {
    const g = {
      type: 'GeometryCollection',
      geometries: [{ type: 'Point', coordinates: [LON, LAT] }, { type: 'Polygon', coordinates: [ring()] },
        { type: 'MultiPolygon', coordinates: [[ring(LON + 1, LAT)]] }],
    }
    const r = parseTemporary(fc(withGeom('GC', g)))
    expect(r.skipped).toEqual([])
    expect(r.areas[0].geom.type).toBe('MultiPolygon')
    expect((r.areas[0].geom as { coordinates: unknown }).coordinates).toHaveLength(2)
    expect(evAt(r.areas).verdict).toBe('ei')
  })

  const shifted = (d: number): [string, unknown][] => [
    ['Point', { type: 'Point', coordinates: [LON, LAT + d] }],
    ['LineString', { type: 'LineString', coordinates: [[LON - 0.01, LAT + d], [LON + 0.01, LAT + d]] }],
    ['MultiPoint', { type: 'MultiPoint', coordinates: [[LON, LAT + d], [LON + 1, LAT]] }],
    ['MultiLineString', { type: 'MultiLineString', coordinates: [[[LON - 0.01, LAT + d], [LON + 0.01, LAT + d]]] }],
    ['GeometryCollection', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [LON, LAT + d] }] }],
  ]
  const INFO = 'Väliaikaisia alueita ei voitu lukea: PT – tarkista NOTAM'
  for (const [d, ei] of [[0, true], [0.00007, true], [0.00045, false]] as const)
    it.each(shifted(d))(`%s active TEMPO R kept as area (${d === 0 ? 'on it' : ei ? '~8 m' : '~50 m'}) and flagged unreadable`, (_n, g) => {
      const r = parseTemporary(fc(withGeom('PT', g)))
      expect(r.areas.map((a) => a.code)).toEqual(['PT'])
      expect(r.unreadable).toEqual(['PT'])
      expect(r.skipped).toEqual([])
      const res = evAt(r.areas, r.unreadable)
      expect(res.verdict === 'ei').toBe(ei)
      expect(res.reasons).toContain(INFO)
    })

  it('inactive point is kept but not flagged', () => {
    const r = parseTemporary(fc(withGeom('PT', { type: 'Point', coordinates: [LON, LAT] }, { active: false })))
    expect(r.areas.map((a) => a.code)).toEqual(['PT'])
    expect(r.unreadable).toEqual([])
  })

  it('non-object properties: feature skipped', () => {
    const f = feat('P')
    f.properties = 'oops'
    const r = parseTemporary(fc(f, feat('OK')))
    expect(r.skipped).toHaveLength(1)
    expect(r.areas.map((a) => a.code)).toEqual(['OK'])
  })
})

describe('parseIsoTime strictness', () => {
  it.each(['2026-02-30T00:00:00Z', '2026-12-08t08:00:00Z', '2026-12-08T08:00:00z', ' 2026-12-08T08:00:00Z', '2026-13-01T00:00:00Z', '2026-12-08T25:00:00Z'])(
    'rejects %s', (v) => expect(parseIsoTime(v)).toBeNull())
  it('accepts valid', () => {
    expect(parseIsoTime('2024-02-29T00:00:00Z')).not.toBeNull()
    expect(parseIsoTime('2026-12-08')!.toISOString()).toBe('2026-12-08T00:00:00.000Z')
  })
})

describe('parseAreaStatus (Flyk airspaces feed)', () => {
  const feed = (...props: Obj[]) => ({ type: 'FeatureCollection', features: props.map((properties) => ({ type: 'Feature', properties })) })
  const af = (name: string, code: string | undefined, cls: string, flags: Obj = {}): Obj =>
    ({ name, ...(code === undefined ? {} : { code }), airspaceclass: cls, activity: 'NOTAM', active: false, becomingActive: false, alwaysActive: false, ...flags })
  const GOOD = Array.from({ length: 120 }, (_, n) => af(`EFD${n} X`, `EFD${n}`, 'Danger'))
  it('keeps restricted, danger and prohibited areas, keyed by code', () => {
    const r = parseAreaStatus(feed(...GOOD,
      af('EFR95 HÄLVÄLÄ', 'EFR95', 'Restricted'),
      af('EFR148 TOIVAKKA', 'efr148', 'Restricted', { activity: 'H24', active: true, alwaysActive: true }),
      af('EFP35 MEILAHTI', 'EFP35', 'Prohibited', { activity: 'H24', active: true, alwaysActive: true }),
      af('EFTSA M58', 'EFTSAM58', 'TSA'), af('HELSINKI CTR', 'EFHK', 'D')))
    expect(r.EFR95).toEqual({ active: false, becomingActive: false, alwaysActive: false, activity: 'NOTAM' })
    expect(r.EFR148).toEqual({ active: true, becomingActive: false, alwaysActive: true, activity: 'H24' })
    expect(r.EFP35).toBeDefined()
    expect(r.EFTSAM58).toBeUndefined()
    expect(r.EFHK).toBeUndefined() // class D airspace (a control zone), not a danger area
  })
  it('code missing: taken from the name', () => {
    expect(parseAreaStatus(feed(...GOOD, af('EFR75 MÄKILUOTO', undefined, 'Restricted'))).EFR75).toBeDefined()
  })
  it('activity text optional', () => {
    expect(parseAreaStatus(feed(...GOOD, af('EFR1 A', 'EFR1', 'Restricted', { activity: undefined }))).EFR1.activity).toBeNull()
  })
  it('bad flags leave the area unmatched; a code seen with bad flags never matches', () => {
    expect(parseAreaStatus(feed(...GOOD, af('EFR1 A', 'EFR1', 'Restricted', { active: null }))).EFR1).toBeUndefined()
    expect(parseAreaStatus(feed(...GOOD, af('EFR1 A', 'EFR1', 'Restricted'), af('EFR1 A', 'EFR1', 'Restricted', { active: 'yes' }))).EFR1).toBeUndefined()
  })
  it('the same code twice: active if either says so', () => {
    expect(parseAreaStatus(feed(...GOOD, af('EFR1 A', 'EFR1', 'Restricted'), af('EFR1 A', 'EFR1', 'Restricted', { active: true }))).EFR1.active).toBe(true)
  })
  it('rejects html, empty and mostly unusable feeds', () => {
    expect(() => parseAreaStatus('<html>Service unavailable</html>')).toThrow()
    expect(() => parseAreaStatus(feed())).toThrow()
    expect(() => parseAreaStatus(feed(...GOOD.slice(0, 10), ...Array.from({ length: 5 }, (_, n) => af(`EFR${n} A`, `EFR${n}`, 'Restricted', { active: null }))))).toThrow()
  })
})
