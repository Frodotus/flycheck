// Device storage of the local data layer: IndexedDB `flycheck` with
//   files   - static data files keyed by their sha256 (verified before they are stored)
//   kv      - small JSON state: last accepted current.json + its set indexes, temporary-area state,
//             last-good announcements (without contacts) and reservations
//   terrain - elevation per 100 m square
// When IndexedDB is unavailable (private mode, old browser) or any operation fails, everything
// works from memory for the session. Contacts are never written here.
import type { FileCache } from '@flycheck/engine'
import { within } from './config'

export interface LocalDb {
  /** False when running on the in-memory fallback. */
  readonly persistent: boolean
  files: FileCache
  get<T>(key: string): Promise<T | undefined>
  /** Resolves true when the value is stored (false: kept in memory for this session only). */
  put(key: string, value: unknown): Promise<boolean>
  /** Delete every file whose sha is not in `keep` (an empty `keep` deletes nothing); never rejects. */
  pruneFiles(keep: Set<string>): Promise<void>
  terrainGet(key: string): Promise<TerrainEntry | undefined>
  terrainPut(key: string, value: TerrainEntry): Promise<void>
  /** Delete every terrain entry fetched before `cutoffMs` (epoch ms); never rejects. */
  terrainPrune(cutoffMs: number): Promise<void>
}

export interface TerrainEntry {
  elevationM: number
  at: number // epoch ms of the fetch
}

const DB_NAME = 'flycheck'
const DB_VERSION = 1
const OPEN_TIMEOUT_MS = 3000
const STORES = ['files', 'kv', 'terrain'] as const
type Store = (typeof STORES)[number]

export function memoryDb(): LocalDb {
  const maps: Record<Store, Map<string, unknown>> = { files: new Map(), kv: new Map(), terrain: new Map() }
  const get = async <T>(s: Store, k: string) => maps[s].get(k) as T | undefined
  const put = async (s: Store, k: string, v: unknown) => {
    maps[s].set(k, v)
    return true
  }
  return {
    persistent: false,
    files: { get: (sha) => get<Uint8Array>('files', sha), put: async (sha, b) => { await put('files', sha, b) } },
    get: (k) => get('kv', k),
    put: (k, v) => put('kv', k, v),
    pruneFiles: async (keep) => {
      if (!keep.size) return
      for (const k of [...maps.files.keys()]) if (!keep.has(k)) maps.files.delete(k)
    },
    terrainGet: (k) => get<TerrainEntry>('terrain', k),
    terrainPut: async (k, v) => { await put('terrain', k, v) },
    terrainPrune: async (cutoff) => {
      for (const [k, v] of [...maps.terrain]) if ((v as TerrainEntry).at < cutoff) maps.terrain.delete(k)
    },
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function openIdb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('indexedDB blocked'))
  })
}

/**
 * IndexedDB-backed store, or the memory fallback when `factory` is null/undefined or opening
 * fails. A failing operation later falls back to memory for that key (reads miss, writes are kept
 * in memory), so storage trouble never breaks a check.
 */
export async function openDb(
  factory: IDBFactory | null | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB,
): Promise<LocalDb> {
  if (!factory) return memoryDb()
  let db: IDBDatabase | null
  try {
    // an open that never settles (some private modes) must not hold the app: memory after 3 s
    db = await within(openIdb(factory), OPEN_TIMEOUT_MS, null)
  } catch {
    db = null
  }
  if (db === null) return memoryDb()
  const conn = db
  const fallback: Record<Store, Map<string, unknown>> = { files: new Map(), kv: new Map(), terrain: new Map() }
  const get = async <T>(s: Store, k: string): Promise<T | undefined> => {
    if (fallback[s].has(k)) return fallback[s].get(k) as T
    try {
      return (await request(conn.transaction(s, 'readonly').objectStore(s).get(k))) as T | undefined
    } catch {
      return undefined
    }
  }
  const put = async (s: Store, k: string, v: unknown): Promise<boolean> => {
    try {
      const tx = conn.transaction(s, 'readwrite')
      tx.objectStore(s).put(v, k)
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
      fallback[s].delete(k)
      return true
    } catch {
      fallback[s].set(k, v) // quota / closed connection: keep it for this session
      return false
    }
  }
  const pruneFiles = async (keep: Set<string>): Promise<void> => {
    if (!keep.size) return
    for (const k of [...fallback.files.keys()]) if (!keep.has(k)) fallback.files.delete(k)
    try {
      const tx = conn.transaction('files', 'readwrite')
      const req = tx.objectStore('files').openKeyCursor()
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return
        if (!keep.has(String(cur.key))) tx.objectStore('files').delete(cur.key)
        cur.continue()
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } catch {
      // storage trouble: try again after the next accepted version
    }
  }
  const terrainPrune = async (cutoff: number): Promise<void> => {
    for (const [k, v] of [...fallback.terrain]) if ((v as TerrainEntry).at < cutoff) fallback.terrain.delete(k)
    try {
      const tx = conn.transaction('terrain', 'readwrite')
      const req = tx.objectStore('terrain').openCursor()
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return
        if ((cur.value as TerrainEntry).at < cutoff) cur.delete()
        cur.continue()
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } catch {
      // storage trouble: try again at the next start
    }
  }
  return {
    persistent: true,
    files: { get: (sha) => get<Uint8Array>('files', sha), put: async (sha, b) => { await put('files', sha, b) } },
    get: (k) => get('kv', k),
    put: (k, v) => put('kv', k, v),
    pruneFiles,
    terrainGet: (k) => get<TerrainEntry>('terrain', k),
    terrainPut: async (k, v) => { await put('terrain', k, v) },
    terrainPrune,
  }
}
