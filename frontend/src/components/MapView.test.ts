import type { Mock } from 'vitest'
/* eslint-disable */
import { render, cleanup } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: {} as Record<string, (e?: unknown) => void>,
  bounds: <{ getWest: () => number; getSouth: () => number; getEast: () => number; getNorth: () => number }>{ getWest: () => 24, getSouth: () => 60, getEast: () => 24.2, getNorth: () => 60.1 },
  zoom: 12,
  sources: {} as Record<string, { setData: Mock<(...a: any[]) => any> }>,
  mapRemove: null as unknown as Mock<(...a: any[]) => any>,
  easeTo: null as unknown as Mock<(...a: any[]) => any>,
  query: [] as unknown[],
  queried: null as null | { g: unknown; layers: string[] },
  markers: [] as { lngLat?: number[]; removed: boolean }[],
  constructed: 0,
  styles: [] as unknown[],
  ctorStyle: undefined as unknown,
  hasLayer: true,
  workerUrl: undefined as string | undefined,
  workerSetBeforeMap: false,
  filters: {} as Record<string, unknown>,
  layout: {} as Record<string, unknown>,
  paint: {} as Record<string, unknown>,
  attrOpts: undefined as unknown,
  controls: [] as unknown[],
  markerEls: [] as HTMLElement[],
}))

vi.mock('maplibre-gl', () => {
  class Map {
    constructor(o: { style: unknown }) { h.ctorStyle = o.style; h.styles = []; h.workerSetBeforeMap = h.workerUrl !== undefined; h.handlers = {}; h.sources = {}; h.markers = []; h.constructed++; h.controls = []; h.markerEls = []; h.mapRemove = vi.fn(); h.easeTo = vi.fn() }
    on(ev: string, fn: (e?: unknown) => void) { h.handlers[ev] = fn }
    once(ev: string, fn: (e?: unknown) => void) { h.handlers[ev] = fn }
    setStyle(s: unknown) { h.styles.push(s); h.sources = {} }
    getContainer() { return document.createElement("div") }
    off() {}
    setMissingStyleImageResolver() { return this }
    addControl(c: unknown) { h.controls.push(c) }
    removeControl(c: unknown) { h.controls = h.controls.filter((x) => x !== c) }
    addSource(id: string) { h.sources[id] = { setData: vi.fn() } }
    getSource(id: string) { return h.sources[id] }
    addLayer() {}
    setFilter(id: string, f: unknown) { h.filters[id] = f }
    setLayoutProperty(id: string, k: string, v: unknown) { h.layout[id + ':' + k] = v }
    setPaintProperty(id: string, k: string, v: unknown) { h.paint[id + ':' + k] = v }
    addImage() {}
    hasImage() { return false }
    getBounds() { return h.bounds }
    getZoom() { return h.zoom }
    getCanvas() { return { style: {} } }
    getLayer(id: string) { return h.hasLayer ? { id } : undefined }
    queryRenderedFeatures(g: unknown, o: { layers: string[] }) { h.queried = { g, layers: o.layers }; return h.query }
    easeTo(o: unknown) { h.easeTo(o) }
    unproject(p: [number, number]) { return { lng: 25, lat: 62 + (p[1] * 10) / 111_195 } } // 1 px = 10 m north
    remove() { h.mapRemove() }
  }
  class Marker {
    rec = { lngLat: undefined as number[] | undefined, removed: false }
    constructor(o?: { element?: HTMLElement }) { h.markers.push(this.rec); if (o?.element) h.markerEls.push(o.element) }
    setLngLat(l: number[]) { this.rec.lngLat = l; return this }
    addTo() { return this }
    remove() { this.rec.removed = true }
  }
  class AttributionControl { constructor(o: unknown) { h.attrOpts = o } }
  const setWorkerUrl = (u: string) => { h.workerUrl = u }
  return { Map, Marker, AttributionControl, setWorkerUrl }
})

