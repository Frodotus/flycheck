<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { onMount } from 'svelte'
  import { T } from '../lib/i18n'
  import type { MapItem } from '../lib/mapItem'

  let { item, onClose }: { item: MapItem; onClose: () => void } = $props()

  const p = $derived(item.props)
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const dash = '–'
  /** "HELSINKI MALMI" → "Helsinki Malmi" (the data is in capitals). */
  const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase())
  const has = (key: string) => $T(key) !== key

  const alt = $derived(num(p.alt_ft))
  const gs = $derived(num(p.gs_kt))
  const trk = $derived(num(p.track))
  // The data age counts up while the popup is open (seen_at_ms: when the position was current).
  let now = $state(Date.now())
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })
  const seen = $derived.by(() => {
    const at = num(p.seen_at_ms)
    return at != null ? Math.max(0, (now - at) / 1000) : num(p.seen_s)
  })
  function ago(s: number): string {
    const n = Math.round(s)
    return n < 60 ? $T('item.secondsAgo', { n }) : $T('item.minutesAgo', { m: Math.floor(n / 60), n: n % 60 })
  }
  const hex = $derived(str(p.hex).toLowerCase())

  const title = $derived.by(() => {
    if (item.kind === 'aircraft') return str(p.callsign) || hex.toUpperCase() || $T('item.aircraft')
    if (item.kind === 'obstacle') return has(`item.obstacleType.${p.type}`) ? $T(`item.obstacleType.${p.type}`) : $T('item.obstacle')
    return titleCase(str(p.name)) || str(p.icao) || $T('item.aerodrome')
  })
</script>

<Sheet title={title} {onClose}>
  <h2>{title}</h2>
  <div class="muted">{$T(`item.${item.kind}`)}</div>
  <dl class="kv">
    {#if item.kind === 'aircraft'}
      <dt>{$T('item.altitude')}</dt><dd>{alt == null ? dash : `${Math.round(alt * 0.3048)} m (${Math.round(alt)} ft)`}</dd>
      <dt>{$T('item.speed')}</dt><dd>{gs == null ? dash : `${Math.round(gs)} kt (${Math.round(gs * 1.852)} km/h)`}</dd>
      <dt>{$T('item.track')}</dt><dd>{trk == null ? dash : `${String(Math.round(trk) % 360).padStart(3, '0')}°`}</dd>
      <dt>{$T('item.seen')}</dt><dd>{seen == null ? dash : ago(seen)}</dd>
      <dt>{$T('item.hex')}</dt><dd>{hex ? hex.toUpperCase() : dash}</dd>
    {:else if item.kind === 'obstacle'}
      <dt>{$T('item.heightAgl')}</dt><dd>{num(p.height_agl_m) == null ? dash : `${Math.round(num(p.height_agl_m)!)} m`}</dd>
      <dt>{$T('item.topMsl')}</dt><dd>{num(p.elev_msl_m) == null ? dash : `${Math.round(num(p.elev_msl_m)!)} m MSL`}</dd>
      <dt>{$T('item.lit')}</dt><dd>{p.lit === true ? $T('item.yes') : p.lit === false ? $T('item.no') : dash}</dd>
      <dt>{$T('item.id')}</dt><dd>{str(p.id) || dash}</dd>
      <dt>{$T('zone.source')}</dt><dd>Fintraffic (AIS)</dd>
    {:else}
      <dt>{$T('item.icao')}</dt><dd>{str(p.icao) || dash}</dd>
      {#if has(`item.aerodromeType.${p.type}`)}<dt>{$T('item.type')}</dt><dd>{$T(`item.aerodromeType.${p.type}`)}</dd>{/if}
      <dt>{$T('zone.source')}</dt><dd>OpenAIP</dd>
    {/if}
  </dl>
  {#if item.kind === 'aircraft' && hex}
    <p><a href="https://globe.adsb.lol/?icao={hex}" target="_blank" rel="noopener noreferrer">{$T('item.adsbLink')}</a></p>
  {/if}
</Sheet>

<style>
  h2 { margin: 4px 0 2px; font-size: 18px; }
  .muted { color: var(--muted); margin-bottom: 10px; }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; font-weight: 700; }
  a { color: var(--link); font-weight: 700; min-height: 44px; display: inline-flex; align-items: center; }
</style>
