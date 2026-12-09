// App state (Svelte 5 runes). Owns position mode, check results and the
// polling timers; components only render it.
//
// Every check result and failure is tagged with what it was asked for
// (mode, target, categories + spotter, time). The view only uses a result that matches the
// CURRENT mode, target (gps: within 25 m; point: same point), categories and spotter and is
// younger than 2 × CHECK_INTERVAL_MS, so a verdict can never be shown for a
// place, selection or time it wasn't computed for.
//
// GPS fixes are only trusted while fresh: a fix older than MAX_FIX_AGE_MS, one
// followed by a POSITION_UNAVAILABLE error, or any fix from before the page was
// hidden (watchPosition is paused while hidden) is stale. In gps mode a stale
// fix shows a neutral "Haetaan sijaintia…" and is never checked.
//
// Results and failures carry the check `seq`, which orders them; wall-clock time
// is only used for ageing, and a result "from the future" (clock stepped back)
// counts as expired.
//
// Answers come from the local checker (./local/app: the engine on the device, no server API), so
// there is no sign-in and no 401: a failure is only ever "Tietoja puuttuu". A local answer says
// nothing about the network, so `online` follows the browser (navigator.onLine and its events).
//
// Shape notes for Task 5 (offline): `record` is the last good result and
// `failure` the last error (with `error`), both tagged; an offline
// display can be derived from them without changes here.
import { checkCircle, checkMulti, getTraffic, onDataChange } from './local/app'
import {
  loadCategories, loadSpotter, normalizeCategories, saveCategories, saveSpotter,
} from './categories'
import { verdictColor, verdictLabel } from './format'
import { currentPosition, watchPosition, type GeoErrorKind, type GeoFix } from './geo'
import { FI, lang as langStore, t, type Lang } from './i18n'
import { fromStore } from 'svelte/store'
import type { Aircraft, CategoryRow, CircleWire, MultiResult, Verdict } from './types'

export type LatLon = { lat: number; lon: number }
export type Mode = 'gps' | 'point'
export type GpsStatus = 'pending' | 'ok' | 'unavailable'

export const MOVE_THRESHOLD_M = 25
export const CHECK_INTERVAL_MS = 60_000
export const MAX_RESULT_AGE_MS = 2 * CHECK_INTERVAL_MS
export const TRAFFIC_INTERVAL_MS = 30_000
/** A GPS fix older than this is stale (never checked, never shown as a verdict). */
export const MAX_FIX_AGE_MS = 120_000
/** Tolerated clock skew between a fix timestamp and Date.now(). */
const FIX_FUTURE_TOLERANCE_MS = 5_000
/** Fix older than this: ask the device for a fresh one. */
const FIX_REFRESH_AGE_MS = 60_000
/** Clear aircraft when no successful traffic response for this long. */
export const MAX_TRAFFIC_AGE_MS = 120_000
/** GPS accuracy radius above which a gps verdict is never green. */
export const MAX_ACCURACY_M = 100
const CLOCK_TICK_MS = 5_000

// Finnish reference texts (the view itself renders them in the current language via t()).
export const NO_GPS_TEXT = FI['status.noGps']
export const MISSING_TEXT = FI['status.missing']
export const CHECKING_TEXT = FI['status.checking']
const NEUTRAL = '#9aa4b2'

export const OFFLINE_TEXT = FI['status.offline']
export const INACCURATE_TEXT = FI['status.inaccurate']
export const LOCATING_TEXT = FI['status.locating']

export interface Status {
  verdict: Verdict | null
  label: string
  detail: string
  color: string
  /** Showing a last-known result without a connection: render greyed. */
  offline?: boolean
}

interface Tag {
  mode: Mode
  target: LatLon
  reqKey: string
  at: number
  /** Check sequence number: orders results vs failures (wall clock may step). */
  seq: number
}
export interface CheckRecord extends Tag { result: MultiResult }
export interface CheckFailure extends Tag { error: unknown }

