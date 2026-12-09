// The app's one local checker: every answer and map layer is computed on the device by the engine
// (no server API). Created on first use with auto refresh (Flyk feeds every 120 s while the page
// is visible, current.json every 30 min). State and components call these functions; tests mock
// this module.
import { createChecker, type ChangeKind, type Checker } from './checker'
import type { CircleWire, Contact, FeatureCollection, LayerName, MultiResult, TrafficResponse } from '../types'

let instance: Checker | null = null

export function appChecker(): Checker {
  instance ??= createChecker({ autoRefresh: true })
  return instance
}

export const checkMulti = (lat: number, lon: number, categories: string[], spotter: boolean): Promise<MultiResult> =>
  appChecker().checkMulti(lat, lon, categories, spotter)

export const checkCircle = (lat: number, lon: number, radiusM: number, category: string, spotter: boolean): Promise<CircleWire> =>
  appChecker().checkCircle(lat, lon, radiusM, category, spotter)

export const getTraffic = (lat: number, lon: number): Promise<TrafficResponse> => appChecker().traffic(lat, lon)

export const getLayer = (name: LayerName, bbox: [number, number, number, number]): Promise<FeatureCollection> =>
  appChecker().layer(name, bbox)

/**
 * Called with 'static' when static data is accepted (first open, new version) and with 'feeds'
 * when the Flyk feeds changed; returns the unsubscribe.
 */
export const onDataChange = (cb: (what: ChangeKind) => void): (() => void) => appChecker().onChange(cb)

/** App teardown: stop the checker's timers and listeners (a later use creates a new one). */
export function disposeAppChecker(): void {
  instance?.dispose()
  instance = null
}

/** Contact of a Flyk announcement from memory only (never stored); null when not known. */
export const getContact = (id: string): Contact | null => appChecker().contact(id)
