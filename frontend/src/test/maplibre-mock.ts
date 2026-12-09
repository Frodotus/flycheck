/* Minimal maplibre-gl stand-in for component/app tests. */
export const h = {
  handlers: {} as Record<string, (e?: unknown) => void>,
  query: [] as unknown[],
  easeTo: [] as unknown[],
  filters: {} as Record<string, unknown>,
  options: null as null | { center?: [number, number]; zoom?: number },
}

const bounds = { getWest: () => 24, getSouth: () => 60, getEast: () => 24.2, getNorth: () => 60.1 }

export class Map {
  constructor(o?: { center?: [number, number]; zoom?: number }) { h.handlers = {}; h.easeTo = []; h.filters = {}; h.options = o ?? null }
  on(ev: string, fn: (e?: unknown) => void) { h.handlers[ev] = fn }
  getContainer() { return document.createElement("div") }
  off() {}
  setMissingStyleImageResolver() { return this }
  addControl() {}
  removeControl() {}
  addSource() {}
  getSource() { return { setData() {} } }
  addLayer() {}
  setFilter(id: string, f: unknown) { h.filters[id] = f }
  setLayoutProperty() {}
  setPaintProperty() {}
  setStyle() {}
  once(ev: string, fn: (e?: unknown) => void) { h.handlers[ev] = fn }
  addImage() {}
  hasImage() { return false }
  getBounds() { return bounds }
  getZoom() { return 12 }
  getLayer() { return { id: 'announcements-point' } }
  queryRenderedFeatures() { return h.query }
  easeTo(o: unknown) { h.easeTo.push(o) }
  remove() {}
}
export class Marker {
  setLngLat() { return this }
  addTo() { return this }
  remove() {}
}
export class AttributionControl {}
export const setWorkerUrl = (_u: string) => {}
