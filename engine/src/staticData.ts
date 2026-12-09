// The rule inputs from a static data build (port of lennatys/build/static_store.py StaticStore).
//
// Every file of every set is checked against the manifest sha256 (a set with a missing or
// mismatching file is not served and is reported stale). Sets older than their max age are still
// served but reported stale; population is the exception: stale population answers density null
// (treated like a failed live lookup). Data comes through an injected fetch-like (the engine has
// no network code); verified bytes are kept, so nothing is read twice.
//
// Published layouts (lennatys/build/layout.py):
// - schema 2 (content-addressed): `<base>/current.json` = {"schema": 2, "generated_at", "sets":
//   {name: {"index": sha, "generated_at", "count", "licence"}}}; each set's index at
//   `<base>/index/<set>/<sha>.json` ({"set", "generated_at", "count", "licence", "source_url",
//   "files": {path: sha}}), every file at `<base>/blobs/<sha>` (served gzip-encoded; the digest is
//   of the decoded bytes). Everything below current.json is immutable and verified by its digest,
//   so a publish in between never mixes versions. The version is the sha256 of current.json. A set
//   whose index is missing or does not verify is not served (stale); a malformed current.json
//   serves nothing.
// - schema 1: `<base>/current.json` = {"version": "<v>"}, files at `<base>/<v>/<path>` listed in
//   `<base>/<v>/manifest.json`. The version is resolved once when opening and every file is read
//   from that version dir.
//
// Lazy grid mode (`lazyGrid`, the phone): the country sets are still verified up front, but grid
// cells are read and verified only by `ensureArea`. A listed cell that is not (yet) loaded is
// unavailable: density/landuseNear answer null (population reported stale, A3 landuse_missing),
// never empty. A cell whose sha256 does not match makes its whole set stale for the session.
import type { Aerodrome, AerialArea, Alt, Area, AreaKind, DensityCell, LanduseHit } from './models'
import {
  distanceToBoundary, distanceToGeometry, nearestBoundaryPoint, projectGeometry, roundHalfEven, toLonLat, toXY,
  type PolygonalGeom,
} from './geo'
import { parseIsoTime } from './flyk'
import { bufferOutline, bufferReachM, type PlanarPolygon } from './buffer'

/** Reads a file relative to the build (e.g. "out/<version>/uas.json"); rejects when unavailable. */
export type FetchLike = (path: string) => Promise<Uint8Array | string>

/** Verified file bytes keyed by their manifest sha256 (e.g. IndexedDB); may reject (ignored). */
export interface FileCache {
  get(sha: string): Promise<Uint8Array | undefined>
  put(sha: string, bytes: Uint8Array): Promise<void>
}

export interface OpenOptions {
  clock?: () => Date
  cache?: FileCache
  /** Read grid cells only via ensureArea (default false: every file verified when opening). */
  lazyGrid?: boolean
}

export interface SetInfo {
  generatedAt: string
  count: number
  files: string[]
  sha256: Record<string, string> // file name (relative to the build dir) -> hex digest
  licence: string
  sourceUrl: string
}

export interface Manifest {
  schema: number
  generatedAt: string
  sets: Record<string, SetInfo>
}

const H = 3600
const D = 86_400
export const MAX_AGE_S: Readonly<Record<string, number>> = {
  airspace: 3 * D, uas: 3 * H, aerial: 21 * D, aerodromes: 3 * D, obstacles: 3 * D,
  landuse: 90 * D, powerlines: 90 * D, population: 400 * D,
}
export const GRID_SETS = ['landuse', 'powerlines', 'population'] as const
export const LANDUSE_RADIUS_M = 2000
export const POPULATION_SEARCH_M = 1000 // 1 km cells

// Stage 2 grid: 0.1 deg lon x 0.05 deg lat, origin (19.0 E, 59.0 N).
export const ORIGIN_LON = 19.0
export const ORIGIN_LAT = 59.0
export const CELL_LON = 0.1
export const CELL_LAT = 0.05

export function cellOf(lon: number, lat: number): [number, number] {
  return [Math.floor((lon - ORIGIN_LON) / CELL_LON), Math.floor((lat - ORIGIN_LAT) / CELL_LAT)]
}

/** Statistics Finland 1 km grid id of the cell holding the point (EPSG:3067). */
export function cellId(lat: number, lon: number): string {
  const [e, n] = toXY(lat, lon)
  const pad = (v: number) => String(Math.floor(v / 1000)).padStart(4, '0')
  return `1kmN${pad(n)}E${pad(e)}`
}

