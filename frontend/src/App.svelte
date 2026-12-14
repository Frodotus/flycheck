<script lang="ts">
  import { onMount } from 'svelte'
  import MapView from './components/MapView.svelte'
  import CategoryPanel from './components/CategoryPanel.svelte'
  import CategorySheet from './components/CategorySheet.svelte'
  import AltitudeBar from './components/AltitudeBar.svelte'
  import DetailsSheet from './components/DetailsSheet.svelte'
  import AnnouncementPopup from './components/AnnouncementPopup.svelte'
  import ZonePopup from './components/ZonePopup.svelte'
  import MapItemPopup from './components/MapItemPopup.svelte'
  import type { MapItem } from './lib/mapItem'
  import LayerMenu from './components/LayerMenu.svelte'
  import MainMenu from './components/MainMenu.svelte'
  import UpdateBanner from './components/UpdateBanner.svelte'
  import type { Updater } from './lib/update'
  import { installer } from './lib/install'
  import { MML_KEY, availableBasemaps, prefs } from './lib/prefs'
  import { mapStyle } from './lib/basemap'
  import AboutSheet from './components/AboutSheet.svelte'
  import { AppState, detailsStatus, rowColor } from './lib/state.svelte'
  import { barHeight, zonesAt } from './lib/altitude'
  import type { ZoneBand } from './lib/types'
  import { disposeAppChecker, getLayer, onDataChange } from './lib/local/app'
  import { findAnnouncement } from './lib/linkedAnnouncement'
  import { T } from './lib/i18n'
  import { announcementPoint, linkHash, parseLocation, shareLocation } from './lib/shareLink'
  import { loadLayerSettings, saveLayerSettings, type LayerSettings } from './lib/layerSettings'

  /** The web build's new-version check (main.ts); absent in tests. */
  let { updater }: { updater?: Updater } = $props()
  // svelte-ignore state_referenced_locally (main.ts passes one updater for the app's lifetime)
  const needRefresh = updater?.needRefresh

  const app = new AppState()
  // A shared link (https://flycheck.fi/#61.01360,25.46500) opens the app on that point.
  const linked = typeof location === 'undefined' ? null : parseLocation(new URL(location.href))
  const LINK_PARAMS = ['lat', 'lon', 'lng', 'q', 'zoom', 'z']
  let map = $state<ReturnType<typeof MapView>>()
  let sheet = $state<'details' | 'layers' | 'categories' | 'menu' | 'about' | null>(null)
  let layers = $state<LayerSettings>(loadLayerSettings())
  function changeLayers(s: LayerSettings) {
    layers = s
    saveLayerSettings(s)
  }
  let announcement = $state<Record<string, unknown> | null>(null)
  let mapItem = $state<MapItem | null>(null)
  let zonePopup = $state<ZoneBand[] | null>(null)

  // The altitude bar and the map floor follow the selected row.
  const row = $derived(app.selectedRow)
  const multi = $derived(app.view.result)
  const profileMax = $derived(row?.nominal_max_m ?? 120)

  // The altitude bar shrinks so its top (✈︎, max marker) stays below the category panel; no room → hidden.
  let panelBottom = $state(0)
  let innerHeight = $state(0)
  let gauge = $state<HTMLElement>()
  const barH = $derived.by(() => {
    void innerHeight // re-measure on viewport changes
    return gauge ? barHeight(gauge.getBoundingClientRect().bottom, panelBottom, innerHeight) : null
  })

  // A shared announcement link: open its sheet once our own Flyk feed has it; else the place and a note.
  let linkSeq = 0
  async function openLinkedAnnouncement(id: string, lat: number, lon: number) {
    const mine = ++linkSeq
    const found = await findAnnouncement(id, lat, lon, { getLayer, onDataChange })
    if (mine !== linkSeq) return // another link followed
    if (!found) return say($T('ann.ended'))
    sheet = null; zonePopup = null; mapItem = null
    announcement = found
  }

  onMount(() => {
    app.start(linked ? { point: linked } : {})
    if (linked?.radiusM) app.setCircle(linked.radiusM, true)
    if (linked?.announcementId) void openLinkedAnnouncement(linked.announcementId, linked.lat, linked.lon)
    // Only the #hash changing (a link pasted or clicked while the app is open) reloads nothing: follow it here.
    const onHash = () => {
      const l = parseLocation(new URL(location.href))
      if (!l) return
      const p = app.mode === 'point' ? app.point : null
      if (l.announcementId) {
        announcement = null // a sheet from an earlier link or tap belongs elsewhere
        void openLinkedAnnouncement(l.announcementId, l.lat, l.lon)
        // the address bar keeps the point only (as on start-up)
        history.replaceState(history.state, '', location.pathname + location.search + linkHash(l.lat, l.lon, l.radiusM))
      }
      if (p && linkHash(p.lat, p.lon, app.circleRadius) === linkHash(l.lat, l.lon, l.radiusM)) return // already there (or our own address-bar update)
      mapItem = null
      app.tapPoint(l.lat, l.lon)
      if (l.radiusM) app.setCircle(l.radiusM, true)
      else app.clearCircle()
      map?.showPoint(l.lat, l.lon, l.zoom)
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      app.stop()
      disposeAppChecker()
    }
  })

  // The selected point is kept in the address bar (no history entries); GPS mode leaves no position there.
  $effect(() => {
    const p = app.mode === 'point' ? app.point : null
    const u = new URL(location.href)
    for (const k of LINK_PARAMS) u.searchParams.delete(k)
    u.hash = p ? linkHash(p.lat, p.lon, app.circleRadius) : ''
    const next = u.pathname + u.search + u.hash
    if (next !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', next)
  })

  let toast = $state<string | null>(null)
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function say(text: string) {
    toast = text
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (toast = null), 2500)
  }
  async function shareAt(at: { lat: number; lon: number; radiusM?: number | null }) {
    const r = await shareLocation(at, location.origin)
    if (r === 'copied') say($T('share.copied'))
    else if (r === 'failed') say($T('share.failed'))
  }
  function share() {
    const t = app.target
    if (t) void shareAt({ ...t, radiusM: app.circleRadius })
  }
  // an announcement is shared as a link to its centre with its Flyk id (never its contact)
  const announcementAt = $derived(announcement ? announcementPoint(announcement) : null)
  const pinUnderAnnouncement = $derived.by(() => {
    const p = app.mode === 'point' ? app.point : null
    return !!(p && announcementAt && linkHash(p.lat, p.lon) === linkHash(announcementAt.lat, announcementAt.lon))
  })

  function locate() {
    app.locate()
    map?.recenter()
  }
  const installState = installer.state
  const { theme, effective, basemap } = prefs
  const baseStyle = $derived(mapStyle($basemap, $effective, MML_KEY))
