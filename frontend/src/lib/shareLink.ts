// Location links: https://flycheck.fi/#61.01360,25.46500 opens the app on that point; an optional zoom
// (#…,14), toimintailmoitus circle (#…,r1300: radius in metres) and Flyk announcement id (#…,a<id>) may follow.
// The point is in the hash, which browsers never send to a server (not to Cloudflare's logs or
// visit counts either). Map-app style ?lat=&lon= and ?q=lat,lon are read too.

import { CIRCLE_MAX_M, CIRCLE_MIN_M, roundRadius } from './circle'

export interface LinkedLocation { lat: number; lon: number; zoom: number | null; radiusM?: number; announcementId?: string }

/** Roughly Finland with its sea areas: links elsewhere are ignored (the rules only cover Finland). */
const BOUNDS = { latMin: 58.5, latMax: 70.5, lonMin: 19.0, lonMax: 32.0 }
const NUM = /^-?\d+(\.\d+)?$/
const RADIUS = /^r(\d+)$/
/** A Flyk announcement id as it may appear in a link (ids are public in Flyk's feed). */
const ANN_ID = /^[A-Za-z0-9_-]{1,64}$/
const ANNOUNCEMENT = /^a([A-Za-z0-9_-]{1,64})$/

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
    // lat,lon[,zoom][,rMETRES][,aID]
    const a = parts.length > 2 ? ANNOUNCEMENT.exec(parts[parts.length - 1].trim()) : null
    if (a) parts.pop()
    const r = parts.length > 2 ? RADIUS.exec(parts[parts.length - 1].trim()) : null
    if (r) parts.pop()
    if (parts.length !== 2 && parts.length !== 3) return null
    const at = located(num(parts[0]), num(parts[1]), parts.length === 3 ? num(parts[2]) : null)
    const radiusM = r ? Number(r[1]) : NaN
    const out = at && radiusM >= CIRCLE_MIN_M && radiusM <= CIRCLE_MAX_M ? { ...at, radiusM: roundRadius(radiusM) } : at
    return out && a ? { ...out, announcementId: a[1] } : out
  }
  const q = url.searchParams
  const zoom = num(q.get('zoom') ?? q.get('z'))
  if (q.has('lat')) return located(num(q.get('lat')), num(q.get('lon') ?? q.get('lng')), zoom)
  const pair = q.get('q')?.split(',')
  if (pair?.length === 2) return located(num(pair[0]), num(pair[1]), zoom)
  return null
}

/** Where an announcement (map feature properties) is, for a link: its centre and Flyk id, never its contact. */
export function announcementPoint(props: Record<string, unknown>): { lat: number; lon: number; announcementId?: string } | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? num(v) : null)
  const at = located(n(props.lat), n(props.lon), null)
  if (!at) return null
  const id = typeof props.id === 'string' && ANN_ID.test(props.id) ? props.id : null
  return id ? { lat: at.lat, lon: at.lon, announcementId: id } : { lat: at.lat, lon: at.lon }
}

/** "#61.01360,25.46500": 5 decimals is about 1 m. */
export function linkHash(lat: number, lon: number, radiusM: number | null = null, announcementId: string | null = null): string {
  const a = announcementId && ANN_ID.test(announcementId) ? `,a${announcementId}` : ''
  return `#${lat.toFixed(5)},${lon.toFixed(5)}${radiusM ? `,r${Math.round(radiusM)}` : ''}${a}`
}

export function shareUrl(origin: string, lat: number, lon: number, radiusM: number | null = null, announcementId: string | null = null): string {
  return `${origin.replace(/\/$/, '')}/${linkHash(lat, lon, radiusM, announcementId)}`
}

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed'

/** Native share sheet where there is one (phones), else copy the link to the clipboard. */
export async function shareLocation(
  at: { lat: number; lon: number; radiusM?: number | null; announcementId?: string | null }, origin: string, nav: Navigator = navigator,
): Promise<ShareOutcome> {
  const url = shareUrl(origin, at.lat, at.lon, at.radiusM ?? null, at.announcementId ?? null)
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
