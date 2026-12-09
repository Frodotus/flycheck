import { describe, expect, it } from 'vitest'
import { expression } from '@maplibre/maplibre-gl-style-spec'
import {
  airspaceLayers, announcementLayers, announcementCollection, announcementFocusFilter, ART16_IMAGE, DRONE_IMAGE, NO_PHOTO_IMAGE, AERIAL_ICON_MIN_ZOOM, bboxString, circlePolygon,
  densityLayers, trafficLayers, uasLayers, AIRSPACE_COLOURS, UAS_COLOURS, DENSITY_MIN_ZOOM,
  temporaryLayers, aerialLayers, aerodromeLayers, obstacleLayers, OBSTACLE_KINDS, AERODROME_KINDS, AERODROME_KIND_BY_TYPE, powerlineLayers, allLayers, onLightMap, LIGHT_MAP_COLOURS,
  layersToFetch, sourceSpecs, POWERLINES_ATTRIBUTION, SOURCES, LANDUSE_EDGE_COLOUR,
} from './layers'

const json = (x: unknown) => JSON.stringify(x)

describe('layer specs', () => {
  it('airspace colours per kind', () => {
    const s = json(airspaceLayers())
    expect(AIRSPACE_COLOURS.P).toBe('#ef4444')
    expect(AIRSPACE_COLOURS.R).toBe('#ef4444')
    expect(AIRSPACE_COLOURS.D).toBe('#fb923c')
    expect(AIRSPACE_COLOURS.TSA).toBe('#3b82f6')
    expect(AIRSPACE_COLOURS.CTR).toBe('#facc15')
    expect(AIRSPACE_COLOURS.RMZ).toBe('#9ca3af')
    for (const c of Object.values(AIRSPACE_COLOURS)) expect(s).toContain(c)
  })
  it('CTR has outline only (no fill)', () => {
    const fill = airspaceLayers().find((l) => l.type === 'fill')!
    expect(json(fill.filter)).toContain('CTR')
    expect(json(fill.filter)).toContain('!=')
  })
  it('uas colours', () => {
    expect(UAS_COLOURS.UAS_PROHIBITING).toBe('#ef4444')
    expect(UAS_COLOURS.UAS_RESTRICTIVE).toBe('#fdba74')
    expect(UAS_COLOURS.UAS_ALLOWING).toBe('#4ade80')
    const s = json(uasLayers())
    for (const c of Object.values(UAS_COLOURS)) expect(s).toContain(c)
  })
  it('density minzoom 11 and white 10% fill', () => {
    expect(DENSITY_MIN_ZOOM).toBe(11)
    const l = densityLayers()
    expect(l.every((x) => x.minzoom === 11)).toBe(true)
    expect(json(l)).toContain('#ffffff')
    expect(json(l)).toContain('0.1')
  })
  it('announcements violet dashed', () => {
    const l = announcementLayers()
    const line = l.find((x) => x.type === 'line')!
    expect(line.paint).toMatchObject({ 'line-dasharray': expect.any(Array) })
    expect(json(l)).toContain('#a78bfa')
  })
  it('announcement marker is the drone icon (Art. 16 flights: the 16 badge), never hidden by collisions', () => {
    const pt = announcementLayers().find((x) => x.id === 'announcements-point')!
    expect(pt.type).toBe('symbol')
    expect(pt.layout).toMatchObject({
      'icon-image': ['case', ['==', ['get', 'type'], 'art16'], ART16_IMAGE, DRONE_IMAGE],
      'icon-allow-overlap': true,
    })
  })
  it('a focused announcement gets a ring under its drone and a solid outline; nothing is focused by default', () => {
    const ids = announcementLayers().map((l) => l.id)
    expect(ids.indexOf('announcements-focus')).toBeGreaterThanOrEqual(0)
    expect(ids.indexOf('announcements-focus')).toBeLessThan(ids.indexOf('announcements-point'))
    expect(ids).toContain('announcements-focus-line')
    const f = announcementFocusFilter('ann-1')
    expect(JSON.stringify(f.point)).toContain('"ann-1"')
    expect(JSON.stringify(f.point)).toContain('Point')
    expect(JSON.stringify(f.line)).toContain('Polygon')
    expect(JSON.stringify(announcementFocusFilter(null).point)).not.toContain('ann-1')
  })
  it('traffic rotates by track', () => {
    const l = trafficLayers().find((x) => x.type === 'symbol')!
    expect(json(l.layout)).toContain('track')
    expect(json(l.layout)).toContain('icon-rotate')
  })
})

