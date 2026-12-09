// Toimintailmoitus circle: press the location marker and drag outwards to draw it. The marker swallows
// the press (the map does not pan); a press that barely moves changes nothing.
import type { Lang } from './i18n'

export const CIRCLE_MIN_M = 100
export const CIRCLE_MAX_M = 10_000 // engine CIRCLE_MAX_M
export const DRAG_SLOP_PX = 8

type LatLon = { lat: number; lon: number }

export function roundRadius(m: number): number {
  return Math.min(CIRCLE_MAX_M, Math.max(CIRCLE_MIN_M, Math.round(m / 100) * 100))
}

export function formatRadius(m: number, lang: Lang): string {
  if (m < 1000) return `${Math.round(m)} m`
  const km = (m / 1000).toFixed(1)
  return `${lang === 'fi' ? km.replace('.', ',') : km} km`
}

function distM(a: LatLon, b: LatLon): number {
  const R = 6_371_000, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export function attachRadiusDrag(el: HTMLElement, o: {
  centre: () => LatLon | null
  toLatLon: (clientX: number, clientY: number) => LatLon
  onRadius: (m: number) => void
  onEnd: (m: number) => void
  /** A press that did not drag: the marker swallowed the map's own tap, so report it (client px). */
  onTap?: (clientX: number, clientY: number) => void
}): () => void {
  let start: { x: number; y: number } | null = null
  let dragging = false
  let last = 0

  const radiusAt = (e: MouseEvent): number | null => {
    const c = o.centre()
    return c ? roundRadius(distM(c, o.toLatLon(e.clientX, e.clientY))) : null
  }
  const move = (e: MouseEvent) => {
    if (!start) return
    if (!dragging && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_SLOP_PX) return
    dragging = true
    e.preventDefault()
    const r = radiusAt(e)
    if (r !== null && r !== last) { last = r; o.onRadius(r) }
  }
  // the browser follows pointerup with a click on the common ancestor (the map): MapLibre would take it as a
  // map tap where the finger ended and move the point. Swallow that one click (we report taps ourselves).
  let clickGuard: ReturnType<typeof setTimeout> | undefined
  const eatClick = (e: Event) => {
    // that click goes to the common ancestor of where the press began (the marker) and ended
    if (!(e.target instanceof Node) || !e.target.contains(el)) return
    e.stopPropagation(); e.preventDefault(); dropGuard()
  }
  function dropGuard() {
    clearTimeout(clickGuard)
    window.removeEventListener('click', eatClick, true)
  }
  const up = (e: MouseEvent) => {
    dropGuard()
    window.addEventListener('click', eatClick, true)
    clickGuard = setTimeout(dropGuard, 500)
    if (dragging) {
      const r = radiusAt(e)
      if (r !== null) o.onEnd(r)
    } else {
      o.onTap?.(e.clientX, e.clientY)
    }
    stopTracking()
  }
  function stopTracking() {
    start = null
    dragging = false
    last = 0
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
  }
  // the system took the pointer (edge gesture, call): end the drag at the last radius, no tap
  const cancel = () => {
    if (dragging && last > 0) o.onEnd(last)
    stopTracking()
  }
  const down = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    start = { x: e.clientX, y: e.clientY }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }
  // MapLibre also listens to mousedown/touchstart on its container: keep those from the marker too
  const swallow = (e: Event) => e.stopPropagation()
  el.addEventListener('pointerdown', down)
  el.addEventListener('mousedown', swallow)
  el.addEventListener('touchstart', swallow)
  return () => {
    stopTracking()
    dropGuard()
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('mousedown', swallow)
    el.removeEventListener('touchstart', swallow)
  }
}
