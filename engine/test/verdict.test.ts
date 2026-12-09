/**
 * Port of tests/test_verdict.py, test_edges.py, test_zones_bands.py, the A3/land-use cases of
 * test_landuse.py and the verdict parts of test_temporary.py / test_reservations.py /
 * test_final_review_fixes.py / test_aerial_aerodromes.py (same data inline, same expectations).
 */
import { describe, expect, it } from 'vitest'
import { areaCode, areasHere, evaluate, evaluateRanked, nearestEdges, normaliseName, temporaryActivity } from '../src/verdict'
import { toLonLat, toXY, type PolygonGeom } from '../src/geo'
import { profileOf } from '../src/categories'
import { edgeLabel } from '../src/reasons'
import type {
  Aerodrome, Aircraft, Alt, Announcement, Area, AreaKind, AreaStatus, Context, DensityCell, LanduseHit, Profile, Reservation,
} from '../src/models'

const LAT = 62.0
const LON = 25.0
const NOW = new Date('2026-12-07T12:00:00Z')
const H = 3600_000
const SFC: Alt = { valueM: 0, ref: 'SFC' }
const UNL: Alt = { valueM: Infinity, ref: 'UNL' }
const agl = (v: number): Alt => ({ valueM: v, ref: 'AGL' })
const msl = (v: number): Alt => ({ valueM: v, ref: 'MSL' })
const P = (o: Partial<Profile> & Pick<Profile, 'ruleSet' | 'aircraft'>): Profile => ({
  subcategory: null, uasClass: null, vlosException: false, massKg: null, ...o,
})
const RC = P({ ruleSet: 'sil16', aircraft: 'rc' })
const FPV = P({ ruleSet: 'sil16', aircraft: 'multirotor_fpv' })
const A3 = P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A3', uasClass: 'C3' })
const A1 = P({ ruleSet: 'open', aircraft: 'drone', subcategory: 'A1', uasClass: 'C0' })
const HOME_DENSE: DensityCell = { gridId: 'g', residents: 1200 }
const DLAT = 0.0045
const DLON = 0.0095

const lonM = (m: number) => m / (111_320 * 0.4695)
/** shapely.geometry.box */
const box = (x0: number, y0: number, x1: number, y1: number): PolygonGeom => ({
  type: 'Polygon', coordinates: [[[x1, y0], [x1, y1], [x0, y1], [x0, y0], [x1, y0]]],
})
const sq = (cx = LON, cy = LAT) => box(cx - DLON, cy - DLAT, cx + DLON, cy + DLAT)

interface AreaOpts {
  floor?: Alt; activation?: Area['activation']; geom?: PolygonGeom; uasMax?: number | null; ceiling?: Alt
}
function area(kind: AreaKind, name = 'X', o: AreaOpts = {}): Area {
  return {
    id: `id-${name}`, name, kind, geom: o.geom ?? sq(), floor: o.floor ?? SFC, ceiling: o.ceiling ?? UNL,
    source: 'test', activation: o.activation ?? 'permanent', conditions: null, uasMaxAglM: o.uasMax ?? null,
    temporary: false, code: null, becomingActive: false, start: null, end: null,
  }
}

interface CtxOpts {
  density?: DensityCell | null; terrain?: number | null; stale?: string[]; traffic?: Aircraft[] | null
  ann?: Announcement[]; landuse?: LanduseHit[] | null; reservations?: Record<string, Reservation> | null
  areaStatus?: Record<string, AreaStatus> | null
  temporaryUnreadable?: string[]; aerodromes?: Aerodrome[]; aerial?: Context['aerial']
}
function ctx(areas: Area[] = [], o: CtxOpts = {}): Context {
  return {
    areas, density: o.density === undefined ? { gridId: 'g', residents: 10 } : o.density,
    terrainM: o.terrain === undefined ? 100.0 : o.terrain, announcements: o.ann ?? [],
    traffic: o.traffic === undefined ? [] : o.traffic, stale: new Set(o.stale ?? []), now: NOW,
    reservations: o.reservations ?? null, areaStatus: o.areaStatus ?? null, temporaryUnreadable: o.temporaryUnreadable ?? [],
    aerial: o.aerial ?? [], aerodromes: o.aerodromes ?? [], landuse: o.landuse === undefined ? [] : o.landuse,
  }
}
const ev = (areas: Area[] = [], profile: Profile = RC, o: CtxOpts = {}) => evaluate(LAT, LON, profile, ctx(areas, o))

const SPARSE = 'Haja-asutusalue (asukastiheyden perusteella)'
const DENSE = 'Tiheästi asuttu (asukastiheyden perusteella)'
const CTR_INFO = 'EFJY CTR – noudata UAS-vyöhykkeen ehtoja'