export interface ViewInput {
  mode: Mode
  gpsStatus: GpsStatus
  target: LatLon | null
  reqKey: string
  record: CheckRecord | null
  failure: CheckFailure | null
  now: number
  /** navigator.onLine; defaults to true */
  online?: boolean
  /** gps mode: the current fix is fresh; defaults to true */
  gpsFresh?: boolean
  /** gps mode: accuracy radius (m) of the current fix */
  accuracy?: number | null
  /** UI language of the status texts; defaults to the current one */
  lang?: Lang
}

/** What the screen may show: a status, plus the result only when it is current and trusted. */
export interface View {
  status: Status
  result: MultiResult | null
  /** The result is the last known one, shown greyed because the network is unreachable. */
  offline: boolean
  /** Rows may not be shown green (offline, inaccurate fix or required source missing). */
  degraded: boolean
}

/** fetch rejects with TypeError when the network is down; AbortError is our request timeout. */
export const isNetworkError = (e: unknown): boolean =>
  e instanceof TypeError || (e instanceof DOMException && e.name === 'AbortError')

export function distanceM(a: LatLon, b: LatLon): number {
  const R = 6_371_000, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

/** Identity of what a check was asked for: sorted categories + spotter. */
export const requestKey = (categories: readonly string[], spotter: boolean): string =>
  JSON.stringify([[...categories].sort(), spotter])

const RANK: Record<Verdict, number> = { voit: 0, tarkista: 1, ei: 2 }
const worse = (a: Verdict, b: Verdict): Verdict => (RANK[a] >= RANK[b] ? a : b)
const better = (a: Verdict, b: Verdict): Verdict => (RANK[a] <= RANK[b] ? a : b)

/**
 * Overall verdict of a multi result: the shared verdict, but never greener than the best row
 * (rows [ei, tarkista] → tarkista; all ei → ei). Only picks among backend verdicts.
 */
export const overallVerdict = (r: MultiResult): Verdict =>
  r.rows.length ? worse(r.shared.verdict, r.rows.map((x) => x.verdict).reduce(better)) : r.shared.verdict

/** Selected row if flyable, else the first flyable row, else the first row. */
export function pickRow(rows: CategoryRow[], selected: string | null): CategoryRow | null {
  const sel = rows.find((r) => r.category === selected)
  if (sel) return sel // explicit choice, blocked ones too (the panel explains why)
  return rows.find((r) => r.verdict !== 'ei') ?? rows[0] ?? null
}

/**
 * How a row is shown. A degraded view (stale source, offline, inaccurate fix) demotes a "voit" row
 * to "!" with a note, so it never reads as OK (glyph) nor shows green (colour).
 */
export function rowDisplay(
  row: CategoryRow, view: Pick<View, 'degraded' | 'offline' | 'status'>,
): { verdict: Verdict; glyph: '✓' | '!' | '✗'; colour: string; text: string } {
  const demoted = row.verdict === 'voit' && view.degraded
  const verdict: Verdict = demoted ? 'tarkista' : row.verdict
  const glyph = verdict === 'voit' ? '✓' : verdict === 'tarkista' ? '!' : '✗'
  const text = demoted ? (view.offline ? t('status.offlineShort') : view.status.detail || t('status.missing')) : ''
  return { verdict, glyph, colour: verdictColor(verdict), text }
}

/** Details-sheet heading: the selected row's (degraded-aware) verdict; without a row the view status. */
export function detailsStatus(row: CategoryRow | null, view: Pick<View, 'degraded' | 'offline' | 'status' | 'result'>): Status {
  if (!row || !view.result) return view.status
  const d = rowDisplay(row, view)
  return { ...view.status, verdict: d.verdict, label: verdictLabel(d.verdict), color: d.colour }
}

/** Row colour: a "voit" row is never green while the view is degraded (stale/offline/inaccurate). */
export const rowColor = (row: CategoryRow, view: Pick<View, 'degraded'>): string =>
  verdictColor(row.verdict === 'voit' && view.degraded ? 'tarkista' : row.verdict)

function matches(t: Tag | null, v: ViewInput): boolean {
  if (!t || !v.target || t.mode !== v.mode || t.reqKey !== v.reqKey) return false
  if (v.mode === 'gps') return distanceM(t.target, v.target) <= MOVE_THRESHOLD_M
  return t.target.lat === v.target.lat && t.target.lon === v.target.lon
}

const showStatus = (v: Verdict, detail = '', l?: Lang): Status =>
  ({ verdict: v, label: verdictLabel(v, l), detail, color: verdictColor(v) })
const neutral = (label: string): Status => ({ verdict: null, label, detail: '', color: NEUTRAL })
/** Incomplete information: never green, but a known "ei" stays "ei". */
const missingStatus = (r: MultiResult | null, l?: Lang): Status =>
  showStatus(r && overallVerdict(r) === 'ei' ? 'ei' : 'tarkista', t('status.missing', {}, l), l)

/** Mirrors backend verdict.REQUIRED_SOURCES: stale → never green. */
export const REQUIRED_SOURCES: readonly string[] = ['airspace', 'uas', 'population', 'temporary']
const isRequiredSource = (s: string): boolean => REQUIRED_SOURCES.includes(s)

export function deriveView(v: ViewInput): View {
  const l = v.lang
  const missing = (r: MultiResult | null) => missingStatus(r, l)
  const show = (x: Verdict, detail = '') => showStatus(x, detail, l)
  if (!v.target) {
    const label = t(v.mode === 'gps' && v.gpsStatus === 'unavailable' ? 'status.noGps' : 'status.locating', {}, l)
    return { status: neutral(label), result: null, offline: false, degraded: false }
  }
  // A stale fix (pre-sleep, too old, or GPS lost) is not "here": show nothing for it.
  if (v.mode === 'gps' && v.gpsFresh === false) {
    return { status: neutral(t('status.locating', {}, l)), result: null, offline: false, degraded: false }
  }
  const rec = matches(v.record, v) ? v.record : null
  const failed = matches(v.failure, v) && (!rec || v.failure!.seq > rec.seq)
  const netDown = v.online === false || (failed && isNetworkError(v.failure!.error))
  // Offline: keep the last matching result visible but never green and never as fresh.
  if (netDown && rec) {
    const s = missing(rec.result)
    return { status: { ...s, detail: t('status.offline', {}, l), offline: true }, result: rec.result, offline: true, degraded: true }
  }
  if (failed) return { status: missing(rec?.result ?? null), result: null, offline: false, degraded: false }
  if (!rec) return { status: neutral(t('status.checking', {}, l)), result: null, offline: false, degraded: false }
  const age = v.now - rec.at
  // age < 0: the clock stepped back, so the result's age is unknown → expired
  if (age < 0 || age > MAX_RESULT_AGE_MS) return { status: missing(rec.result), result: null, offline: false, degraded: false }
  if (v.mode === 'gps' && v.accuracy != null && v.accuracy > MAX_ACCURACY_M) {
    return {
      status: show(overallVerdict(rec.result) === 'ei' ? 'ei' : 'tarkista', t('status.inaccurate', {}, l)),
      result: rec.result, offline: false, degraded: true,
    }
  }
  // Only required sources make the answer incomplete; others (aerial, aerodromes, flyk) are
  // info only and the backend verdict already accounts for them.
  if (rec.result.shared.stale.some(isRequiredSource)) {
    return { status: missing(rec.result), result: rec.result, offline: false, degraded: true }
  }
  return {
    status: show(overallVerdict(rec.result), v.mode === 'point' ? t('status.point', {}, l) : ''),
    result: rec.result, offline: false, degraded: false,
  }
}

const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false

/** Circle re-checks while dragging: at most one per this many ms. */
export const CIRCLE_CHECK_MS = 100

export class AppState {
  categories = $state<string[]>(loadCategories())
  spotter = $state<boolean>(loadSpotter())
  /** Category whose details/edges are shown; null = first flyable. */
  selected = $state<string | null>(null)
  mode = $state<Mode>('gps')
  gps = $state<LatLon | null>(null)
  gpsStatus = $state<GpsStatus>('pending')
  /** Timestamp (ms) of the current fix, from the Geolocation API. */
  gpsAt = $state<number | null>(null)
  /** Accuracy radius (m) of the current fix. */
  gpsAccuracy = $state<number | null>(null)
  /** Fix invalidated by resume or POSITION_UNAVAILABLE until a newer one arrives. */
  gpsStale = $state(false)
  point = $state<LatLon | null>(null)
  record = $state<CheckRecord | null>(null)
  failure = $state<CheckFailure | null>(null)
  aircraft = $state<Aircraft[]>([])
  now = $state(Date.now())
  online = $state(browserOnline())
  /** The UI language, as a rune: language changes re-derive the status texts (no refetch). */
  private langRune = fromStore(langStore)

  target = $derived<LatLon | null>(this.mode === 'point' ? this.point : this.gps)
  view = $derived<View>(deriveView({
    mode: this.mode, gpsStatus: this.gpsStatus, target: this.target,
    reqKey: requestKey(this.categories, this.spotter), record: this.record, failure: this.failure, now: this.now, online: this.online,
    gpsFresh: this.fixFresh(this.now), accuracy: this.gpsAccuracy, lang: this.langRune.current,
  }))
  status = $derived<Status>(this.view.status)
  selectedRow = $derived<CategoryRow | null>(pickRow(this.view.result?.rows ?? [], this.selected))

  /** Toimintailmoitus circle radius (m) drawn by the pilot; null = no circle. */
  circleRadius = $state<number | null>(null)
  circle = $state<CircleWire | null>(null)
  circleFailed = $state(false)
  /** The circle's colour: never greener than the point answer (degraded caps at tarkista; no answer or
   *  offline greys it, as does a failed circle check). */
  circleVerdict = $derived<Verdict | null>(
    this.circleFailed || !this.circle || !this.view.result || this.view.offline ? null
      : this.view.degraded && this.circle.verdict === 'voit' ? 'tarkista' : this.circle.verdict)
  private circleSeq = 0
  private circleAt = -Infinity

  private lastChecked: LatLon | null = null
  private seq = 0
  private trafficSeq = 0
  private trafficOkAt = 0
  /** When the page was hidden (null while visible). */
  private hiddenAt: number | null = null
  /** After a resume, fixes with a timestamp ≤ this are pre-sleep and ignored. */
  private staleBefore: number | null = null
  private cleanup: (() => void) | null = null
  private denied = false
  private stopWatch: () => void = () => {}
  /** The GPS watch runs (false when started at a linked point until the user asks for GPS). */
  private watching = false

  /** The current GPS fix may be used: not invalidated, not too old, not from the future. */
  fixFresh(now: number): boolean {
    if (this.gpsStale || this.gpsAt == null) return false
    const age = now - this.gpsAt
    return age <= MAX_FIX_AGE_MS && age >= -FIX_FUTURE_TOLERANCE_MS
  }

  async check(): Promise<void> {
    const mine = ++this.seq // always: a newer intent invalidates anything in flight
    const t = this.target
    if (!t) return
    if (this.mode === 'gps' && !this.fixFresh(Date.now())) return // never check a stale fix
    const categories = $state.snapshot(this.categories) as string[]
    const spotter = this.spotter
    const tag = { mode: this.mode, target: { ...t }, reqKey: requestKey(categories, spotter) }
    this.lastChecked = { ...t }
    try {
      const result = await checkMulti(t.lat, t.lon, categories, spotter)
      if (mine !== this.seq) return
      this.now = Date.now()
      // a local answer proves nothing about the network: follow the browser (a stray `offline`
      // event must not stick while it reports online)
      this.online = browserOnline()
      this.record = { ...tag, at: this.now, seq: mine, result }
    } catch (e) {
      if (mine !== this.seq) return
      this.now = Date.now()
      this.failure = { ...tag, at: this.now, seq: mine, error: e }
    }
    // new centre, categories or spotter (and the selected row may have changed): the circle follows
    if (this.circleRadius !== null) void this.checkCircleNow()
  }

  /** Drawing the circle: re-check at most every CIRCLE_CHECK_MS while dragging, always when done. */
  setCircle(radiusM: number, done: boolean) {
    this.circleRadius = radiusM
    const now = Date.now()
    if (!done && now - this.circleAt < CIRCLE_CHECK_MS) return
    this.circleAt = now
    void this.checkCircleNow()
  }

  clearCircle() {
    this.circleSeq++ // drop anything in flight
    this.circleRadius = null
    this.circle = null
    this.circleFailed = false
  }

  private async checkCircleNow(): Promise<void> {
    const mine = ++this.circleSeq
    const t = this.target, r = this.circleRadius
    const category = this.selectedRow?.category ?? this.categories[0] ?? null
    if (!t || r === null || !category) return
    try {
      const res = await checkCircle(t.lat, t.lon, r, category, this.spotter)
      if (mine !== this.circleSeq) return
      this.circle = res
      this.circleFailed = false
    } catch {
      if (mine !== this.circleSeq) return
      this.circle = null
      this.circleFailed = true
    }
  }

  /** New target, categories or spotter: re-check now (old results stop matching by their tags). */
  private retarget() {
    void this.check()
    void this.refreshTraffic()
    this.recheckCircle()
  }

  /** The circle's centre, type or spotter changed: its old answer no longer applies (grey until re-checked). */
  private recheckCircle() {
    if (this.circleRadius === null) return
    this.circle = null
    this.circleFailed = false
    void this.checkCircleNow()
  }

  setGps(lat: number, lon: number, accuracy: number | null = null, timestamp: number = Date.now()) {
    // A fix from before the page was hidden (cached / replayed on resume) is not "now".
    if (this.staleBefore != null && timestamp <= this.staleBefore) return
    this.gps = { lat, lon }
    this.gpsAt = timestamp
    this.gpsAccuracy = accuracy
    this.gpsStale = false
    this.gpsStatus = 'ok'
    this.now = Date.now()
    if (!this.fixFresh(this.now)) return
    if (this.mode === 'gps' && (!this.lastChecked || distanceM(this.lastChecked, this.gps) > MOVE_THRESHOLD_M)) {
      this.retarget()
    }
  }

  gpsError(kind: GeoErrorKind) {
    // denied: position is gone for good; unavailable keeps a last fix
    this.denied = kind === 'denied'
    if (kind === 'denied') this.gps = null
    if (kind === 'denied' || !this.gps) this.gpsStatus = 'unavailable'
    // unavailable: the last fix can no longer be trusted; a timeout keeps it (it ages out by itself)
    if (kind === 'unavailable') {
      this.gpsStale = true
      this.lastChecked = null
    }
  }

  /** Ask the device for a fresh fix (watchPosition may be quiet while stationary or after resume). */
  private requestFix() {
    if (!this.watching) return // never ask for the position before the user wants GPS
    currentPosition(this.onPosition) // the watch reports errors
  }

  private onPosition = (p: GeoFix) =>
    this.setGps(p.lat, p.lon, Number.isFinite(p.accuracy) ? p.accuracy : null, p.timestamp ?? Date.now())

  /** Advance the clock; drop aircraft with no successful traffic response for too long. */
  private tick() {
    this.now = Date.now()
    const age = this.now - this.trafficOkAt
    if (this.aircraft.length && (age > MAX_TRAFFIC_AGE_MS || age < 0)) this.aircraft = []
  }

  tapPoint(lat: number, lon: number) {
    this.mode = 'point'
    this.point = { lat, lon }
    this.retarget()
  }

  locate() {
    // after a denial no watch is running: a user-initiated locate asks for permission again
    if (this.cleanup && (this.denied || !this.watching)) {
      this.denied = false
      this.stopWatch()
      this.startWatch()
    }
    this.mode = 'gps'
    this.point = null
    this.lastChecked = null
    this.retarget()
  }

  /** Replace the category selection (unknown ids dropped; an empty result is ignored). */
  setCategories(ids: string[]) {
    const next = normalizeCategories(ids)
    if (!next.length) return
    this.categories = next
    saveCategories(next)
    this.retarget()
  }

  toggleSpotter() {
    this.spotter = !this.spotter
    saveSpotter(this.spotter)
    this.retarget()
  }

  select(id: string | null) {
    this.selected = id
    this.recheckCircle()
  }

  async refreshTraffic(): Promise<void> {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    const t = this.target
    if (!t) return
    const mine = ++this.trafficSeq
    try {
      const r = await getTraffic(t.lat, t.lon)
      if (mine !== this.trafficSeq) return
      const now = Date.now()
      // seen_s is the age on arrival; the stamp lets the plane's popup count up from there
      this.aircraft = r.available ? (r.aircraft ?? []).map((a) => ({ ...a, seen_at_ms: now - a.seen_s * 1000 })) : []
      this.trafficOkAt = now
    } catch {
      // traffic errors: keep last aircraft for a while (advisory), then clear
      this.tick()
    }
  }

  private startWatch() {
    this.stopWatch = watchPosition(this.onPosition, (k) => this.gpsError(k))
    this.watching = true
  }

  /** Start checking. With `point` (a shared link) the app opens on that point and asks for no
   *  position until the user presses locate. */
  start(opts: { point?: LatLon } = {}) {
    this.stop()
    this.denied = false
    if (opts.point) {
      this.mode = 'point'
      this.point = { lat: opts.point.lat, lon: opts.point.lon }
      this.retarget()
    } else this.startWatch()
    const timers = [
      setInterval(() => {
        // hidden: no check (it would send the point to the relay / Open-Meteo) and no fix request;
        // the visibilitychange handler re-checks when the app is shown again
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
        if (this.mode === 'gps' && this.gpsAt != null && Date.now() - this.gpsAt > FIX_REFRESH_AGE_MS) this.requestFix()
        void this.check()
      }, CHECK_INTERVAL_MS),
      setInterval(() => void this.refreshTraffic(), TRAFFIC_INTERVAL_MS),
      setInterval(() => this.tick(), CLOCK_TICK_MS), // ages results, fixes and traffic
    ]
    const onVis = () => {
      if (document.visibilityState !== 'visible') {
        this.hiddenAt ??= Date.now()
        return
      }
      this.tick()
      if (this.hiddenAt != null) {
        // Resumed: the pre-sleep fix (or one delivered while hidden) is not where
        // we are now. Wait for a fix newer than both the hide and the last fix.
        this.staleBefore = Math.max(this.hiddenAt, this.gpsAt ?? -Infinity)
        this.hiddenAt = null
        this.gpsStale = true
        this.lastChecked = null
        this.requestFix()
      }
      if (this.mode === 'point') void this.check()
      void this.refreshTraffic()
    }
    const onOnline = () => {
      this.online = true
      this.tick()
      void this.check()
      void this.refreshTraffic()
    }
    const onOffline = () => { this.online = false }
    // new static data or changed feeds: the answer shown may be out of date (or was "Tietoja
    // puuttuu" for want of data that is now in), so re-check now, not at the next tick
    const offData = onDataChange(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void this.check()
    })
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    this.cleanup = () => {
      this.stopWatch()
      timers.forEach(clearInterval)
      offData()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }

  stop() {
    this.cleanup?.()
    this.cleanup = null
    this.watching = false
  }
}