const dataChange = vi.hoisted(() => ({ cbs: new Set<(what?: string) => void>() }))
vi.mock('../lib/local/app', () => ({
  getLayer: vi.fn(async () => ({ type: 'FeatureCollection', features: [] })),
  onDataChange: vi.fn((cb: (what?: string) => void) => {
    dataChange.cbs.add(cb)
    return () => dataChange.cbs.delete(cb)
  }),
}))

import MapView from './MapView.svelte'
import { getLayer } from '../lib/local/app'
import { tick } from 'svelte'
import { DEFAULT_LAYER_SETTINGS } from '../lib/layerSettings'

const B = (e: number) => ({ getWest: () => 24, getSouth: () => 60, getEast: () => e, getNorth: () => 60.1 })

describe('MapView', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.mocked(getLayer).mockClear(); h.zoom = 12; h.bounds = B(24.2); h.query = []; h.constructed = 0; h.hasLayer = true; h.workerUrl = undefined; h.workerSetBeforeMap = false })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  const props = () => ({
    position: { lat: 60, lon: 24 }, checkPoint: null, aircraft: [],
    onTap: vi.fn(), onBoundsChange: vi.fn(), onAnnouncementClick: vi.fn(),
  })

  it('calls onTap with lat/lon from map click', () => {
    const p = props()
    render(MapView, p)
    h.handlers.click({ lngLat: { lat: 60.5, lng: 24.5 }, point: { x: 1, y: 1 } })
    expect(p.onTap).toHaveBeenCalledWith(60.5, 24.5)
  })

  it('sets the MapLibre worker URL (.mjs) before creating the map', () => {
    render(MapView, props())
    expect(h.workerUrl).toMatch(/\.mjs/)
    expect(h.workerSetBeforeMap).toBe(true)
  })

  it('treats a click as a plain tap when the announcements layer does not exist yet', () => {
    h.hasLayer = false
    h.query = [{ properties: { a: 1 } }]
    const p = props()
    render(MapView, p)
    expect(() => h.handlers.click({ lngLat: { lat: 60.5, lng: 24.5 }, point: { x: 1, y: 1 } })).not.toThrow()
    expect(p.onTap).toHaveBeenCalledWith(60.5, 24.5)
    expect(p.onAnnouncementClick).not.toHaveBeenCalled()
  })

  it('debounces moveend 400 ms and fetches layers with bbox', () => {
    const p = props()
    render(MapView, p)
    h.handlers.load()
    h.handlers.moveend(); h.handlers.moveend()
    vi.advanceTimersByTime(399)
    expect(p.onBoundsChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(p.onBoundsChange).toHaveBeenCalledTimes(1)
    expect(p.onBoundsChange).toHaveBeenCalledWith([24, 60, 24.2, 60.1], 12)
    const names = vi.mocked(getLayer).mock.calls.map((c) => c[0]).sort()
    expect(names).toEqual(['aerial', 'aerodromes', 'airspace', 'announcements', 'density', 'obstacles', 'powerlines', 'temporary', 'uas'])
    expect(vi.mocked(getLayer).mock.calls[0][1]).toEqual([24, 60, 24.2, 60.1])
  })

  it('skips density below zoom 11', () => {
    h.zoom = 10
    render(MapView, props())
    h.handlers.load(); h.handlers.moveend()
    vi.advanceTimersByTime(400)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).not.toContain('density')
  })

  it('skips density when bbox larger than 0.5 deg', () => {
    h.bounds = B(24.8)
    render(MapView, props())
    h.handlers.load(); h.handlers.moveend()
    vi.advanceTimersByTime(400)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).not.toContain('density')
  })

  const fc = (n: string) => ({ type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: null, properties: { n } }] })

  it('a layer that cannot be drawn keeps what the map shows (no error surfaces)', async () => {
    vi.mocked(getLayer).mockRejectedValue(new Error('layer not available: landuse'))
    render(MapView, props())
    h.handlers.load()
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    expect(getLayer).toHaveBeenCalled()
    for (const n of ['airspace', 'uas', 'temporary', 'announcements']) expect(h.sources[n].setData).not.toHaveBeenCalled()
    vi.mocked(getLayer).mockResolvedValue({ type: 'FeatureCollection', features: [] })
  })

  it('layers that failed for want of data are fetched again when the data arrives, without panning', async () => {
    vi.mocked(getLayer).mockRejectedValue(new Error('layer not available: airspace'))
    const r = render(MapView, props())
    h.handlers.load()
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sources.airspace.setData).not.toHaveBeenCalled() // keeps what it shows
    vi.mocked(getLayer).mockClear()
    vi.mocked(getLayer).mockResolvedValue({ type: 'FeatureCollection', features: [] })
    dataChange.cbs.forEach((cb) => cb())
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).toContain('airspace')
    expect(h.sources.airspace.setData).toHaveBeenCalled()
    r.unmount()
    expect(dataChange.cbs.size).toBe(0) // unsubscribed on teardown
  })

  it("a feed change re-draws temporary, announcements and airspace (and layers that failed), not the rest", async () => {
    vi.mocked(getLayer).mockImplementation(async (n) => {
      if (n === 'obstacles') throw new Error('layer not available: obstacles')
      return { type: 'FeatureCollection', features: [] }
    })
    render(MapView, props())
    h.handlers.load()
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getLayer).mockClear()
    dataChange.cbs.forEach((cb) => cb('feeds'))
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0]).sort()).toEqual(['airspace', 'announcements', 'obstacles', 'temporary'])
    expect(h.sources.temporary.setData).toHaveBeenCalledTimes(2)
    vi.mocked(getLayer).mockClear()
    dataChange.cbs.forEach((cb) => cb('static'))
    vi.advanceTimersByTime(400)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).toContain('uas')
    vi.mocked(getLayer).mockReset().mockResolvedValue({ type: 'FeatureCollection', features: [] })
  })

  it('centres once on first non-null position, not on later moves', async () => {
    const r = render(MapView, { ...props(), position: null })
    await tick()
    expect(h.easeTo).not.toHaveBeenCalled()
    await r.rerender({ position: { lat: 61, lon: 25 } })
    expect(h.easeTo).toHaveBeenCalledTimes(1)
    expect(h.easeTo).toHaveBeenCalledWith({ center: [25, 61] })
    await r.rerender({ position: { lat: 62, lon: 26 } })
    expect(h.easeTo).toHaveBeenCalledTimes(1)
  })

  it('announcement click calls onAnnouncementClick and not onTap', () => {
    const p = props()
    h.query = [{ layer: { id: 'announcements-point' }, properties: { id: 'a1' } }]
    render(MapView, p)
    h.handlers.click({ lngLat: { lat: 1, lng: 2 }, point: { x: 1, y: 1 } })
    expect(p.onAnnouncementClick).toHaveBeenCalledWith({ id: 'a1' })
    expect(p.onTap).not.toHaveBeenCalled()
  })

  it('a tap within 10 px of a plane, obstacle or airfield opens its info; announcement > plane > obstacle > airfield', () => {
    const onItemClick = vi.fn()
    const p = { ...props(), onItemClick }
    render(MapView, p)
    const at = { lngLat: { lat: 1, lng: 2 }, point: { x: 100, y: 200 } }
    h.query = [
      { layer: { id: 'aerodromes-icon' }, properties: { icao: 'EFJY' } },
      { layer: { id: 'obstacles-point' }, properties: { id: 'o1' } },
      { layer: { id: 'traffic-plane' }, properties: { hex: 'abc' } },
    ]
    h.handlers.click(at)
    expect(h.queried?.g).toEqual([[90, 190], [110, 210]])
    expect(h.queried?.layers).toEqual(['announcements-point', 'traffic-plane', 'obstacles-point', 'aerodromes-icon'])
    expect(onItemClick).toHaveBeenLastCalledWith({ kind: 'aircraft', props: { hex: 'abc' } })
    h.query = h.query.slice(0, 2)
    h.handlers.click(at)
    expect(onItemClick).toHaveBeenLastCalledWith({ kind: 'obstacle', props: { id: 'o1' } })
    h.query = h.query.slice(0, 1)
    h.handlers.click(at)
    expect(onItemClick).toHaveBeenLastCalledWith({ kind: 'aerodrome', props: { icao: 'EFJY' } })
    expect(p.onTap).not.toHaveBeenCalled()
    h.query = []
    h.handlers.click(at)
    expect(p.onTap).toHaveBeenCalledWith(1, 2)
  })

  it('prop updates reach markers and traffic source without recreating map', async () => {
    const r = render(MapView, { ...props(), position: null })
    h.handlers.load()
    await r.rerender({ position: { lat: 60, lon: 24 }, checkPoint: { lat: 61, lon: 25 } })
    expect(h.markers.filter((m) => !m.removed).map((m) => m.lngLat)).toEqual(
      expect.arrayContaining([[24, 60], [25, 61]]))
    await r.rerender({ checkPoint: { lat: 62, lon: 26 } })
    expect(h.markers.filter((m) => !m.removed).map((m) => m.lngLat)).toContainEqual([26, 62])
    expect(h.markers.filter((m) => !m.removed).map((m) => m.lngLat)).not.toContainEqual([25, 61])
    const ac = { hex: 'x', callsign: 'c', lat: 60.1, lon: 24.1, alt_ft: 1, gs_kt: 1, track: 90, seen_s: 1 }
    await r.rerender({ aircraft: [ac] })
    const last = h.sources.traffic.setData.mock.calls.at(-1)![0]
    expect(last.features[0].geometry.coordinates).toEqual([24.1, 60.1])
    expect(h.constructed).toBe(1)
  })

  it('drops stale responses', async () => {
    let r1!: (v: unknown) => void, r2!: (v: unknown) => void
    vi.mocked(getLayer).mockImplementation(((name: string) =>
      name === 'airspace'
        ? new Promise((res) => { if (!r1) r1 = res; else r2 = res })
        : Promise.resolve({ type: 'FeatureCollection', features: [] })) as never)
    render(MapView, props())
    h.handlers.load()
    vi.advanceTimersByTime(400)
    h.handlers.moveend()
    vi.advanceTimersByTime(400)
    r2(fc('new')); await vi.advanceTimersByTimeAsync(0)
    r1(fc('old')); await vi.advanceTimersByTimeAsync(0)
    const calls = h.sources.airspace.setData.mock.calls.map((c) => c[0].features[0]?.properties.n)
    expect(calls).toEqual(['new'])
    vi.mocked(getLayer).mockImplementation((async () => ({ type: 'FeatureCollection', features: [] })) as never)
  })

  it('cleanup removes map and clears pending timer', () => {
    const p = props()
    const r = render(MapView, p)
    h.handlers.load()
    h.handlers.moveend()
    const remove = h.mapRemove
    r.unmount()
    expect(remove).toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(p.onBoundsChange).not.toHaveBeenCalled()
  })

  it('clears density source when density is skipped', () => {
    h.zoom = 10
    render(MapView, props())
    h.handlers.load(); h.handlers.moveend()
    vi.advanceTimersByTime(400)
    expect(h.sources.density.setData).toHaveBeenCalledWith({ type: 'FeatureCollection', features: [] })
  })

  it('applies filters on load and updates them on profileMax/settings change without re-creating the map', async () => {
    const p = props()
    const { rerender } = render(MapView, p)
    h.handlers.load()
    await tick()
    const created = h.constructed
    expect(JSON.stringify(h.filters['airspace-line'])).not.toContain('floor_m') // max null: no floor hiding
    await rerender({ ...p, profileMax: 120 })
    await tick()
    expect(JSON.stringify(h.filters['airspace-line'])).toContain('"<=",["coalesce",["get","floor_m"],0],120')
    await rerender({ ...p, profileMax: 25 })
    await tick()
    expect(JSON.stringify(h.filters['airspace-line'])).toContain('"<=",["coalesce",["get","floor_m"],0],25')
    await rerender({ ...p, profileMax: 120 })
    await tick()
    await rerender({ ...p, profileMax: 120, settings: { ...DEFAULT_LAYER_SETTINGS, traffic: false } })
    await tick()
    expect(h.layout['traffic-plane:visibility']).toBe('none')
    expect(h.constructed).toBe(created)
  })

  it('flattens floor props on airspace data', async () => {
    vi.mocked(getLayer).mockImplementation(async (n: string) => ({
      type: 'FeatureCollection',
      features: n === 'airspace' ? [{ type: 'Feature', geometry: null, properties: { kind: 'CTR', floor: { value_m: 50, ref: 'AGL' } } }] : [],
    }) as never)
    render(MapView, props())
    h.handlers.load()
    await vi.advanceTimersByTimeAsync(400)
    const arg = h.sources.airspace.setData.mock.calls.at(-1)![0]
    expect(arg.features[0].properties).toMatchObject({ floor_m: 50, floor_ref: 'AGL' })
  })

  it('the focused announcement is highlighted, and the highlight follows the prop', async () => {
    const p = { ...props(), focusedAnnouncement: 'ann-7' }
    const { rerender } = render(MapView, p)
    h.handlers.load()
    await tick()
    expect(JSON.stringify(h.filters['announcements-focus'])).toContain('"ann-7"')
    expect(JSON.stringify(h.filters['announcements-focus-line'])).toContain('"ann-7"')
    await rerender({ ...p, focusedAnnouncement: null })
    await tick()
    expect(JSON.stringify(h.filters['announcements-focus'])).not.toContain('ann-7')
  })
  it('map credits: one non-compact line (no ⓘ button), no disclaimer in it', () => {
    render(MapView, props())
    expect(h.attrOpts).toEqual({ compact: false })
    expect(h.controls).toHaveLength(1)
  })

  it('updates the edges source from origin + edges', async () => {
    const e = { name: 'Z', kind: 'P', distance_m: 850, bearing: 'N', inside: false, point: [25.1, 60.3] as [number, number] }
    const r = render(MapView, { ...props(), edgeOrigin: { lat: 60.2, lon: 25 }, edges: [e] })
    h.handlers.load(); await tick()
    const calls = h.sources.edges.setData.mock.calls
    expect(calls.at(-1)![0].features[0].properties.label).toBe('850 m')
    await r.rerender({ ...props(), edgeOrigin: { lat: 60.2, lon: 25 }, edges: [] })
    expect(h.sources.edges.setData.mock.calls.at(-1)![0].features).toEqual([])
  })

  // --- toimintailmoitus circle ---
  it('circle prop draws the flight-circle source around edgeOrigin; null clears it', async () => {
    const p = { ...props(), edgeOrigin: { lat: 62, lon: 25 }, circle: { radiusM: 1000, verdict: 'tarkista' as const } }
    const r = render(MapView, p)
    h.handlers.load(); await tick()
    const last = () => h.sources['flight-circle'].setData.mock.calls.at(-1)![0]
    expect(last().features).toHaveLength(1)
    expect(last().features[0].properties.colour).toBe('#facc15')
    await r.rerender({ ...p, circle: null })
    expect(last().features).toEqual([])
  })

  it('hideCheckPin: no orange marker while set (an announcement sheet open on the checked point); back when cleared', async () => {
    const r = render(MapView, { ...props(), checkPoint: { lat: 62, lon: 25 }, hideCheckPin: true })
    h.handlers.load(); await tick()
    const pins = () => h.markerEls.filter((e) => e.classList.contains('check-pin')).length
    // every marker here has an element, so markers[i] is markerEls[i]
    const live = () => h.markerEls.filter((e, i) => e.classList.contains('check-pin') && !h.markers[i].removed).length
    expect(pins()).toBe(0)
    await r.rerender({ ...props(), checkPoint: { lat: 62, lon: 25 }, hideCheckPin: false })
    expect(pins()).toBe(1)
    await r.rerender({ ...props(), checkPoint: { lat: 62, lon: 25 }, hideCheckPin: true })
    expect(live()).toBe(0)
  })

  it('dragging from the check pin calls onCircleDraw with the radius, done on release', async () => {
    const onCircleDraw = vi.fn()
    const onTap = vi.fn()
    render(MapView, { ...props(), onTap, checkPoint: { lat: 62, lon: 25 }, edgeOrigin: { lat: 62, lon: 25 }, onCircleDraw })
    h.handlers.load(); await tick()
    const pin = h.markerEls.find((e) => e.classList.contains('check-pin'))!
    const ev = (t: string, y: number) => new MouseEvent(t, { clientX: 0, clientY: y, bubbles: true })
    pin.dispatchEvent(ev('pointerdown', 0))
    window.dispatchEvent(ev('pointermove', 133))
    expect(onCircleDraw).toHaveBeenLastCalledWith(1300, false)
    await tick()
    expect(document.querySelector('[data-testid="circle-label"]')?.textContent).toBe('1,3 km')
    window.dispatchEvent(ev('pointerup', 133))
    expect(onCircleDraw).toHaveBeenLastCalledWith(1300, true)
    await tick()
    expect(document.querySelector('[data-testid="circle-label"]')).toBeNull()
    // a press without a drag is the map tap it always was
    pin.dispatchEvent(ev('pointerdown', 0))
    window.dispatchEvent(ev('pointerup', 0))
    expect(onTap).toHaveBeenCalledWith(62, 25)
  })

  it('a GPS fix arriving mid-drag does not break drawing from the GPS dot', async () => {
    const onCircleDraw = vi.fn()
    const p = { ...props(), position: { lat: 62, lon: 25 }, edgeOrigin: { lat: 62, lon: 25 }, onCircleDraw }
    const r = render(MapView, p)
    h.handlers.load(); await tick()
    const dots = () => h.markerEls.filter((e) => e.classList.contains('me-dot'))
    const dotEl = dots().at(-1)!
    const ev = (t: string, y: number) => new MouseEvent(t, { clientX: 0, clientY: y, bubbles: true })
    dotEl.dispatchEvent(ev('pointerdown', 0))
    window.dispatchEvent(ev('pointermove', 50))
    await r.rerender({ ...p, position: { lat: 62.00001, lon: 25 }, edgeOrigin: { lat: 62.00001, lon: 25 } })
    await tick()
    expect(dots()).toHaveLength(1) // moved, not rebuilt
    window.dispatchEvent(ev('pointermove', 133))
    window.dispatchEvent(ev('pointerup', 133))
    expect(onCircleDraw).toHaveBeenLastCalledWith(expect.any(Number), true)
  })

  // --- A3 areas ---
  it('fetches the landuse layer only while showLanduse is on', async () => {
    const p = { ...props(), showLanduse: true }
    render(MapView, p)
    h.handlers.load()
    h.handlers.moveend()
    vi.advanceTimersByTime(400)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).toContain('landuse')
  })
  it('not fetched without it', () => {
    render(MapView, props())
    h.handlers.load()
    h.handlers.moveend()
    vi.advanceTimersByTime(400)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).not.toContain('landuse')
  })

  it('starts with the given base style and swaps it once when it changes, re-adding our layers and data', async () => {
    const p = { ...props(), mapStyle: 'street-a', aircraft: [{ icao24: 'x', lat: 60, lon: 24 } as never] }
    const r = render(MapView, p)
    expect(h.ctorStyle).toBe('street-a')
    h.handlers.load()
    vi.advanceTimersByTime(400)
    await tick()
    vi.mocked(getLayer).mockClear()
    await r.rerender({ ...p, mapStyle: 'topo-b' })
    await tick()
    expect(h.styles).toEqual(['topo-b'])
    expect(h.sources).toEqual({}) // the old style's sources are gone until the new style loads
    h.handlers['style.load']()
    await tick()
    expect(Object.keys(h.sources)).toContain('traffic')
    expect(h.sources.traffic.setData).toHaveBeenCalled() // traffic re-drawn without waiting for new data
    vi.advanceTimersByTime(400)
    expect(vi.mocked(getLayer).mock.calls.map((c) => c[0])).toContain('uas') // fetched layers re-drawn
    await r.rerender({ ...p, mapStyle: 'topo-b' })
    await tick()
    expect(h.styles).toEqual(['topo-b']) // same style: no swap
  })

  it('a base style that fails to load (offline): falls back to a blank style and brings our layers back', async () => {
    const p = { ...props(), mapStyle: 'street-a' }
    const r = render(MapView, p)
    h.handlers.load()
    await tick()
    await r.rerender({ ...p, mapStyle: 'street-b' })
    await tick()
    h.handlers.error({ error: new Error('Failed to fetch') }) // style error: no sourceId
    expect(h.styles).toHaveLength(2)
    expect((h.styles[1] as { sources: object }).sources).toEqual({})
    h.handlers['style.load']()
    await tick()
    expect(Object.keys(h.sources)).toContain('uas')
  })

  it('the first style failing before load also falls back', async () => {
    render(MapView, { ...props(), mapStyle: 'street-a' })
    h.handlers.error({ error: new Error('Failed to fetch') })
    expect((h.styles[0] as { sources: object }).sources).toEqual({})
    h.handlers['style.load']()
    await tick()
    expect(Object.keys(h.sources)).toContain('uas')
  })

  it('tile errors and errors once the layers are up do not swap the style', async () => {
    render(MapView, { ...props(), mapStyle: 'street-a' })
    h.handlers.error({ sourceId: 'density', error: new Error('x') })
    h.handlers.load()
    await tick()
    h.handlers.error({ error: new Error('glyphs') })
    expect(h.styles).toEqual([])
  })

  it('the MML server refusing the key reports it (once) so the app can go back to the street map', async () => {
    const onBaseMapError = vi.fn()
    render(MapView, { ...props(), mapStyle: 'topo', onBaseMapError })
    h.handlers.load()
    await tick()
    h.handlers.error({ sourceId: 'mml', error: { status: 401, message: 'Unauthorized' } })
    h.handlers.error({ sourceId: 'mml', error: { status: 401, message: 'Unauthorized' } })
    h.handlers.error({ sourceId: 'mml', error: { status: 404, message: 'no tile here' } })
    expect(onBaseMapError).toHaveBeenCalledTimes(1)
  })

  it('density shading and the focus outline are dark on a light base map, white on a dark one', async () => {
    const p = { ...props(), lightMap: false }
    const r = render(MapView, p)
    h.handlers.load()
    await tick()
    expect(h.paint['density-fill:fill-color']).toBe('#ffffff')
    await r.rerender({ ...p, lightMap: true })
    await tick()
    expect(h.paint['density-fill:fill-color']).toBe('#1f2937')
    expect(h.paint['announcements-focus-line:line-color']).toBe('#1f2937')
    // the whole light palette: zones and power lines in deep shades, dark labels
    expect(JSON.stringify(h.paint['uas-line:line-color'])).toContain('#ea580c')
    expect(h.paint['powerlines-line:line-color']).toBe('#ca8a04')
    expect(h.paint['aerodromes-label:text-color']).toBe('#111827')
    await r.rerender({ ...p, lightMap: false })
    await tick()
    expect(JSON.stringify(h.paint['uas-line:line-color'])).toContain('#fdba74')
    expect(h.paint['aerodromes-label:text-color']).toBe('#ffffff')
  })
})
