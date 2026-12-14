// A shared announcement link (#lat,lon,a<id>): find that announcement in the app's own Flyk feed to open its sheet.
// The stored feed may be older than the link, so a miss waits for one fresh feed update (bounded) before giving up.

import type { FeatureCollection, LayerName } from './types'

export interface FindDeps {
  getLayer: (name: LayerName, bbox: [number, number, number, number]) => Promise<FeatureCollection>
  onDataChange: (cb: (what: 'static' | 'feeds') => void) => () => void
  now?: () => number
  timeoutMs?: number
}

/** ~1 km around the centre: the announcement's point is its centre. */
const AROUND = 0.01

async function lookup(id: string, lat: number, lon: number, d: FindDeps): Promise<Record<string, unknown> | 'ended' | null> {
  let fc: FeatureCollection
  try {
    fc = await d.getLayer('announcements', [lon - AROUND * 2, lat - AROUND, lon + AROUND * 2, lat + AROUND])
  } catch {
    return null // not available yet
  }
  const f = fc.features.find((x) => x.properties?.id === id)
  if (!f?.properties) return null
  const end = Date.parse(String(f.properties.end))
  return Number.isFinite(end) && end <= (d.now ?? Date.now)() ? 'ended' : f.properties
}

/** The announcement's map properties, or null when it is not in the feed (gone) or has ended. */
export async function findAnnouncement(id: string, lat: number, lon: number, d: FindDeps): Promise<Record<string, unknown> | null> {
  // listen before the first look so a feed update in between is not missed
  let fresh!: () => void
  const updated = new Promise<void>((res) => (fresh = res))
  const off = d.onDataChange((what) => { if (what === 'feeds') fresh() })
  try {
    const first = await lookup(id, lat, lon, d)
    if (first === 'ended') return null
    if (first) return first
    let timer: ReturnType<typeof setTimeout> | undefined
    const gotFresh = await Promise.race([
      updated.then(() => true),
      new Promise<boolean>((res) => { timer = setTimeout(() => res(false), d.timeoutMs ?? 10_000) }),
    ])
    clearTimeout(timer)
    if (!gotFresh) return null
    const again = await lookup(id, lat, lon, d)
    return again === 'ended' ? null : again
  } finally {
    off()
  }
}