/**
 * Cells a lookup of `radiusM` around the point reads (with one cell of margin). `slackM` widens the
 * longitude span for any point within that distance north/south of this one (ensureArea).
 */
export function cellRange(lat: number, lon: number, radiusM: number, slackM = 0): [number, number][] {
  const dlat = radiusM / 111_000
  const cosLat = Math.cos((Math.min(Math.abs(lat) + slackM / 111_000, 90) * Math.PI) / 180)
  const dlon = radiusM / (111_000 * Math.max(cosLat, 0.01))
  const [x0, y0] = cellOf(lon - dlon, lat - dlat)
  const [x1, y1] = cellOf(lon + dlon, lat + dlat)
  const out: [number, number][] = []
  for (let ix = x0 - 1; ix < x1 + 2; ix++) for (let iy = y0 - 1; iy < y1 + 2; iy++) out.push([ix, iy])
  return out
}

/** [minLon, minLat, maxLon, maxLat]. */
export type Bbox = [number, number, number, number]
export type GridSet = (typeof GRID_SETS)[number]

/**
 * Every grid cell the bbox touches (as the build's cells_for_bbox), the bbox first widened by
 * `marginM` metres (longitude at the bbox's highest latitude).
 */
export function cellsForBbox(bbox: Bbox, marginM = 0): [number, number][] {
  const m = Math.max(marginM, 0)
  const dlat = m / 111_000
  const topLat = Math.min(Math.max(Math.abs(bbox[1]), Math.abs(bbox[3])) + dlat, 89)
  const dlon = m / (111_000 * Math.max(Math.cos((topLat * Math.PI) / 180), 0.01))
  const [x0, y0] = cellOf(bbox[0] - dlon, bbox[1] - dlat)
  const [x1, y1] = cellOf(bbox[2] + dlon, bbox[3] + dlat)
  const out: [number, number][] = []
  for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) out.push([ix, iy])
  return out
}

/** The A3 rule distance drawn on the land-use map layer (Python LANDUSE_BUFFER_M). */
export const LANDUSE_BUFFER_M = 150
/** Land use this far outside a bbox still shapes the buffer outline drawn inside it. */
export const LANDUSE_LAYER_MARGIN_M = bufferReachM(LANDUSE_BUFFER_M)

/** A map-layer feature (GeoJSON, lon/lat). */
export interface LayerFeature {
  type: 'Feature'
  geometry: { type: string; coordinates: unknown }
  properties: Record<string, unknown>
}

export interface Obstacle {
  id: string
  type: string | null
  heightAglM: number | null
  elevMslM: number | null
  lit: boolean | null
  lat: number
  lon: number
}

// --- Web APIs, typed locally (the engine compiles without DOM/Node typings) ----------------------
interface WebApis {
  crypto: { subtle: { digest(alg: string, data: Uint8Array): Promise<ArrayBuffer> } }
  TextEncoder: new () => { encode(s: string): Uint8Array }
  TextDecoder: new (label?: string, opts?: { fatal?: boolean }) => { decode(b: Uint8Array): string }
}
const web = globalThis as unknown as WebApis

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new Uint8Array(await web.crypto.subtle.digest('SHA-256', data))
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

const toBytes = (v: Uint8Array | string): Uint8Array => (typeof v === 'string' ? new web.TextEncoder().encode(v) : v)
const toText = (v: Uint8Array | string): string => (typeof v === 'string' ? v : new web.TextDecoder('utf-8').decode(v))
const join = (base: string, rel: string) => (base ? `${base.replace(/\/+$/, '')}/${rel}` : rel)

// --- manifest -------------------------------------------------------------------------------------
const SET_KEYS = ['generated_at', 'count', 'files', 'sha256', 'licence', 'source_url']
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** manifest.json text -> Manifest; throws like Python load_manifest (missing/extra set keys). */
export function parseManifest(text: string): Manifest {
  const d: unknown = JSON.parse(text)
  if (!isObj(d) || !('schema' in d) || !('generated_at' in d) || !isObj(d.sets)) throw new Error('manifest: bad shape')
  const sets: Record<string, SetInfo> = {}
  for (const [name, v] of Object.entries(d.sets)) {
    if (!isObj(v)) throw new Error(`manifest: ${name} not an object`)
    const keys = Object.keys(v)
    if (keys.length !== SET_KEYS.length || !SET_KEYS.every((k) => k in v)) throw new Error(`manifest: ${name} keys`)
    sets[name] = {
      generatedAt: v.generated_at as string, count: v.count as number, files: v.files as string[],
      sha256: v.sha256 as Record<string, string>, licence: v.licence as string, sourceUrl: v.source_url as string,
    }
  }
  return { schema: d.schema as number, generatedAt: d.generated_at as string, sets }
}