describe('helpers', () => {
  it('bbox string order minLon,minLat,maxLon,maxLat', () => {
    expect(bboxString([24.1, 60.2, 24.9, 60.4])).toBe('24.1,60.2,24.9,60.4')
  })
  it('circle polygon has 64 points, closed, radius approx', () => {
    const ring = circlePolygon(24, 60, 1000).coordinates[0]
    expect(ring.length).toBe(65)
    expect(ring[0]).toEqual(ring[64])
    const dLat = Math.abs(ring[0][1] - 60) * 111320
    expect(dLat).toBeGreaterThan(900)
    expect(dLat).toBeLessThan(1100)
  })
  it('announcement collection has polygon + point per feature', () => {
    const fc = announcementCollection({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: null, properties: { id: 'a', lat: 60, lon: 24, radius_m: 500 } }],
    })
    expect(fc.features.map((f) => (f.geometry as { type: string }).type).sort()).toEqual(['Point', 'Polygon'])
  })
})

describe('new layer specs (design §14)', () => {
  const get = (ls: ReturnType<typeof allLayers>, id: string) => ls.find((l) => l.id === id)!
  it('temporary colours per kind and states', () => {
    const l = temporaryLayers()
    const s = json(l)
    for (const c of ['#f87171', '#fb923c', '#facc15', '#9ca3af']) expect(s).toContain(c)
    expect(get(l, 'temp-line-dashed').paint).toMatchObject({ 'line-dasharray': expect.any(Array) })
    expect(json(get(l, 'temp-fill').paint)).toContain('0.15')
    expect(json(get(l, 'temp-fill').paint)).toContain('0.05')
  })
  it('temporary opacity by activity: unknown/unreadable like active (final review I3)', () => {
    const l = temporaryLayers()
    const val = (layer: string, prop: string, properties: Record<string, unknown>) => {
      const e = expression.createExpression((get(l, layer).paint as Record<string, unknown>)[prop], `layers[0].paint.${prop}`)
      if (e.result !== 'success') throw new Error('bad expression')
      return e.value.evaluate({ zoom: 10 } as never, { type: 'Polygon', properties } as never)
    }
    const fill = (p: Record<string, unknown>) => val('temp-fill', 'fill-opacity', p)
    expect(fill({ activity: 'active', active: true })).toBe(0.15)
    expect(fill({ activity: 'unknown', active: false })).toBe(0.15)
    expect(fill({ activity: 'unreadable', active: false })).toBe(0.15)
    expect(fill({ activity: 'becoming', active: false, becomingActive: true })).toBe(0.05)
    expect(fill({ activity: 'inactive', active: false })).toBe(0)
    expect(fill({ active: true })).toBe(0.15) // no activity (older backend): falls back to the boolean
    const dash = (p: Record<string, unknown>) => val('temp-line-dashed', 'line-opacity', p)
    expect(dash({ activity: 'unreadable', active: false })).toBe(0.7)
    expect(dash({ activity: 'becoming', becomingActive: true })).toBe(0.6)
    expect(dash({ activity: 'inactive' })).toBe(0.3)
  })
  it('aerial magenta dashed ~8% fill', () => {
    const l = aerialLayers()
    expect(json(l)).toContain('#e879f9')
    expect(json(l)).toContain('0.08')
    expect(get(l, 'aerial-line').paint).toMatchObject({ 'line-dasharray': expect.any(Array) })
  })
  it('aerial: a no-photography icon inside each area, kept clear of other symbols', () => {
    const icon = get(aerialLayers(), 'aerial-icon')
    expect(icon).toMatchObject({ type: 'symbol', source: 'aerial', minzoom: AERIAL_ICON_MIN_ZOOM })
    expect(icon.layout).toMatchObject({ 'icon-image': NO_PHOTO_IMAGE, 'symbol-placement': 'point', 'icon-allow-overlap': false })
  })
  it('aerodromes: openAIP type → icon kind (airport, airfield, heliport, closed)', () => {
    expect(AERODROME_KIND_BY_TYPE).toEqual({ 0: 'airport', 3: 'airport', 5: 'airport', 9: 'airport', 4: 'heliport', 7: 'heliport', 8: 'closed' })
  })
  it('aerodromes: an icon per kind (airfield for any other type), never hidden; label at zoom 9 icao ?? name', () => {
    const l = aerodromeLayers()
    const icon = get(l, 'aerodromes-icon')
    expect(icon.type).toBe('symbol')
    expect(icon.layout).toMatchObject({ 'icon-allow-overlap': true })
    const lay = json(icon.layout)
    for (const k of AERODROME_KINDS) expect(lay).toContain(`"aerodrome-${k}"`)
    expect(lay).toContain('"type"')
    const label = get(l, 'aerodromes-label')
    expect(label.minzoom).toBe(9)
    expect(json(label.layout)).toContain('icao')
    expect(json(label.layout)).toContain('coalesce')
  })
  it('obstacles minzoom 10: an icon per type (lit variant), sized by height, never hidden by collisions', () => {
    const l = obstacleLayers().find((x) => x.id === 'obstacles-point')!
    expect(l.type).toBe('symbol')
    expect(l.minzoom).toBe(10)
    const lay = json(l.layout)
    for (const t of ['Wind turbine', 'Mast', 'Tower', 'Pylon', 'Pole', 'Chimney', 'Crane']) expect(lay).toContain(`"${t}"`)
    for (const k of OBSTACLE_KINDS) expect(lay).toContain(`"${k}"`)
    expect(lay).toContain('-lit')
    expect(lay).toContain('height_agl_m')
    expect(l.layout).toMatchObject({ 'icon-allow-overlap': true })
  })
  it('obstacle label: "130 m AGL" and "212 m MSL" from zoom 14, above the icon', () => {
    const l = obstacleLayers().find((x) => x.id === 'obstacles-label')!
    expect(l.type).toBe('symbol')
    expect(l.minzoom).toBe(14)
    const lay = json(l.layout)
    expect(lay).toContain(' m AGL')
    expect(lay).toContain(' m MSL')
    expect(lay).toContain('elev_msl_m')
    expect(l.layout).toMatchObject({ 'text-anchor': 'bottom' })
    expect(l.paint).toMatchObject({ 'text-color': '#ffffff', 'text-halo-color': '#000000' })
  })
  it('powerlines minzoom 11, yellow, widths 1.5 / 1', () => {
    const l = powerlineLayers()[0]
    expect(l.minzoom).toBe(11)
    const s = json(l.paint)
    expect(s).toContain('#fde047')
    expect(s).toContain('1.5')
    expect(s).toContain('minor_line')
    expect(s).toContain('0.7')
  })
  it('ordering: powerlines/obstacles above area fills, below announcements/traffic', () => {
    const ids = allLayers().map((l) => l.id)
    const i = (x: string) => ids.indexOf(x)
    for (const top of ['powerlines-line', 'obstacles-point']) {
      for (const area of ['uas-fill', 'airspace-fill', 'temp-fill', 'aerial-fill']) expect(i(top)).toBeGreaterThan(i(area))
      expect(i(top)).toBeLessThan(i('announcements-fill'))
      expect(i(top)).toBeLessThan(i('traffic-plane'))
    }
  })
  it('every layer references an existing source', () => {
    const names = Object.keys(sourceSpecs())
    for (const l of allLayers()) expect(names).toContain((l as { source: string }).source)
    expect(names.sort()).toEqual(Object.values(SOURCES).sort())
  })
})

