import { describe, expect, it, beforeEach } from 'vitest'
import { featureFilter } from '@maplibre/maplibre-gl-style-spec'
import { layerFilters, layerVisibility } from './layerFilter'
import { DEFAULT_LAYER_SETTINGS, KEY, LAYER_GROUPS, LAYER_LABELS, loadLayerSettings, saveLayerSettings } from './layerSettings'
import type { LayerSettings } from './layerSettings'
import { flattenFloor, flattenTemporary, allLayers } from './layers'

const S = (o: Partial<LayerSettings> = {}): LayerSettings => ({ ...DEFAULT_LAYER_SETTINGS, ...o })
type P = Record<string, unknown>
const feat = (properties: P) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [] } }) as never
function shown(layer: string, props: P, s = S(), max: number | null = 120) {
  const f = layerFilters(s, max)[layer]
  return featureFilter(f as never, 'layers[0].filter').filter({ zoom: 12 } as never, feat(props))
}
const air = (p: P, s = S(), max: number | null = 120) => shown('airspace-line', { reservation: null, ...p }, s, max)
  || shown('airspace-line-dashed', { reservation: null, ...p }, s, max)

describe('defaults (design §13)', () => {
  it('everything on except show-all and density', () => {
    expect(DEFAULT_LAYER_SETTINGS).toEqual({
      uas: true, pr: true, d: true, tsa: true, ctr: true,
      temporary: true, aerial: true, aerodromes: true, obstacles: true, powerlines: true, landuse: true,
      density: false, announcements: true, traffic: true, showAll: false,
    })
  })
  it('P, R, D, CTR shown; RMZ hidden', () => {
    for (const kind of ['P', 'R', 'D', 'CTR']) expect(air({ kind, floor_m: 0, floor_ref: 'SFC' })).toBe(true)
    expect(air({ kind: 'RMZ', floor_m: 0, floor_ref: 'SFC' })).toBe(false)
  })
  it('CTR has no fill, others do', () => {
    expect(shown('airspace-fill', { kind: 'CTR' })).toBe(false)
    expect(shown('airspace-fill', { kind: 'P' })).toBe(true)
  })
  it('uas zones shown', () => {
    expect(shown('uas-fill', { kind: 'UAS_PROHIBITING', floor_m: 0, floor_ref: 'SFC' })).toBe(true)
  })
})

describe('reservation', () => {
  const tsa = (reservation: unknown) => ({ kind: 'TSA', reservation, floor_m: 0, floor_ref: 'SFC' })
  it('active: normal solid line', () => {
    expect(shown('airspace-line', tsa('active'))).toBe(true)
    expect(shown('airspace-line-dashed', tsa('active'))).toBe(false)
  })
  it.each(['becoming', 'unknown'])('%s: faint dashed, not hidden', (r) => {
    expect(shown('airspace-line', tsa(r))).toBe(false)
    expect(shown('airspace-line-dashed', tsa(r))).toBe(true)
    expect(shown('airspace-fill', tsa(r))).toBe(true)
  })
  it('missing reservation (stale feed) is not hidden', () => {
    expect(air({ kind: 'TSA', floor_m: 0, floor_ref: 'SFC' })).toBe(true)
  })
  it('inactive hidden, but shown with show-all', () => {
    expect(air(tsa('inactive'))).toBe(false)
    expect(air(tsa('inactive'), S({ showAll: true }))).toBe(true)
  })
})

describe('restricted area activity (Flyk airspaces feed)', () => {
  const r = (reservation: unknown) => ({ kind: 'R', reservation, floor_m: 0, floor_ref: 'SFC' })
  it('inactive: faint dashed but still shown', () => {
    expect(shown('airspace-line', r('inactive'))).toBe(false)
    expect(shown('airspace-line-dashed', r('inactive'))).toBe(true)
    expect(air(r('inactive'))).toBe(true)
  })
  it.each(['active', 'becoming', 'unknown', null])('%s: normal solid line', (v) => {
    expect(shown('airspace-line', r(v))).toBe(true)
    expect(shown('airspace-line-dashed', r(v))).toBe(false)
  })
})

