// Acceptance rules for the temporary-area feed (port of the temporary branch of
// lennatys/store.py: skip-ratio rejection, vanish rule with recovery). The state is plain
// JSON (the phone persists it); time and refresh interval are passed in.
import type { Alt, Area } from './models'
import { temporaryIdent, type ParsedTemporary } from './flyk'
import { temporaryActivity } from './verdict'

export const MAX_TEMP_SKIP_RATIO = 0.2 // >20 % (or all) features dropped -> rejected
export const MAX_TEMP_VANISH = 0.5 // >50 % (and >1) of the live R/D/Other areas gone at once -> rejected
export const TEMP_EMPTY_PERSIST_S = 1800 // an empty feed rejected by the vanish rule is accepted after this long
export const STALE_FACTOR = 3 // same rejected set for 3 x interval is accepted
export const MAX_SIGHTING_GAP_FACTOR = 1.5 // gap between sightings > this x interval restarts recovery (suspension)
export const DEFAULT_TEMPORARY_INTERVAL_S = 120
const TRACKED_KINDS: ReadonlySet<string> = new Set(['R', 'D', 'OTHER'])

/** JSON form of an Area: Dates as ISO strings, an infinite altitude (UNL) as valueM null. */
export type StoredAlt = Omit<Alt, 'valueM'> & { valueM: number | null }
export type StoredArea = Omit<Area, 'start' | 'end' | 'floor' | 'ceiling'> & {
  floor: StoredAlt
  ceiling: StoredAlt
  start: string | null
  end: string | null
}

export interface TemporaryState {
  areas: StoredArea[] // last accepted set
  unreadable: string[] // codes of active/possibly active features dropped as unreadable
  acceptedAt: string | null // ISO time of the last acceptance
  /** Vanish-rejected identity set (sorted) and when first seen; recovery timer. */
  pending: { idents: string[]; since: string; lastSeen: string } | null
}

export const emptyTemporaryState = (): TemporaryState => ({ areas: [], unreadable: [], acceptedAt: null, pending: null })

const storeAlt = (a: Alt): StoredAlt => ({ ref: a.ref, valueM: Number.isFinite(a.valueM) ? a.valueM : null })
const loadAlt = (a: StoredAlt): Alt => ({ ref: a.ref, valueM: a.valueM === null ? Infinity : a.valueM })

export function toStored(a: Area): StoredArea {
  return {
    ...a, floor: storeAlt(a.floor), ceiling: storeAlt(a.ceiling),
    start: a.start ? a.start.toISOString() : null, end: a.end ? a.end.toISOString() : null,
  }
}

export function fromStored(s: StoredArea): Area {
  return {
    ...s, floor: loadAlt(s.floor), ceiling: loadAlt(s.ceiling),
    start: s.start ? new Date(s.start) : null, end: s.end ? new Date(s.end) : null,
  }
}

/** The accepted areas, ready for a verdict Context. */
export const temporaryAreas = (state: TemporaryState | null): Area[] => (state ? state.areas.map(fromStored) : [])

export interface TemporaryDecision {
  state: TemporaryState
  accepted: boolean
  reason?: string
}

/** Returns the vanish-rule rejection reason, or null if the new feed is plausible. */
function vanishReason(prev: TemporaryState, parsed: ParsedTemporary, now: Date): string | null {
  const live = new Set<string>()
  for (const s of prev.areas) {
    const a = fromStored(s)
    if (!TRACKED_KINDS.has(a.kind) || (a.end != null && a.end.getTime() <= now.getTime())) continue
    if (['active', 'becoming', 'unknown', 'unreadable'].includes(temporaryActivity(a, now))) live.add(temporaryIdent(a))
  }
  for (const c of prev.unreadable) live.add(c)
  if (live.size === 0) return null
  if (!parsed.considered) return `temporary: empty feed while ${live.size} areas are live: ${[...live].sort().slice(0, 10)}`
  const present = new Set(parsed.idents)
  const gone = [...live].filter((i) => !present.has(i))
  if (gone.length > 1 && gone.length > MAX_TEMP_VANISH * live.size)
    return `temporary: ${gone.length}/${live.size} live areas vanished at once (> 50%): ${gone.sort().slice(0, 10)}`
  return null
}

/**
 * Decide whether a freshly parsed temporary feed replaces the last accepted set.
 * Rejection keeps `prev`'s areas (the caller lets them age toward stale). `intervalS` is the
 * configured refresh interval (recovery needs the same rejected set for 3 x interval).
 */
export function acceptTemporary(
  prev: TemporaryState | null,
  parsed: ParsedTemporary,
  now: Date,
  intervalS = DEFAULT_TEMPORARY_INTERVAL_S,
): TemporaryDecision {
  const base = prev ?? emptyTemporaryState()
  const pending = base.pending
  const { considered, skipped } = parsed
  if (considered && (skipped.length === considered || skipped.length / considered > MAX_TEMP_SKIP_RATIO))
    return {
      state: { ...base, pending: null }, accepted: false,
      reason: `temporary: ${skipped.length}/${considered} features unreadable: ${skipped.slice(0, 10).map((s) => s[0])}`,
    }
  const reason = vanishReason(base, parsed, now)
  if (reason !== null) {
    const idents = [...new Set(parsed.idents)].sort()
    const restart = (): TemporaryDecision => ({
      state: { ...base, pending: { idents, since: now.toISOString(), lastSeen: now.toISOString() } }, accepted: false, reason,
    })
    if (pending === null || JSON.stringify(pending.idents) !== JSON.stringify(idents)) return restart()
    // phone suspended: the set was not observed continuously, so the persistence evidence is void
    if (now.getTime() - new Date(pending.lastSeen).getTime() > MAX_SIGHTING_GAP_FACTOR * intervalS * 1000) return restart()
    const need = idents.length === 0 ? TEMP_EMPTY_PERSIST_S : STALE_FACTOR * intervalS
    const waited = (now.getTime() - new Date(pending.since).getTime()) / 1000
    if (waited < need)
      return { state: { ...base, pending: { ...pending, lastSeen: now.toISOString() } }, accepted: false, reason }
  }
  const next: TemporaryState = {
    areas: parsed.areas.map(toStored), unreadable: [...parsed.unreadable],
    acceptedAt: now.toISOString(), pending: null,
  }
  return { state: next, accepted: true }
}

export type TemporaryOutcome = { ok: true; parsed: ParsedTemporary } | { ok: false }

/**
 * Single entry point for every refresh attempt. `{ok: false}` (fetch error, HTTP error or a
 * body parseTemporary rejected) keeps the last good state and restarts the recovery timer,
 * exactly like any outcome other than "the same vanish-rejected set again".
 */
export function updateTemporary(
  prev: TemporaryState | null,
  outcome: TemporaryOutcome,
  now: Date,
  intervalS = DEFAULT_TEMPORARY_INTERVAL_S,
): TemporaryDecision {
  if (!outcome.ok)
    return { state: { ...(prev ?? emptyTemporaryState()), pending: null }, accepted: false, reason: 'temporary: fetch or parse failed' }
  return acceptTemporary(prev, outcome.parsed, now, intervalS)
}
