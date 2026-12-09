// Pure MapLibre layer specs. Only *types* are imported from maplibre-gl.
//
// Design choices (documented per controller clarifications):
// - Announcement circles are generated client-side as 64-point polygons from
//   centre + radius_m (announcementCollection), so a dashed outline is possible.
// - Glyph fonts of the OpenFreeMap style cannot render emoji, so markers are
//   icon images drawn on a canvas by MapView: announcements get a violet
//   quadcopter ('drone', lib/droneIcon), traffic a plane ('plane') rotated by
//   `track`.
// - "Hatch" for UAS prohibiting is approximated by a stronger red fill + outline
//   (fill-pattern would need a sprite image).
import { OBSTACLE_KINDS } from './obstacleIcons'
import { AERODROME_KINDS, type AerodromeKind } from './aerodromeIcons'
import type { LayerSpecification } from 'maplibre-gl'
import type { Edge, FeatureCollection, LayerName, Verdict } from './types'
import { formatDistance, verdictColor } from './format'
import { t, type Lang } from './i18n'
import { DASHED_AREA, FAINT, TEMP_ACTIVE, TEMP_BECOMING, TEMP_SOLID, TEMP_DASHED, TEMP_FILLED } from './layerFilter'

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/dark'
export const DENSITY_MIN_ZOOM = 11
export const DENSITY_MAX_SPAN_DEG = 0.5

export const AIRSPACE_COLOURS = {
  P: '#ef4444', R: '#ef4444', D: '#fb923c', TSA: '#3b82f6', CTR: '#facc15', RMZ: '#9ca3af',
} as const
export const UAS_COLOURS = {
  UAS_PROHIBITING: '#ef4444', UAS_RESTRICTIVE: '#fdba74', UAS_ALLOWING: '#4ade80',
} as const
export const ANNOUNCEMENT_COLOUR = '#a78bfa'
export const DENSITY_COLOUR = '#ffffff'

export const TEMPORARY_COLOURS = { R: '#f87171', D: '#fb923c', other: '#facc15', notam: '#9ca3af' } as const
export const AERIAL_COLOUR = '#e879f9'
export const NO_PHOTO_IMAGE = 'no-photo'
/** The no-photography sign shows from this zoom; further out the areas are too small to tell apart. */
export const AERIAL_ICON_MIN_ZOOM = 9
export const OBSTACLE_COLOUR = '#fb923c'
export const OBSTACLE_LIT_COLOUR = '#fdba74'
export const POWERLINE_COLOUR = '#fde047'
export const AERODROME_LABEL_MIN_ZOOM = 9
export const OBSTACLES_MIN_ZOOM = 10
export const OBSTACLES_MAX_SPAN_DEG = 1
export const POWERLINES_MIN_ZOOM = 11
export const POWERLINES_MAX_SPAN_DEG = 0.5
export const POWERLINES_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>'

export const SOURCES = {
  airspace: 'airspace', uas: 'uas', announcements: 'announcements',
  density: 'density', traffic: 'traffic',
  temporary: 'temporary', aerial: 'aerial', aerodromes: 'aerodromes',
  obstacles: 'obstacles', powerlines: 'powerlines', landuse: 'landuse', edges: 'edges', circle: 'flight-circle',
} as const

const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] }

/** GeoJSON source specs for every source; power lines carry the ODbL attribution. */
export function sourceSpecs(): Record<string, { type: 'geojson'; data: typeof EMPTY_FC; attribution?: string }> {
  const out: Record<string, { type: 'geojson'; data: typeof EMPTY_FC; attribution?: string }> = {}
  for (const id of Object.values(SOURCES)) out[id] = { type: 'geojson', data: EMPTY_FC }
  out[SOURCES.powerlines].attribution = POWERLINES_ATTRIBUTION
  out[SOURCES.landuse].attribution = POWERLINES_ATTRIBUTION
  return out
}

/** Layers to request for the current view: min zoom and bbox caps respected (skip, never clip). */
export const LANDUSE_MIN_ZOOM = 11
export const LANDUSE_MAX_SPAN_DEG = 0.5