/** Read `<base>/manifest.json` (base = the directory holding the build's files). */
export async function loadManifest(fetchLike: FetchLike, base: string): Promise<Manifest> {
  return parseManifest(toText(await fetchLike(join(base, 'manifest.json'))))
}

// --- version pointer ------------------------------------------------------------------------------
const SAFE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const HEX64 = /^[0-9a-f]{64}$/
const SET_NAME = /^[a-z][a-z0-9_-]*$/

/** A set entry of a schema-2 current.json. */
export interface PointerSet { index: string; generatedAt: string; count: unknown; licence: unknown }

type Pointer =
  | { state: 'missing' }
  | { state: 'bad' }
  | { state: 'ok'; version: string }
  | { state: 'v2'; version: string; sets: Record<string, PointerSet> }

/** The sets of a schema-2 current.json document; null when malformed. */
function pointerSets(d: Record<string, unknown>): Record<string, PointerSet> | null {
  if (typeof d.generated_at !== 'string' || !isObj(d.sets)) return null
  const out: Record<string, PointerSet> = {}
  for (const [name, e] of Object.entries(d.sets)) {
    if (!SET_NAME.test(name) || !isObj(e)) return null
    if (typeof e.index !== 'string' || !HEX64.test(e.index) || typeof e.generated_at !== 'string') return null
    if (!('count' in e) || !('licence' in e)) return null
    out[name] = { index: e.index, generatedAt: e.generated_at, count: e.count, licence: e.licence }
  }
  return out
}

async function readPointer(fetchLike: FetchLike, base: string): Promise<Pointer> {
  let raw: Uint8Array | string
  try {
    raw = await fetchLike(join(base, 'current.json'))
  } catch {
    return { state: 'missing' }
  }
  try {
    const d: unknown = JSON.parse(toText(raw))
    if (isObj(d) && d.schema === 2) {
      const sets = pointerSets(d)
      return sets === null ? { state: 'bad' } : { state: 'v2', version: await sha256Hex(toBytes(raw)), sets }
    }
    const v = isObj(d) ? d.version : undefined
    return typeof v === 'string' && SAFE_VERSION.test(v) && !v.includes('..') ? { state: 'ok', version: v } : { state: 'bad' }
  } catch {
    return { state: 'bad' }
  }
}

/**
 * The published version named by `<base>/current.json` (schema 2: the sha256 of current.json;
 * schema 1: the version dir); null when missing, unreadable or unsafe.
 */
export async function currentVersion(fetchLike: FetchLike, base: string): Promise<string | null> {
  const p = await readPointer(fetchLike, base)
  return p.state === 'ok' || p.state === 'v2' ? p.version : null
}

/** The index digest of every set a schema-2 current.json names ({} when not schema 2 or malformed). */
export function pointerIndexes(currentJson: string): Record<string, string> {
  try {
    const d: unknown = JSON.parse(currentJson)
    const sets = isObj(d) && d.schema === 2 ? pointerSets(d) : null
    return sets ? Object.fromEntries(Object.entries(sets).map(([k, e]) => [k, e.index])) : {}
  } catch {
    return {}
  }
}