describe('attribution', () => {
  it('powerline source carries OSM attribution link', () => {
    expect(POWERLINES_ATTRIBUTION).toContain('>© OpenStreetMap<') // short form (OSMF guidelines) so the credits fit one phone line
    expect(POWERLINES_ATTRIBUTION).toContain('https://www.openstreetmap.org/copyright')
    expect((sourceSpecs().powerlines as { attribution?: string }).attribution).toBe(POWERLINES_ATTRIBUTION)
  })
})

describe('layersToFetch (zoom and bbox caps)', () => {
  const box = (span: number): [number, number, number, number] => [24, 60, 24 + span, 60 + span]
  it('below min zooms nothing heavy is requested', () => {
    const n = layersToFetch(box(0.1), 8.9)
    expect(n).not.toContain('obstacles'); expect(n).not.toContain('powerlines'); expect(n).not.toContain('density')
    expect(layersToFetch(box(0.1), 9.9)).not.toContain('obstacles')
    expect(layersToFetch(box(0.1), 10)).toContain('obstacles')
    expect(layersToFetch(box(0.1), 10)).not.toContain('powerlines')
    expect(layersToFetch(box(0.1), 11)).toContain('powerlines')
  })
  it('never requests above the bbox cap', () => {
    expect(layersToFetch(box(1.0), 12)).toContain('obstacles')
    expect(layersToFetch(box(1.01), 12)).not.toContain('obstacles')
    expect(layersToFetch(box(0.5), 12)).toContain('powerlines')
    expect(layersToFetch(box(0.51), 12)).not.toContain('powerlines')
    expect(layersToFetch(box(0.51), 12)).not.toContain('density')
  })
  it('light layers always requested', () => {
    expect(layersToFetch(box(5), 5).sort()).toEqual(['aerial', 'aerodromes', 'airspace', 'announcements', 'temporary', 'uas'])
  })
})