</script>

<svelte:window bind:innerHeight />

<MapView
  bind:this={map}
  initialView={linked}
  position={app.gps}
  checkPoint={app.mode === 'point' ? app.point : null}
  hideCheckPin={pinUnderAnnouncement}
  aircraft={app.aircraft}
  settings={layers}
  {profileMax}
  edgeOrigin={app.mode === 'point' ? app.point : app.gps}
  edges={row?.edges ?? []}
  showLanduse={row?.category === 'a3_c3'}
  onTap={(lat, lon) => { mapItem = null; app.tapPoint(lat, lon) }}
  focusedAnnouncement={announcement ? String(announcement.id) : null}
  mapStyle={baseStyle}
  lightMap={$basemap !== 'street' || $effective === 'light'}
  onBaseMapError={() => prefs.setBasemap('street')}
  onAnnouncementClick={(p) => { sheet = null; zonePopup = null; mapItem = null; announcement = p }}
  onItemClick={(it) => { sheet = null; zonePopup = null; announcement = null; mapItem = it }}
  circle={app.circleRadius !== null
    ? { radiusM: app.circleRadius, verdict: app.circleVerdict }
    : null}
  onCircleDraw={(r, done) => app.setCircle(r, done)}
/>
<CategoryPanel
  view={app.view}
  mode={app.mode}
  spotter={app.spotter}
  categories={app.categories}
  bind:bottom={panelBottom}
  selectedId={row?.category ?? null}
  onSelect={(id) => app.select(id)}
  onToggleSpotter={() => app.toggleSpotter()}
  onOpenDetails={() => (sheet = 'details')}
  onOpenCategories={() => (sheet = 'categories')}
  onOpenMenu={() => (sheet = 'menu')}
  onShare={app.target ? share : undefined}
  circle={app.circleRadius !== null
    ? { radiusM: app.circleRadius, result: app.circle, verdict: app.circleVerdict, failed: app.circleFailed, onRemove: () => app.clearCircle() }
    : null}
