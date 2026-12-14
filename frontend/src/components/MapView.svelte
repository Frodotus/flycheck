<script lang="ts">
  import { fillMissingImage } from '../lib/missingImage'
  import { Map as GlMap, Marker as GlMarker, AttributionControl, setWorkerUrl } from 'maplibre-gl'
  import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
  import type { Map as MlMap, Marker, StyleSpecification } from 'maplibre-gl'
  import 'maplibre-gl/dist/maplibre-gl.css'
  import { onMount, untrack } from 'svelte'
  import { lang } from '../lib/i18n'
  import { fadeAttribution } from '../lib/attribution'
  import { attachRadiusDrag, formatRadius } from '../lib/circle'
  import { getLayer, onDataChange } from '../lib/local/app'
  import type { Aircraft, Edge, LayerName, Verdict } from '../lib/types'
  import {
    ANNOUNCEMENT_COLOUR, ART16_IMAGE, NO_PHOTO_IMAGE, OBSTACLE_COLOUR, OBSTACLE_LIT_COLOUR, DRONE_IMAGE, MAP_STYLE, announcementFocusFilter, PLANE_IMAGE, SOURCES, allLayers, flightCircle, onLightMap,
    announcementCollection, edgeCollection, flattenFloor, flattenTemporary, layersToFetch, sourceSpecs,
  } from '../lib/layers'
  import { layerFilters, layerVisibility } from '../lib/layerFilter'
  import { art16Image, droneImage } from '../lib/droneIcon'
  import { noPhotoImage } from '../lib/noPhotoIcon'
  import { OBSTACLE_KINDS, obstacleImage, obstacleImageId } from '../lib/obstacleIcons'
  import { AERODROME_KINDS, aerodromeImage } from '../lib/aerodromeIcons'
  import { BLANK_STYLE } from '../lib/basemap'
  import type { MapItem } from '../lib/mapItem'
  import { DEFAULT_LAYER_SETTINGS, type LayerSettings } from '../lib/layerSettings'

  type Bbox = [number, number, number, number]
  type LatLon = { lat: number; lon: number }
  let {
    position = null, initialView = null, checkPoint = null, aircraft = [], settings = DEFAULT_LAYER_SETTINGS, profileMax = null, edgeOrigin = null, edges = [], showLanduse = false, focusedAnnouncement = null, hideCheckPin = false, mapStyle = MAP_STYLE, lightMap = false, circle = null, onCircleDraw, onBaseMapError, onTap, onBoundsChange, onAnnouncementClick, onItemClick,
  }: {
    position?: LatLon | null
    /** Opening view from a shared link (centre, optional zoom); the first GPS fix does not move it. */
    initialView?: { lat: number; lon: number; zoom: number | null } | null
    checkPoint?: LatLon | null
    aircraft?: Aircraft[]
    settings?: LayerSettings
    /** Profile max altitude (m AGL); null = unknown, no floor hiding. */
    profileMax?: number | null
    /** Checked point (gps or tapped) the edge lines start from. */
    edgeOrigin?: LatLon | null
    edges?: Edge[]
    /** Draw (and fetch) the A3 150 m areas: an A3 category is selected. */
    showLanduse?: boolean
    onTap: (lat: number, lon: number) => void
    onBoundsChange?: (bbox: Bbox, zoom: number) => void
    onAnnouncementClick?: (props: Record<string, unknown>) => void
    /** A plane, obstacle or airfield was tapped. */
    onItemClick?: (item: MapItem) => void
    /** id of the announcement whose popup is open: highlighted on the map */
    focusedAnnouncement?: string | null
    /** hide the orange check marker (an announcement's sheet is open on the checked point) */
    hideCheckPin?: boolean
    /** Base map style (URL or inline style); a change swaps it under our layers. */
    mapStyle?: string | StyleSpecification
    /** The base map is light: overlays drawn in white switch to dark. */
    lightMap?: boolean
    /** The base map's tile server refused us (MML key invalid or revoked). */
    onBaseMapError?: () => void
    /** Toimintailmoitus circle around edgeOrigin (verdict null: not checked yet / failed). */
    circle?: { radiusM: number; verdict: Verdict | null } | null
    /** Dragging from the location marker: the radius (m, rounded), done on release. */
    onCircleDraw?: (radiusM: number, done: boolean) => void
  } = $props()

  let el: HTMLDivElement
  let map: MlMap | undefined
  let ready = $state(false)
  let meMarker: Marker | undefined
  let checkMarker: Marker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let centred = false

  const DRONE_PX = 20 // CSS px on the map
  const TAP_PX = 10
  const LINK_ZOOM = 13
  /** Tappable map symbols, most important first. */
  const CLICKABLE = [
    ['announcements-point', 'announcement'], ['traffic-plane', 'aircraft'],
    ['obstacles-point', 'obstacle'], ['aerodromes-icon', 'aerodrome'],
  ] as const
  const ART16_PX = 22
  const NO_PHOTO_PX = 18
  const OBSTACLE_PX = 18
  const AERODROME_PX = 18
  const EMPTY = { type: 'FeatureCollection' as const, features: [] }

  function planeImage() {
    const s = 32
    const c = document.createElement('canvas')
    c.width = c.height = s
    const g = c.getContext('2d')
    if (!g) return null
    g.fillStyle = '#e8ecf1'; g.strokeStyle = '#000'; g.lineWidth = 1.5
    g.beginPath() // simple plane silhouette pointing north
    g.moveTo(16, 2); g.lineTo(19, 13); g.lineTo(30, 20); g.lineTo(30, 23); g.lineTo(19, 20)
    g.lineTo(18, 28); g.lineTo(22, 30); g.lineTo(22, 31); g.lineTo(10, 31); g.lineTo(10, 30)
    g.lineTo(14, 28); g.lineTo(13, 20); g.lineTo(2, 23); g.lineTo(2, 20); g.lineTo(13, 13)
    g.closePath(); g.fill(); g.stroke()
    return g.getImageData(0, 0, s, s)
  }

  function dot(cls: string) {
    const d = document.createElement('div')
    d.className = cls
    return d
  }

  function setupLayers(m: MlMap) {
    if (ready) return // the first style.load and load both arrive
    for (const [id, spec] of Object.entries(sourceSpecs())) m.addSource(id, spec)
    const img = planeImage()
    if (img && !m.hasImage(PLANE_IMAGE)) m.addImage(PLANE_IMAGE, img)
    const drone = droneImage(DRONE_PX * 2, ANNOUNCEMENT_COLOUR)
    if (drone && !m.hasImage(DRONE_IMAGE)) m.addImage(DRONE_IMAGE, drone, { pixelRatio: 2 })
    const art16 = art16Image(ART16_PX * 2, ANNOUNCEMENT_COLOUR)
    if (art16 && !m.hasImage(ART16_IMAGE)) m.addImage(ART16_IMAGE, art16, { pixelRatio: 2 })
    const noPhoto = noPhotoImage(NO_PHOTO_PX * 2)
    if (noPhoto && !m.hasImage(NO_PHOTO_IMAGE)) m.addImage(NO_PHOTO_IMAGE, noPhoto, { pixelRatio: 2 })
    for (const kind of OBSTACLE_KINDS)
      for (const [lit, colour] of [[false, OBSTACLE_COLOUR], [true, OBSTACLE_LIT_COLOUR]] as const) {
        const id = obstacleImageId(kind, lit), im = obstacleImage(kind, OBSTACLE_PX * 2, colour)
        if (im && !m.hasImage(id)) m.addImage(id, im, { pixelRatio: 2 })
      }
    for (const kind of AERODROME_KINDS) {
      const id = `aerodrome-${kind}`, im = aerodromeImage(kind, AERODROME_PX * 2)
      if (im && !m.hasImage(id)) m.addImage(id, im, { pixelRatio: 2 })
    }
    for (const l of allLayers()) m.addLayer(l)
    ready = true
  }

  function setData(id: string, data: unknown) {
    const src = map?.getSource(id) as { setData?: (d: unknown) => void } | undefined
    src?.setData?.(data)
  }

  function currentBbox(m: MlMap): Bbox {
    const b = m.getBounds()
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
  }

  /** Layers whose last fetch failed (not drawable then): fetched again on any data notification. */
  const failed = new Set<LayerName>()
  /** Per-layer request numbers: a newer fetch of a layer supersedes an older one. */
  const layerSeq = new Map<LayerName, number>()
  /** Layers drawn from the Flyk feeds (airspace: TSA reservation status). */
  const FEED_LAYERS: LayerName[] = ['temporary', 'announcements', 'airspace']

  async function reload(m: MlMap, only: Set<LayerName> | null = null) {
    const bbox = currentBbox(m), zoom = m.getZoom()
    if (!only) onBoundsChange?.(bbox, zoom)
    let names: LayerName[] = layersToFetch(bbox, zoom, { landuse: settings.landuse && (showLanduse || settings.showAll) })
    if (!only) {
      // zoomed out / too wide / not shown: drop stale data of the capped layers
      for (const id of ['density', 'obstacles', 'powerlines', 'landuse'] as const) {
        if (!names.includes(id)) setData(id, EMPTY)
      }
    } else {
      names = names.filter((n) => only.has(n))
    }
    await Promise.all(names.map(async (n) => {
      const mine = (layerSeq.get(n) ?? 0) + 1
      layerSeq.set(n, mine)
      try {
        const fc = await getLayer(n, bbox)
        if (mine !== layerSeq.get(n)) return // superseded by a newer move / notification
        failed.delete(n)
        setData(n, n === 'announcements' ? announcementCollection(fc)
          : n === 'airspace' || n === 'uas' ? flattenFloor(fc)
          : n === 'temporary' ? flattenTemporary(fc) : fc)
      } catch {
        // not drawable now (data not loaded, bbox too wide): silent, the layer stays as is
        if (mine === layerSeq.get(n)) failed.add(n)
      }
    }))
  }

  /** null = every layer (a move, new static data); else only these (a feed change). */
  let pending: Set<LayerName> | null | undefined
  function scheduleReload(only: LayerName[] | null = null) {
    clearTimeout(timer)
    pending = only === null || pending === null ? null : new Set([...(pending ?? []), ...only])
    timer = setTimeout(() => {
      const what = pending
      pending = undefined
      if (map) void reload(map, what ?? null)
    }, 400)
  }

  onMount(() => {
    // MapLibre 6 builds its worker file name at runtime, so Vite never emits it; point at it explicitly.
    setWorkerUrl(workerUrl)
    const m = new GlMap({
      container: el, style: mapStyle,
      center: initialView ? [initialView.lon, initialView.lat] : [position?.lon ?? 25.0, position?.lat ?? 60.2],
      zoom: initialView ? initialView.zoom ?? LINK_ZOOM : 12,
      attributionControl: false,
    })
    map = m
    appliedStyle = styleKey(mapStyle)
    centred = !!position || !!initialView
    // map credits: one line, shown on load, faded on the first touch/scroll or after 5 s (OSMF guidelines)
    m.addControl(new AttributionControl({ compact: false }))
    const stopFade = fadeAttribution(m.getContainer())
    m.on('load', () => { setupLayers(m); scheduleReload() })
    m.on('error', (ev) => {
      const e = ev as unknown as { sourceId?: string; error?: { status?: number } }
      if (e.sourceId === 'mml' && (e.error?.status === 401 || e.error?.status === 403)) {
        if (!keyRefused) { keyRefused = true; onBaseMapError?.() }
        return
      }
      // the base style itself failed (offline, tile host down): without a style our layers never come
      // back, so load a blank one and draw them on it; tile errors (sourceId) are not style failures
      if (e.sourceId || ready) return
      m.setStyle(BLANK_STYLE, { diff: false })
      m.once('style.load', () => { setupLayers(m); scheduleReload() })
    })
    m.on('moveend', () => scheduleReload())
    m.setMissingStyleImageResolver((id) => fillMissingImage(m, id))
    m.on('click', (e: { lngLat: { lat: number; lng: number }; point: { x: number; y: number } }) => {
      // a finger is not a pixel: anything drawn within TAP_PX of the tap counts, the most important first
      const layers = CLICKABLE.map(([id]) => id).filter((id) => m.getLayer(id))
      const { x, y } = e.point
      const hits = layers.length
        ? m.queryRenderedFeatures([[x - TAP_PX, y - TAP_PX], [x + TAP_PX, y + TAP_PX]] as never, { layers })
        : []
      for (const [id, kind] of CLICKABLE) {
        const f = hits.find((h) => h.layer?.id === id)
        if (!f) continue
        const props = (f.properties ?? {}) as Record<string, unknown>
        if (kind === 'announcement' && onAnnouncementClick) return onAnnouncementClick(props)
        if (kind !== 'announcement' && onItemClick) return onItemClick({ kind, props })
      }
      onTap(e.lngLat.lat, e.lngLat.lng)
    })
    // layers that could not be drawn for want of data (slow first open, new version) are fetched
    // again as soon as the data is in, not only on the next pan; a feed change re-draws the feed
    // layers (a map left alone still shows the current temporary areas and announcements)
    const offData = onDataChange((what) => {
      if (!ready) return
      scheduleReload(what === 'feeds' ? [...FEED_LAYERS, ...failed] : null)
    })
    return () => { stopFade(); offData(); clearTimeout(timer); meMarker?.remove(); checkMarker?.remove(); m.remove(); map = undefined }
  })

  let appliedStyle = ''
  let keyRefused = false // reported once per base map
  const styleKey = (st: string | StyleSpecification) => typeof st === 'string' ? st : JSON.stringify(st)

  // a new base map: swap the style, then put our sources, images and layers back with their data
  $effect(() => {
    const st = mapStyle, key = styleKey(st)
    if (!map || key === appliedStyle) return
    appliedStyle = key
    keyRefused = false
    const m = map
    ready = false // filters, traffic and edges effects run again once the layers are back
    m.setStyle(st, { diff: false })
    m.once('style.load', () => { setupLayers(m); scheduleReload() })
  })

  $effect(() => {
    // centre once on the first GPS fix arriving after mount; later moves don't recentre
    if (map && position && !centred) {
      centred = true
      map.easeTo({ center: [position.lon, position.lat] })
    }
  })

  // Toimintailmoitus circle: press the marker of the checked point and drag outwards. Only the marker the
  // check is centred on draws (in point mode the GPS dot is not the centre).
  let dragLabel = $state<{ x: number; y: number; text: string } | null>(null)
  function clientToLatLon(x: number, y: number) {
    const r = el.getBoundingClientRect()
    const ll = map!.unproject([x - r.left, y - r.top])
    return { lat: ll.lat, lon: ll.lng }
  }
  function radiusDrag(marker: HTMLElement): () => void {
    let lastXY = { x: 0, y: 0 }
    const track = (e: PointerEvent) => { lastXY = { x: e.clientX, y: e.clientY } }
    window.addEventListener('pointermove', track)
    const detach = attachRadiusDrag(marker, {
      centre: () => edgeOrigin,
      toLatLon: clientToLatLon,
      onRadius: (m) => {
        dragLabel = { ...lastXY, text: formatRadius(m, $lang) }
        onCircleDraw?.(m, false)
      },
      onEnd: (m) => { dragLabel = null; onCircleDraw?.(m, true) },
      onTap: (x, y) => { const ll = clientToLatLon(x, y); onTap(ll.lat, ll.lon) },
    })
    return () => { window.removeEventListener('pointermove', track); detach(); dragLabel = null }
  }

  // the GPS dot is built once (GPS fixes arrive every second or so and would end a drag in progress):
  // its existence and its draggability follow these booleans; fixes only move it
  const hasPosition = $derived(position != null)
  const gpsCentred = $derived(checkPoint == null)
  $effect(() => {
    if (!map) return
    meMarker?.remove(); meMarker = undefined
    if (!hasPosition) return
    const at = untrack(() => position!)
    const elm = dot('me-dot')
    meMarker = new GlMarker({ element: elm }).setLngLat([at.lon, at.lat]).addTo(map)
    if (gpsCentred) return radiusDrag(elm)
  })
  $effect(() => {
    if (position) meMarker?.setLngLat([position.lon, position.lat])
  })

  $effect(() => {
    if (!map) return
    checkMarker?.remove(); checkMarker = undefined
    if (!checkPoint || hideCheckPin) return
    const elm = dot('check-pin')
    checkMarker = new GlMarker({ element: elm }).setLngLat([checkPoint.lon, checkPoint.lat]).addTo(map)
    return radiusDrag(elm)
  })

  $effect(() => {
    if (!ready) return
    setData(SOURCES.circle, circle && edgeOrigin
      ? flightCircle(edgeOrigin.lon, edgeOrigin.lat, circle.radiusM, circle.verdict)
      : { type: 'FeatureCollection', features: [] })
  })

  // selecting / leaving an A3 category: fetch (or drop) the areas for the current view
  let lastLanduse = false
  $effect(() => {
    const on = showLanduse
    if (on !== lastLanduse && ready && map) { lastLanduse = on; scheduleReload() }
  })

  $effect(() => {
    if (!ready || !map) return
    const f = announcementFocusFilter(focusedAnnouncement)
    map.setFilter('announcements-focus', f.point as never)
    map.setFilter('announcements-focus-line', f.line as never)
  })

  // pastel overlays and white labels vanish on a light base map: switch the whole palette
  $effect(() => {
    if (!ready || !map) return
    const m = map
    for (const l of lightMap ? onLightMap(allLayers()) : allLayers()) {
      for (const [k, v] of Object.entries((l as { paint?: Record<string, unknown> }).paint ?? {})) {
        m.setPaintProperty(l.id, k as never, v as never)
      }
    }
  })

  // filters/visibility follow settings and profile max without re-creating the map
  $effect(() => {
    if (!ready || !map) return
    const m = map
    for (const [id, f] of Object.entries(layerFilters(settings, profileMax))) m.setFilter(id, f as never)
    for (const [id, on] of Object.entries(layerVisibility(settings, showLanduse))) {
      m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
    }
  })

  $effect(() => {
    if (!ready) return
    setData(SOURCES.traffic, {
      type: 'FeatureCollection',
      features: aircraft.map((a) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { ...a },
      })),
    })
  })

  $effect(() => {
    if (!ready) return
    setData(SOURCES.edges, edgeCollection(edgeOrigin, edges, $lang))
  })

  /** Move to a linked point (a new #lat,lon link while the app is open). */
  export function showPoint(lat: number, lon: number, zoom: number | null = null) {
    map?.easeTo({ center: [lon, lat], zoom: zoom ?? LINK_ZOOM })
  }

  /** Re-centre on own position (locate button). */
  export function recenter() {
    if (map && position) map.easeTo({ center: [position.lon, position.lat] })
  }
