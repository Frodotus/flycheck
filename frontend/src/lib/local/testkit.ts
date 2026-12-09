/// <reference types="node" />
// Test helpers for the local data layer: a mocked network serving the engine fixture build as a
// published version (schema 2, content-addressed; or schema 1 with `net.schema = 1`), the Flyk
// feeds and Open-Meteo, plus an IndexedDB scanner. Test-only.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import fixture from './fixtures/python_multi.json'

export const BUILD_DIR = new URL('../../../../engine/test/fixtures/build/', import.meta.url)
export const BUILD_V2_DIR = new URL('../../../../engine/test/fixtures/build-v2/', import.meta.url)
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')

type IndexDoc = { set: string; files: Record<string, string>; [k: string]: unknown }
const V2_POINTER = JSON.parse(readFileSync(new URL('current.json', BUILD_V2_DIR), 'utf8')) as {
  sets: Record<string, { index: string }>; [k: string]: unknown
}
const V2_INDEX: Record<string, string> = Object.fromEntries(Object.entries(V2_POINTER.sets).map(([set, e]) =>
  [set, readFileSync(new URL(`index/${set}/${e.index}.json`, BUILD_V2_DIR), 'utf8')]))
/** Fixture file path (as in the indexes) -> its sha256. */
export const FILE_SHA: Record<string, string> = Object.assign({}, ...Object.values(V2_INDEX).map((t) => (JSON.parse(t) as IndexDoc).files))
export const NOW = new Date(fixture.now)
export { fixture }

export type Handler = (url: string) => Response | Promise<Response | undefined> | undefined

export interface MockNet {
  fetch: typeof fetch
  calls: string[]
  /** Handlers tried first (newest first); return undefined to fall through. */
  use(h: Handler): void
  /** Rejects every request (offline). */
  offline: boolean
  current: string
  supplements: unknown
  announcements: unknown
  reservations: unknown
  /** Flyk airspaces feed (R/D/P activity). */
  airspaces: unknown
  elevation: number
  /** Layout served (default 2: current.json -> index/<set>/<sha>.json -> blobs/<sha>). */
  schema: 1 | 2
  /**
   * Schema 2: the sets whose index differs from v1's in a version label other than v1 (default:
   * every set; the bytes differ, the content is the same unless `editIndex` changes it).
   */
  changed: Record<string, string[]>
  /** Schema 2: change a set's index document in a version (e.g. point a file at another blob). */
  editIndex(label: string, set: string, edit: (doc: IndexDoc) => void): void
  /** Schema 2: serve extra blob bytes; returns their sha256. */
  addBlob(bytes: Uint8Array | string): string
  /** Schema 2: current.json text of a version label. */
  pointerText(label: string): string
  /** The version the checker reports for a label (schema 2: sha256 of current.json). */
  versionOf(label: string): string
  /** Schema 2: URL of a set's index in a version. */
  indexUrl(label: string, set: string): string
  /** Schema 2: is this URL one of the version's indexes (any set)? */
  isIndexOf(label: string, url: string): boolean
  /** Schema 2: URL of a fixture file's blob (by its path in the build, e.g. "uas.json"). */
  blobUrl(rel: string): string
  /** Schema 2: the fixture paths of a blob URL (identical cells share a blob; [] for anything else). */
  blobRels(url: string): string[]
}

export const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

/** A request that never answers (slow network). */
export const hang = () => new Promise<Response>(() => {})

