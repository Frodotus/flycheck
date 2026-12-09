// Flyk feeds fetched directly by the phone: supplements (temporary areas, with the engine's
// acceptance rules), announcements, TSA/TRA reservations and R/D activity (airspaces feed). Last-good state is persisted in the
// local db so a cold start (or a phone without network) keeps it and lets it age toward stale.
// Contacts (name, phone) of announcements are kept only in memory, never persisted.
import {
  parseAnnouncements, parseAreaStatus, parseReservations, parseTemporary, temporaryAreas, updateTemporary,
  type Announcement, type Area, type AreaStatus, type Reservation, type TemporaryOutcome, type TemporaryState,
} from '@flycheck/engine'
import { FEED_INTERVAL_S, FETCH_TIMEOUT_MS, STALE_FACTOR, getOk, readText, type LocalConfig } from './config'
import type { LocalDb } from './idb'
import type { Contact } from '../types'

type StoredAnnouncement = Omit<Announcement, 'start' | 'end'> & { start: string; end: string }
interface Stamped<T> { at: string; value: T }

export const FEED_KEYS = { temporary: 'temporary', announcements: 'announcements', reservations: 'reservations', areaStatus: 'areaStatus' } as const

export interface FeedsOptions {
  config: LocalConfig
  fetch: typeof fetch
  db: LocalDb
  clock: () => Date
}

export interface FeedLive {
  temporary: Area[]
  temporaryUnreadable: string[]
  announcements: Announcement[]
  reservations: Record<string, Reservation> | null
  areaStatus: Record<string, AreaStatus> | null
}

const pyStr = (v: unknown): string => (v === null || v === undefined || v === '' || v === false || v === 0 ? '' : String(v))

/** Contacts by announcement id from the raw feed, for the announcements that parsed. */
function contactsOf(text: string, anns: Announcement[]): Map<string, Contact> {
  const ids = new Set(anns.map((a) => a.id))
  const out = new Map<string, Contact>()
  try {
    const doc = JSON.parse(text) as { features?: unknown }
    if (!Array.isArray(doc.features)) return out
    for (const f of doc.features) {
      const p = (f as { properties?: Record<string, unknown> } | null)?.properties
      if (!p || typeof p !== 'object' || !('_id' in p)) continue
      const id = String(p._id)
      if (ids.has(id)) out.set(id, { name: pyStr(p.name), phone: pyStr(p.phonenumber) })
    }
  } catch {
    // contacts are optional
  }
  return out
}

export class Feeds {
  private temporary: TemporaryState | null = null
  private announcements: Stamped<StoredAnnouncement[]> | null = null
  private reservations: Stamped<Record<string, Reservation>> | null = null
  private areaStatus: Stamped<Record<string, AreaStatus>> | null = null
  private contacts = new Map<string, Contact>()
  private inflight: Promise<void> | null = null

  constructor(private readonly o: FeedsOptions) {}

  /** Restore the persisted last-good state (does not override newer in-memory state). */
  async load(): Promise<void> {
    const [t, a, r, st] = await Promise.all([
      this.o.db.get<TemporaryState>(FEED_KEYS.temporary),
      this.o.db.get<Stamped<StoredAnnouncement[]>>(FEED_KEYS.announcements),
      this.o.db.get<Stamped<Record<string, Reservation>>>(FEED_KEYS.reservations),
      this.o.db.get<Stamped<Record<string, AreaStatus>>>(FEED_KEYS.areaStatus),
    ])
    this.temporary ??= t ?? null
    this.announcements ??= a ?? null
    this.reservations ??= r ?? null
    this.areaStatus ??= st ?? null
  }

  /** Fetch all Flyk feeds now (concurrent calls share one refresh); never rejects. */
  refresh(): Promise<void> {
    this.inflight ??= Promise.all([this.refreshTemporary(), this.refreshAnnouncements(), this.refreshReservations(), this.refreshAreaStatus()])
      .then(() => undefined)
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }

  /** Flyk answers carry names and phone numbers: never into the HTTP (disk) cache. */
  private get = (url: string) => getOk(this.o.fetch, url, readText, FETCH_TIMEOUT_MS, { cache: 'no-store' })

  private async refreshTemporary(): Promise<void> {
    let outcome: TemporaryOutcome
    try {
      outcome = { ok: true, parsed: parseTemporary(await this.get(this.o.config.supplementsUrl)) }
    } catch {
      outcome = { ok: false } // fetch error, HTTP error, timeout or a body parseTemporary rejected
    }
    const decision = updateTemporary(this.temporary, outcome, this.o.clock(), FEED_INTERVAL_S)
    this.temporary = decision.state
    await this.o.db.put(FEED_KEYS.temporary, decision.state)
  }

  private async refreshAnnouncements(): Promise<void> {
    let text: string
    let anns: Announcement[]
    try {
      text = await this.get(this.o.config.announcementsUrl)
      anns = parseAnnouncements(text)
    } catch {
      return // last good kept, ageing toward stale
    }
    this.contacts = contactsOf(text, anns)
    this.announcements = {
      at: this.o.clock().toISOString(),
      value: anns.map((a) => ({ ...a, start: a.start.toISOString(), end: a.end.toISOString() })),
    }
    await this.o.db.put(FEED_KEYS.announcements, this.announcements)
  }

  private async refreshReservations(): Promise<void> {
    let value: Record<string, Reservation>
    try {
      value = parseReservations(await this.get(this.o.config.reservationsUrl))
    } catch {
      return
    }
    this.reservations = { at: this.o.clock().toISOString(), value }
    await this.o.db.put(FEED_KEYS.reservations, this.reservations)
  }

  private async refreshAreaStatus(): Promise<void> {
    let value: Record<string, AreaStatus>
    try {
      value = parseAreaStatus(await this.get(this.o.config.areaStatusUrl))
    } catch {
      return // last good kept, ageing toward stale (then the rules fall back to "check NOTAM")
    }
    this.areaStatus = { at: this.o.clock().toISOString(), value }
    await this.o.db.put(FEED_KEYS.areaStatus, this.areaStatus)
  }

  /** Feeds whose last good data is at most STALE_FACTOR x interval old at `now`. */
  fresh(now: Date): Set<string> {
    const out = new Set<string>()
    const ok = (at: string | null | undefined) =>
      at != null && (now.getTime() - new Date(at).getTime()) / 1000 <= STALE_FACTOR * FEED_INTERVAL_S
    if (ok(this.temporary?.acceptedAt)) out.add('temporary')
    if (ok(this.announcements?.at)) out.add('flyk')
    if (ok(this.reservations?.at)) out.add('reservations')
    if (ok(this.areaStatus?.at)) out.add('areaStatus')
    return out
  }

  /** Last-good values (also when stale; the context decides what stale data may do). */
  live(): FeedLive {
    return {
      temporary: temporaryAreas(this.temporary),
      temporaryUnreadable: [...(this.temporary?.unreadable ?? [])],
      announcements: (this.announcements?.value ?? []).map((a) => ({ ...a, start: new Date(a.start), end: new Date(a.end) })),
      reservations: this.reservations?.value ?? null,
      areaStatus: this.areaStatus?.value ?? null,
    }
  }

  /** The feed was accepted at least once (fetched or restored from the local db), however old. */
  has(feed: 'temporary' | 'announcements'): boolean {
    return feed === 'temporary' ? this.temporary?.acceptedAt != null : this.announcements !== null
  }

  /** Contact of an announcement from the last good feed fetched this session; null if unknown. */
  contact(id: string): Contact | null {
    return this.contacts.get(id) ?? null
  }
}