</script>

<div class="map" bind:this={el}></div>
{#if dragLabel}
  <div class="circle-label" data-testid="circle-label" style="left: {dragLabel.x}px; top: {dragLabel.y}px">{dragLabel.text}</div>
{/if}

<style>
  .map { position: absolute; inset: 0; }
  :global(.me-dot) {
    width: 16px; height: 16px; border-radius: 50%; background: #3b82f6;
    border: 3px solid #fff; box-shadow: 0 0 0 8px rgba(59, 130, 246, 0.25);
  }
  :global(.check-pin) {
    width: 18px; height: 18px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg);
    background: #f97316; border: 2px solid #fff; box-shadow: 0 1px 4px #000;
  }
  /* finger-sized press target for drawing the circle; the dot looks the same */
  :global(.me-dot), :global(.check-pin) { touch-action: none; cursor: crosshair; }
  :global(.me-dot)::before, :global(.check-pin)::before {
    content: ''; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; transform: translate(-50%, -50%);
  }
  .circle-label {
    position: fixed; z-index: 8; transform: translate(14px, -130%); pointer-events: none;
    padding: 3px 8px; border-radius: 8px; font-size: 14px; font-weight: 700;
    background: var(--glass-strong); color: var(--fg); border: 1px solid var(--line-strong);
  }
</style>