import { edgeCollection, edgeLayers } from './layers'
describe('edge lines', () => {
  const e = (o: object) => ({ name: 'Z', kind: 'P', distance_m: 850, bearing: 'N', inside: false, point: [25.1, 60.3] as [number, number], ...o })
  it('LineStrings from the point to the edge with label and colour', () => {
    const fc = edgeCollection({ lat: 60.2, lon: 25 }, [
      e({}), e({ kind: 'UAS_RESTRICTIVE', distance_m: 1300, inside: true }),
    ])
    expect(fc.features).toHaveLength(2)
    expect(fc.features[0].geometry).toEqual({ type: 'LineString', coordinates: [[25, 60.2], [25.1, 60.3]] })
    expect(fc.features[0].properties).toEqual({ label: '850 m', colour: AIRSPACE_COLOURS.P })
    expect(fc.features[1].properties).toEqual({ label: '1,3 km ulos', colour: UAS_COLOURS.UAS_RESTRICTIVE })
  })
  it('LANDUSE (A3 150 m areas) edge is light pink', () => {
    expect(edgeCollection({ lat: 1, lon: 1 }, [e({ kind: 'LANDUSE' })]).features[0].properties!.colour).toBe(LANDUSE_EDGE_COLOUR)
    expect(LANDUSE_EDGE_COLOUR).toBe('#f9a8d4')
  })
  it('LANDUSE edge label is the fi distance, independent of name/land_kind', () => {
    const fc = edgeCollection({ lat: 1, lon: 1 }, [
      e({ kind: 'LANDUSE', name: 'Asuinalue Väinölä', land_kind: 'residential', distance_m: 270 }),
      e({ kind: 'LANDUSE', name: '', land_kind: 'commercial', distance_m: 60, inside: true }),
    ])
    expect(fc.features.map((f) => f.properties!.label)).toEqual(['270 m', '60 m ulos'])
  })
  it('unknown kind gets a OTHER yellow, unknown grey; no point/edges is empty', () => {
    expect(edgeCollection({ lat: 1, lon: 1 }, [e({ kind: 'OTHER' })]).features[0].properties!.colour).toBe('#facc15')
    expect(edgeCollection({ lat: 1, lon: 1 }, [e({ kind: 'ZZZ' })]).features[0].properties!.colour).toBe('#9ca3af')
    expect(edgeCollection(null, [e({})]).features).toEqual([])
    expect(edgeCollection({ lat: 1, lon: 1 }, []).features).toEqual([])
  })
  it('layers: dashed line + label, on edges source, above everything but traffic', () => {
    const ls = edgeLayers()
    const line = ls.find((l) => l.type === 'line')!
    expect(json(line.paint)).toContain('line-dasharray')
    expect(json(line.paint)).toContain('colour')
    const sym = ls.find((l) => l.type === 'symbol')!
    expect(json(sym.layout)).toContain('label')
    expect(ls.every((l) => (l as { source: string }).source === SOURCES.edges)).toBe(true)
    const ids = allLayers().map((l) => l.id)
    expect(ids.indexOf('edges-line')).toBeGreaterThan(ids.indexOf('announcements-fill'))
  })
  it('caps at 3 edges', () => {
    expect(edgeCollection({ lat: 1, lon: 1 }, [e({}), e({}), e({}), e({}), e({})]).features).toHaveLength(3)
  })
})