describe('verdict: area table', () => {
  it('no areas -> voit', () => {
    const r = ev()
    expect(r.verdict).toBe('voit')
    expect(r.maxAglM).toBe(300)
    expect(r.maxKg).toBe(10.0)
    expect(r.reasons).toEqual([SPARSE])
    expect(r.reasonCodes).toEqual([{ code: 'sparse', params: {} }])
  })
  it('P inside', () => {
    const r = ev([area('P', 'EFP1')])
    expect(r.verdict).toBe('ei')
    expect(r.reasons[0]).toBe('Kieltoalue EFP1')
    expect(r.reasonCodes[0]).toEqual({ code: 'prohibited', params: { name: 'EFP1' } })
  })
  it('R active / permanent / unknown / inactive', () => {
    expect(ev([area('R', 'EFR1', { activation: 'active' })]).reasons[0]).toBe('Rajoitusalue EFR1')
    const p = ev([area('R', 'EFR2')])
    expect([p.verdict, p.reasons[0]]).toEqual(['ei', 'Rajoitusalue EFR2'])
    const u = ev([area('R', 'EFR3', { activation: 'unknown' })])
    expect([u.verdict, u.reasons[0]]).toEqual(['tarkista', 'Rajoitusalue EFR3 – tarkista aktivointi (NOTAM)'])
    const i = ev([area('R', 'EFR4', { activation: 'inactive' })])
    expect([i.verdict, i.reasons]).toEqual(['voit', [SPARSE]])
  })
  it('D inside: info only, no verdict effect, no height cap, not an edge', () => {
    const r = ev([area('D', 'EFD1')])
    expect(r.verdict).toBe('voit')
    expect(r.maxAglM).toBe(ev([]).maxAglM)
    expect(r.reasons).toContain('Vaara-alue EFD1 – ei rajoita lennättämistä')
    expect(ev([{ ...area('D', 'EFD9', { activation: 'active' }), temporary: true }]).reasons)
      .toContain('Väliaikainen vaara-alue EFD9 – ei rajoita lennättämistä')
    expect(ev([area('D', 'EFD2', { floor: msl(300) })], RC, { terrain: null }).verdict).toBe('voit')
  })
  it('TSA below / above max', () => {
    const r = ev([area('TSA', 'TSA1', { floor: agl(150) })])
    expect([r.verdict, r.maxAglM, r.reasons[0]]).toEqual(['tarkista', 150, 'TSA TSA1 alaraja 150 m – max 150 m'])
    expect(r.reasonCodes[0]).toEqual({ code: 'tsa_floor', params: { name: 'TSA1', floor_m: 150, max_m: 150 } })
    const h = ev([area('TSA', 'TSA2', { floor: agl(400) })])
    expect([h.verdict, h.maxAglM, h.reasons]).toEqual(['voit', 300, [SPARSE]])
  })
  it('CTR informational, covered by UAS zone', () => {
    const r = ev([area('CTR', 'EFHK CTR')])
    expect([r.verdict, r.reasons[0]]).toEqual(['voit', 'EFHK CTR – noudata UAS-vyöhykkeen ehtoja'])
    const c = ev([area('CTR', 'EFHK CTR'), area('UAS_ALLOWING', 'Kenttä')])
    expect(c.verdict).toBe('voit')
    expect(c.reasons).toContain('EFHK CTR – noudata UAS-vyöhykkeen ehtoja')
    expect(c.reasons).toContain('Salliva UAS-vyöhyke Kenttä – noudata kentän sääntöjä')
  })
  it('RMZ info', () => {
    const r = ev([area('RMZ', 'RMZ1')])
    expect(r.reasons).toEqual(['RMZ RMZ1 – aktiivista liikennettä, erityistä varovaisuutta', SPARSE])
  })
  it('UAS restrictive / prohibiting / allowing', () => {
    const r = ev([area('UAS_RESTRICTIVE', 'Z1', { uasMax: 50 })])
    expect([r.verdict, r.maxAglM, r.reasons[0]])
      .toEqual(['ei', 50, 'Rajoittava UAS-vyöhyke Z1 – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää'])
    const f = ev([area('UAS_RESTRICTIVE', 'Z1'), area('UAS_ALLOWING', 'Kenttä')]) // model-flying site inside: exempt
    expect(f.verdict).toBe('tarkista')
    const p = ev([area('UAS_PROHIBITING', 'Z2')])
    expect([p.verdict, p.reasons[0]]).toEqual(['ei', 'Kieltävä UAS-vyöhyke Z2'])
    const a = ev([area('UAS_ALLOWING', 'Z3')])
    expect([a.verdict, a.reasons]).toEqual(['voit', ['Salliva UAS-vyöhyke Z3 – noudata kentän sääntöjä', SPARSE]])
  })
  it('profile not allowed', () => {
    const r = ev([], P({ ruleSet: 'sil16', aircraft: 'rocket' }), { density: { gridId: 'g', residents: 1000 } })
    expect([r.verdict, r.reasons[0], r.maxAglM, r.maxKg])
      .toEqual(['ei', 'Ei sallittu tällä alueella (SIL16 · rocket)', null, null])
    expect(r.reasonCodes[0]).toEqual({
      code: 'not_allowed', params: { rule_set: 'sil16', aircraft: 'rocket', subcategory: null, uas_class: null },
    })
  })
  it('outside is ignored but is the nearest limit', () => {
    const r = ev([area('P', 'EFP9', { geom: sq(LON + lonM(3000)) })])
    expect(r.verdict).toBe('voit')
    expect(r.nearestLimit!.kind).toBe('P')
  })
  it('unknown kind is never green', () => {
    const r = ev([area('ZZZ' as AreaKind, 'Q')])
    expect(r.verdict).toBe('tarkista')
    expect(r.reasonCodes[0]).toEqual({ code: 'unknown_area', params: { kind: 'ZZZ', name: 'Q' } })
  })
  it('NOTAM kind is map only', () => {
    expect(ev([area('NOTAM', 'N')]).reasons).toEqual([SPARSE])
  })
})

describe('verdict: extras', () => {
  it('worst wins, stable order within rank', () => {
    const r = ev([area('D', 'EFD1'), area('P', 'EFP1')])
    expect(r.verdict).toBe('ei')
    expect(r.reasons[0]).toBe('Kieltoalue EFP1')
    const [, rows] = evaluateRanked(LAT, LON, RC, ctx([area('R', 'EFR1'), area('P', 'EFP1')]))
    expect(rows.map(([v, x]) => [v, x.code])).toEqual([['ei', 'r_area'], ['ei', 'prohibited']])
  })
  it('allowing zone does not override P', () => {
    expect(ev([area('UAS_ALLOWING', 'Z3'), area('P', 'EFP1')]).verdict).toBe('ei')
  })
  it('stale required never voit; sorted; ei not lifted', () => {
    const r = ev([], RC, { stale: ['uas'] })
    expect([r.verdict, r.reasons[0], r.stale]).toEqual(['tarkista', 'Tieto puuttuu tai vanhentunut: uas', ['uas']])
    const s = ev([area('P', 'EFP1')], RC, { stale: ['population', 'airspace'] })
    expect(s.verdict).toBe('ei')
    expect(s.stale).toEqual(['airspace', 'population'])
    expect(s.reasons).toContain('Tieto puuttuu tai vanhentunut: airspace')
  })
  it('stale optional source is info only', () => {
    const r = ev([], RC, { stale: ['aerial', 'aerodromes'] })
    expect(r.verdict).toBe('voit')
    expect(r.reasons).toContain('Tieto puuttuu tai vanhentunut: aerial')
  })
  it('traffic', () => {
    const n = ev([], RC, { traffic: null })
    expect([n.verdict, n.trafficAvailable, n.trafficNear]).toEqual(['voit', false, []])
    const ac = (hex: string, lat: number, alt: number): Aircraft =>
      ({ hex, callsign: hex, lat, lon: LON, altFt: alt, gsKt: 90, track: 0, seenS: 1 })
    const low = ac('a1', LAT + 0.05, 2000)
    const r = ev([], RC, { traffic: [low, ac('a2', LAT + 0.05, 30000), ac('a3', LAT + 0.5, 1000)] })
    expect(r.trafficAvailable).toBe(true)
    expect(r.trafficNear).toEqual([low])
  })
  it('announcements near', () => {
    const ann = (id: string, s: number, e: number, dlat: number, radius = 0): Announcement => ({
      id, start: new Date(NOW.getTime() + s * H), end: new Date(NOW.getTime() + e * H), lat: LAT + dlat, lon: LON,
      maxAltM: 100, radiusM: radius, type: 't', description: 'd',
    })
    const r = ev([], RC, {
      ann: [ann('a', -1, 1, 0.05), ann('b', 20, 22, 0.05), ann('c', 30, 32, 0.05), ann('d', -5, -1, 0.05),
        ann('e', -1, 1, 0.2), ann('f', -1, 1, 0.2, 15_000)],
    })
    expect(r.announcementsNear.map((a) => a.id)).toEqual(['a', 'b', 'f'])
  })
  it('TSA MSL floor converted; missing terrain tarkista', () => {
    const r = ev([area('TSA', 'TSA3', { floor: msl(600) })], RC, { terrain: 520 })
    expect([r.verdict, r.maxAglM, r.reasons[0]]).toEqual(['tarkista', 80, 'TSA TSA3 alaraja 80 m – max 80 m'])
    const m = ev([area('TSA', 'TSA4', { floor: msl(2000) })], RC, { terrain: null })
    expect([m.verdict, m.reasons[0]]).toEqual(['tarkista', 'Maaston korkeus puuttuu – TSA4'])
  })
  it('P floor above max ignored, no nearest limit', () => {
    const r = ev([area('P', 'EFP2', { floor: agl(500) })])
    expect([r.verdict, r.nearestLimit]).toEqual(['voit', null])
  })
  it('boundary tolerance (5 m outside counts as inside)', () => {
    expect(evaluate(LAT, LON + DLON + lonM(5), RC, ctx([area('P', 'EFP1')])).verdict).toBe('ei')
  })
  it('nearest limit TSA west', () => {
    const geom = box(LON - lonM(2800) - 0.05, LAT - 0.05, LON - lonM(2800), LAT + 0.05)
    const r = ev([area('TSA', 'TSA1', { geom }), area('RMZ', 'R', { geom: sq(LON + lonM(500)) })])
    expect(r.verdict).toBe('voit')
    const nl = r.nearestLimit!
    expect([nl.name, nl.kind, nl.bearing]).toEqual(['TSA1', 'TSA', 'W'])
    expect(Math.abs(nl.distanceM - 2800)).toBeLessThan(30)
  })
  it('density unknown treated dense', () => {
    const r = ev([], RC, { density: null })
    expect([r.maxAglM, r.maxKg]).toEqual([120, 1.5])
    expect(r.reasons).toContain('Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja')
  })
  it('open A3 note last', () => {
    const r = ev([area('P', 'EFP1')], A3)
    expect(r.verdict).toBe('ei')
    expect(r.reasons.at(-1)!.startsWith('A3:')).toBe(true)
  })
  it('home dense FPV', () => {
    const r = ev([], FPV, { density: HOME_DENSE })
    expect([r.verdict, r.maxAglM, r.maxKg, r.observerAboveM, r.reasons, r.density])
      .toEqual(['voit', 120, 1.5, 50, [DENSE], HOME_DENSE])
  })
  it('temporary unreadable list is info', () => {
    const r = ev([], RC, { temporaryUnreadable: ['A', 'B'] })
    expect(r.verdict).toBe('voit')
    expect(r.reasons).toContain('Väliaikaisia alueita ei voitu lukea: A, B – tarkista NOTAM')
  })
})

