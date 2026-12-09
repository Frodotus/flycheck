// The one place that assembles the rule input (Context) from a data source (port of
// lennatys/context.py build_context and the StaticStore + LiveData source of
// the retired Python lennatys/build/static_store.py).
import type {
  Aerodrome, AerialArea, Aircraft, Announcement, Area, AreaStatus, Context, DensityCell, LanduseHit, Reservation,
} from './models'
import type { StaticData } from './staticData'

export interface ContextSource {
  stale(now: Date): Set<string>
  areas(): Area[]
  density(lat: number, lon: number): DensityCell | null
  terrain(lat: number, lon: number): number | null
  announcements(): Announcement[]
  traffic(lat: number, lon: number): Aircraft[] | null
  reservations(now: Date): Record<string, Reservation> | null
  areaStatus?(now: Date): Record<string, AreaStatus> | null
  temporaryUnreadable(): string[]
  aerial(): AerialArea[]
  aerodromes(): Aerodrome[]
  landuseNear?(lat: number, lon: number): LanduseHit[] | null
}

/** A failed population lookup (density null) is reported as stale "population". */
export function contextFrom(src: ContextSource, lat: number, lon: number, now: Date): Context {
  const stale = new Set(src.stale(now))
  const density = src.density(lat, lon)
  if (density === null) stale.add('population')
  return {
    areas: src.areas(),
    density,
    terrainM: src.terrain(lat, lon),
    announcements: src.announcements(),
    traffic: src.traffic(lat, lon),
    stale,
    now,
    reservations: src.reservations(now),
    areaStatus: src.areaStatus ? src.areaStatus(now) : null,
    temporaryUnreadable: src.temporaryUnreadable(),
    aerial: src.aerial(),
    aerodromes: src.aerodromes(),
    landuse: src.landuseNear ? src.landuseNear(lat, lon) : null,
  }
}

/**
 * Inputs that are never built (live on the phone): the last-good values plus `fresh` = the feeds
 * among LIVE_FEEDS that are currently fresh. A feed not in `fresh` is reported stale ("temporary",
 * "flyk"; reservations then count as missing), but its last-good data is still used (stale
 * temporary areas still apply; only the OpenAIP-copy replacement needs a fresh feed).
 */
export interface LiveData {
  temporary: Area[]
  temporaryUnreadable: string[]
  announcements: Announcement[]
  reservations: Record<string, Reservation> | null
  /** R / D / P activity by area code (Flyk airspaces feed). */
  areaStatus?: Record<string, AreaStatus> | null
  terrainM: number | null
  traffic: Aircraft[] | null
  fresh: ReadonlySet<string>
}

export const LIVE_FEEDS = ['temporary', 'flyk', 'reservations', 'areaStatus'] as const
// reservations and areaStatus are optional: without them the rules fall back to "check NOTAM"
export const REPORTED_LIVE = ['temporary', 'flyk'] as const
// Not reported in Context.stale (not used by the rules / optional); population is reported via density.
export const NOT_REPORTED: ReadonlySet<string> = new Set(['obstacles', 'powerlines', 'landuse'])

export const emptyLiveData = (): LiveData => ({
  temporary: [], temporaryUnreadable: [], announcements: [], reservations: null, areaStatus: null, terrainM: null, traffic: null,
  fresh: new Set(),
})

/** StaticData + LiveData as a ContextSource (density staleness at the check time). */
export function staticSource(data: StaticData, live: LiveData, now: Date): ContextSource {
  return {
    stale(at: Date) {
      const out = new Set([...data.stale(at)].filter((s) => !NOT_REPORTED.has(s) && s !== 'population'))
      for (const f of REPORTED_LIVE) if (!live.fresh.has(f)) out.add(f)
      return out
    },
    areas: () => data.areas(undefined, live.temporary, live.fresh.has('temporary')),
    density: (lat, lon) => data.density(lat, lon, now),
    terrain: () => live.terrainM,
    announcements: () => [...live.announcements],
    traffic: () => live.traffic,
    reservations: () => (live.fresh.has('reservations') ? live.reservations : null),
    areaStatus: () => (live.fresh.has('areaStatus') ? live.areaStatus ?? null : null),
    temporaryUnreadable: () => [...live.temporaryUnreadable],
    aerial: () => data.aerial(),
    aerodromes: () => data.aerodromes(),
    landuseNear: (lat, lon) => data.landuseNear(lat, lon),
  }
}

/** The Context the API builds from the live Store, from the static build + `live` (null = none). */
export function buildContext(data: StaticData, live: LiveData | null, lat: number, lon: number, now: Date): Context {
  return contextFrom(staticSource(data, live ?? emptyLiveData(), now), lat, lon, now)
}
