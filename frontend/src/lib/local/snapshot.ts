// The app's bundled data snapshot (dist-app/snapshot, built by `npm run snapshot:app`): the same
// tree as the published data host (current.json, index/<set>/<sha>.json, blobs/<sha>), country
// sets only, blobs uncompressed, plus files.json listing the paths it holds. Used only when the
// network cannot deliver a good answer.
import { sha256Hex } from '@flycheck/engine'
import { FETCH_TIMEOUT_MS } from './config'

const BLOB = /\/blobs\/([0-9a-f]{64})$/
const INDEX = /\/index\/[a-z][a-z0-9_-]*\/([0-9a-f]{64})\.json$/

export interface SnapshotOptions {
  /** Longest the network gets to deliver a whole answer before the snapshot is read (default FETCH_TIMEOUT_MS). */
  timeoutMs?: number
}

const digestOf = (url: string): string | null => BLOB.exec(url)?.[1] ?? INDEX.exec(url)?.[1] ?? null

/** A usable current.json: a JSON object that is a schema-2 pointer or a schema-1 version pointer. */
function isPointer(text: string): boolean {
  try {
    const d = JSON.parse(text) as { sets?: unknown; version?: unknown } | null
    return !!d && typeof d === 'object' && ((typeof d.sets === 'object' && d.sets !== null) || typeof d.version === 'string')
  } catch {
    return false
  }
}

/**
 * `fetchFn` for URLs under `dataBase`: the network first (except content-addressed paths the snapshot lists: snapshot first, verified against
 * the digest, so a dead network costs nothing for them), with its own timeout; when it fails, hangs,
 * answers non-2xx or answers 2xx with something that is not the object asked for (a content-addressed
 * path whose bytes do not hash to its digest, a current.json that is no pointer: a captive portal),
 * the same relative path from `snapshotBase`, but only for paths listed in the snapshot's files.json
 * (the app answers 200 index.html for anything else) and, for content-addressed paths, only when the
 * snapshot's bytes verify against the same digest. Otherwise the original failure stands (error
 * rethrown, or the original non-2xx Response; a bad 2xx becomes a 502, never data). Other URLs pass
 * through untouched.
 */
export function withSnapshot(fetchFn: typeof fetch, dataBase: string, snapshotBase: string, opts: SnapshotOptions = {}): typeof fetch {
  const data = dataBase.replace(/\/+$/, '') + '/'
  const snap = snapshotBase.replace(/\/+$/, '') + '/'
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS
  let listing: Promise<Set<string> | null> | null = null

  /** The snapshot's file list (read once when found; a failed read is retried next time). */
  const files = (): Promise<Set<string> | null> => {
    listing ??= (async () => {
      try {
        const r = await fetchFn(snap + 'files.json')
        const l = r.ok ? ((await r.json()) as unknown) : null
        return Array.isArray(l) && l.every((p) => typeof p === 'string') ? new Set<string>(l) : null
      } catch {
        return null
      }
    })().then((l) => {
      if (l === null) listing = null
      return l
    })
    return listing
  }

  /** `body` is a good answer for `rel` (digest / pointer shape). */
  const good = async (rel: string, body: Uint8Array): Promise<boolean> => {
    const sha = digestOf('/' + rel)
    if (sha) return (await sha256Hex(body)) === sha
    if (rel === 'current.json') return isPointer(new TextDecoder().decode(body))
    return true
  }

  /** The verified snapshot copy of `rel` (listed in files.json), else null. */
  const fromSnapshot = async (rel: string, signal?: AbortSignal | null): Promise<Response | null> => {
    try {
      const held = await files()
      if (!held?.has(rel)) return null
      const s = await fetchFn(snap + rel, signal ? { signal } : undefined)
      if (!s.ok) return null
      const body = new Uint8Array(await s.arrayBuffer())
      return (await good(rel, body)) ? new Response(body as BodyInit, { status: 200 }) : null
    } catch {
      return null
    }
  }

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(data)) return fetchFn(input, init)
    const rel = url.slice(data.length).split(/[?#]/)[0]
    const outer = init?.signal
    if (outer?.aborted) throw new DOMException('aborted', 'AbortError')
    // content-addressed and immutable: a verified snapshot copy is the file, whatever the network says
    const addressed = digestOf(url) !== null
    if (addressed) {
      const own = await fromSnapshot(rel, outer)
      if (own) return own
    }

    const ctl = new AbortController()
    const onOuter = () => ctl.abort()
    outer?.addEventListener('abort', onOuter)
    let timer: ReturnType<typeof setTimeout> | undefined
    let failure: Response | unknown
    try {
      const attempt = (async () => {
        const r = await fetchFn(input, { ...init, signal: ctl.signal })
        if (!r.ok) return { r, body: null }
        return { r, body: new Uint8Array(await r.arrayBuffer()) }
      })()
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ctl.abort()
          reject(new Error('timeout'))
        }, timeoutMs)
      })
      attempt.catch(() => {}) // a late failure after the timeout is of no interest
      const { r, body } = await Promise.race([attempt, timeout])
      if (body !== null && await good(rel, body)) return new Response(body as BodyInit, { status: r.status, headers: r.headers })
      failure = body === null ? r : new Response('bad response from the data host', { status: 502 })
    } catch (e) {
      if (outer?.aborted) throw e
      failure = e
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener('abort', onOuter)
    }
    if (!addressed) {
      const own = await fromSnapshot(rel, outer)
      if (own) return own
    }
    if (failure instanceof Response) return failure
    throw failure
  }) as typeof fetch
}
