// The local checker: answers "can I fly here?" on the device with the engine (@flycheck/engine),
// from the published static data (versioned, lazily loaded grid, sha-verified, cached in the
// local db), the Flyk feeds and Open-Meteo fetched directly, and traffic through an optional
// relay. checkMulti returns exactly the JSON of the server's /api/check/multi.
//
// Safety: a check never waits forever and never invents data. Whatever is not loaded when the
// wait ends (static sets, the point's grid cells, feeds) is unavailable, which the engine reports
// as stale (never green).
import {
  DENSE_RESIDENTS, LANDUSE_LAYER_MARGIN_M, MAX_AGE_S, NOT_REPORTED, REPORTED_LIVE, StaticData, buildContext, checkMulti as engineCheckMulti, checkCircle as engineCheckCircle, profileOf, edgeLabel,
  areaCode, currentVersion, indexFileShas, normaliseName, pointerIndexes, roundHalfEven, sha256Hex, temporaryActivity,
  type Aircraft as EngineAircraft, type Alt, type Announcement as EngineAnnouncement, type Area, type FetchLike,
  type LiveData, type MultiResult as EngineMultiResult, type Reservation, type AreaStatus, type ZoneBand as EngineZoneBand,
} from '@flycheck/engine'
import {
  DEFAULT_WAIT_MS, FEED_INTERVAL_S, FETCH_TIMEOUT_MS, STATIC_RECHECK_S, STATIC_RETRY_S, configFromEnv, getOk, readBytes, readText,
  type LocalConfig,
} from './config'
import { Feeds } from './feeds'
import { openDb, type LocalDb } from './idb'
import { withSnapshot } from './snapshot'
import { Terrain } from './terrain'
import { isApp } from '../geo'
import type { CircleWire,
  Aircraft, Announcement, Contact, FeatureCollection, LayerName, MultiResult, TrafficResponse, ZoneBand,
} from '../types'

export interface CheckerOptions {
  /** Overrides of the endpoints (default: Vite env, then DEFAULTS). */
  config?: Partial<LocalConfig>
  fetch?: typeof fetch
  /**
   * Base URL of the bundled data snapshot (same tree as the data host). Default: './snapshot' in
   * the Tauri app build, none on the web. Read only when the network cannot answer.
   */
  snapshot?: string | null
  /** Longest one network read of the data host gets (default FETCH_TIMEOUT_MS); the snapshot is read after it. */
  networkTimeoutMs?: number
  /** IndexedDB factory; null = unavailable (memory only). Default: globalThis.indexedDB. */
  indexedDB?: IDBFactory | null
  clock?: () => Date
  /** Longest a check waits for data still loading (default DEFAULT_WAIT_MS). */
  waitMs?: number
  /** Refresh the feeds every FEED_INTERVAL_S and on becoming visible, only while visible. */
  autoRefresh?: boolean
}

/** What changed: the static data store in use, or the feed state (temporary areas, announcements, reservations). */
export type ChangeKind = 'static' | 'feeds'

export interface CheckerStatus {
  /** Sources stale right now (as reported in a check; population also per point). */
  stale: string[]
  /** Static data version in use; null while none is open. */
  version: string | null
}

export interface Checker {
  /** Resolves once the first static open and feed refresh have finished (tests, splash). */
  ready(): Promise<void>
  checkMulti(lat: number, lon: number, categories: string[], spotter: boolean): Promise<MultiResult>
  /** Toimintailmoitus circle: zones and announcements a circle around the point touches, for one category. */
  checkCircle(lat: number, lon: number, radiusM: number, category: string, spotter: boolean): Promise<CircleWire>
  layer(name: LayerName, bbox: [number, number, number, number]): Promise<FeatureCollection>
  /** Contact of a Flyk announcement, from memory only (shown after an explicit tap). */
  contact(id: string): Contact | null
  traffic(lat: number, lon: number): Promise<TrafficResponse>
  /** Refresh the feeds now; re-read current.json when 30 min have passed (or none is open). */
  refresh(): Promise<void>
  status(): CheckerStatus
  /**
   * Called with 'static' whenever a static data store is accepted (the first open, a new version),
   * and with 'feeds' after the first feed refresh and whenever a refresh changed the temporary
   * areas, announcements or reservations (or their freshness): layers that failed for want of
   * data can be drawn now, and drawn feed layers and answers are out of date. Returns the unsubscribe.
   */
  onChange(cb: (what: ChangeKind) => void): () => void
  dispose(): void
}