describe('floor rule', () => {
  it.each(['AGL', 'SFC'])('%s floor above max hides, at max shows', (ref) => {
    expect(air({ kind: 'CTR', floor_m: 121, floor_ref: ref })).toBe(false)
    expect(air({ kind: 'CTR', floor_m: 120, floor_ref: ref })).toBe(true)
  })
  it('MSL hides only if floor - 300 > max', () => {
    expect(air({ kind: 'CTR', floor_m: 421, floor_ref: 'MSL' })).toBe(false)
    expect(air({ kind: 'CTR', floor_m: 420, floor_ref: 'MSL' })).toBe(true)
    expect(air({ kind: 'CTR', floor_m: 300, floor_ref: 'MSL' })).toBe(true)
  })
  it('max null: no floor hiding', () => {
    expect(air({ kind: 'CTR', floor_m: 5000, floor_ref: 'AGL' }, S(), null)).toBe(true)
    expect(air({ kind: 'CTR', floor_m: 5000, floor_ref: 'MSL' }, S(), null)).toBe(true)
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 5000, floor_ref: 'AGL' }, S(), null)).toBe(true)
  })
  it('restrictive/prohibiting uas zone starting at or above the profile max is hidden', () => {
    // you may fly up to the zone floor, so a zone from 120 m does not restrict a 120 m profile
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 120, floor_ref: 'AGL' })).toBe(false)
    expect(shown('uas-line', { kind: 'UAS_PROHIBITING', floor_m: 500, floor_ref: 'AGL' })).toBe(false)
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 119, floor_ref: 'AGL' })).toBe(true)
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 120, floor_ref: 'AGL' }, S(), 300)).toBe(true)
  })
  it('uas floor hiding never applies to MSL floors or allowing zones', () => {
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 500, floor_ref: 'MSL' })).toBe(true)
    expect(shown('uas-line', { kind: 'UAS_ALLOWING', floor_m: 5000, floor_ref: 'AGL' })).toBe(true)
  })
  it('show-all ignores floor', () => {
    expect(air({ kind: 'CTR', floor_m: 5000, floor_ref: 'AGL' }, S({ showAll: true }))).toBe(true)
    expect(shown('uas-fill', { kind: 'UAS_RESTRICTIVE', floor_m: 500, floor_ref: 'AGL' }, S({ showAll: true }))).toBe(true)
  })
  it('flattenFloor adds flat props', () => {
    const out = flattenFloor({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: null, properties: { kind: 'P', floor: { value_m: 12, ref: 'MSL' } } },
      { type: 'Feature', geometry: null, properties: { kind: 'P' } },
    ] })
    expect(out.features[0].properties).toMatchObject({ floor_m: 12, floor_ref: 'MSL' })
    expect(out.features[1].properties).toMatchObject({ floor_m: null, floor_ref: null })
  })
})

describe('toggles', () => {
  const k = { floor_m: 0, floor_ref: 'SFC' }
  it.each([
    ['pr', 'P'], ['pr', 'R'], ['d', 'D'], ['tsa', 'TSA'], ['ctr', 'CTR'],
  ] as const)('%s off hides %s only', (key, kind) => {
    const s = S({ [key]: false })
    expect(air({ kind, reservation: 'active', ...k }, s)).toBe(false)
    const other = kind === 'P' || kind === 'R' ? 'CTR' : 'P'
    expect(air({ kind: other, ...k }, s)).toBe(true)
  })
  it('uas off hides uas', () => {
    expect(shown('uas-line', { kind: 'UAS_ALLOWING', ...k }, S({ uas: false }))).toBe(false)
  })
  it('all off still yields a valid, empty filter', () => {
    const s = S({ pr: false, d: false, tsa: false, ctr: false })
    expect(air({ kind: 'P', ...k }, s)).toBe(false)
  })
  it('layout visibility toggles', () => {
    const v = layerVisibility(S({ density: false, announcements: false, traffic: false }))
    for (const id of ['density-fill', 'announcements-fill', 'announcements-line', 'announcements-point', 'traffic-plane']) {
      expect(v[id]).toBe(false)
    }
    // density off by default; A3 areas only with an A3 category selected
    expect(Object.entries(layerVisibility(S())).every(([id, on]) => on === (id !== 'density-fill' && !id.startsWith('landuse-')))).toBe(true)
  })
  it('show-all shows RMZ even when other toggles on', () => {
    expect(air({ kind: 'RMZ', ...k }, S({ showAll: true }))).toBe(true)
  })
  it('all layer ids with filters exist', () => {
    const ids = allLayers().map((l) => l.id)
    for (const id of [...Object.keys(layerFilters(S(), 1)), ...Object.keys(layerVisibility(S()))]) {
      expect(ids).toContain(id)
    }
  })
})

