// Endpoints and timings of the local (serverless) data layer. Endpoints come from the Vite env
// (VITE_DATA_BASE, VITE_TRAFFIC_URL, VITE_FLYK_SUPPLEMENTS_URL, VITE_FLYK_ANNOUNCEMENTS_URL,
// VITE_FLYK_RESERVATIONS_URL, VITE_OPEN_METEO_URL) with the defaults below (the production
// endpoints). `.env.development` (npm run dev) and `.env.selfhost` (npm run build:local) point the
// data at the same origin (`/data`, served by FastAPI) and switch the traffic relay off.

export interface LocalConfig {
  /** Published static data: `<dataBase>/current.json` (schema 2: `index/<set>/<sha>.json`, `blobs/<sha>`). */
  dataBase: string
  /** Traffic relay (Worker, `GET ?lat&lon`); null = traffic unavailable, the position is not sent anywhere. */
  trafficUrl: string | null
  supplementsUrl: string
  announcementsUrl: string
  reservationsUrl: string
  /** Flyk airspaces feed: live state of restricted / danger areas. */
  areaStatusUrl: string
  /** Open-Meteo elevation API (gets the checked position). */
  elevationUrl: string
}

export const DEFAULTS: LocalConfig = {
  dataBase: 'https://data.flycheck.fi',
  trafficUrl: 'https://api.flycheck.fi/traffic',
  supplementsUrl: 'https://flyk.com/api/supplements.geojson',
  announcementsUrl: 'https://flyk.com/api/announcements/announcements.geojson',
  reservationsUrl: 'https://flyk.com/api/reservations.geojson',
  areaStatusUrl: 'https://flyk.com/api/airspaces.geojson',
  elevationUrl: 'https://api.open-meteo.com/v1/elevation',
}

/** 'off' / 'none' switches the relay off (local hosting and dev); blank keeps the default. */
function trafficFromEnv(v: string | undefined): string | null {
  if (v === undefined) return DEFAULTS.trafficUrl
  return /^(off|none)$/i.test(v) ? null : v
}

export function configFromEnv(env: Record<string, unknown>): LocalConfig {
  const s = (k: string): string | undefined => {
    const v = env[k]
    return typeof v === 'string' && v.trim() ? v.trim() : undefined
  }
  return {
    dataBase: s('VITE_DATA_BASE') ?? DEFAULTS.dataBase,
    trafficUrl: trafficFromEnv(s('VITE_TRAFFIC_URL')),
    supplementsUrl: s('VITE_FLYK_SUPPLEMENTS_URL') ?? DEFAULTS.supplementsUrl,
    announcementsUrl: s('VITE_FLYK_ANNOUNCEMENTS_URL') ?? DEFAULTS.announcementsUrl,
    reservationsUrl: s('VITE_FLYK_RESERVATIONS_URL') ?? DEFAULTS.reservationsUrl,
    areaStatusUrl: s('VITE_FLYK_AIRSPACES_URL') ?? DEFAULTS.areaStatusUrl,
    elevationUrl: s('VITE_OPEN_METEO_URL') ?? DEFAULTS.elevationUrl,
  }
}

/** Flyk supplements, announcements, reservations and area activity refresh (only while the page is visible). */
export const FEED_INTERVAL_S = 120
/** Feeds count as fresh for this many intervals after their last good fetch (as the server). */
export const STALE_FACTOR = 3
/** current.json is re-read at start and then every 30 min. */
export const STATIC_RECHECK_S = 1800
/** After a failed or incomplete open / re-check: retry after these (the last one repeats). */
export const STATIC_RETRY_S = [30, 120, 300] as const
/** Terrain elevation cached per 100 m EPSG:3067 square, for 30 days. */
export const TERRAIN_STEP_M = 100
export const TERRAIN_TTL_S = 30 * 86_400
/** A request with no complete answer within this is abandoned (as a failure). */
export const FETCH_TIMEOUT_MS = 12_000
/** A check waits at most this long for data still loading, then answers with it unavailable (stale). */
export const DEFAULT_WAIT_MS = 8_000

export class HttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.name = 'HttpError'
    this.status = status
  }
}

/** Resolves when `p` does, or with `fallback` after `ms` (p keeps running). */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => { clearTimeout(timer); resolve(v) },
      () => { clearTimeout(timer); resolve(fallback) },
    )
  })
}

/**
 * GET `url`; rejects on a network error, a non-2xx status (never hands an error page on as data)
 * or no complete answer within `timeoutMs`. Resolves with the body read by `read`.
 */
export async function getOk<T>(
  fetchFn: typeof fetch, url: string, read: (r: Response) => Promise<T>, timeoutMs = FETCH_TIMEOUT_MS,
  init: RequestInit = {},
): Promise<T> {
  const ctl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort()
      reject(new Error('timeout'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([
      (async () => {
        const res = await fetchFn(url, { ...init, signal: ctl.signal })
        if (!res.ok) throw new HttpError(res.status)
        return read(res)
      })(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
  }
}

export const readText = (r: Response) => r.text()
export const readBytes = async (r: Response) => new Uint8Array(await r.arrayBuffer())