describe('verdict: CTR and raised floors (design §11)', () => {
  it('CTR zone above profile max ignored', () => {
    const r = ev([area('CTR', 'EFHK CTR'), area('UAS_RESTRICTIVE', 'Z', { floor: agl(500), uasMax: 50 })])
    expect([r.verdict, r.maxAglM, r.reasons]).toEqual(['voit', 300, ['EFHK CTR – noudata UAS-vyöhykkeen ehtoja', SPARSE]])
  })
  it('unknown activation allowing zone is info', () => {
    const r = ev([area('CTR', 'EFHK CTR'), area('UAS_ALLOWING', 'Z', { activation: 'unknown' })])
    expect(r.reasons).toEqual(['EFHK CTR – noudata UAS-vyöhykkeen ehtoja', 'Salliva UAS-vyöhyke Z – noudata kentän sääntöjä', SPARSE])
  })
  it('CTR alone / above max', () => {
    expect(ev([area('CTR', 'EFJY CTR')]).reasons).toEqual([CTR_INFO, SPARSE])
    expect(ev([area('CTR', 'EFJY CTR', { floor: agl(400) })]).reasons).toEqual([SPARSE])
  })
  it('home-like raised floor restrictive zone', () => {
    const name = 'UAS-ilmatilavyöhyke C Jyväskylä'
    const r = ev([area('CTR', 'EFJY CTR', { ceiling: msl(609.6) }), area('UAS_RESTRICTIVE', name, { floor: agl(120) })],
      FPV, { density: HOME_DENSE, terrain: 150 })
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 120])
    expect(r.reasons.slice(0, 2)).toEqual([
      CTR_INFO, `Rajoittava UAS-vyöhyke ${name} – alaraja 120 m, max 120 m`])
    expect(r.reasonCodes[1]).toEqual({
      code: 'uas_raised_floor', params: { kind: 'UAS_RESTRICTIVE', name, floor_m: 120, max_m: 120 },
    })
  })
  it.each([5, 10])('prohibiting zone low floor %i still ei', (f) => {
    const r = ev([area('CTR', 'EFJY CTR'), area('UAS_PROHIBITING', 'Z', { floor: agl(f) })])
    expect([r.verdict, r.reasons[0]]).toEqual(['ei', 'Kieltävä UAS-vyöhyke Z'])
    expect(r.reasons.some((s) => s.includes('alaraja'))).toBe(false)
  })
  it('prohibiting raised floor lowers max', () => {
    const r = ev([area('UAS_PROHIBITING', 'Z', { floor: agl(11) })])
    expect([r.verdict, r.maxAglM, r.reasons]).toEqual(['voit', 11, ['Kieltävä UAS-vyöhyke Z – alaraja 11 m, max 11 m', SPARSE]])
  })
  it('raised floor MSL, unknown / known terrain', () => {
    const u = ev([area('CTR', 'EFJY CTR'), area('UAS_RESTRICTIVE', 'Z', { floor: msl(250) })], RC, { terrain: null })
    expect([u.verdict, u.reasons[0]]).toEqual(['tarkista', 'Maaston korkeus puuttuu – Z'])
    const k = ev([area('UAS_RESTRICTIVE', 'Z', { floor: msl(250) })], RC, { terrain: 150 })
    expect(k.verdict).toBe('voit')
    expect(k.maxAglM).toBeCloseTo(100)
    expect(k.reasons).toContain('Rajoittava UAS-vyöhyke Z – alaraja 100 m, max 100 m')
  })
  it('two raised floors: lowest wins', () => {
    const r = ev([area('UAS_RESTRICTIVE', 'A', { floor: agl(60) }), area('UAS_PROHIBITING', 'B', { floor: agl(40) })])
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 40])
    expect(r.reasons).toEqual([
      'Rajoittava UAS-vyöhyke A – alaraja 60 m, max 60 m',
      'Kieltävä UAS-vyöhyke B – alaraja 40 m, max 40 m', SPARSE])
  })
  it('raised floor with unknown activation still lowers max', () => {
    const r = ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(60), activation: 'unknown' })])
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 60])
  })
  it('restrictive SFC zone unchanged', () => {
    const r = ev([area('CTR', 'EFJY CTR'), area('UAS_RESTRICTIVE', 'Z', { uasMax: 50 })])
    expect([r.verdict, r.maxAglM, r.reasons[0]]).toEqual(['ei', 50, 'Rajoittava UAS-vyöhyke Z – ei ilman lupaa; luvalla tai vyöhykkeen ehdoin voit lentää'])
    expect(r.reasons).toContain(CTR_INFO)
  })
  it('CTR is not the nearest limit', () => {
    const c = box(LON - lonM(300) - 0.05, LAT - 0.05, LON - lonM(300), LAT + 0.05)
    const z = box(LON + lonM(800), LAT - 0.05, LON + lonM(800) + 0.05, LAT + 0.05)
    const nl = ev([area('CTR', 'EFJY CTR', { geom: c }), area('UAS_PROHIBITING', 'Z', { geom: z })]).nearestLimit!
    expect([nl.name, nl.kind, nl.bearing]).toEqual(['Z', 'UAS_PROHIBITING', 'E'])
    expect(Math.abs(nl.distanceM - 800)).toBeLessThan(30)
  })
  it('raised floor above max ignored', () => {
    const r = ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(125) })], FPV, { density: HOME_DENSE })
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 120])
    expect(ev([area('UAS_PROHIBITING', 'Z', { floor: agl(130) })], FPV, { density: HOME_DENSE }).reasons).toEqual([DENSE])
  })
  it('TSA floor just above / below max', () => {
    const a = ev([area('TSA', 'TSA1', { floor: agl(305) })])
    expect([a.verdict, a.maxAglM]).toEqual(['voit', 300])
    const b = ev([area('TSA', 'TSA1', { floor: agl(295) })])
    expect([b.verdict, b.maxAglM, b.reasons[0]]).toEqual(['tarkista', 295, 'TSA TSA1 alaraja 295 m – max 295 m'])
    const geom = box(LON + lonM(800), LAT - 0.05, LON + lonM(800) + 0.05, LAT + 0.05)
    expect(ev([area('TSA', 'TSA1', { floor: agl(295), geom })]).nearestLimit!.name).toBe('TSA1')
  })
  it('raised floor below 11 uses the §6.2 row', () => {
    const r = ev([area('UAS_PROHIBITING', 'Z', { floor: agl(10.5) })])
    expect([r.verdict, r.reasons[0]]).toEqual(['ei', 'Kieltävä UAS-vyöhyke Z'])
  })
  it('CTR missing terrain: no tarkista; MSL floor silent', () => {
    expect(ev([area('CTR', 'EFJY CTR', { ceiling: msl(609.6) })], RC, { terrain: null }).reasons).toEqual([CTR_INFO, SPARSE])
    expect(ev([area('CTR', 'EFJY CTR', { floor: msl(300) })], RC, { terrain: null }).reasons).toEqual([SPARSE])
  })
  it('raised floor at eff max / 50 / control line', () => {
    expect(ev([area('UAS_PROHIBITING', 'Z', { floor: agl(120) })], FPV, { density: HOME_DENSE }).maxAglM).toBe(120)
    expect(ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(50) })], FPV, { density: HOME_DENSE }).maxAglM).toBe(50)
    const cl = ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(20) })], P({ ruleSet: 'sil16', aircraft: 'control_line' }))
    expect([cl.verdict, cl.maxAglM]).toEqual(['voit', 20])
    expect(ev([], P({ ruleSet: 'sil16', aircraft: 'control_line' })).maxAglM).toBeNull()
  })
  it.each([[80, 60], [30, 30]])('raised floor + allowing ceiling %i + TSA -> min %i', (ceil, exp) => {
    const r = ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(60) }), area('UAS_ALLOWING', 'K', { ceiling: agl(ceil) }),
      area('TSA', 'T', { floor: agl(70) })])
    expect([r.verdict, r.maxAglM]).toEqual(['tarkista', exp])
  })
  it.each([200, 20])('raised floor restrictive ignores uas max %i', (m) => {
    const r = ev([area('UAS_RESTRICTIVE', 'Z', { floor: agl(60), uasMax: m })])
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 60])
  })
})