describe('persistence', () => {
  beforeEach(() => localStorage.clear())
  it('round trips', () => {
    const s = S({ d: false, showAll: true })
    saveLayerSettings(s)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(s)
    expect(loadLayerSettings()).toEqual(s)
  })
  it.each(['{not json', '"x"', 'null', '[1]', '{"d":"no","pr":1}'])('garbage %s -> defaults', (raw) => {
    localStorage.setItem(KEY, raw)
    expect(loadLayerSettings()).toEqual(DEFAULT_LAYER_SETTINGS)
  })
  it('partial valid keys are kept, rest default', () => {
    localStorage.setItem(KEY, '{"d":false,"pr":"x"}')
    expect(loadLayerSettings()).toEqual(S({ d: false }))
  })
  it('groups cover every layer once, showAll outside them', () => {
    const grouped = LAYER_GROUPS.flatMap(([, ks]) => ks)
    expect(new Set(grouped).size).toBe(grouped.length)
    expect([...grouped].sort()).toEqual(LAYER_LABELS.map(([k]) => k).filter((k) => k !== 'showAll').sort())
  })
  it('exact labels', () => {
    expect(LAYER_LABELS.map(([, l]) => l)).toEqual([
      'UAS-vyöhykkeet', 'P/R-alueet', 'Vaara-alueet (D)', 'Varatut TSA/TRA',
      'Lennonjohtoalueet (CTR)', 'Väliaikaiset alueet', 'Ilmakuvausrajoitukset', 'Lentopaikat', 'Esteet',
      'Voimalinjat', 'Asutusalueet (A3 150 m)', 'Tiheästi asutut', 'Lennätysilmoitukset', 'Liikenne', 'Näytä myös korkeutesi yläpuolella olevat alueet',
    ])
  })
})