/** `landuse`: fetch the A3 areas (only while they are shown: an A3 category selected or show-all). */
export function layersToFetch(bbox: Bbox, zoom: number, opts: { landuse?: boolean } = {}): LayerName[] {
  const w = bbox[2] - bbox[0], h = bbox[3] - bbox[1]
  const within = (cap: number) => w <= cap + 1e-9 && h <= cap + 1e-9
  const names: LayerName[] = ['airspace', 'uas', 'announcements', 'temporary', 'aerial', 'aerodromes']
  if (zoom >= DENSITY_MIN_ZOOM && within(DENSITY_MAX_SPAN_DEG)) names.push('density')
  if (zoom >= OBSTACLES_MIN_ZOOM && within(OBSTACLES_MAX_SPAN_DEG)) names.push('obstacles')
  if (zoom >= POWERLINES_MIN_ZOOM && within(POWERLINES_MAX_SPAN_DEG)) names.push('powerlines')
  if (opts.landuse && zoom >= LANDUSE_MIN_ZOOM && within(LANDUSE_MAX_SPAN_DEG)) names.push('landuse')
  return names
}

type Bbox = [number, number, number, number]
export const bboxString = (b: Bbox) => b.join(',')

const kindMatch = (colours: Record<string, string>, fallback: string) =>
  ['match', ['get', 'kind'], ...Object.entries(colours).flat(), fallback] as never

export function airspaceLayers(): LayerSpecification[] {
  const colour = kindMatch(AIRSPACE_COLOURS, '#9ca3af')
  const line = {
    type: 'line' as const, source: SOURCES.airspace,
  }
  return [
    {
      id: 'airspace-fill', type: 'fill', source: SOURCES.airspace,
      filter: ['!=', ['get', 'kind'], 'CTR'], // CTR: outline only
      paint: { 'fill-color': colour, 'fill-opacity': ['case', FAINT, 0.05, 0.14] as never },
    },
    {
      id: 'airspace-line', ...line,
      filter: ['!', DASHED_AREA] as never,
      paint: {
        'line-color': colour,
        'line-width': ['case', ['==', ['get', 'kind'], 'CTR'], 1, 2] as never,
        'line-opacity': ['case', FAINT, 0.35, 0.85] as never,
      },
    },
    {
      id: 'airspace-line-dashed', ...line,
      filter: DASHED_AREA as never,
      paint: { 'line-color': colour, 'line-width': 1.5, 'line-opacity': 0.4, 'line-dasharray': [3, 2] },
    },
  ]
}

export function uasLayers(): LayerSpecification[] {
  const colour = kindMatch(UAS_COLOURS, '#fdba74')
  return [
    {
      id: 'uas-fill', type: 'fill', source: SOURCES.uas,
      paint: {
        'fill-color': colour,
        'fill-opacity': ['match', ['get', 'kind'], 'UAS_PROHIBITING', 0.22, 0.1] as never,
      },
    },
    {
      id: 'uas-line', type: 'line', source: SOURCES.uas,
      paint: { 'line-color': colour, 'line-width': 1.5, 'line-opacity': 0.8 },
    },
  ]
}

export function densityLayers(): LayerSpecification[] {
  return [{
    id: 'density-fill', type: 'fill', source: SOURCES.density, minzoom: DENSITY_MIN_ZOOM,
    paint: { 'fill-color': DENSITY_COLOUR, 'fill-opacity': 0.1 },
  }]
}

export function temporaryLayers(): LayerSpecification[] {
  const colour = kindMatch(TEMPORARY_COLOURS, '#9ca3af')
  return [
    {
      id: 'temp-fill', type: 'fill', source: SOURCES.temporary, filter: TEMP_FILLED as never,
      paint: {
        'fill-color': colour,
        'fill-opacity': ['case', TEMP_ACTIVE, 0.15, TEMP_BECOMING, 0.05, 0] as never,
      },
    },
    {
      id: 'temp-line', type: 'line', source: SOURCES.temporary, filter: TEMP_SOLID as never,
      paint: { 'line-color': colour, 'line-width': 2, 'line-opacity': 0.85 },
    },
    {
      id: 'temp-line-dashed', type: 'line', source: SOURCES.temporary, filter: TEMP_DASHED as never,
      paint: {
        'line-color': colour, 'line-width': 1.5, 'line-dasharray': [3, 2],
        'line-opacity': ['case', TEMP_BECOMING, 0.6, TEMP_ACTIVE, 0.7, 0.3] as never,
      },
    },
  ]
}