/**
 * A layer that cannot be drawn now: its data is not loaded (a grid cell unreadable, or still
 * loading when the wait ended) or the bbox is wider than the server's cap. The map keeps what it
 * shows; nothing is ever drawn as empty for want of data.
 */
export class LayerUnavailable extends Error {
  constructor(name: string) {
    super(`layer not available: ${name}`)
    this.name = 'LayerUnavailable'
  }
}

/**
 * The offline pointer: the last accepted current.json and what it needs to open without the
 * network. Schema 2: the set indexes it references (index sha -> text; the files are in the local
 * db by sha). Schema 1 (a record saved by a Stage 4 app): the version's manifest.json.
 */
interface LastStatic { version: string; current: string; manifest?: string; indexes?: Record<string, string> }
const INDEX_PATH = /\/index\/[a-z][a-z0-9_-]*\/([0-9a-f]{64})\.json$/
const STATIC_KEY = 'static'
const REPORTED_STATIC = ['airspace', 'uas', 'aerial', 'aerodromes', 'population']

/** A pointer's generated_at as a time (NaN when it has none, which never compares newer). */
function generatedAt(pointer: string): number {
  try {
    return Date.parse((JSON.parse(pointer) as { generated_at?: string }).generated_at ?? '')
  } catch {
    return NaN
  }
}

