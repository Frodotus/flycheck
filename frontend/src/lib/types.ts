export type Verdict = 'voit' | 'tarkista' | 'ei'
export type RuleSet = 'sil16' | 'open'
export type Subcategory = 'A1' | 'A2' | 'A3'

export interface Profile {
  rule_set: RuleSet
  aircraft: string
  subcategory?: Subcategory | null
  uas_class?: string | null
  /** SIL16 FPV flown without an airspace observer (VLOS exception): max 50 m. */
  vlos_exception?: boolean
  /** SIL16: aircraft take-off mass in kg (open category: the C class sets it). */
  mass_kg?: number | null
}

export interface NearestLimit {
  name: string
  kind: string
  distance_m: number | null
  bearing: string
}

export interface DensityCell {
  grid_id: string
  residents: number
}

export interface Announcement {
  id: string
  start: string
  end: string
  lat: number
  lon: number
  max_alt_m: number | null
  radius_m: number | null
  type: string
  description: string | null
}

export interface Aircraft {
  hex: string
  callsign: string
  lat: number
  lon: number
  alt_ft: number | null
  gs_kt: number | null
  track: number | null
  seen_s: number
  /** When the position was current (device clock): set by the app when the traffic arrives. */
  seen_at_ms?: number
}

/** A zone's vertical extent above the checked point, metres AGL (ceiling null = no top). */
export interface ZoneAlt { value_m: number; ref: 'AGL' | 'MSL' | 'SFC' | 'UNL' }

/** An altitude-bar zone: its band above ground here, and (when known) the area as published. */
/** An area in effect at the checked point; kind 'AERIAL' = aerial photography restriction. */
export interface PlaceArea { name: string; kind: string }

export interface ZoneBand {
  name: string
  kind: string
  floor_m: number
  ceiling_m: number | null
  id?: string
  code?: string | null
  source?: string
  floor?: ZoneAlt
  ceiling?: ZoneAlt
  activation?: string
  /** Published activation rule (H24, NOTAM, …) from the live feed. */
  activity?: string | null
  conditions?: string | null
  uas_max_agl_m?: number | null
  temporary?: boolean
  start?: string | null
  end?: string | null
}

export interface CheckResult {
  verdict: Verdict
  reasons: string[]
  max_agl_m: number | null
  max_kg: number | null
  observer_above_m: number | null
  nearest_limit: NearestLimit | null
  density: DensityCell | null
  announcements_near: Announcement[]
  traffic_near: Aircraft[]
  traffic_available: boolean
  stale: string[]
  zones?: ZoneBand[]
}

export interface Edge {
  name: string
  kind: string
  distance_m: number
  bearing: string
  /** The point is inside this zone; distance_m is the way out. */
  inside: boolean
  point: [number, number]
  /** LANDUSE edges: residential | commercial | industrial | recreational (name is the fi label). */
  land_kind?: string | null
}

/** Language-neutral reason (engine `render(reason, lang)`); params keep snake_case keys. */
export interface ReasonCode {
  code: string
  params: Record<string, unknown>
}

export interface CategoryRow {
  category: string
  label: string
  verdict: Verdict
  reasons: string[]
  /** Parallel to `reasons`. */
  reason_codes?: ReasonCode[]
  /** Decisive reason of the row (null when flyable without caveats). */
  reason: string | null
  reason_code?: ReasonCode | null
  max_agl_m: number | null
  max_kg: number | null
  observer_above_m: number | null
  nominal_max_m: number | null
  /** Control-line length limit (m); null for other categories. */
  line_m: number | null
  zones: ZoneBand[]
  edges: Edge[]
}

export interface MultiResult {
  place: { density: DensityCell | null; dense: boolean; areas?: PlaceArea[] }
  shared: { verdict: Verdict; reasons: string[]; reason_codes?: ReasonCode[]; stale: string[] }
  rows: CategoryRow[]
  announcements_near: Announcement[]
  traffic_near: Aircraft[]
  traffic_available: boolean
}

export interface TrafficResponse {
  available: boolean
  aircraft: Aircraft[]
}

export interface Contact {
  name: string
  phone: string
}

export type LayerName = 'airspace' | 'uas' | 'announcements' | 'density'
  | 'temporary' | 'aerial' | 'aerodromes' | 'obstacles' | 'powerlines' | 'landuse'

export interface FeatureCollection {
  type: 'FeatureCollection'
  features: Array<{
    type: 'Feature'
    geometry: unknown
    properties: Record<string, unknown> | null
  }>
}

/** Toimintailmoitus circle check (local checker checkCircle); names are fi labels like edge names. */
export interface CircleHitWire { name: string; kind: string; distance_m: number; inside: boolean; verdict: Verdict }
export interface CircleWire {
  radius_m: number
  verdict: Verdict
  /** nearest first */
  hits: CircleHitWire[]
  announcements: { id: string; lat: number; lon: number; radius_m: number }[]
  /** A3: the circle reaches past the loaded residential data (never shown clear). */
  landuse_short: boolean
}