export function aerialLayers(): LayerSpecification[] {
  return [
    {
      id: 'aerial-fill', type: 'fill', source: SOURCES.aerial,
      paint: { 'fill-color': AERIAL_COLOUR, 'fill-opacity': 0.08 },
    },
    {
      id: 'aerial-line', type: 'line', source: SOURCES.aerial,
      paint: { 'line-color': AERIAL_COLOUR, 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.8 },
    },
    {
      // one sign per area, placed inside it; skipped where it would cover another symbol
      id: 'aerial-icon', type: 'symbol', source: SOURCES.aerial, minzoom: AERIAL_ICON_MIN_ZOOM,
      layout: { 'icon-image': NO_PHOTO_IMAGE, 'symbol-placement': 'point', 'icon-allow-overlap': false, 'icon-size': 1 },
    },
  ]
}

export { AERODROME_KINDS }

/** openAIP airport type → icon kind; every other type (civil airfield, glider, ultralight, …) is 'airfield'. */
export const AERODROME_KIND_BY_TYPE: Record<number, AerodromeKind> = {
  0: 'airport', 3: 'airport', 5: 'airport', 9: 'airport', 4: 'heliport', 7: 'heliport', 8: 'closed',
}

export function aerodromeLayers(): LayerSpecification[] {
  const byType: unknown[] = ['match', ['get', 'type']]
  for (const [t, k] of Object.entries(AERODROME_KIND_BY_TYPE)) byType.push(Number(t), `aerodrome-${k}`)
  byType.push('aerodrome-airfield')
  return [
    {
      id: 'aerodromes-icon', type: 'symbol', source: SOURCES.aerodromes,
      layout: { 'icon-image': byType as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    },
    {
      id: 'aerodromes-label', type: 'symbol', source: SOURCES.aerodromes, minzoom: AERODROME_LABEL_MIN_ZOOM,
      layout: {
        'text-field': ['coalesce', ['get', 'icao'], ['get', 'name']] as never,
        'text-font': ['Noto Sans Regular'],
        'text-size': 11, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true,
      },
      paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.2 },
    },
  ]
}

export { OBSTACLE_KINDS }
export const OBSTACLE_LABEL_MIN_ZOOM = 14

/** AIS obstacle TYPE → icon kind; anything else (Building, Built structure, …) is 'other'. */
const OBSTACLE_KIND_BY_TYPE = ['match', ['get', 'type'],
  'Wind turbine', 'turbine',
  ['Mast', 'Tower', 'Pylon', 'Pole'], 'mast',
  'Chimney', 'chimney',
  'Crane', 'crane',
  'other']

