import { get } from 'svelte/store'
import { lang as langStore, t, type Lang } from './i18n'
import type { NearestLimit, Verdict } from './types'

const COLORS: Record<Verdict, string> = { voit: '#4ade80', tarkista: '#facc15', ei: '#f87171' }

export const verdictLabel = (v: Verdict, lang?: Lang): string => t(`verdict.${v}`, {}, lang)
export const verdictColor = (v: Verdict): string => COLORS[v]

const INK: Record<string, string> = { '#4ade80': 'var(--ok-ink)', '#facc15': 'var(--warn-ink)', '#f87171': 'var(--bad-ink)' }
/** A verdict colour used as text: darker shades on the light theme (the bright ones are unreadable on white). */
export const ink = (colour: string): string => INK[colour] ?? colour

export function formatDistance(m: number, lang?: Lang): string {
  if (m < 1000) return `${Math.round(m)} m`
  const km = (m / 1000).toFixed(1)
  return `${(lang ?? get(langStore)) === 'en' ? km : km.replace('.', ',')} km`
}

export function nearestLimitText(nl: NearestLimit | null): string {
  if (!nl || nl.distance_m == null || !Number.isFinite(nl.distance_m)) return ''
  return `↔ ${formatDistance(nl.distance_m)} ${nl.bearing} · ${nl.name}`
}

const HKI = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function hkiParts(iso: string): { date: string; time: string } | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const p = Object.fromEntries(HKI.formatToParts(d).map((x) => [x.type, x.value]))
  return { date: `${Number(p.day)}.${Number(p.month)}.`, time: `${p.hour}:${p.minute}` }
}

/** "7.12. 10:00–12:30" (same day) or "7.12. 22:00 – 8.12. 08:05", Finnish time. */
export function formatTimeRange(start: string, end: string): string {
  const a = hkiParts(start), b = hkiParts(end)
  if (!a || !b) return `${start} – ${end}`
  if (a.date === b.date) return `${a.date} ${a.time}–${b.time}`
  return `${a.date} ${a.time} – ${b.date} ${b.time}`
}

/** Row-sized version of a reason: the part before the first " – " explanation. */
/** "UAS-ilmatilavyöhyke A Jyväskylä" → "UAS A Jyväskylä" (chips, circle line). */
export const shortAreaName = (name: string): string => name.replace(/^UAS-ilmatilavyöhyke\s+/i, 'UAS ')

export function shortReason(r: string | null | undefined): string {
  if (!r) return ''
  const i = r.indexOf(' – ')
  return (i > 0 ? r.slice(0, i) : r).trim()
}