/** The file digests a schema-2 set index lists (empty when it cannot be parsed). */
export function indexFileShas(indexText: string): string[] {
  try {
    const d: unknown = JSON.parse(indexText)
    const files = isObj(d) ? d.files : undefined
    return isObj(files) ? Object.values(files).filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

/** A schema-2 index (verified bytes) -> SetInfo; throws when malformed or not what the pointer names. */
function parseIndex(text: string, name: string, e: PointerSet): SetInfo {
  const d: unknown = JSON.parse(text)
  if (!isObj(d) || d.set !== name || d.generated_at !== e.generatedAt || !isObj(d.files)) throw new Error(`${name}: bad index`)
  const files = d.files
  for (const [f, sha] of Object.entries(files)) {
    if (!safeRel(f) || typeof sha !== 'string' || !HEX64.test(sha)) throw new Error(`${name}: bad index entry`)
  }
  return {
    generatedAt: e.generatedAt, count: d.count as number, files: Object.keys(files),
    sha256: files as Record<string, string>, licence: d.licence as string, sourceUrl: d.source_url as string,
  }
}

const safeRel = (f: unknown): f is string => typeof f === 'string' && !f.startsWith('/') && !f.split('/').includes('..')
const MISMATCH = Symbol('mismatch')

// --- features -------------------------------------------------------------------------------------
/** A feature of a build file (GeoJSON). */
export type Feature = { id?: unknown; geometry: { type: string; coordinates: unknown }; properties?: Record<string, unknown> | null }

const alt = (d: { value_m: number | null; ref: Alt['ref'] }): Alt => ({ valueM: d.value_m === null ? Infinity : d.value_m, ref: d.ref })

/** Inverse of the build's _area_feature (Python area_from_feature). */
export function areaFromFeature(f: Feature): Area {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- build output, shape fixed by Stage 2
  const p = f.properties as Record<string, any>
  const time = (v: unknown) => {
    if (!v) return null
    const t = parseIsoTime(v)
    if (t === null) throw new Error('bad time')
    return t
  }
  return {
    id: p.id, name: p.name, kind: p.kind as AreaKind, geom: f.geometry as PolygonalGeom,
    floor: alt(p.floor), ceiling: alt(p.ceiling), source: p.source, activation: p.activation,
    conditions: p.conditions ?? null, uasMaxAglM: p.uas_max_agl_m ?? null, temporary: p.temporary ?? false,
    code: p.code ?? null, becomingActive: p.becoming_active ?? false, start: time(p.start), end: time(p.end),
  }
}

/** Python sort key (str(type(k)), k) for feature ids: None < bool < float < int < str. */
function idRank(k: unknown): number {
  if (k === null || k === undefined) return 0
  if (typeof k === 'boolean') return 1
  if (typeof k === 'number') return Number.isInteger(k) ? 3 : 2
  return 4
}
function compareIds(a: unknown, b: unknown): number {
  const ra = idRank(a)
  const rb = idRank(b)
  if (ra !== rb) return ra - rb
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return 0
}

/** Bounding box of a lon/lat polygonal geometry. */
function lonLatBox(g: PolygonalGeom): Bbox {
  const b: Bbox = [Infinity, Infinity, -Infinity, -Infinity]
  for (const rings of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) for (const r of rings) for (const [x, y] of r) {
    if (x < b[0]) b[0] = x
    if (y < b[1]) b[1] = y
    if (x > b[2]) b[2] = x
    if (y > b[3]) b[3] = y
  }
  return b
}
const boxesMeet = (a: Bbox, b: Bbox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]

function isEmptyGeom(g: PolygonalGeom): boolean {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates
  return !polys.some((rings) => rings.length > 0 && rings[0].length > 0)
}

// --- the store ------------------------------------------------------------------------------------
export class StaticData {
  private readonly generated = new Map<string, Date>()
  private readonly ok = new Set<string>() // sets not known to mismatch the manifest (lazy: so far)
  private readonly files = new Map<string, Uint8Array>() // verified bytes by relative path
  private readonly listed = new Map<string, Set<string>>() // set -> its manifest files
  private readonly cells = new Map<string, Feature[]>() // loaded (verified) grid cells by path
  private readonly pending = new Map<string, Promise<void>>() // lazy cell loads in flight
  private readonly landuseGeom = new Map<unknown, PolygonalGeom>() // feature id -> EPSG:3067 geometry
  private airspace: Area[] = []
  private uas: Area[] = []
  private aerialAreas: AerialArea[] = []
  private aerodromeList: Aerodrome[] = []
  private obstacleList: Obstacle[] = []
  private sets: Record<string, SetInfo> = {}
  private root = ''
  private schema2 = false
  /**
   * The published version opened (schema 2: the sha256 of current.json; schema 1: the version dir
   * current.json names); null for a flat or legacy build dir, or when nothing could be read.
   */
  version: string | null = null

  private constructor(
    private readonly fetchLike: FetchLike,
    private readonly clock: () => Date,
    private readonly cache: FileCache | undefined,
    private readonly lazy: boolean,
  ) {}

  /**
   * Open the build at `base`. A schema-2 `base/current.json` names the set indexes (blobs under
   * `base/blobs/`); a schema-1 one names the version dir to read; without it (a flat build dir or
   * a Stage 2 output) `base` itself, and in eager mode first the legacy `base/current` link. An
   * unreadable pointer or manifest serves nothing (all stale).
   * The third argument may be a clock (eager, as before) or the options.
   */
  static async open(fetchLike: FetchLike, base: string, opts: OpenOptions | (() => Date) = {}): Promise<StaticData> {
    const o: OpenOptions = typeof opts === 'function' ? { clock: opts } : opts
    const s = new StaticData(fetchLike, o.clock ?? (() => new Date()), o.cache, o.lazyGrid ?? false)
    const pointer = await readPointer(fetchLike, base)
    if (pointer.state === 'v2') {
      s.version = pointer.version
      s.root = base
      s.schema2 = true
      s.sets = await s.readIndexes(pointer.sets)
    } else {
      s.sets = await s.readManifest(pointer, base)
    }
    await Promise.all(Object.entries(s.sets).map(async ([name, info]) => {
      const at = typeof info.generatedAt === 'string' ? parseIsoTime(info.generatedAt) : null
      if (at === null) return // unreadable: not served, stale
      s.generated.set(name, at)
      if (!Array.isArray(info.files) || !isObj(info.sha256)) return
      s.listed.set(name, new Set(info.files.filter((f) => typeof f === 'string')))
      const deferred = s.lazy && (GRID_SETS as readonly string[]).includes(name)
      if (deferred ? s.wellFormed(info) : await s.verify(info)) s.ok.add(name)
    }))
    s.load()
    return s
  }

  /** Schema 1: the manifest of the version dir (or flat/legacy dir); {} when unreadable. */
  private async readManifest(pointer: Pointer, base: string): Promise<Record<string, SetInfo>> {
    let raw: Uint8Array | string | null = null
    if (pointer.state === 'ok') {
      this.version = pointer.version
      this.root = join(base, pointer.version)
    } else if (pointer.state === 'missing' && !this.lazy) {
      this.root = join(base, 'current') // legacy symlink layout; eager verification catches a swap
      try {
        raw = await this.fetchLike(join(this.root, 'manifest.json'))
      } catch {
        this.root = base
      }
    } else {
      this.root = base
    }
    if (pointer.state === 'bad') return {}
    try {
      return parseManifest(toText(raw ?? (await this.fetchLike(join(this.root, 'manifest.json'))))).sets
    } catch {
      return {} // manifest unreadable
    }
  }

  /** Schema 2: each set from its index (verified by digest); a set whose index fails is left out (stale). */
  private async readIndexes(sets: Record<string, PointerSet>): Promise<Record<string, SetInfo>> {
    const out: Record<string, SetInfo> = {}
    await Promise.all(Object.entries(sets).map(async ([name, e]) => {
      try {
        const got = await this.getFile(`index/${name}/${e.index}.json`, e.index, false)
        if (got !== MISMATCH) out[name] = parseIndex(toText(got), name, e)
      } catch { /* unavailable: not served */ }
    }))
    return out
  }

  /** Lazy grid set: every file has a safe name and a digest (checked again when read). */
  private wellFormed(info: SetInfo): boolean {
    return info.files.every((f) => safeRel(f) && typeof info.sha256[f] === 'string')
  }

  /**
   * Verified bytes of `rel` (cache first, then fetch); MISMATCH on a wrong digest; rejects when
   * unreadable. Schema 2 reads `blobs/<sha>` (indexes: `rel` itself, not cached).
   */
  private async getFile(rel: string, sha: unknown, cached = true): Promise<Uint8Array | typeof MISMATCH> {
    if (typeof sha !== 'string') return MISMATCH
    const cache = cached ? this.cache : undefined
    if (cache) {
      try {
        const hit = await cache.get(sha)
        if (hit && (await sha256Hex(hit)) === sha) return hit // a corrupt entry is refetched
      } catch { /* cache unavailable: fetch */ }
    }
    if (this.schema2 && cached && !HEX64.test(sha)) return MISMATCH
    const path = this.schema2 && cached ? join(this.root, `blobs/${sha}`) : join(this.root, rel)
    const bytes = toBytes(await this.fetchLike(path))
    if ((await sha256Hex(bytes)) !== sha) return MISMATCH
    if (cache) {
      try {
        await cache.put(sha, bytes)
      } catch { /* cache unavailable */ }
    }
    return bytes
  }

  private async verify(info: SetInfo): Promise<boolean> {
    try {
      const got = await Promise.all(info.files.map(async (f) => {
        if (!safeRel(f)) return null
        const bytes = await this.getFile(f, info.sha256[f])
        return bytes === MISMATCH ? null : ([f, bytes] as const)
      }))
      if (got.some((g) => g === null)) return false
      for (const g of got) this.files.set(g![0], g![1])
      return true
    } catch {
      return false
    }
  }

  private doc(rel: string): Feature[] {
    const bytes = this.files.get(rel)
    return bytes ? (JSON.parse(toText(bytes)).features as Feature[]) : []
  }

  private features(name: string): Feature[] {
    return this.ok.has(name) ? this.doc(`${name}.json`) : []
  }

  private load(): void {
    this.airspace = this.features('airspace').map(areaFromFeature)
    this.uas = this.features('uas').map(areaFromFeature)
    this.aerialAreas = this.features('aerial').map((f) => ({ name: f.properties!.name as string, geom: f.geometry as PolygonalGeom }))
    this.aerodromeList = this.features('aerodromes').map((f) => {
      const p = f.properties!
      const [lon, lat] = f.geometry.coordinates as number[]
      return { name: p.name as string, icao: (p.icao ?? null) as string | null, type: (p.type ?? null) as number | null, lat, lon }
    })
    this.obstacleList = this.features('obstacles').map((f) => {
      const p = f.properties ?? {}
      const [lon, lat] = f.geometry.coordinates as number[]
      const num = (v: unknown) => (typeof v === 'number' ? v : null)
      return {
        id: String(p.id), type: (p.type ?? null) as string | null, heightAglM: num(p.height_agl_m), elevMslM: num(p.elev_msl_m),
        lit: typeof p.lit === 'boolean' ? p.lit : null, lat, lon,
      }
    })
  }

  // --- lazy grid ------------------------------------------------------------------------------
  /**
   * Load and verify the grid cells every lookup within `radiusM` of the point needs (land use
   * 2 km around it, population its 1 km search), each at most once; never rejects. A failed read
   * stays unavailable (retried by the next call); a digest mismatch makes the set stale for the
   * session. No-op in eager mode.
   */
  async ensureArea(lat: number, lon: number, radiusM = 0): Promise<void> {
    if (!this.lazy) return
    const r = Math.max(radiusM, 0)
    const jobs: Promise<void>[] = []
    for (const [name, reach] of [['landuse', LANDUSE_RADIUS_M], ['population', POPULATION_SEARCH_M]] as const) {
      if (!this.ok.has(name)) continue
      for (const [ix, iy] of cellRange(lat, lon, r + reach, r)) {
        const key = `${name}/${ix}_${iy}.json`
        if (this.listed.get(name)?.has(key) && !this.cells.has(key)) jobs.push(this.loadCell(name, key))
      }
    }
    await Promise.all(jobs)
  }

  /**
   * Load and verify the cells of a grid set touching the bbox (widened by `marginM`), each at most
   * once; never rejects. For map layers: as ensureArea, a failed read stays unavailable and a
   * digest mismatch makes the set stale for the session. No-op in eager mode.
   */
  async ensureBbox(name: GridSet, bbox: Bbox, marginM = 0): Promise<void> {
    if (!this.lazy || !this.ok.has(name)) return
    const jobs: Promise<void>[] = []
    for (const [ix, iy] of cellsForBbox(bbox, marginM)) {
      const key = `${name}/${ix}_${iy}.json`
      if (this.listed.get(name)?.has(key) && !this.cells.has(key)) jobs.push(this.loadCell(name, key))
    }
    await Promise.all(jobs)
  }

  private loadCell(name: string, key: string): Promise<void> {
    let job = this.pending.get(key)
    if (job === undefined) {
      job = (async () => {
        let got: Uint8Array | typeof MISMATCH
        try {
          got = await this.getFile(key, this.sets[name].sha256[key])
        } catch {
          return // unreadable now: unavailable, retried later
        }
        let feats: Feature[] | null = null
        if (got !== MISMATCH) {
          try {
            const d = JSON.parse(toText(got))
            if (Array.isArray(d?.features)) feats = d.features as Feature[]
          } catch { /* published but unparseable: as a mismatch */ }
        }
        if (feats === null) this.ok.delete(name) // the whole set, for this session
        else if (this.ok.has(name)) this.cells.set(key, feats)
      })().finally(() => this.pending.delete(key))
      this.pending.set(key, job)
    }
    return job
  }

  // --- staleness ------------------------------------------------------------------------------
  /**
   * The set was read and matches the manifest (for lazy grid sets: no cell mismatched so far),
   * whatever its age. False when missing, unreadable or mismatching: its data is unavailable,
   * never empty (map layers reject instead of drawing nothing).
   */
  served(name: string): boolean {
    return this.ok.has(name) && this.generated.has(name)
  }

  /** Sets that are missing, do not match the manifest, or are older than their max age. */
  stale(now: Date): Set<string> {
    const out = new Set<string>()
    for (const [name, maxAge] of Object.entries(MAX_AGE_S)) {
      const at = this.generated.get(name)
      if (!this.ok.has(name) || at === undefined || (now.getTime() - at.getTime()) / 1000 > maxAge) out.add(name)
    }
    return out
  }

  // --- country sets ---------------------------------------------------------------------------
  /**
   * Airspace + UAS + temporary (last-good, also when stale). While the temporary feed is fresh,
   * its copy replaces the OpenAIP one, matched by code = first word of the OpenAIP name.
   */
  areas(source?: string, temporary: Area[] = [], temporaryFresh = true): Area[] {
    let airspace = this.airspace
    if (temporary.length && temporaryFresh) {
      const codes = new Set(temporary.filter((a) => a.code).map((a) => a.code!.toUpperCase()))
      airspace = airspace.filter((a) => !codes.has((a.name.split(/\s+/).filter(Boolean)[0] ?? '').toUpperCase()))
    }
    const out = [...airspace, ...this.uas, ...temporary]
    return source === undefined ? out : out.filter((a) => a.source === source)
  }

  aerial(): AerialArea[] {
    return [...this.aerialAreas]
  }

  aerodromes(): Aerodrome[] {
    return [...this.aerodromeList]
  }

  /** Obstacles of the verified set (none when it is missing or does not match the manifest). */
  obstacles(): Obstacle[] {
    return [...this.obstacleList]
  }

  // --- grid sets ------------------------------------------------------------------------------
  /** Features of a cell; [] when not in the build; undefined when listed but not loaded (lazy). */
  private cell(name: string, ix: number, iy: number): Feature[] | undefined {
    const key = `${name}/${ix}_${iy}.json`
    let hit = this.cells.get(key)
    if (hit === undefined) {
      if (!this.listed.get(name)?.has(key)) hit = []
      else if (this.lazy) return undefined
      else hit = this.doc(key)
      this.cells.set(key, hit)
    }
    return hit
  }

  /**
   * Features of a grid set in every cell within radius of the point, plus one cell of margin
   * (a feature on an exact boundary may sit one cell low), de-duplicated by id, ordered by id;
   * null when one of those cells is unavailable.
   */
  private near(name: string, lat: number, lon: number, radiusM: number): Feature[] | null {
    const seen = new Map<unknown, Feature>()
    for (const [ix, iy] of cellRange(lat, lon, radiusM)) {
      const feats = this.cell(name, ix, iy)
      if (feats === undefined) return null
      for (const f of feats) {
        const id = f.id === undefined ? null : f.id
        if (!seen.has(id)) seen.set(id, f)
      }
    }
    return [...seen.keys()].sort(compareIds).map((k) => seen.get(k)!)
  }

  /**
   * Features of a grid set in every cell the bbox (widened by `marginM`) touches, each once
   * (by id), ordered by id. Null when the set is unavailable (not built or corrupt) or one of those
   * cells is listed but not loaded (lazy): never empty for want of data. A superset of the
   * features meeting the bbox (cells are coarser). For map layers only.
   */
  featuresIn(name: GridSet, bbox: Bbox, marginM = 0): Feature[] | null {
    if (!this.ok.has(name)) return null
    const seen = new Map<unknown, Feature>()
    for (const [ix, iy] of cellsForBbox(bbox, marginM)) {
      const feats = this.cell(name, ix, iy)
      if (feats === undefined) return null
      for (const f of feats) {
        const id = f.id === undefined ? null : f.id
        if (!seen.has(id)) seen.set(id, f)
      }
    }
    return [...seen.keys()].sort(compareIds).map((k) => seen.get(k)!)
  }

  /**
   * Map layer for the A3 150 m rule (Python StaticStore landuse_layer): the land-use areas whose
   * bounding box meets the bbox (role "area", kind, name) plus one merged 150 m boundary around
   * every area within reach (role "buffer", a MultiLineString clipped to the bbox widened by 150 m;
   * drawn from a distance raster, never inside the true buffer, see buffer.ts). Null while a needed
   * cell is not loaded (ensureBbox with LANDUSE_LAYER_MARGIN_M) or the set is unavailable.
   */
  landuseLayer(bbox: Bbox): LayerFeature[] | null {
    const feats = this.featuresIn('landuse', bbox, LANDUSE_LAYER_MARGIN_M)
    if (feats === null) return null
    const out: LayerFeature[] = []
    const polys: PlanarPolygon[] = []
    for (const f of feats) {
      const props = f.properties ?? {}
      if (('layer' in props ? props.layer : 'landuse') !== 'landuse') continue
      const t = f.geometry?.type
      if (t !== 'Polygon' && t !== 'MultiPolygon') continue
      const g = f.geometry as PolygonalGeom
      if (isEmptyGeom(g)) continue
      const fid = f.id === undefined ? null : f.id
      let planar = this.landuseGeom.get(fid)
      if (planar === undefined) {
        planar = projectGeometry(g) as PolygonalGeom
        this.landuseGeom.set(fid, planar)
      }
      polys.push(...(planar.type === 'Polygon' ? [planar.coordinates] : planar.coordinates))
      if (boxesMeet(lonLatBox(g), bbox))
        out.push({ type: 'Feature', geometry: g, properties: { role: 'area', kind: props.kind ?? null, name: props.name ?? null } })
    }
    if (polys.length) {
      // the window in EPSG:3067: the bbox corners' extent (the projection bends meridians slightly)
      const corners = [toXY(bbox[1], bbox[0]), toXY(bbox[1], bbox[2]), toXY(bbox[3], bbox[0]), toXY(bbox[3], bbox[2])]
      const xs = corners.map((c) => c[0])
      const ys = corners.map((c) => c[1])
      const { lines } = bufferOutline(polys, LANDUSE_BUFFER_M, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
      if (lines.length)
        out.push({
          type: 'Feature',
          geometry: { type: 'MultiLineString', coordinates: lines.map((l) => l.map(([x, y]) => toLonLat(x, y))) },
          properties: { role: 'buffer' },
        })
    }
    return out
  }

  /**
   * The point's 1 km cell; a cell not in the build has no residents (as the live WFS). Null when
   * the population set is unavailable or stale at `now` (default: the clock), or a needed cell
   * is not loaded (lazy).
   */
  density(lat: number, lon: number, now?: Date): DensityCell | null {
    if (this.stale(now ?? this.clock()).has('population')) return null
    const own = cellId(lat, lon)
    const feats = this.near('population', lat, lon, POPULATION_SEARCH_M)
    if (feats === null) return null
    for (const f of feats) {
      const p = f.properties ?? {}
      if (p.grid_id === own) {
        const residents = Math.trunc(Number(p.residents || 0))
        // Python's int() raises on a non-numeric value (no answer): report population stale
        return Number.isFinite(residents) ? { gridId: own, residents } : null
      }
    }
    return { gridId: own, residents: 0 }
  }

  /**
   * Land-use areas within the radius: inside ones first, then by distance (to the edge when
   * inside, the way out); null when the land-use set is unavailable (not built or corrupt) or a
   * needed cell is not loaded (lazy).
   */
  landuseNear(lat: number, lon: number, radiusM = LANDUSE_RADIUS_M): LanduseHit[] | null {
    if (!this.ok.has('landuse')) return null
    const feats = this.near('landuse', lat, lon, radiusM)
    if (feats === null) return null
    const here = toXY(lat, lon)
    const hits: LanduseHit[] = []
    for (const f of feats) {
      const props = f.properties ?? {}
      if (('layer' in props ? props.layer : 'landuse') !== 'landuse') continue
      const t = f.geometry?.type
      if (t !== 'Polygon' && t !== 'MultiPolygon') continue
      const fid = f.id === undefined ? null : f.id
      let g = this.landuseGeom.get(fid)
      if (g === undefined) {
        g = projectGeometry(f.geometry as PolygonalGeom) as PolygonalGeom
        this.landuseGeom.set(fid, g)
      }
      if (isEmptyGeom(g)) continue
      const dist = distanceToGeometry(here, g)
      if (!(dist <= radiusM)) continue
      const inside = dist === 0 // covers: inside or on the boundary
      const d = distanceToBoundary(here, g)
      const np = nearestBoundaryPoint(here, g)
      hits.push({
        kind: (props.kind ?? null) as string, name: (props.name ?? null) as string | null,
        distanceM: roundHalfEven(d, 1), inside, point: toLonLat(np[0], np[1]),
      })
    }
    hits.sort((a, b) => Number(!a.inside) - Number(!b.inside) || a.distanceM - b.distanceM)
    return hits
  }
}