export function obstacleLayers(): LayerSpecification[] {
  return [{
    id: 'obstacles-point', type: 'symbol', source: SOURCES.obstacles, minzoom: OBSTACLES_MIN_ZOOM,
    layout: {
      'icon-image': ['concat', 'obstacle-', OBSTACLE_KIND_BY_TYPE,
        ['case', ['==', ['get', 'lit'], true], '-lit', '']] as never,
      'icon-size': ['interpolate', ['linear'], ['coalesce', ['get', 'height_agl_m'], 100],
        100, 0.8, 200, 1, 300, 1.2] as never,
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
  }, {
    id: 'obstacles-label', type: 'symbol', source: SOURCES.obstacles, minzoom: OBSTACLE_LABEL_MIN_ZOOM,
    layout: {
      'text-field': ['concat',
        ['to-string', ['get', 'height_agl_m']], ' m AGL',
        ['case', ['==', ['typeof', ['get', 'elev_msl_m']], 'number'],
          ['concat', '\n', ['to-string', ['get', 'elev_msl_m']], ' m MSL'], '']] as never,
      'text-font': ['Noto Sans Regular'], 'text-size': 11,
      'text-anchor': 'bottom', 'text-offset': [0, -1.1],
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.2 },
  }]
}

/** A3: residential/commercial/industrial/recreational areas and their merged 150 m boundary. */
export function landuseLayers(): LayerSpecification[] {
  return [
    {
      id: 'landuse-fill', type: 'fill', source: SOURCES.landuse, minzoom: LANDUSE_MIN_ZOOM,
      filter: ['==', ['get', 'role'], 'area'] as never,
      paint: { 'fill-color': LANDUSE_EDGE_COLOUR, 'fill-opacity': 0.3 },
    },
    {
      id: 'landuse-outline', type: 'line', source: SOURCES.landuse, minzoom: LANDUSE_MIN_ZOOM,
      filter: ['==', ['get', 'role'], 'area'] as never,
      paint: { 'line-color': LANDUSE_EDGE_COLOUR, 'line-width': 1, 'line-opacity': 0.9 },
    },
    {
      id: 'landuse-buffer', type: 'line', source: SOURCES.landuse, minzoom: LANDUSE_MIN_ZOOM,
      filter: ['==', ['get', 'role'], 'buffer'] as never,
      paint: { 'line-color': LANDUSE_EDGE_COLOUR, 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.9 },
    },
  ]
}

export function powerlineLayers(): LayerSpecification[] {
  return [{
    id: 'powerlines-line', type: 'line', source: SOURCES.powerlines, minzoom: POWERLINES_MIN_ZOOM,
    paint: {
      'line-color': POWERLINE_COLOUR,
      'line-width': ['case', ['==', ['get', 'power'], 'minor_line'], 1, 1.5] as never,
      'line-opacity': 0.7,
    },
  }]
}

export const DRONE_IMAGE = 'drone'
/** Art. 16 (club/association) flights: Flyk's "16" badge instead of the drone. */
export const ART16_IMAGE = 'art16'

/** Filters for the focused announcement's highlight layers; null = nothing focused. */
export function announcementFocusFilter(id: string | null): { point: unknown[]; line: unknown[] } {
  const is = ['==', ['to-string', ['get', 'id']], id ?? '\u0000none']
  return {
    point: ['all', ['==', ['geometry-type'], 'Point'], is],
    line: ['all', ['==', ['geometry-type'], 'Polygon'], is],
  }
}

export function announcementLayers(): LayerSpecification[] {
  return [
    {
      id: 'announcements-fill', type: 'fill', source: SOURCES.announcements,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': ANNOUNCEMENT_COLOUR, 'fill-opacity': 0.12 },
    },
    {
      id: 'announcements-line', type: 'line', source: SOURCES.announcements,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'line-color': ANNOUNCEMENT_COLOUR, 'line-width': 2, 'line-dasharray': [2, 2] },
    },
    {
      // the announcement whose popup is open (announcementFocusFilter): solid outline + ring under the drone
      id: 'announcements-focus-line', type: 'line', source: SOURCES.announcements,
      filter: announcementFocusFilter(null).line as never,
      paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-opacity': 0.9 },
    },
    {
      id: 'announcements-focus', type: 'circle', source: SOURCES.announcements,
      filter: announcementFocusFilter(null).point as never,
      paint: {
        'circle-radius': 17, 'circle-color': ANNOUNCEMENT_COLOUR, 'circle-opacity': 0.35,
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5,
      },
    },
    {
      id: 'announcements-point', type: 'symbol', source: SOURCES.announcements,
      filter: ['==', ['geometry-type'], 'Point'],
      layout: {
        'icon-image': ['case', ['==', ['get', 'type'], 'art16'], ART16_IMAGE, DRONE_IMAGE] as never,
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      },
    },
  ]
}

export const PLANE_IMAGE = 'plane'