describe('verdict: weight and A3', () => {
  const fpvKg = (m: number) => P({ ruleSet: 'sil16', aircraft: 'multirotor_fpv', massKg: m })
  it('weight over dense limit', () => {
    const r = ev([], fpvKg(2.0), { density: HOME_DENSE })
    expect([r.verdict, r.reasons[0]]).toEqual(['ei', 'Paino 2 kg ylittää sallitun 1,5 kg (tiheästi asuttu)'])
    expect(r.reasonCodes[0]).toEqual({ code: 'weight_over', params: { mass_kg: 2, limit_kg: 1.5, dense: true } })
  })
  it('weight within sparse / at limit / unknown density', () => {
    const s = ev([], fpvKg(2.0))
    expect([s.verdict, s.maxKg]).toEqual(['voit', 5.0])
    expect(ev([], fpvKg(1.5), { density: HOME_DENSE }).verdict).toBe('voit')
    expect(ev([], fpvKg(2.0), { density: null }).verdict).toBe('ei')
    const rc = ev([], P({ ruleSet: 'sil16', aircraft: 'rc', massKg: 12.5 }))
    expect([rc.verdict, rc.reasons[0]]).toEqual(['ei', 'Paino 12,5 kg ylittää sallitun 10 kg (haja-asutusalue)'])
  })
  it('A3 dense / unknown density ei; sparse voit with note; A1 dense voit', () => {
    const d = ev([], A3, { density: HOME_DENSE })
    expect([d.verdict, d.maxAglM]).toEqual(['ei', null])
    expect(d.reasons[0]).toBe('A3 ei sallittu tiheästi asutulla alueella – vähintään 150 m asuin-, liike-, teollisuus- ja virkistysalueista')
    expect(ev([], A3, { density: null }).verdict).toBe('ei')
    const s = ev([], A3)
    expect([s.verdict, s.maxAglM]).toEqual(['voit', 120])
    expect(s.reasons.some((x) => x.startsWith('A3:'))).toBe(true)
    expect(ev([], A1, { density: HOME_DENSE }).verdict).toBe('voit')
  })
  const hit = (kind = 'residential', d = 90.0, inside = false, name: string | null = 'Väinölä'): LanduseHit =>
    ({ kind, name, distanceM: d, inside, point: [25.0, 62.0] })
  it('A3 near residential / inside recreational / far enough', () => {
    const r = ev([], A3, { landuse: [hit()] })
    expect([r.verdict, r.reasons[0]]).toEqual(['ei', 'Asuinalue Väinölä 90 m – A3 vaatii 150 m etäisyyden'])
    expect(r.reasonCodes[0]).toEqual({ code: 'a3_landuse_near', params: { land_kind: 'residential', name: 'Väinölä', distance_m: 90 } })
    const i = ev([], A3, { landuse: [hit('recreational', 40, true, null)] })
    expect(i.reasons[0]).toBe('Virkistysalue – olet alueella, A3 vaatii 150 m etäisyyden')
    expect(ev([], A3, { landuse: [hit('residential', 160)] }).verdict).toBe('voit')
  })
  it('A3 land use unknown -> tarkista; none nearby -> voit; A1 unaffected', () => {
    const r = ev([], A3, { landuse: null })
    expect(r.verdict).toBe('tarkista')
    expect(r.reasonCodes[0].code).toBe('landuse_missing')
    expect(r.reasons[0]).toBe('Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse')
    expect(ev([], A3, { landuse: [] }).verdict).toBe('voit')
    const a1 = ev([], A1, { landuse: null })
    expect(a1.verdict).toBe('voit')
    expect(a1.reasonCodes.every((c) => c.code !== 'landuse_missing')).toBe(true)
    expect(ev([], A1, { landuse: [hit('residential', 10)] }).verdict).toBe('voit')
  })
})

