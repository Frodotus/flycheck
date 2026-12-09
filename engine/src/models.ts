import type { AreaGeom, PolygonalGeom } from './geo'
import type { Reason } from './reasons'

export type { Reason }

export type AreaKind =
  | 'P' | 'R' | 'D' | 'TSA' | 'CTR' | 'RMZ'
  | 'UAS_RESTRICTIVE' | 'UAS_PROHIBITING' | 'UAS_ALLOWING'
  | 'OTHER' // temporary area of class "Other" (unknown NOTAM area)
  | 'NOTAM' // unclassified temporary item: map only

export interface Alt {
  valueM: number
  ref: 'AGL' | 'MSL' | 'SFC' | 'UNL'
}

export interface Area {
  id: string
  name: string
  kind: AreaKind
  geom: AreaGeom // EPSG:4326; polygonal, except temporary point/line features (lon/lat)
  floor: Alt
  ceiling: Alt
  source: string
  activation: 'permanent' | 'unknown' | 'active' | 'inactive' | 'unreadable'
  conditions?: string | null
  uasMaxAglM?: number | null
  temporary?: boolean
  code?: string | null
  becomingActive?: boolean
  start?: Date | null
  end?: Date | null
}

export interface Profile {
  ruleSet: 'sil16' | 'open'
  aircraft: string
  subcategory: 'A1' | 'A2' | 'A3' | null
  uasClass: string | null
  vlosException: boolean
  massKg: number | null
}

export interface DensityCell {
  gridId: string
  residents: number // dense = residents >= 800
}

export interface Announcement {
  id: string
  start: Date
  end: Date
  lat: number
  lon: number
  maxAltM: number
  radiusM: number
  type: string
  description: string
}

export interface Aircraft {
  hex: string
  callsign: string
  lat: number
  lon: number
  altFt: number | null
  gsKt: number | null
  track: number | null
  seenS: number
}

export interface Reservation {
  active: boolean
  becomingActive: boolean
  alwaysActive: boolean
}

/** Live state of a restricted / danger / prohibited area (Flyk airspaces feed). */
export interface AreaStatus {
  active: boolean
  becomingActive: boolean
  alwaysActive: boolean
  /** Published activity rule as Flyk gives it: "H24", "NOTAM", a schedule…; null if absent. */
  activity: string | null
}

/** An area in effect at the checked point (place chips); kind 'AERIAL' = aerial photography restriction. */
export interface PlaceArea {
  name: string
  kind: string
}

export interface Limits {
  allowed: boolean
  maxAglM: number | null
  maxKg: number | null
  observerAboveM: number | null
  lineM: number | null
  noteReasons: Reason[]
  notAllowedReason: Reason | null
}

export interface AerialArea {
  name: string
  geom: PolygonalGeom
}

export interface Aerodrome {
  name: string
  icao: string | null
  type: number | null
  lat: number
  lon: number
}

export interface LanduseHit {
  kind: string // residential | commercial | industrial | recreational
  name: string | null
  distanceM: number
  inside: boolean
  point: [number, number] // lon, lat
}

export interface Context {
  areas: Area[]
  density: DensityCell | null
  terrainM: number | null
  announcements: Announcement[]
  traffic: Aircraft[] | null
  stale: Set<string>
  now: Date
  reservations: Record<string, Reservation> | null
  /** R / D / P state by area code (EFR95); null or absent = feed missing or stale. */
  areaStatus?: Record<string, AreaStatus> | null
  temporaryUnreadable: string[]
  aerial: AerialArea[]
  aerodromes: Aerodrome[]
  landuse: LanduseHit[] | null // nearest first; null = data not available
}

export interface NearestLimit {
  name: string
  kind: string
  distanceM: number
  bearing: string
}

/** A zone's vertical extent above the checked point, metres AGL (ceilingM null = no top). */
/** A zone on the altitude bar: its band above ground here, plus the area as published. */
export interface ZoneBand {
  name: string
  kind: string
  floorM: number
  ceilingM: number | null
  id: string
  code: string | null
  source: string
  floor: Alt
  ceiling: Alt
  /** 'becoming': the live feed says it is about to be activated. */
  activation: Area['activation'] | 'becoming'
  /** The published activity rule (H24, NOTAM, …) when the live feed knows the area. */
  activity: string | null
  conditions: string | null
  uasMaxAglM: number | null
  temporary: boolean
  start: Date | null
  end: Date | null
}

export interface Edge {
  name: string
  kind: string
  distanceM: number
  bearing: string
  inside: boolean
  point: [number, number] // lon, lat
  landKind: string | null // LANDUSE edges: residential | commercial | industrial | recreational
}

export interface CheckResult {
  verdict: 'voit' | 'tarkista' | 'ei'
  reasons: string[]
  maxAglM: number | null
  maxKg: number | null
  observerAboveM: number | null
  nearestLimit: NearestLimit | null
  density: DensityCell | null
  announcementsNear: Announcement[]
  trafficNear: Aircraft[]
  trafficAvailable: boolean
  stale: string[]
  zones: ZoneBand[]
  reasonCodes: Reason[] // parallel to reasons
}