export function createChecker(opts: CheckerOptions = {}): Checker {
  const cfg: LocalConfig = { ...configFromEnv(import.meta.env ?? {}), ...opts.config }
  const base = cfg.dataBase.replace(/\/+$/, '')
  const rawFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const netMs = opts.networkTimeoutMs ?? FETCH_TIMEOUT_MS
  const snapshotBase = opts.snapshot === undefined ? (isApp() ? './snapshot' : null) : opts.snapshot
  const fetchFn = snapshotBase ? withSnapshot(rawFetch, base, snapshotBase, { timeoutMs: netMs }) : rawFetch
  const clock = opts.clock ?? (() => new Date())
  const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS

  let db: LocalDb
  let feeds: Feeds
  let terrain: Terrain
  let store: StaticData | null = null
  let staticJob: Promise<void> | null = null
  let disposed = false
  const listeners = new Set<(what: ChangeKind) => void>()

  const boot = (async () => {
    db = await openDb(opts.indexedDB === undefined ? (globalThis as { indexedDB?: IDBFactory }).indexedDB : opts.indexedDB)
    feeds = new Feeds({ config: cfg, fetch: fetchFn, db, clock })
    terrain = new Terrain({ url: cfg.elevationUrl, fetch: fetchFn, db, clock })
    void terrain.prune().catch(() => {})
    store = await StaticData.open(() => Promise.reject(new Error('not loaded')), base, { lazyGrid: true, clock })
    await feeds.load()
  })()

  // --- static data ------------------------------------------------------------------------------
  /** Reads a /data/ file. */
  const dataGet = <T>(path: string, read: (r: Response) => Promise<T>): Promise<T> => getOk(fetchFn, path, read, snapshotBase ? 2 * netMs + 2000 : netMs)

  /**
   * current.json from the network only (never the snapshot: whether the bundled pointer may be
   * used is decided by openStatic against the stored version); rejects when unreachable, absent
   * or unparseable.
   */
  async function networkPointer(): Promise<{ text: string; version: string }> {
    const text = await getOk(rawFetch, `${base}/current.json`, readText, netMs)
    const version = await currentVersion(async () => text, base)
    if (version === null) throw new Error('bad pointer')
    return { text, version }
  }

  /** The bundled snapshot's current.json (valid, schema 2), else null. */
  async function snapshotPointer(): Promise<string | null> {
    try {
      const text = await getOk(rawFetch, `${snapshotBase}/current.json`, readText)
      return (await currentVersion(async () => text, base)) === null ? null : text
    } catch {
      return null
    }
  }

  /** An index from the offline record when it is there and intact (else undefined: fetch it). */
  async function savedIndex(last: LastStatic | null, sha: string): Promise<string | undefined> {
    const text = last?.indexes?.[sha]
    if (typeof text !== 'string') return undefined
    return (await sha256Hex(new TextEncoder().encode(text))) === sha ? text : undefined
  }

  /** A set index (content-addressed): the offline record's copy, else the network. */
  async function getIndex(path: string, last: LastStatic | null, seen: Record<string, string>): Promise<string> {
    const sha = INDEX_PATH.exec(path)?.[1]
    const text = (sha && (await savedIndex(last, sha))) || (await dataGet(path, readText))
    if (sha) seen[sha] = text
    return text
  }

  /**
   * Opens the published version (lazy grid); offline (or a bad pointer), the last accepted
   * current.json + its indexes (schema 1: manifest). Also returns the pointer texts read, to be
   * saved once the store is accepted, and the last accepted pointer.
   */
  async function openStatic(): Promise<{ store: StaticData; pointer: LastStatic | null; last: LastStatic | null }> {
    const last = (await db.get<LastStatic>(STATIC_KEY)) ?? null
    const seen: { current?: string; manifest?: string; indexes: Record<string, string> } = { indexes: {} }
    const fetchLike: FetchLike = async (path) => {
      if (path === `${base}/current.json`) {
        try {
          return (seen.current = (await networkPointer()).text)
        } catch (e) {
          // offline: the stored version, unless the bundled snapshot is strictly newer (it never
          // replaces a stored version that is as new or newer)
          const bundled = snapshotBase ? await snapshotPointer() : null
          if (bundled !== null && (!last || generatedAt(bundled) > generatedAt(last.current))) {
            return (seen.current = bundled)
          }
          if (last) return last.current
          throw e
        }
      }
      if (path.startsWith(`${base}/index/`)) return getIndex(path, last, seen.indexes)
      if (path.endsWith('/manifest.json')) {
        try {
          return (seen.manifest = await dataGet(path, readText))
        } catch (e) {
          if (last?.manifest !== undefined && path === `${base}/${last.version}/manifest.json`) return last.manifest
          throw e
        }
      }
      return dataGet(path, readBytes)
    }
    const s = await StaticData.open(fetchLike, base, { lazyGrid: true, cache: db.files, clock })
    return { store: s, pointer: s.version === null ? null : record(s.version, seen.current, seen), last }
  }

  /** The offline record for an opened version; null unless everything it needs was read. */
  function record(version: string, current: string | undefined,
    seen: { manifest?: string; indexes: Record<string, string> }): LastStatic | null {
    if (current === undefined) return null
    const wanted = Object.values(pointerIndexes(current))
    if (wanted.length) {
      if (!wanted.every((sha) => sha in seen.indexes)) return null
      return { version, current, indexes: Object.fromEntries(wanted.map((sha) => [sha, seen.indexes[sha]])) }
    }
    return seen.manifest !== undefined ? { version, current, manifest: seen.manifest } : null
  }

  /** The last accepted version, from the local db only (files missing there are fetched). */
  function openCached(last: LastStatic): Promise<StaticData> {
    const fetchLike: FetchLike = async (path) => {
      if (path === `${base}/current.json`) return last.current
      if (path.startsWith(`${base}/index/`)) return getIndex(path, last, {})
      if (last.manifest !== undefined && path === `${base}/${last.version}/manifest.json`) return last.manifest
      return dataGet(path, readBytes)
    }
    return StaticData.open(fetchLike, base, { lazyGrid: true, cache: db.files, clock })
  }

  /** The store serves something (its manifest was read and a set verified). */
  const served = (s: StaticData) => Object.keys(MAX_AGE_S).some((k) => s.served(k))
  /** The store serves every set (whatever their age): nothing is missing for want of a download. */
  const complete = (s: StaticData) => s.version !== null && Object.keys(MAX_AGE_S).every((k) => s.served(k))
  /** Smaller is better: stale sets, then sets not served. */
  const score = (s: StaticData) => {
    const n = Object.keys(MAX_AGE_S).length
    return s.stale(clock()).size * (n + 1) + Object.keys(MAX_AGE_S).filter((k) => !s.served(k)).length
  }

  /** The new store is at least as complete as the one in use (a broken publish never replaces it). */
  function notWorse(next: StaticData, prev: StaticData): boolean {
    if (prev.version === null) return true
    const now = clock()
    const old = prev.stale(now)
    return [...next.stale(now)].every((s) => old.has(s))
  }

  /** `next` may replace `prev`: complete and not worse, or (prev incomplete) strictly better. */
  function accepts(next: StaticData, prev: StaticData): boolean {
    if (!served(next)) return false
    if (prev.version === null) return true
    if (!notWorse(next, prev)) return false
    return complete(next) || (!complete(prev) && score(next) < score(prev))
  }

  // When refresh() re-reads current.json next: 30 min after a good check, sooner (backoff) after
  // a failed or incomplete one.
  let nextStaticAt = -Infinity
  let failures = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  function settle(ok: boolean) {
    const now = clock().getTime()
    clearTimeout(retryTimer)
    if (ok) {
      failures = 0
      nextStaticAt = now + STATIC_RECHECK_S * 1000
      return
    }
    const delay = STATIC_RETRY_S[Math.min(failures, STATIC_RETRY_S.length - 1)] * 1000
    failures++
    nextStaticAt = now + delay
    if (opts.autoRefresh && !disposed) retryTimer = setTimeout(onVisible, delay)
  }

  function emit(what: ChangeKind) {
    for (const cb of [...listeners]) {
      try {
        cb(what)
      } catch { /* a listener's failure is its own */ }
    }
  }

  /** Open (first time) or re-check current.json and reopen on a new version; never rejects. */
  function syncStatic(): Promise<void> {
    staticJob ??= (async () => {
      let ok = false
      try {
        const prev = store!
        if (prev.version !== null && complete(prev)) {
          let v: string
          try {
            v = (await networkPointer()).version
          } catch {
            return // offline or a bad pointer: keep the version in use, retry soon
          }
          if (v === prev.version) {
            ok = true
            return
          }
        }
        const { store: next, pointer, last } = await openStatic()
        let best: StaticData | null = next.version !== null && served(next) ? next : null
        // a new version that does not serve every set: the cached one may do better
        if (!complete(next) && last && last.version !== next.version && (prev.version === null || !complete(prev))) {
          const cached = await openCached(last)
          if (served(cached) && (best === null || score(cached) <= score(best))) best = cached
        }
        if (disposed || best === null || !accepts(best, prev)) return
        store = best
        emit('static')
        if (best === next && pointer !== null && complete(next)) {
          ok = true
          // the offline cold-start version: only a version this session accepted and could read
          // the old pointer's files go only once the new pointer is stored for good
          if (await db.put(STATIC_KEY, pointer)) await db.pruneFiles(shasOf(pointer))
        }
      } catch {
        // unexpected: keep what we have
      } finally {
        settle(ok)
      }
    })().finally(() => {
      staticJob = null
    })
    return staticJob
  }

  const staticFirst = boot.then(syncStatic)
  // --- feeds ----------------------------------------------------------------------------------------
  let feedPrint: string | null = null
  /** Refresh the feeds; notify 'feeds' after the first refresh and whenever what they say changed. */
  async function refreshFeeds(): Promise<void> {
    await feeds.refresh()
    const print = JSON.stringify([feeds.live(), [...feeds.fresh(clock())].sort()])
    if (print === feedPrint || disposed) return
    feedPrint = print
    emit('feeds')
  }

  const feedsFirst = boot.then(refreshFeeds)
  const first = Promise.all([staticFirst, feedsFirst]).then(() => undefined)

  // --- traffic ----------------------------------------------------------------------------------
  const NO_TRAFFIC: TrafficResponse = { available: false, aircraft: [] }

  /** One relay answer per 0.01 deg cell is shared for this long (the map refresh and the check ask together). */
  const TRAFFIC_SHARE_MS = 10_000
  const trafficShared = new Map<string, { at: number; p: Promise<TrafficResponse> }>()

  function traffic(lat: number, lon: number): Promise<TrafficResponse> {
    const url = cfg.trafficUrl
    if (!url) return Promise.resolve({ ...NO_TRAFFIC, aircraft: [] })
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`
    const now = clock().getTime()
    for (const [k, v] of trafficShared) if (now - v.at >= TRAFFIC_SHARE_MS || now < v.at) trafficShared.delete(k)
    const hit = trafficShared.get(key)
    if (hit) return hit.p.then((r) => ({ ...r, aircraft: [...r.aircraft] }))
    const p = fetchTraffic(url, lat, lon)
    trafficShared.set(key, { at: now, p })
    void p.then((r) => { if (!r.available && trafficShared.get(key)?.p === p) trafficShared.delete(key) }) // failures are not reused
    return p.then((r) => ({ ...r, aircraft: [...r.aircraft] }))
  }

  async function fetchTraffic(url: string, lat: number, lon: number): Promise<TrafficResponse> {
    try {
      // only the request is rounded (the relay's 0.01 deg cache grid; less precise position leaves the device)
      const sep = url.includes('?') ? '&' : '?'
      const d = await getOk(fetchFn, `${url}${sep}lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`, (r) => r.json()) as Partial<TrafficResponse>
      if (d?.available === true && Array.isArray(d.aircraft))
        return { available: true, aircraft: d.aircraft.filter(isAircraft) }
    } catch {
      // relay down: unavailable
    }
    return { ...NO_TRAFFIC, aircraft: [] }
  }

  // --- checks -----------------------------------------------------------------------------------
  async function checkMulti(lat: number, lon: number, categories: string[], spotter: boolean): Promise<MultiResult> {
    // one deadline for the whole check: every wait below ends at most waitMs after the call
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    })
    const until = <T>(p: Promise<T>, fallback: T): Promise<T> =>
      Promise.race([p.catch(() => fallback), deadline.then(() => fallback)])
    await boot // bounded on its own (IndexedDB open gives up after 3 s)
    const terrainP = until(terrain.elevation(lat, lon), null)
    const trafficP = cfg.trafficUrl ? until(traffic(lat, lon), NO_TRAFFIC) : Promise.resolve(null)
    await until(first, undefined)
    const s = store!
    await until(s.ensureArea(lat, lon), undefined)
    const [terrainM, trafficResp] = await Promise.all([terrainP, trafficP])
    clearTimeout(timer)
    const now = clock()
    const live: LiveData = {
      ...feeds.live(),
      terrainM,
      traffic: trafficResp && trafficResp.available ? trafficResp.aircraft.map(aircraftIn) : null,
      fresh: feeds.fresh(now),
    }
    const ids = [...new Set(categories)]
    return toWire(engineCheckMulti(lat, lon, ids, spotter, buildContext(s, live, lat, lon, now)))
  }

  async function checkCircle(lat: number, lon: number, radiusM: number, category: string, spotter: boolean): Promise<CircleWire> {
    // as checkMulti (one deadline, the point's cells and terrain), without traffic
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    })
    const until = <T>(p: Promise<T>, fallback: T): Promise<T> =>
      Promise.race([p.catch(() => fallback), deadline.then(() => fallback)])
    await boot
    const terrainP = until(terrain.elevation(lat, lon), null)
    await until(first, undefined)
    const s = store!
    await until(s.ensureArea(lat, lon), undefined)
    const terrainM = await terrainP
    clearTimeout(timer)
    const now = clock()
    const live: LiveData = { ...feeds.live(), terrainM, traffic: null, fresh: feeds.fresh(now) }
    const r = engineCheckCircle(lat, lon, radiusM, profileOf(category, spotter), buildContext(s, live, lat, lon, now))
    return {
      radius_m: r.radiusM, verdict: r.verdict, landuse_short: r.landuseShort,
      hits: r.hits.map((h) => ({
        name: edgeLabel(h.edge, 'fi'), kind: h.edge.kind, distance_m: h.edge.distanceM, inside: h.edge.inside, verdict: h.verdict,
      })),
      announcements: r.announcements.map((a) => ({ id: a.id, lat: a.lat, lon: a.lon, radius_m: a.radiusM })),
    }
  }

  function status(): CheckerStatus {
    const now = clock()
    if (!store || !feeds) return { stale: [...REPORTED_STATIC, ...REPORTED_LIVE].sort(), version: null }
    const out = new Set([...store.stale(now)].filter((s) => !NOT_REPORTED.has(s)))
    const fresh = feeds.fresh(now)
    for (const f of REPORTED_LIVE) if (!fresh.has(f)) out.add(f)
    return { stale: [...out].sort(), version: store.version }
  }

  async function refresh(): Promise<void> {
    await boot
    const due = clock().getTime() >= nextStaticAt
    await Promise.all([refreshFeeds(), due ? syncStatic() : Promise.resolve()])
  }

  // --- layers -----------------------------------------------------------------------------------
  async function layer(name: LayerName, bbox: [number, number, number, number]): Promise<FeatureCollection> {
    const cap = LAYER_CAP_DEG[name]
    if (cap !== undefined && (bbox[2] - bbox[0] > cap || bbox[3] - bbox[1] > cap)) throw new LayerUnavailable(name)
    // one deadline for the whole call (as checkMulti)
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(resolve, waitMs)
    })
    const until = (p: Promise<unknown>) => Promise.race([p.catch(() => undefined), deadline])
    try {
      return await drawLayer(name, bbox, until)
    } finally {
      clearTimeout(deadlineTimer)
    }
  }

  async function drawLayer(
    name: LayerName, bbox: [number, number, number, number], until: (p: Promise<unknown>) => Promise<unknown>,
  ): Promise<FeatureCollection> {
    await boot
    await until(staticFirst)
    const s = store!
    // a country set not loaded yet (slow first open) or not matching its digest: unavailable,
    // never drawn as empty
    const set = COUNTRY_SET[name]
    if (set !== undefined && !s.served(set)) throw new LayerUnavailable(name)
    // a feed layer with no feed state at all (first-ever open, Flyk slow): unavailable, not empty
    if (name === 'temporary' || name === 'announcements') {
      if (!feeds.has(name)) await until(feedsFirst)
      if (!feeds.has(name)) throw new LayerUnavailable(name)
    }
    const now = clock()
    const hit = (g: unknown) => overlaps(bboxOf(g), bbox)
    const features: FeatureCollection['features'] = []
    const add = (geometry: unknown, properties: Record<string, unknown>) =>
      features.push({ type: 'Feature', geometry, properties: finite(properties) as Record<string, unknown> })
    switch (name) {
      case 'airspace':
      case 'uas': {
        const fresh = feeds.fresh(now)
        const reservations = fresh.has('reservations') ? feeds.live().reservations : null
        const areaStatus = fresh.has('areaStatus') ? feeds.live().areaStatus : null
        for (const a of s.areas(name === 'airspace' ? 'openaip' : 'traficom')) {
          if (!hit(a.geom)) continue
          const props = areaProps(a)
          if (name === 'airspace') props.reservation = reservationStatus(a, reservations, areaStatus)
          add(a.geom, props)
        }
        break
      }
      case 'temporary':
        for (const a of feeds.live().temporary) {
          const activity = temporaryActivity(a, now)
          if (activity === 'expired' || !hit(a.geom)) continue
          add(a.geom, {
            name: a.name, code: a.code ?? null, kind: TEMP_KIND[a.kind] ?? 'notam', activity,
            active: activity === 'active', becomingActive: a.becomingActive ?? false,
            lower: altText(a.floor), upper: altText(a.ceiling), start: iso(a.start), end: iso(a.end),
          })
        }
        break
      case 'aerial':
        for (const a of s.aerial()) if (hit(a.geom)) add(a.geom, { name: a.name })
        break
      case 'aerodromes':
        for (const p of s.aerodromes())
          if (inBox(p.lon, p.lat, bbox)) add({ type: 'Point', coordinates: [p.lon, p.lat] }, { name: p.name, icao: p.icao, type: p.type })
        break
      case 'announcements':
        for (const n of feeds.live().announcements)
          if (inBox(n.lon, n.lat, bbox)) add({ type: 'Point', coordinates: [n.lon, n.lat] }, { ...announcementOut(n) })
        break
      case 'obstacles':
        for (const o of s.obstacles())
          if (inBox(o.lon, o.lat, bbox))
            add({ type: 'Point', coordinates: [o.lon, o.lat] }, { id: o.id, type: o.type, height_agl_m: o.heightAglM, elev_msl_m: o.elevMslM, lit: o.lit })
        break
      case 'powerlines':
      case 'density':
      case 'landuse': {
        const set = name === 'density' ? 'population' : name
        const margin = name === 'landuse' ? LANDUSE_LAYER_MARGIN_M : 0
        await until(s.ensureBbox(set, bbox, margin))
        if (name === 'landuse') {
          const got = s.landuseLayer(bbox)
          if (got === null) throw new LayerUnavailable(name)
          for (const f of got) add(f.geometry, f.properties)
          break
        }
        const got = s.featuresIn(set, bbox)
        if (got === null) throw new LayerUnavailable(name)
        for (const f of got) {
          if (!hit(f.geometry)) continue
          const p = f.properties ?? {}
          if (name === 'powerlines') add(f.geometry, { ...p })
          else {
            const residents = Math.trunc(Number(p.residents || 0))
            if (residents >= DENSE_RESIDENTS) add(f.geometry, { grid_id: p.grid_id, residents })
          }
        }
        break
      }
      default:
        throw new LayerUnavailable(name)
    }
    return { type: 'FeatureCollection', features }
  }

  // --- timers -----------------------------------------------------------------------------------
  const doc = (globalThis as { document?: Document }).document
  const visible = () => !doc || doc.visibilityState === 'visible'
  let timer: ReturnType<typeof setInterval> | undefined
  const onVisible = () => {
    if (visible()) void refresh()
  }
  if (opts.autoRefresh) {
    timer = setInterval(onVisible, FEED_INTERVAL_S * 1000)
    doc?.addEventListener('visibilitychange', onVisible)
  }

  return {
    ready: () => first,
    checkMulti,
    checkCircle,
    layer,
    contact: (id) => (feeds ? feeds.contact(id) : null),
    traffic,
    refresh,
    status,
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    dispose() {
      listeners.clear()
      disposed = true
      if (timer !== undefined) clearInterval(timer)
      clearTimeout(retryTimer)
      doc?.removeEventListener('visibilitychange', onVisible)
    },
  }
}

/**
 * Every file digest the offline record references (schema 2: the blobs its indexes list; schema 1:
 * its manifest); empty when it cannot be parsed (pruning then deletes nothing).
 */
export function shasOf(rec: { manifest?: string; indexes?: Record<string, string> }): Set<string> {
  const out = new Set<string>()
  for (const text of Object.values(rec.indexes ?? {})) for (const sha of indexFileShas(text)) out.add(sha)
  if (rec.manifest !== undefined) {
    try {
      const d = JSON.parse(rec.manifest) as { sets?: Record<string, { sha256?: Record<string, unknown> }> }
      for (const set of Object.values(d?.sets ?? {}))
        for (const sha of Object.values(set?.sha256 ?? {})) if (typeof sha === 'string') out.add(sha)
    } catch {
      // nothing
    }
  }
  return out
}

// --- wire format (the server's to_jsonable of /api/check/multi) ---------------------------------

/** Python datetime.isoformat() + "Z": no fraction for whole seconds, else microseconds. */
export function iso(d: Date | null | undefined): string | null {
  if (!d) return null
  const s = d.toISOString()
  return s.endsWith('.000Z') ? s.replace('.000Z', 'Z') : s.replace(/\.(\d{3})Z$/, '.$1000Z')
}

/** Non-finite numbers become null (Python to_jsonable), recursively. */
function finite(v: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (Array.isArray(v)) return v.map(finite)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, finite(x)]))
  return v
}

export function zoneOut(z: EngineZoneBand): ZoneBand {
  return {
    name: z.name, kind: z.kind, floor_m: z.floorM, ceiling_m: z.ceilingM,
    id: z.id, code: z.code, source: z.source,
    floor: { value_m: z.floor.valueM, ref: z.floor.ref }, ceiling: { value_m: z.ceiling.valueM, ref: z.ceiling.ref },
    activation: z.activation, activity: z.activity, conditions: z.conditions, uas_max_agl_m: z.uasMaxAglM,
    temporary: z.temporary, start: iso(z.start), end: iso(z.end),
  }
}

function announcementOut(a: EngineAnnouncement): Announcement {
  return {
    id: a.id, start: iso(a.start)!, end: iso(a.end)!, lat: a.lat, lon: a.lon,
    max_alt_m: a.maxAltM, radius_m: a.radiusM, type: a.type, description: a.description,
  }
}

const aircraftOut = (a: EngineAircraft): Aircraft => ({
  hex: a.hex, callsign: a.callsign, lat: a.lat, lon: a.lon, alt_ft: a.altFt, gs_kt: a.gsKt, track: a.track, seen_s: a.seenS,
})
const aircraftIn = (a: Aircraft): EngineAircraft => ({
  hex: a.hex, callsign: a.callsign, lat: a.lat, lon: a.lon, altFt: a.alt_ft, gsKt: a.gs_kt, track: a.track, seenS: a.seen_s,
})
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numOrNull = (v: unknown) => v === null || isNum(v)
function isAircraft(a: unknown): a is Aircraft {
  const x = a as Aircraft | null
  return !!x && typeof x.hex === 'string' && typeof x.callsign === 'string' && isNum(x.lat) && isNum(x.lon)
    && numOrNull(x.alt_ft) && numOrNull(x.gs_kt) && numOrNull(x.track) && isNum(x.seen_s)
}

export function toWire(r: EngineMultiResult): MultiResult {
  return finite({
    place: { density: r.place.density && { grid_id: r.place.density.gridId, residents: r.place.density.residents }, dense: r.place.dense, areas: r.place.areas },
    shared: { verdict: r.shared.verdict, reasons: r.shared.reasons, reason_codes: r.shared.reasonCodes, stale: r.shared.stale },
    rows: r.rows.map((x) => ({
      category: x.category, label: x.label, verdict: x.verdict, reasons: x.reasons, reason_codes: x.reasonCodes,
      reason: x.reason, reason_code: x.reasonCode, max_agl_m: x.maxAglM, max_kg: x.maxKg,
      observer_above_m: x.observerAboveM, line_m: x.lineM, nominal_max_m: x.nominalMaxM,
      zones: x.zones.map(zoneOut),
      edges: x.edges.map((e) => ({
        name: edgeLabel(e, 'fi'), kind: e.kind, distance_m: e.distanceM, bearing: e.bearing, inside: e.inside,
        point: [e.point[0], e.point[1]] as [number, number], land_kind: e.landKind,
      })),
    })),
    announcements_near: r.announcementsNear.map(announcementOut),
    traffic_near: r.trafficNear.map(aircraftOut),
    traffic_available: r.trafficAvailable,
  }) as MultiResult
}

// --- layer helpers (ports of lennatys/api.py) ----------------------------------------------------

const TEMP_KIND: Record<string, string> = { R: 'R', D: 'D', OTHER: 'other' }

/** The static set a country layer is drawn from. */
const COUNTRY_SET: Partial<Record<LayerName, string>> = {
  airspace: 'airspace', uas: 'uas', aerial: 'aerial', aerodromes: 'aerodromes', obstacles: 'obstacles',
}

/** The server's bbox caps (lennatys/api.py MAX_*_BBOX_DEG): wider is refused, never clipped. */
const LAYER_CAP_DEG: Partial<Record<LayerName, number>> = { obstacles: 1.0, powerlines: 0.5, landuse: 0.5, density: 0.5 }

const altOut = (a: Alt) => ({ value_m: Number.isFinite(a.valueM) ? a.valueM : null, ref: a.ref })

function altText(a: Alt): string {
  if (a.ref === 'SFC') return 'GND'
  if (a.ref === 'UNL') return 'UNL'
  return `${roundHalfEven(a.valueM, 0).toFixed(0)} m ${a.ref}`
}

function areaProps(a: Area): Record<string, unknown> {
  return {
    id: a.id, name: a.name, kind: a.kind, floor: altOut(a.floor), ceiling: altOut(a.ceiling), source: a.source,
    activation: a.activation, conditions: a.conditions ?? null, uas_max_agl_m: a.uasMaxAglM ?? null,
    temporary: a.temporary ?? false, code: a.code ?? null, becoming_active: a.becomingActive ?? false,
    start: iso(a.start), end: iso(a.end),
  }
}

/** Live state of a TSA (reservations feed) or R / D area (airspaces feed, by code); null for other kinds. */
function reservationStatus(
  a: Area, reservations: Record<string, Reservation> | null, areaStatus: Record<string, AreaStatus> | null,
): string | null {
  let r: Reservation | undefined
  if (a.kind === 'TSA') r = reservations ? reservations[normaliseName(a.name)] : undefined
  else if (a.kind === 'R' || a.kind === 'D') {
    const code = areaCode(a)
    r = areaStatus && code && Object.hasOwn(areaStatus, code) ? areaStatus[code] : undefined
  } else return null
  if (!r) return 'unknown'
  if (r.active || r.alwaysActive) return 'active'
  return r.becomingActive ? 'becoming' : 'inactive'
}

type Box = [number, number, number, number]

/** Bounding box of any GeoJSON geometry; null when it has no coordinates. */
function bboxOf(g: unknown): Box | null {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity]
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) return
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1])
      return
    }
    c.forEach(walk)
  }
  const visit = (x: unknown): void => {
    const o = x as { coordinates?: unknown; geometries?: unknown[] } | null
    if (!o) return
    if (Array.isArray(o.geometries)) o.geometries.forEach(visit)
    else walk(o.coordinates)
  }
  visit(g)
  return b[0] <= b[2] ? b : null
}

/** Bounding boxes intersect (a superset of geometry/box intersection: the map may draw a few more). */
const overlaps = (g: Box | null, w: Box) => g !== null && g[0] <= w[2] && g[2] >= w[0] && g[1] <= w[3] && g[3] >= w[1]
const inBox = (lon: number, lat: number, b: Box) => b[0] <= lon && lon <= b[2] && b[1] <= lat && lat <= b[3]