/>
<AltitudeBar
  maxAgl={row?.max_agl_m ?? null}
  traffic={!!multi?.traffic_near.length}
  color={row ? rowColor(row, app.view) : app.status.color}
  greyed={!!app.status.offline}
  zones={row?.zones ?? []}
  {profileMax}
  height={barH}
  bind:gauge
  onZoneClick={({ from, to }) => { sheet = null; announcement = null; mapItem = null; zonePopup = zonesAt(row?.zones ?? [], from, to) }}
/>
<button class="layers glass" type="button" aria-label={$T('app.layers')} onclick={() => (sheet = 'layers')}>
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linejoin="round">
    <path d="M12 3 3 8l9 5 9-5z" /><path d="m3 12 9 5 9-5" /><path d="m3 16 9 5 9-5" />
  </svg>
</button>
<button class="locate glass" type="button" aria-label={$T('app.locate')}
  class:active={app.mode === 'gps'} onclick={locate}>◎</button>

{#if sheet === 'details'}
  <DetailsSheet result={multi} {row} status={detailsStatus(row, app.view)} onClose={() => (sheet = null)} />
{:else if sheet === 'categories'}
  <CategorySheet selected={app.categories} onChange={(ids) => app.setCategories(ids)} onClose={() => (sheet = null)} />
{:else if sheet === 'layers'}
  <LayerMenu settings={layers} onChange={changeLayers} onClose={() => (sheet = null)}
    basemap={$basemap} basemaps={availableBasemaps(MML_KEY !== '')} onBasemap={(b) => prefs.setBasemap(b)} />
{:else if sheet === 'menu'}
  <MainMenu theme={$theme} onTheme={(t) => prefs.setTheme(t)} onClose={() => (sheet = null)} onAbout={() => (sheet = 'about')}
    install={$installState} onInstall={() => installer.install()} />
{:else if sheet === 'about'}
  <AboutSheet onClose={() => (sheet = null)} />
{/if}
{#if announcement}
  <AnnouncementPopup {announcement} onClose={() => (announcement = null)}
    onShare={announcementAt ? () => announcementAt && shareAt(announcementAt) : undefined} />
{/if}
{#if mapItem}
  <MapItemPopup item={mapItem} onClose={() => (mapItem = null)} />
{/if}
{#if zonePopup?.length}
  <ZonePopup zones={zonePopup} onClose={() => (zonePopup = null)} />
{/if}
{#if toast}<div class="toast glass" role="status">{toast}</div>{/if}
{#if needRefresh && $needRefresh}
  <UpdateBanner onUpdate={() => updater?.apply()} onDismiss={() => updater?.dismiss()} />
{/if}

<style>
  .toast {
    position: absolute; z-index: 30; left: 50%; transform: translateX(-50%);
    bottom: calc(120px + env(safe-area-inset-bottom));
    padding: 10px 16px; border-radius: 12px; font-weight: 600; pointer-events: none;
  }
  .locate {
    position: absolute; z-index: 5;
    right: calc(10px + env(safe-area-inset-right));
    bottom: calc(20px + env(safe-area-inset-bottom));
    width: 52px; height: 52px; border-radius: 14px; font-size: 22px;
    color: var(--muted); cursor: pointer; display: flex; align-items: center; justify-content: center;
  }
  .layers {
    position: absolute; z-index: 5;
    right: calc(70px + env(safe-area-inset-right)); /* beside the locate button: the altitude bar sits above it */
    bottom: calc(20px + env(safe-area-inset-bottom));
    width: 52px; height: 52px; border-radius: 14px; color: var(--muted); cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  .locate.active { color: var(--accent); }
</style>
