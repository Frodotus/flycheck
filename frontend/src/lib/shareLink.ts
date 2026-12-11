// Location links: https://flycheck.fi/#61.01360,25.46500 opens the app on that point; an optional zoom
// (#…,14) and toimintailmoitus circle (#…,r1300: radius in metres) may follow.
// The point is in the hash, which browsers never send to a server (not to Cloudflare's logs or
// visit counts either). Map-app style ?lat=&lon= and ?q=lat,lon are read too.

import { CIRCLE_MAX_M, CIRCLE_MIN_M, roundRadius } from './circle'

export interface LinkedLocation { lat: number; lon: number; zoom: number | null; radiusM?: number }

/** Roughly Finland with its sea areas: links elsewhere are ignored (the rules only cover Finland). */
const BOUNDS = { latMin: 58.5, latMax: 70.5, lonMin: 19.0, lonMax: 32.0 }
const NUM = /^-?\d+(\.\d+)?$/
const RADIUS = /^r(\d+)$/

function num(s: string | null | undefined): number | null {
  const t = (s ?? '').trim()
  return NUM.test(t) ? Number(t) : null
}

function located(lat: number | null, lon: number | null, zoom: number | null): LinkedLocation | null {
  if (lat === null || lon === null) return null
  if (lat < BOUNDS.latMin || lat > BOUNDS.latMax || lon < BOUNDS.lonMin || lon > BOUNDS.lonMax) return null
  return { lat, lon, zoom: zoom !== null && zoom >= 3 && zoom <= 20 ? zoom : null }
}

/** The location a URL points at, or null (no location, unreadable, or outside Finland). */
export function parseLocation(url: URL): LinkedLocation | null {
  let hash = url.hash.replace(/^#/, '')
  try {
    hash = decodeURIComponent(hash)
  } catch {
    return null
  }
  if (hash) {
    const parts = hash.split(',')
    // lat,lon[,zoom][,rMETRES]
    const r = parts.length > 2 ? RADIUS.exec(parts[parts.length - 1].trim()) : null
    if (r) parts.pop()
    if (parts.length !== 2 && parts.length !== 3) return null
    const at = located(num(parts[0]), num(parts[1]), parts.length === 3 ? num(parts[2]) : null)
    const radiusM = r ? Number(r[1]) : NaN
    return at && radiusM >= CIRCLE_MIN_M && radiusM <= CIRCLE_MAX_M ? { ...at, radiusM: roundRadius(radiusM) } : at
  }
  const q = url.searchParams
  const zoom = num(q.get('zoom') ?? q.get('z'))
  if (q.has('lat')) return located(num(q.get('lat')), num(q.get('lon') ?? q.get('lng')), zoom)
  const pair = q.get('q')?.split(',')
  if (pair?.length === 2) return located(num(pair[0]), num(pair[1]), zoom)
  return null
}

/** Where an announcement (map feature properties) is, for a location link: its centre only, never its id or contact. */
export function announcementPoint(props: Record<string, unknown>): { lat: number; lon: number } | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? num(v) : null)
  const at = located(n(props.lat), n(props.lon), null)
  return at && { lat: at.lat, lon: at.lon }
}

/** "#61.01360,25.46500": 5 decimals is about 1 m. */
export function linkHash(lat: number, lon: number, radiusM: number | null = null): string {
  return `#${lat.toFixed(5)},${lon.toFixed(5)}${radiusM ? `,r${Math.round(radiusM)}` : ''}`
}

export function shareUrl(origin: string, lat: number, lon: number, radiusM: number | null = null): string {
  return `${origin.replace(/\/$/, '')}/${linkHash(lat, lon, radiusM)}`
}

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed'

/** Native share sheet where there is one (phones), else copy the link to the clipboard. */
export async function shareLocation(
  at: { lat: number; lon: number; radiusM?: number | null }, origin: string, nav: Navigator = navigator,
): Promise<ShareOutcome> {
  const url = shareUrl(origin, at.lat, at.lon, at.radiusM ?? null)
  if (typeof nav.share === 'function') {
    try {
      await nav.share({ title: 'FlyCheck', text: `FlyCheck: ${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`, url })
      return 'shared'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled' // the user closed the sheet
    }
  }
  try {
    if (!nav.clipboard?.writeText) return 'failed'
    await nav.clipboard.writeText(url)
    return 'copied'
  } catch {
    return 'failed'
  }
}