describe('landuse (A3 150 m) layer', () => {
  it('fill for areas, dashed line for the 150 m boundary, zoom ≥ 11, pink', async () => {
    const { landuseLayers, LANDUSE_EDGE_COLOUR, SOURCES } = await import('./layers')
    const all = landuseLayers()
    const fill = all.find((l) => l.id === 'landuse-fill')!
    const line = all.find((l) => l.id === 'landuse-buffer')!
    expect(fill).toMatchObject({ id: 'landuse-fill', type: 'fill', source: SOURCES.landuse, minzoom: 11,
      filter: ['==', ['get', 'role'], 'area'] })
    expect((fill as never as { paint: Record<string, unknown> }).paint['fill-color']).toBe(LANDUSE_EDGE_COLOUR)
    expect(line).toMatchObject({ id: 'landuse-buffer', type: 'line', minzoom: 11, filter: ['==', ['get', 'role'], 'buffer'] })
    expect((line as never as { paint: Record<string, unknown> }).paint['line-dasharray']).toBeTruthy()
  })
  it('areas clearly visible: ≥ 30 % fill plus a solid outline', async () => {
    const { landuseLayers } = await import('./layers')
    const ls = landuseLayers() as never as Array<{ id: string; type: string; filter: unknown; paint: Record<string, unknown> }>
    expect(ls.find((l) => l.id === 'landuse-fill')!.paint['fill-opacity']).toBeGreaterThanOrEqual(0.3)
    const outline = ls.find((l) => l.id === 'landuse-outline')!
    expect(outline.type).toBe('line')
    expect(outline.filter).toEqual(['==', ['get', 'role'], 'area'])
    expect(outline.paint['line-dasharray']).toBeUndefined()
  })
  it('edge labels sit on their own line and use its colour', async () => {
    const { edgeLayers } = await import('./layers')
    const label = edgeLayers().find((l) => l.id === 'edges-label') as never as { layout: Record<string, unknown>; paint: Record<string, unknown> }
    expect(label.layout['symbol-placement']).toBe('line-center')
    expect(label.paint['text-color']).toEqual(['get', 'colour'])
  })
  it('fetched only when wanted, at zoom ≥ 11 and within 0.5°', async () => {
    const { layersToFetch } = await import('./layers')
    expect(layersToFetch([25, 62, 25.2, 62.1], 12, { landuse: true })).toContain('landuse')
    expect(layersToFetch([25, 62, 25.2, 62.1], 12, { landuse: false })).not.toContain('landuse')
    expect(layersToFetch([25, 62, 25.2, 62.1], 12)).not.toContain('landuse')
    expect(layersToFetch([25, 62, 25.2, 62.1], 10, { landuse: true })).not.toContain('landuse')
    expect(layersToFetch([25, 62, 26, 63], 12, { landuse: true })).not.toContain('landuse')
  })
  it('carries the OSM attribution', async () => {
    const { sourceSpecs, SOURCES, POWERLINES_ATTRIBUTION } = await import('./layers')
    expect(sourceSpecs()[SOURCES.landuse].attribution).toBe(POWERLINES_ATTRIBUTION)
  })
})

