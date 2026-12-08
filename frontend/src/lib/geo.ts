// Device location: the Tauri geolocation plugin in the app build (VITE_APP=1), the browser API on
// the web. The position goes nowhere from here; callers decide (see the privacy notes in the docs).

export interface GeoFix {
  lat: number
  lon: number
  accuracy: number
  /** Fix time (ms since epoch) when the platform reports it. */
  timestamp?: number
}
/** timeout: no fix in time, the last fix stays usable (as a web watch timeout); unavailable: it no longer is. */
export type GeoErrorKind = 'denied' | 'unavailable' | 'timeout'

export const isApp = (): boolean => import.meta.env.VITE_APP === '1'

const PERMISSION_DENIED = 1
const TIMEOUT = 3

type TauriPosition = { timestamp: number; coords: { latitude: number; longitude: number; accuracy: number } }
const fromTauri = (p: TauriPosition): GeoFix => ({
  lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, timestamp: p.timestamp,
})
const fromBrowser = (p: GeolocationPosition): GeoFix => ({
  lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy ?? NaN, timestamp: p.timestamp,
})
const browserKind = (e: { code: number }): GeoErrorKind => (e.code === PERMISSION_DENIED ? 'denied' : e.code === TIMEOUT ? 'timeout' : 'unavailable')

// Behind the compile-time VITE_APP branch: the web build drops the plugin chunk entirely.
const plugin = (): Promise<typeof import('@tauri-apps/plugin-geolocation')> =>
  import.meta.env.VITE_APP === '1' ? import('@tauri-apps/plugin-geolocation') : Promise.reject(new Error('not the app'))
const WATCH_TIMEOUT_MS = 24 * 3_600_000 // the plugin requires one; effectively none, as on the web
const errKind = (err: unknown): GeoErrorKind => (/time.?out|timed out/i.test(String(err)) ? 'timeout' : 'unavailable')

/** Ask for location permission unless already granted; true when location may be used. */
async function ensurePermission(): Promise<boolean> {
  const g = await plugin()
  const ok = (r: { location: string; coarseLocation: string }) => r.location === 'granted' || r.coarseLocation === 'granted'
  const cur = await g.checkPermissions()
  if (ok(cur)) return true
  return ok(await g.requestPermissions(['location']))
}

/** Start watching the position; the returned function stops the watch. */
export function watchPosition(onFix: (p: GeoFix) => void, onError: (kind: GeoErrorKind) => void): () => void {
  if (!isApp()) {
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined
    if (!geo) {
      onError('unavailable')
      return () => {}
    }
    const id = geo.watchPosition(
      (p) => onFix(fromBrowser(p)),
      (e) => onError(browserKind(e)),
      { enableHighAccuracy: true, maximumAge: 10_000 },
    )
    return () => geo.clearWatch(id)
  }
  let stopped = false
  let id: number | null = null
  void (async () => {
    try {
      if (!(await ensurePermission())) {
        if (!stopped) onError('denied')
        return
      }
      if (stopped) return
      const g = await plugin()
      const wid = await g.watchPosition({ enableHighAccuracy: true, maximumAge: 10_000, timeout: WATCH_TIMEOUT_MS }, (p, err) => {
        if (stopped) return
        if (p) onFix(fromTauri(p))
        else if (err) onError(errKind(err))
      })
      if (stopped) void g.clearWatch(wid)
      else id = wid
    } catch (e) {
      if (!stopped) onError(errKind(e))
    }
  })()
  return () => {
    stopped = true
    if (id !== null) {
      const wid = id
      id = null
      void plugin().then((g) => g.clearWatch(wid)).catch(() => {})
    }
  }
}

/** One fresh fix on request (the watch may be quiet while stationary or after a resume). Errors are left to the watch. */
export function currentPosition(onFix: (p: GeoFix) => void): void {
  if (!isApp()) {
    typeof navigator !== 'undefined' && navigator.geolocation?.getCurrentPosition(
      (p) => onFix(fromBrowser(p)),
      () => {},
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    )
    return
  }
  void plugin()
    .then((g) => g.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 }))
    .then((p) => onFix(fromTauri(p)))
    .catch(() => {})
}