/** The band part of each zone (the area details are tested separately). */
const bands = (zs: { name: string; kind: string; floorM: number; ceilingM: number | null }[]) =>
  zs.map(({ name, kind, floorM, ceilingM }) => ({ name, kind, floorM, ceilingM }))

describe('zones (vertical bands)', () => {
  it('each band carries its area as published: id, limits with refs, activation, conditions, UAS max, source', () => {
    const a = { ...area('UAS_RESTRICTIVE', 'C', { floor: agl(120), ceiling: msl(609.6), uasMax: 60 }),
      conditions: 'Ehdot', source: 'traficom' }
    expect(ev([a], FPV, { density: HOME_DENSE }).zones[0]).toEqual({
      name: 'C', kind: 'UAS_RESTRICTIVE', floorM: 120, ceilingM: expect.any(Number),
      id: 'id-C', code: null, source: 'traficom', floor: agl(120), ceiling: msl(609.6),
      activation: 'permanent', activity: null, conditions: 'Ehdot', uasMaxAglM: 60, temporary: false, start: null, end: null,
    })
  })
  it('none / raised floor band / MSL converted / above max listed', () => {
    expect(ev([]).zones).toEqual([])
    expect(bands(ev([area('UAS_RESTRICTIVE', 'C', { floor: agl(120) })], FPV, { density: HOME_DENSE }).zones))
      .toEqual([{ name: 'C', kind: 'UAS_RESTRICTIVE', floorM: 120, ceilingM: null }])
    expect(bands(ev([area('R', 'EFR507', { ceiling: msl(300) })]).zones))
      .toEqual([{ name: 'EFR507', kind: 'R', floorM: 0, ceilingM: 200 }])
    expect(ev([area('D', 'EFD1')]).zones).toEqual([]) // danger areas are not on the bar
    expect(bands(ev([area('R', 'R1', { floor: agl(400) })]).zones)).toEqual([{ name: 'R1', kind: 'R', floorM: 400, ceilingM: null }])
  })
  it('CTR, RMZ, inactive, unknown floor, below ground: not listed', () => {
    expect(ev([area('CTR', 'CTR'), area('RMZ', 'RMZ'), area('R', 'R0', { activation: 'inactive' })]).zones).toEqual([])
    expect(ev([area('R', 'D1', { floor: msl(300) })], RC, { terrain: null }).zones).toEqual([])
    expect(ev([area('R', 'D1', { ceiling: msl(50) })], RC, { terrain: 100 }).zones).toEqual([])
  })
  it('unknown ceiling (MSL, no terrain) has no top', () => {
    expect(bands(ev([area('R', 'D1', { ceiling: msl(300) })], RC, { terrain: null }).zones))
      .toEqual([{ name: 'D1', kind: 'R', floorM: 0, ceilingM: null }])
  })
})