describe('onLightMap: overlays readable on a light base map', () => {
  const light = onLightMap(allLayers())
  const by = (id: string) => light.find((l) => l.id === id) as unknown as { paint: Record<string, unknown> }
  const flat = (v: unknown) => JSON.stringify(v)
  const PASTELS = Object.keys(LIGHT_MAP_COLOURS)

  it('keeps every layer, in order, and leaves the dark-map specs untouched', () => {
    expect(light.map((l) => l.id)).toEqual(allLayers().map((l) => l.id))
    expect(flat(allLayers())).toBe(flat(allLayers())) // no mutation of shared specs
    expect(flat(allLayers())).toContain('#fdba74')
  })
  it('no pastel colour survives in any fill, line, circle or text colour', () => {
    for (const l of light) {
      const paint = (l as { paint?: Record<string, unknown> }).paint ?? {}
      for (const [k, v] of Object.entries(paint)) {
        if (!/-color$/.test(k) || k === 'circle-stroke-color') continue
        // the per-feature lookup lists pastels as keys; its outputs are checked below
        if (Array.isArray(v) && v[0] === 'match' && flat(v[1]) === flat(['get', 'colour'])) continue
        for (const p of PASTELS) expect(flat(v), `${l.id} ${k}`).not.toContain(`"${p}"`)
      }
    }
  })
  it('UAS zones and power lines get deep shades and thicker, more opaque lines', () => {
    expect(flat(by('uas-line').paint['line-color'])).toContain('"#ea580c"')
    expect(by('uas-line').paint['line-width']).toBe(2)
    expect(by('uas-line').paint['line-opacity']).toBe(0.95)
    expect(by('powerlines-line').paint['line-color']).toBe('#ca8a04')
  })
  it('labels: dark text on a white halo; white circle outlines stay white', () => {
    expect(by('aerodromes-label').paint['text-color']).toBe('#111827')
    expect(by('aerodromes-label').paint['text-halo-color']).toBe('#ffffff')
    expect(by('announcements-focus').paint['circle-stroke-color']).toBe('#ffffff')
    expect(by('density-fill').paint['fill-color']).toBe('#1f2937')
  })
  it('edge labels and lines map the per-feature colour to its deep shade', () => {
    const c = by('edges-label').paint['text-color'] as unknown[]
    expect(c[0]).toBe('match')
    expect(flat(c)).toContain('"#fdba74","#ea580c"')
    expect(by('edges-label').paint['text-halo-color']).toBe('#ffffff')
    expect((by('edges-line').paint['line-color'] as unknown[])[0]).toBe('match')
  })
})

describe('toimintailmoitus circle layer', () => {
  it('flightCircle colours by verdict and greys an unknown one', async () => {
    const { flightCircle, SOURCES, allLayers } = await import('./layers')
    const { verdictColor } = await import('./format')
    const fc = flightCircle(25, 62, 1000, 'ei')
    const f = fc.features[0] as unknown as { properties: { colour: string }; geometry: { coordinates: number[][][] } }
    expect(f.properties.colour).toBe(verdictColor('ei'))
    const ring = f.geometry.coordinates[0]
    expect(ring[0]).toEqual(ring[ring.length - 1])
    expect((flightCircle(25, 62, 1000, null).features[0] as unknown as typeof f).properties.colour).toBe('#9ca3af')
    expect(SOURCES.circle).toBe('flight-circle')
    expect(allLayers().filter((l) => (l as { source?: string }).source === 'flight-circle').map((l) => l.id).sort())
      .toEqual(['flight-circle-fill', 'flight-circle-line'])
  })
})