export function mockNet(): MockNet {
  const handlers: Handler[] = []
  const edits: Record<string, Record<string, ((doc: IndexDoc) => void)[]>> = {}
  const extraBlobs = new Map<string, Uint8Array>()
  const shaToRels = new Map<string, string[]>()
  for (const [rel, sha] of Object.entries(FILE_SHA)) shaToRels.set(sha, [...(shaToRels.get(sha) ?? []), rel])
  const indexText = (label: string, set: string): string => {
    const own = edits[label]?.[set] ?? []
    const differs = label !== 'v1' && (net.changed[label] ?? Object.keys(V2_INDEX)).includes(set)
    if (!own.length && !differs) return V2_INDEX[set]
    const doc = JSON.parse(V2_INDEX[set]) as IndexDoc
    for (const e of own) e(doc)
    return differs ? JSON.stringify(doc, null, Number(label.replace(/\D/g, '')) || 1) : JSON.stringify(doc)
  }
  const indexes = (label: string) => Object.fromEntries(Object.keys(V2_INDEX).map((set) => {
    const text = indexText(label, set)
    return [set, { text, sha: sha256(text) }]
  }))
  const net: MockNet = {
    calls: [],
    offline: false,
    current: 'v1',
    supplements: fixture.feeds.supplements,
    announcements: fixture.feeds.announcements,
    reservations: fixture.feeds.reservations,
    airspaces: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: {
      name: 'EFR999 NOWHERE', code: 'EFR999', airspaceclass: 'Restricted', activity: 'H24', active: true, becomingActive: false, alwaysActive: true,
    } }] },
    elevation: fixture.elevation_m,
    schema: 2,
    changed: {},
    editIndex(label, set, edit) {
      ((edits[label] ??= {})[set] ??= []).push(edit)
    },
    addBlob(bytes) {
      const b = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
      const sha = sha256(b)
      extraBlobs.set(sha, b)
      return sha
    },
    pointerText(label) {
      const doc = JSON.parse(JSON.stringify(V2_POINTER)) as typeof V2_POINTER
      const idx = indexes(label)
      for (const [set, e] of Object.entries(doc.sets)) e.index = idx[set].sha
      return JSON.stringify(doc)
    },
    versionOf(label) {
      return net.schema === 1 ? label : sha256(net.pointerText(label))
    },
    indexUrl(label, set) {
      return `/data/index/${set}/${indexes(label)[set].sha}.json`
    },
    isIndexOf(label, url) {
      return Object.keys(V2_INDEX).some((set) => net.indexUrl(label, set) === url)
    },
    blobUrl(rel) {
      if (!(rel in FILE_SHA)) throw new Error(`no such fixture file: ${rel}`)
      return `/data/blobs/${FILE_SHA[rel]}`
    },
    blobRels(url) {
      const m = /^\/data\/blobs\/([0-9a-f]{64})$/.exec(url)
      return (m && shaToRels.get(m[1])) || []
    },
    use(h) {
      handlers.unshift(h)
    },
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input)
      net.calls.push(url)
      if (net.offline) throw new TypeError('Failed to fetch')
      for (const h of handlers) {
        const r = await h(url)
        if (r !== undefined) return r
      }
      if (net.schema === 2) {
        if (url === '/data/current.json') return new Response(net.pointerText(net.current), { status: 200 })
        const idx = /^\/data\/index\/([a-z]+)\/([0-9a-f]{64})\.json$/.exec(url)
        if (idx) {
          // every label's indexes stay published (immutable)
          for (const label of ['v1', 'v2', 'v3', 'v4', net.current]) {
            const got = indexes(label)[idx[1]]
            if (got && got.sha === idx[2]) return new Response(got.text, { status: 200 })
          }
          return new Response('not found', { status: 404 })
        }
        const blob = /^\/data\/blobs\/([0-9a-f]{64})$/.exec(url)
        if (blob) {
          const extra = extraBlobs.get(blob[1])
          if (extra) return new Response(new Uint8Array(extra), { status: 200 })
          try {
            // what fetch() hands over for Content-Encoding: gzip
            return new Response(new Uint8Array(gunzipSync(await readFile(new URL(`blobs/${blob[1]}`, BUILD_V2_DIR)))), { status: 200 })
          } catch {
            return new Response('not found', { status: 404 })
          }
        }
      } else {
        if (url === '/data/current.json') return json({ version: net.current })
        const m = /^\/data\/(v\d+)\/(.+)$/.exec(url)
        if (m) {
          try {
            return new Response(new Uint8Array(await readFile(new URL(m[2], BUILD_DIR))), { status: 200 })
          } catch {
            return new Response('not found', { status: 404 })
          }
        }
      }
      if (url.includes('supplements')) return json(net.supplements)
      if (url.includes('announcements')) return json(net.announcements)
      if (url.includes('reservations')) return json(net.reservations)
      if (url.includes('airspaces')) return json(net.airspaces)
      if (url.includes('elevation')) return json({ elevation: [net.elevation] })
      return new Response('not found', { status: 404 })
    }) as typeof fetch,
  }
  return net
}

/** Every record of every object store of the database, as JSON text (bytes as number arrays). */
export async function dumpDb(factory: IDBFactory, name = 'flycheck'): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open(name)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const out: Record<string, unknown[]> = {}
  for (const store of Array.from(db.objectStoreNames)) {
    out[store] = await new Promise<unknown[]>((resolve, reject) => {
      const req = db.transaction(store).objectStore(store).getAll()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  db.close()
  return JSON.stringify(out, (_k, v) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : v))
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