export function trafficLayers(): LayerSpecification[] {
  return [{
    id: 'traffic-plane', type: 'symbol', source: SOURCES.traffic,
    layout: {
      'icon-image': PLANE_IMAGE,
      'icon-rotate': ['coalesce', ['get', 'track'], 0] as never,
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-size': 1,
    },
  }]
}

const MAX_EDGES = 3
const EDGE_FALLBACK = '#9ca3af'
/** Residential/commercial/industrial/recreational area (A3 needs 150 m from it). */
export const LANDUSE_EDGE_COLOUR = '#f9a8d4'

export function edgeLayers(): LayerSpecification[] {
  return [
    {
      id: 'edges-line', type: 'line', source: SOURCES.edges,
      paint: { 'line-color': ['get', 'colour'] as never, 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.9 },
    },
    {
      id: 'edges-label', type: 'symbol', source: SOURCES.edges,
      layout: {
        'symbol-placement': 'line-center',
        'text-field': ['get', 'label'] as never,
        'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-allow-overlap': true,
      },
      paint: { 'text-color': ['get', 'colour'] as never, 'text-halo-color': '#000000', 'text-halo-width': 2 },
    },
  ]
}

const edgeColour = (kind: string): string =>
  (AIRSPACE_COLOURS as Record<string, string>)[kind] ?? (UAS_COLOURS as Record<string, string>)[kind]
  ?? (kind === 'OTHER' ? TEMPORARY_COLOURS.other : kind === 'LANDUSE' ? LANDUSE_EDGE_COLOUR : EDGE_FALLBACK)

/** Dashed lines from the checked point to each limiting zone edge, labelled with the distance. */
export function edgeCollection(
  from: { lat: number; lon: number } | null, edges: Edge[], lang?: Lang,
): FeatureCollection {
  const features: FeatureCollection['features'] = from ? edges.slice(0, MAX_EDGES).map((e) => ({
    type: 'Feature' as const,
    geometry: { type: 'LineString' as const, coordinates: [[from.lon, from.lat], [e.point[0], e.point[1]]] },
    properties: {
      label: e.inside ? `${formatDistance(e.distance_m, lang)} ${t('edge.out', {}, lang)}` : formatDistance(e.distance_m, lang),
      colour: edgeColour(e.kind),
    },
  })) : []
  return { type: 'FeatureCollection', features } as FeatureCollection
}

/** All layers in draw order (density lowest). */
export const allLayers = (): LayerSpecification[] => [
  ...densityLayers(), ...landuseLayers(), ...uasLayers(), ...airspaceLayers(), ...temporaryLayers(), ...aerialLayers(),
  ...powerlineLayers(), ...obstacleLayers(), ...aerodromeLayers(),
  ...announcementLayers(), ...circleLayers(), ...edgeLayers(), ...trafficLayers(),
]

export const CIRCLE_UNKNOWN_COLOUR = '#9ca3af'

/** The pilot's toimintailmoitus circle, coloured by the worst verdict it touches (null: not known yet). */
export function flightCircle(lon: number, lat: number, radiusM: number, verdict: Verdict | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature', geometry: circlePolygon(lon, lat, radiusM),
      properties: { colour: verdict ? verdictColor(verdict) : CIRCLE_UNKNOWN_COLOUR },
    }],
  } as FeatureCollection
}

export function circleLayers(): LayerSpecification[] {
  return [
    { id: 'flight-circle-fill', type: 'fill', source: SOURCES.circle, paint: { 'fill-color': ['get', 'colour'], 'fill-opacity': 0.12 } },
    { id: 'flight-circle-line', type: 'line', source: SOURCES.circle, paint: { 'line-color': ['get', 'colour'], 'line-width': 2 } },
  ]
}

export function circlePolygon(lon: number, lat: number, radiusM: number, n = 64) {
  const dLat = radiusM / 111320
  const dLon = dLat / Math.max(Math.cos((lat * Math.PI) / 180), 0.01)
  const ring: number[][] = []
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n
    ring.push([lon + dLon * Math.sin(a), lat + dLat * Math.cos(a)])
  }
  ring.push(ring[0])
  return { type: 'Polygon' as const, coordinates: [ring] }
}

