// Terrain elevation from Open-Meteo (MSL -> AGL for the rules), cached per 100 m EPSG:3067 square
// in memory and in the local db for TERRAIN_TTL_S (as the server's per-cell cache). A failure is
// not cached: it answers null (the rules then treat MSL limits conservatively) and is retried.
import { toXY } from '@flycheck/engine'
import { TERRAIN_STEP_M, TERRAIN_TTL_S, getOk, type LocalConfig } from './config'
import type { LocalDb, TerrainEntry } from './idb'

export interface TerrainOptions {
  url: LocalConfig['elevationUrl']
  fetch: typeof fetch
  db: LocalDb
  clock: () => Date
}

/** Open-Meteo answer -> metres; throws on anything but {"elevation": [<number>, ...]}. */
export function parseElevation(d: unknown): number {
  const v = (d as { elevation?: unknown } | null)?.elevation
  const e = Array.isArray(v) ? v[0] : undefined
  if (typeof e !== 'number' || !Number.isFinite(e)) throw new Error('malformed elevation response')
  return e
}

export function terrainKey(lat: number, lon: number): string {
  const [x, y] = toXY(lat, lon)
  return `${Math.floor(x / TERRAIN_STEP_M)}_${Math.floor(y / TERRAIN_STEP_M)}`
}

export class Terrain {
  private readonly mem = new Map<string, TerrainEntry>()
  private readonly pending = new Map<string, Promise<number | null>>()

  constructor(private readonly o: TerrainOptions) {}

  private fresh(e: TerrainEntry | undefined): e is TerrainEntry {
    return e !== undefined && this.o.clock().getTime() - e.at <= TERRAIN_TTL_S * 1000
  }

  /** Drop stored heights older than the TTL (the history of checked points is not kept). */
  prune(): Promise<void> {
    return this.o.db.terrainPrune(this.o.clock().getTime() - TERRAIN_TTL_S * 1000)
  }

  /** Elevation (m MSL) at the point's 100 m square; null when unavailable. Never rejects. */
  async elevation(lat: number, lon: number): Promise<number | null> {
    const key = terrainKey(lat, lon)
    const hit = this.mem.get(key)
    if (this.fresh(hit)) return hit.elevationM
    let job = this.pending.get(key)
    if (job === undefined) {
      job = this.lookup(key, lat, lon).finally(() => this.pending.delete(key))
      this.pending.set(key, job)
    }
    return job
  }

  private async lookup(key: string, lat: number, lon: number): Promise<number | null> {
    const stored = await this.o.db.terrainGet(key)
    if (this.fresh(stored)) {
      this.mem.set(key, stored)
      return stored.elevationM
    }
    let elevationM: number
    try {
      const url = `${this.o.url}?latitude=${lat}&longitude=${lon}`
      elevationM = parseElevation(await getOk(this.o.fetch, url, (r) => r.json()))
    } catch {
      return null
    }
    const entry = { elevationM, at: this.o.clock().getTime() }
    this.mem.set(key, entry)
    await this.o.db.terrainPut(key, entry)
    return elevationM
  }
}