// --- temporary areas (as parse_temporary builds them) ---
const ring = (cx = LON, cy = LAT, d = 0.01): PolygonGeom =>
  ({ type: 'Polygon', coordinates: [[[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]] })
const KIND: Record<string, AreaKind> = { 'TEMPO R': 'R', 'TEMPO D': 'D', Other: 'OTHER' }
interface TempOpts {
  code?: string; cls?: string | null; floor?: Alt; ceiling?: Alt; active?: boolean | null; becoming?: boolean
  start?: Date | null; end?: Date | null; geom?: PolygonGeom; name?: string
}
function temp(o: TempOpts = {}): Area {
  const code = o.code ?? 'T1'
  const cls = o.cls === undefined ? 'TEMPO D' : o.cls
  const active = o.active === undefined ? true : o.active
  return {
    id: `temp-${code}`, name: o.name ?? code, kind: (cls != null && KIND[cls]) || 'NOTAM', geom: o.geom ?? ring(),
    floor: o.floor ?? SFC, ceiling: o.ceiling ?? msl(700 * 0.3048), source: 'temporary',
    activation: active == null ? 'unknown' : active ? 'active' : 'inactive', conditions: null, uasMaxAglM: null,
    temporary: true, code, becomingActive: o.becoming ?? false, start: o.start ?? null, end: o.end ?? null,
  }
}
const PAST = new Date(NOW.getTime() - H)
const FUTURE = new Date(NOW.getTime() + H)

describe('temporary areas', () => {
  it('temporaryActivity helper', () => {
    expect(temporaryActivity(temp({ active: true }), NOW)).toBe('active')
    expect(temporaryActivity(temp({ active: true, end: FUTURE }), NOW)).toBe('active')
    expect(temporaryActivity(temp({ active: true, end: PAST }), NOW)).toBe('expired')
    expect(temporaryActivity(temp({ active: true, end: NOW }), NOW)).toBe('expired') // end <= now
    expect(temporaryActivity(temp({ active: false, becoming: true, start: FUTURE }), NOW)).toBe('becoming')
    expect(temporaryActivity(temp({ active: false, becoming: true, start: null }), NOW)).toBe('becoming')
    expect(temporaryActivity(temp({ active: false, becoming: true, start: PAST }), NOW)).toBe('active')
    expect(temporaryActivity(temp({ active: false, becoming: true, start: NOW }), NOW)).toBe('active') // start <= now
    expect(temporaryActivity(temp({ active: false, becoming: true, start: PAST, end: PAST }), NOW)).toBe('expired')
    expect(temporaryActivity(temp({ active: false }), NOW)).toBe('inactive')
    expect(temporaryActivity(temp({ active: null }), NOW)).toBe('unknown')
    expect(temporaryActivity(temp({ active: null, end: PAST }), NOW)).toBe('unknown')
    expect(temporaryActivity({ ...temp(), activation: 'unreadable' }, NOW)).toBe('unreadable')
  })
  it('active R ei, D info only, Other tarkista, null class no effect, inactive ignored', () => {
    const r = ev([temp({ cls: 'TEMPO R', name: 'EFR1919' })])
    expect([r.verdict, r.reasons[0]]).toEqual(['ei', 'Väliaikainen rajoitusalue EFR1919'])
    const d = ev([temp({ cls: 'TEMPO D', name: 'EFD1' })])
    expect(d.verdict).toBe('voit')
    expect(d.reasons).toContain('Väliaikainen vaara-alue EFD1 – ei rajoita lennättämistä')
    expect(ev([temp({ cls: 'TEMPO D', name: 'Z1', active: null })]).verdict).toBe('voit')
    const o = ev([temp({ cls: 'Other', name: 'LATERAL' })])
    expect([o.verdict, o.reasons[0]]).toEqual(['tarkista', 'Väliaikainen alue LATERAL – tarkista NOTAM'])
    const n = ev([temp({ cls: null })])
    expect(n.verdict).toBe('voit')
    expect(n.reasons.some((x) => x.includes('Väliaikainen'))).toBe(false)
    expect(ev([temp({ cls: 'TEMPO R', active: false })]).verdict).toBe('voit')
  })
  it('unknown activation tarkista, even after end', () => {
    const r = ev([temp({ cls: 'TEMPO R', name: 'EFR5', active: null, end: PAST })])
    expect(r.verdict).toBe('tarkista')
    expect(r.reasonCodes[0]).toEqual({ code: 'temp_unknown', params: { name: 'EFR5' } })
  })
  it('becoming active is info with exact start', () => {
    const a = temp({ cls: 'TEMPO R', name: 'EFR9', active: false, becoming: true, start: new Date('2026-12-08T08:00:00Z') })
    const r = ev([a])
    expect(r.verdict).toBe('voit')
    expect(r.reasons).toContain('Väliaikainen alue EFR9 aktivoitumassa 8.12. 10:00')
    expect(r.reasonCodes).toContainEqual({ code: 'temp_becoming', params: { name: 'EFR9', start: '2026-12-08T08:00:00Z' } })
    const b = temp({ cls: 'TEMPO R', name: 'EFR9', active: false, becoming: true })
    expect(ev([b]).reasons).toContain('Väliaikainen alue EFR9 aktivoitumassa')
  })
  it('floor rule', () => {
    expect(ev([temp({ cls: 'TEMPO R', floor: agl(400 * 0.3048), ceiling: UNL })]).verdict).toBe('ei')
    expect(ev([temp({ cls: 'TEMPO R', floor: agl(2000 * 0.3048), ceiling: UNL })]).verdict).toBe('voit')
  })
  it('temporary stale never voit', () => {
    const r = ev([], RC, { stale: ['temporary'] })
    expect(r.verdict).toBe('tarkista')
    expect(r.reasons).toContain('Tieto puuttuu tai vanhentunut: temporary')
  })
  it('nearest limit includes active temporary R/D only', () => {
    expect(ev([temp({ cls: 'TEMPO R', name: 'EFR5', geom: ring(LON + 0.2, LAT) })]).nearestLimit!.name).toBe('EFR5')
    expect(ev([temp({ cls: null, geom: ring(LON + 0.2, LAT) })]).nearestLimit).toBeNull()
    expect(ev([temp({ cls: 'TEMPO R', active: false, geom: ring(LON + 0.2, LAT) })]).nearestLimit).toBeNull()
  })
  it('expired / started areas', () => {
    const r = ev([temp({ cls: 'TEMPO R', name: 'EFR1', end: PAST })])
    expect(r.verdict).toBe('voit')
    expect(ev([temp({ cls: 'TEMPO R', name: 'EFR1', end: FUTURE })]).verdict).toBe('ei')
    const s = ev([temp({ cls: 'TEMPO R', name: 'EFR2', active: false, becoming: true, start: PAST })])
    expect(s.verdict).toBe('ei')
    expect(s.reasons.some((x) => x.includes('aktivoitumassa'))).toBe(false)
    expect(ev([temp({ cls: 'TEMPO R', active: false, becoming: true, start: PAST, end: PAST })]).verdict).toBe('voit')
    const f = ev([temp({ cls: 'TEMPO R', name: 'EFR4', active: false, becoming: true, start: FUTURE })])
    expect(f.verdict).toBe('voit')
    expect(f.reasons.some((x) => x.includes('EFR4 aktivoitumassa'))).toBe(true)
    const far = ring(LON + 0.2, LAT)
    expect(ev([temp({ cls: 'TEMPO R', name: 'STARTED', active: false, becoming: true, start: PAST, geom: far })])
      .nearestLimit!.name).toBe('STARTED')
    expect(ev([temp({ cls: 'TEMPO R', end: PAST, geom: far })]).nearestLimit).toBeNull()
    expect(ev([temp({ cls: 'TEMPO R', active: false, becoming: true, start: FUTURE, geom: far })]).nearestLimit).toBeNull()
  })
  it('unreadable hull row', () => {
    const hull: Area = { ...temp({ cls: 'Other', name: 'Hullo', ceiling: UNL }), activation: 'unreadable' }
    const r = ev([hull])
    expect(r.verdict).toBe('tarkista')
    expect(r.reasons).toContain('Väliaikainen alue Hullo – aluetta ei voitu lukea, tarkista NOTAM')
  })
})

describe('TSA reservations', () => {
  const tsa = (name = 'EFTSAM58', reservations: Record<string, Reservation> | null = {}, floor: Alt = SFC) =>
    ev([area('TSA', name, { floor })], RC, { reservations })
  const R = (active: boolean, becomingActive: boolean, alwaysActive: boolean): Reservation =>
    ({ active, becomingActive, alwaysActive })
  it('normaliseName', () => {
    expect(normaliseName('EFTSA M58')).toBe('EFTSAM58')
    expect(normaliseName('eftsam58')).toBe('EFTSAM58')
  })
  it('inactive ignored; active / always active rule; becoming info', () => {
    const i = tsa('EFTSAM58', { EFTSAM58: R(false, false, false) })
    expect([i.verdict, i.maxAglM]).toEqual(['voit', 300])
    expect(tsa('EFTSAM58', { EFTSAM58: R(true, false, false) }).maxAglM).toBe(0)
    expect(tsa('EFTSAM58', { EFTSAM58: R(false, false, true) }).verdict).toBe('tarkista')
    const b = tsa('EFTSAM58', { EFTSAM58: R(false, true, false) })
    expect([b.verdict, b.maxAglM]).toEqual(['tarkista', 0])
    expect(b.reasons).toContain('TSA EFTSAM58 aktivoitumassa – tarkista ennen lentoa')
  })
  it('unmatched / missing feed conservative; name normalised', () => {
    expect(tsa('EFTSAM58', { EFTSAA07: R(false, false, false) }).maxAglM).toBe(0)
    expect(tsa('EFTSAM58', null).maxAglM).toBe(0)
    expect(tsa('EFTSA M58', { EFTSAM58: R(false, false, false) }).verdict).toBe('voit')
  })
  it('becoming active high floor: no info', () => {
    const r = tsa('EFTSAM58', { EFTSAM58: R(false, true, false) }, agl(5000))
    expect(r.verdict).toBe('voit')
    expect(r.reasons.some((x) => x.includes('aktivoitumassa'))).toBe(false)
  })
})

describe('R/D activity from the Flyk airspace feed', () => {
  const S = (active: boolean, becomingActive: boolean, alwaysActive: boolean, activity: string | null = 'NOTAM'): AreaStatus =>
    ({ active, becomingActive, alwaysActive, activity })
  const R95 = () => area('R', 'EFR95 HÄLVÄLÄ', { activation: 'unknown' })
  const zone = (r: ReturnType<typeof ev>) => r.zones.find((z) => z.name === 'EFR95 HÄLVÄLÄ')
  it('areaCode: the code from the name (or the area code)', () => {
    expect(areaCode(R95())).toBe('EFR95')
    expect(areaCode(area('D', 'EFD555D'))).toBe('EFD555D')
    expect(areaCode(area('R', 'efr73a pohjankangas'))).toBe('EFR73A')
    expect(areaCode(area('TSA', 'EFTSA M58'))).toBeNull()
    expect(areaCode(area('R', 'Toivakka'))).toBeNull()
  })
  it('inactive R: no limit, no band, an info line instead', () => {
    const r = ev([R95()], RC, { areaStatus: { EFR95: S(false, false, false) } })
    expect([r.verdict, r.maxAglM]).toEqual(['voit', 300])
    expect(zone(r)).toBeUndefined()
    expect(r.reasonCodes).toContainEqual({ code: 'r_inactive', params: { name: 'EFR95 HÄLVÄLÄ', activity: 'NOTAM' } })
    expect(r.reasons).toContain('Rajoitusalue EFR95 HÄLVÄLÄ ei ole nyt aktiivinen')
  })
  it('active R: no; always active R: no, shown as permanent; both carry the activity rule', () => {
    const a = ev([R95()], RC, { areaStatus: { EFR95: S(true, false, false) } })
    expect([a.verdict, a.reasons[0]]).toEqual(['ei', 'Rajoitusalue EFR95 HÄLVÄLÄ'])
    expect(zone(a)).toMatchObject({ activation: 'active', activity: 'NOTAM' })
    const h = ev([R95()], RC, { areaStatus: { EFR95: S(true, false, true, 'H24') } })
    expect(h.verdict).toBe('ei')
    expect(zone(h)).toMatchObject({ activation: 'permanent', activity: 'H24' })
  })
  it('becoming active R: check before flying', () => {
    const b = ev([R95()], RC, { areaStatus: { EFR95: S(false, true, false) } })
    expect([b.verdict, b.reasons[0]]).toEqual(['tarkista', 'Rajoitusalue EFR95 HÄLVÄLÄ aktivoitumassa – tarkista ennen lentoa'])
    expect(zone(b)).toMatchObject({ activation: 'becoming' })
  })
  it('no feed, or the area not in it: unchanged (check NOTAM)', () => {
    for (const areaStatus of [null, { EFR96: S(false, false, false) }]) {
      const u = ev([R95()], RC, { areaStatus })
      expect([u.verdict, u.reasons[0]]).toEqual(['tarkista', 'Rajoitusalue EFR95 HÄLVÄLÄ – tarkista aktivointi (NOTAM)'])
      expect(zone(u)).toMatchObject({ activation: 'unknown', activity: null })
    }
  })
  it('matched by code, whatever the spelling of the name', () => {
    const r = ev([area('R', 'EFR75 MAKILUOTO', { activation: 'unknown' })], RC, { areaStatus: { EFR75: S(false, false, false) } })
    expect(r.verdict).toBe('voit')
  })
  it('inactive D: no info line; active D: info as before', () => {
    const d = area('D', 'EFD153 HÄLVÄLÄ', { activation: 'unknown' })
    expect(ev([d], RC, { areaStatus: { EFD153: S(false, false, false) } }).reasonCodes.map((c) => c.code)).not.toContain('d_area')
    expect(ev([d], RC, { areaStatus: { EFD153: S(true, false, false) } }).reasonCodes.map((c) => c.code)).toContain('d_area')
  })
  it('temporary areas ignore the feed (they carry their own state)', () => {
    const t = { ...R95(), temporary: true, activation: 'active' as const }
    expect(ev([t], RC, { areaStatus: { EFR95: S(false, false, false) } }).verdict).toBe('ei')
  })
  it('inactive R is not an edge and takes no slot', () => {
    const RC15 = profileOf('rc_1_5', true)
    const z = (m: number, name: string) => area('R', name, { activation: 'unknown', geom: box(LON + lonM(m), LAT - 0.005, LON + lonM(m + 1000), LAT + 0.005) })
    const es = nearestEdges(LAT, LON, ctx([z(300, 'EFR1 A'), z(900, 'EFR2 B')], { areaStatus: { EFR1: S(false, false, false) } }), RC15)
    expect(es.map((e) => e.name)).toEqual(['EFR2 B'])
  })
})

describe('areasHere (place chips)', () => {
  const far = box(LON + 1, LAT + 1, LON + 1.1, LAT + 1.1)
  const here = (areas: Area[], o: CtxOpts = {}) => areasHere(LAT, LON, ctx(areas, o))
  it('every area in effect at the point, most restrictive first, then the photo restriction', () => {
    const r = here([
      area('CTR', 'EFJY CTR'), area('UAS_RESTRICTIVE', 'UAS B Jyväskylä', { floor: agl(50) }), area('D', 'EFD1 X'),
      area('P', 'EFP1 Y'), area('R', 'EFR1 Z', { geom: far }),
    ], { aerial: [{ name: 'ILMASK Tikkakoski', geom: sq() }] })
    expect(r).toEqual([
      { name: 'EFP1 Y', kind: 'P' }, { name: 'UAS B Jyväskylä', kind: 'UAS_RESTRICTIVE' },
      { name: 'EFJY CTR', kind: 'CTR' }, { name: 'EFD1 X', kind: 'D' },
      { name: 'ILMASK Tikkakoski', kind: 'AERIAL' },
    ])
  })
  it('areas the feeds say are inactive are left out; unknown ones stay', () => {
    const st = { EFR95: { active: false, becomingActive: false, alwaysActive: false, activity: 'NOTAM' } }
    const res = { EFTSAM58: { active: false, becomingActive: false, alwaysActive: false } }
    const r = here([area('R', 'EFR95 HÄLVÄLÄ', { activation: 'unknown' }), area('TSA', 'EFTSA M58'), area('R', 'EFR96 X', { activation: 'unknown' })],
      { areaStatus: st, reservations: res })
    expect(r.map((a) => a.name)).toEqual(['EFR96 X'])
  })
  it('an area listed twice (two parts) is shown once', () => {
    expect(here([area('D', 'EFD1'), area('D', 'EFD1')])).toEqual([{ name: 'EFD1', kind: 'D' }])
  })
})

describe('aerial and aerodromes', () => {
  it('aerial photo info inside only', () => {
    const z = { name: 'Taipalsaaren ampuma-alue', geom: box(25.0, 62.0, 25.1, 62.1) }
    const r = evaluate(62.05, 25.05, RC, ctx([], { aerial: [z] }))
    expect(r.verdict).toBe('voit')
    expect(r.reasons).toContain('Ilmakuvausrajoitusalue Taipalsaaren ampuma-alue – älä kuvaa tai tallenna ilman Puolustusvoimien lupaa (myös FPV-tallennus)')
    expect(evaluate(61.0, 25.05, RC, ctx([], { aerial: [z] })).reasons.some((x) => x.includes('Ilmakuvaus'))).toBe(false)
    // covers: a point on the boundary counts
    expect(evaluate(62.05, 25.0, RC, ctx([], { aerial: [z] })).reasons.some((x) => x.includes('Ilmakuvaus'))).toBe(true)
  })
  it('aerodromes within 5 km, nearest first', () => {
    const apt = (name: string, icao: string | null, km: number): Aerodrome =>
      ({ name, icao, type: 2, lat: LAT + km / 111.2, lon: LON })
    const r = ev([], RC, { aerodromes: [apt('Kaukana', 'EFXX', 5.1), apt('Kauempi', 'EFYY', 4.9), apt('Lähellä', null, 0.85)] })
    const ap = r.reasons.filter((x) => x.startsWith('Lentopaikka'))
    expect(ap).toHaveLength(2)
    expect(ap[0]).toMatch(/^Lentopaikka Lähellä 8[45]\d m$/)
    expect(ap[1]).toBe('Lentopaikka EFYY Kauempi 4,9 km')
    const o = ev([], RC, { aerodromes: [apt('B', 'EFBB', 3.0), apt('A', 'EFAA', 1.2)] })
    expect(o.reasons.filter((x) => x.startsWith('Lentopaikka'))).toEqual(['Lentopaikka EFAA A 1,2 km', 'Lentopaikka EFBB B 3,0 km'])
  })
})

describe('nearestEdges', () => {
  const RC15 = profileOf('rc_1_5', true)
  const edges = (areas: Area[], profile: Profile = RC15, o: CtxOpts = {}) => nearestEdges(LAT, LON, ctx(areas, o), profile)
  const zoneEast = (m: number, kind: AreaKind = 'R', name = 'Z', o: AreaOpts = {}) =>
    area(kind, name, { geom: box(LON + lonM(m), LAT - 0.005, LON + lonM(m + 1000), LAT + 0.005), ...o })
  it('outside', () => {
    const [e, ...rest] = edges([zoneEast(800)])
    expect(rest).toEqual([])
    expect(Math.abs(e.distanceM - 800)).toBeLessThan(30)
    expect([e.bearing, e.inside, e.point[0] > LON, e.name, e.kind, e.landKind]).toEqual(['E', false, true, 'Z', 'R', null])
  })
  it('danger area is not an edge', () => {
    expect(edges([zoneEast(800, 'D')])).toEqual([])
  })
  it('inside: way out', () => {
    const z = area('R', 'R', { geom: box(LON - lonM(1000), LAT - 0.009, LON + lonM(1000), LAT + 0.009) })
    const [e] = edges([z])
    expect(e.inside).toBe(true)
    expect(e.distanceM).toBeGreaterThan(500)
    const z3 = area('R', 'R', { geom: box(LON - lonM(300), LAT - 0.02, LON + lonM(1700), LAT + 0.02) })
    const [f] = edges([z3])
    expect([f.inside, f.bearing]).toEqual([true, 'W'])
    expect(Math.abs(f.distanceM - 300)).toBeLessThan(30)
  })
  it('irrelevant floor excluded', () => {
    const z = zoneEast(800, 'UAS_RESTRICTIVE', 'Z', { floor: agl(120) })
    expect(edges([z], profileOf('fpv_1_5', false))).toEqual([])
    expect(edges([z], RC15)).toHaveLength(1)
  })
  it('max three, sorted', () => {
    const es = edges([900, 300, 700, 500, 1100].map((m) => zoneEast(m, 'R', `Z${m}`)))
    expect(es.map((e) => e.name)).toEqual(['Z300', 'Z500', 'Z700'])
  })
  it('info kinds never listed', () => {
    expect(edges([zoneEast(300, 'CTR', 'CTR'), zoneEast(300, 'RMZ', 'RMZ')])).toEqual([])
  })
  it('inactive TSA excluded and takes no slot', () => {
    const t = area('TSA', 'TSA X', { geom: box(LON - lonM(1000), LAT - 0.009, LON + lonM(1000), LAT + 0.009), floor: agl(80) })
    const R = (active: boolean): Reservation => ({ active, becomingActive: false, alwaysActive: false })
    expect(edges([t], RC15, { reservations: { TSAX: R(false) } })).toEqual([])
    expect(edges([t], RC15, { reservations: { TSAX: R(true) } })[0].inside).toBe(true)
    const tsas = [100, 200, 300].map((m) => zoneEast(m, 'TSA', `TSA ${m}`, { floor: agl(80) }))
    const res = Object.fromEntries(tsas.map((x) => [normaliseName(x.name), R(false)]))
    expect(edges([...tsas, zoneEast(900, 'R', 'R')], RC15, { reservations: res }).map((e) => e.name)).toEqual(['R'])
  })

  // --- A3: line to the 150 m boundary around the nearest land-use area ---
  const xy = (p: [number, number]) => toXY(p[1], p[0])
  const metres = (a: [number, number], b: [number, number]) => {
    const [x1, y1] = xy(a)
    const [x2, y2] = xy(b)
    return Math.hypot(x1 - x2, y1 - y2)
  }
  const hitTowards = (d: number, inside = false, bearingDeg = 0): LanduseHit => {
    const [x, y] = toXY(LAT, LON)
    const a = (bearingDeg * Math.PI) / 180
    return { kind: 'residential', name: 'Väinölä', distanceM: d, inside, point: toLonLat(x + d * Math.sin(a), y + d * Math.cos(a)) }
  }
  it('A3 edge ends at the 150 m boundary; name is the area name, land kind separate', () => {
    const h = hitTowards(420)
    const [e] = edges([], A3, { landuse: [h] })
    expect([e.kind, e.name, e.landKind, e.inside, e.bearing]).toEqual(['LANDUSE', 'Väinölä', 'residential', false, 'N'])
    expect(e.distanceM).toBe(270.0)
    expect(Math.abs(metres(e.point, [LON, LAT]) - 270)).toBeLessThan(2)
    expect(Math.abs(metres(e.point, h.point) - 150)).toBeLessThan(2)
  })
  it('A3 edge inside the boundary points the way out', () => {
    const h = hitTowards(90)
    const [e] = edges([], A3, { landuse: [h] })
    expect([e.inside, e.distanceM, e.bearing]).toEqual([true, 60.0, 'S'])
    expect(Math.abs(metres(e.point, h.point) - 150)).toBeLessThan(2)
  })
  it('A3 edge inside the area: way out plus 150', () => {
    const h = hitTowards(40, true)
    const [e] = edges([], A3, { landuse: [h] })
    expect([e.inside, e.distanceM]).toEqual([true, 190.0])
    expect(Math.abs(metres(e.point, [LON, LAT]) - 190)).toBeLessThan(2)
  })
  it('A3 edge without area name has empty name', () => {
    const [e] = edges([], A3, { landuse: [{ ...hitTowards(420), name: null, kind: 'commercial' }] })
    expect([e.name, e.landKind]).toEqual(['', 'commercial'])
    expect(edgeLabel(e, 'fi')).toBe('Liikealue')
  })
  it('edgeLabel renders LANDUSE edges like Python reasons.edge_label', () => {
    const [e] = edges([], A3, { landuse: [hitTowards(420)] })
    expect(edgeLabel(e, 'fi')).toBe('Asuinalue Väinölä')
    expect(edgeLabel(e, 'en')).toBe('Residential area Väinölä')
    expect(edgeLabel(edges([zoneEast(800, 'R', 'EFR1')])[0], 'fi')).toBe('EFR1')
  })
  it('A3 edge: hit at the point itself gives none; non-A3 none', () => {
    expect(edges([], A3, { landuse: [{ ...hitTowards(0), point: [LON, LAT] }] })
      .filter((e) => e.kind === 'LANDUSE')).toEqual([])
    expect(edges([], A1, { landuse: [hitTowards(420)] }).every((e) => e.kind !== 'LANDUSE')).toBe(true)
  })
})