/** Replace announcement point features by a (circle polygon + point) pair, keeping properties. */
export function announcementCollection(fc: FeatureCollection): FeatureCollection {
  const features: FeatureCollection['features'] = []
  for (const f of fc.features) {
    const p = f.properties ?? {}
    const lat = Number(p.lat), lon = Number(p.lon), r = Number(p.radius_m)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: p })
    if (Number.isFinite(r) && r > 0) {
      features.push({ type: 'Feature', geometry: circlePolygon(lon, lat, r), properties: p })
    }
  }
  return { type: 'FeatureCollection', features }
}

/** Add flat `floor_m` / `floor_ref` props (MapLibre filters read flat properties). */
export function flattenFloor(fc: FeatureCollection): FeatureCollection {
  return {
    ...fc,
    features: fc.features.map((f) => {
      const floor = (f.properties?.floor ?? null) as { value_m?: unknown; ref?: unknown } | null
      const v = floor && typeof floor.value_m === 'number' ? floor.value_m : null
      return {
        ...f,
        properties: { ...f.properties, floor_m: v, floor_ref: floor?.ref ?? null },
      }
    }),
  }
}

/** Add flat `floor_m` / `floor_ref` from the temporary layer's `lower` text ("GND", "150 m AGL", "UNL"). */
export function flattenTemporary(fc: FeatureCollection): FeatureCollection {
  return {
    ...fc,
    features: fc.features.map((f) => {
      const lower = f.properties?.lower
      let floor_m: number | null = null, floor_ref: string | null = null
      if (lower === 'GND') { floor_m = 0; floor_ref = 'SFC' }
      else if (typeof lower === 'string') {
        const m = /^(\d+(?:\.\d+)?)\s*m\s*(AGL|MSL)$/.exec(lower.trim())
        if (m) { floor_m = Number(m[1]); floor_ref = m[2] }
      }
      return { ...f, properties: { ...f.properties, floor_m, floor_ref } }
    }),
  }
}

/** Deep shades of the overlay pastels, for light base maps (light street map, topo map, aerial photo). */
export const LIGHT_MAP_COLOURS: Record<string, string> = {
  '#ef4444': '#b91c1c', '#f87171': '#b91c1c', '#fb923c': '#c2410c', '#fdba74': '#ea580c',
  '#3b82f6': '#1d4ed8', '#facc15': '#a16207', '#fde047': '#ca8a04', '#9ca3af': '#4b5563',
  '#4ade80': '#15803d', '#a78bfa': '#6d28d9', '#e879f9': '#a21caf', '#38bdf8': '#0369a1',
  '#f9a8d4': '#be185d',
}
const PER_FEATURE_COLOUR = JSON.stringify(['get', 'colour'])

function lightValue(key: string, v: unknown): unknown {
  if (typeof v === 'string') {
    if (LIGHT_MAP_COLOURS[v]) return LIGHT_MAP_COLOURS[v]
    if (v === '#ffffff' && key !== 'circle-stroke-color') return key === 'text-color' ? '#111827' : '#1f2937'
    if (v === '#000000' && key === 'text-halo-color') return '#ffffff'
    return v
  }
  if (Array.isArray(v)) {
    if (/-color$/.test(key) && JSON.stringify(v) === PER_FEATURE_COLOUR) {
      return ['match', v, ...Object.entries(LIGHT_MAP_COLOURS).flat(), v]
    }
    return v.map((x) => lightValue(key, x))
  }
  return v
}

/** The same layers restyled for a light base map: deep colours, thicker and more opaque lines, dark labels. */
export function onLightMap<T>(layers: T[]): T[] {
  return layers.map((l) => {
    const paint = (l as { paint?: Record<string, unknown> }).paint
    if (!paint) return l
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(paint)) {
      let nv = lightValue(k, v)
      if (k === 'line-width' && typeof nv === 'number') nv = nv + 0.5
      if (k === 'line-opacity' && typeof nv === 'number') nv = Math.max(nv, 0.95)
      out[k] = nv
    }
    return { ...l, paint: out }
  })
}