describe('temporary areas (design §14)', () => {
  const t = (p: P, s = S(), max: number | null = 120) =>
    ['temp-fill', 'temp-line', 'temp-line-dashed'].some((l) =>
      shown(l, { kind: 'R', active: false, becomingActive: false, floor_m: 0, floor_ref: 'SFC', ...p }, s, max))
  it('active shown, becomingActive shown, inactive hidden', () => {
    expect(t({ active: true })).toBe(true)
    expect(t({ becomingActive: true })).toBe(true)
    expect(t({})).toBe(false)
  })
  it('inactive shown with show-all', () => {
    expect(t({}, S({ showAll: true }))).toBe(true)
  })
  it('floor above profile max hidden unless show-all', () => {
    const d = { kind: 'D', active: true }
    expect(t({ ...d, floor_m: 500, floor_ref: 'AGL' })).toBe(false)
    expect(t({ ...d, floor_m: 500, floor_ref: 'AGL' }, S({ showAll: true }))).toBe(true)
    expect(t({ ...d, floor_m: 120, floor_ref: 'AGL' })).toBe(true)
  })
  it('active R is never hidden by floor (like permanent P/R)', () => {
    expect(t({ kind: 'R', active: true, floor_m: 5000, floor_ref: 'AGL' })).toBe(true)
    expect(t({ kind: 'R', active: true, floor_m: 5000, floor_ref: 'MSL' })).toBe(true)
  })
  it('MSL floor goes through the filter like other areas', () => {
    const d = { kind: 'D', active: true, floor_ref: 'MSL' }
    expect(t({ ...d, floor_m: 421 })).toBe(false)
    expect(t({ ...d, floor_m: 420 })).toBe(true)
  })
  it('toggle off hides', () => {
    expect(t({ active: true }, S({ temporary: false }))).toBe(false)
  })
  it('active solid line, others dashed', () => {
    const a = { kind: 'D', active: true, becomingActive: false, floor_m: 0, floor_ref: 'SFC' }
    expect(shown('temp-line', a)).toBe(true)
    expect(shown('temp-line-dashed', a)).toBe(false)
    const b = { ...a, active: false, becomingActive: true }
    expect(shown('temp-line', b)).toBe(false)
    expect(shown('temp-line-dashed', b)).toBe(true)
  })
  it('activity property drives visibility (final review I3)', () => {
    const base = { kind: 'R', active: false, becomingActive: false }
    expect(t({ ...base, activity: 'active', active: true })).toBe(true)
    expect(t({ ...base, activity: 'becoming', becomingActive: true })).toBe(true)
    expect(t({ ...base, activity: 'unknown' })).toBe(true) // possibly active: never hidden
    expect(t({ ...base, kind: 'D', activity: 'unknown' })).toBe(true)
    expect(t({ ...base, kind: 'other', activity: 'unreadable' })).toBe(true)
    expect(t({ ...base, activity: 'inactive' })).toBe(false)
    expect(t({ ...base, activity: 'inactive' }, S({ showAll: true }))).toBe(true)
    expect(t({ ...base, activity: 'unknown' }, S({ temporary: false }))).toBe(false)
  })
  it('unknown styled like active (solid), unreadable dashed and filled', () => {
    const p = { kind: 'D', active: false, becomingActive: false, floor_m: 0, floor_ref: 'SFC' }
    expect(shown('temp-line', { ...p, activity: 'unknown' })).toBe(true)
    expect(shown('temp-line-dashed', { ...p, activity: 'unknown' })).toBe(false)
    const h = { ...p, kind: 'other', activity: 'unreadable' }
    expect(shown('temp-line', h)).toBe(false)
    expect(shown('temp-line-dashed', h)).toBe(true)
    expect(shown('temp-fill', h)).toBe(true)
    expect(shown('temp-line-dashed', { ...p, activity: 'becoming', becomingActive: true })).toBe(true)
  })
  it('flattenTemporary parses lower text', () => {
    const f = (lower: unknown) => flattenTemporary({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: null, properties: { lower } }] }).features[0].properties
    expect(f('GND')).toMatchObject({ floor_m: 0, floor_ref: 'SFC' })
    expect(f('150 m AGL')).toMatchObject({ floor_m: 150, floor_ref: 'AGL' })
    expect(f('900 m MSL')).toMatchObject({ floor_m: 900, floor_ref: 'MSL' })
    expect(f('UNL')).toMatchObject({ floor_m: null, floor_ref: null })
    expect(f(undefined)).toMatchObject({ floor_m: null, floor_ref: null })
  })
})

describe('new layer toggles', () => {
  it('visibility follows settings', () => {
    const off = layerVisibility(S({ aerial: false, aerodromes: false, obstacles: false, powerlines: false }))
    for (const id of ['aerial-fill', 'aerial-line', 'aerial-icon', 'aerodromes-icon', 'aerodromes-label', 'obstacles-point', 'obstacles-label', 'powerlines-line']) {
      expect(off[id]).toBe(false)
      expect(layerVisibility(S())[id]).toBe(true)
    }
  })
})

describe('landuse visibility', () => {
  it('shown only for a selected A3 category (or show-all), and only when its toggle is on', () => {
    expect(DEFAULT_LAYER_SETTINGS.landuse).toBe(true)
    expect(layerVisibility(S(), false)['landuse-fill']).toBe(false)
    expect(layerVisibility(S(), true)['landuse-fill']).toBe(true)
    expect(layerVisibility(S(), true)['landuse-buffer']).toBe(true)
    expect(layerVisibility(S({ showAll: true }), false)['landuse-buffer']).toBe(true)
    expect(layerVisibility(S({ landuse: false }), true)['landuse-fill']).toBe(false)
  })
})
