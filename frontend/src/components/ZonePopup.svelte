<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { ZONE_BAR_COLOURS } from '../lib/altitude'
  import { formatTimeRange } from '../lib/format'
  import { T } from '../lib/i18n'
  import type { ZoneAlt, ZoneBand } from '../lib/types'

  let { zones, onClose }: { zones: ZoneBand[]; onClose: () => void } = $props()

  const kindKey = (k: string) => `zone.kind.${k}`
  const SOURCES: Record<string, string> = { traficom: 'Traficom', openaip: 'OpenAIP', flyk: 'Flyk', fintraffic: 'Fintraffic' }

  /** A limit as published: SFC / UNL, "120 m AGL", "610 m MSL (2000 ft)". */
  function alt(a: ZoneAlt): string {
    if (a.ref === 'SFC' || a.ref === 'UNL') return a.ref
    const m = `${Math.round(a.value_m)} m ${a.ref}`
    return a.ref === 'MSL' ? `${m} (${Math.round(a.value_m / 0.3048 / 10) * 10} ft)` : m
  }

  function validity(z: ZoneBand): string | null {
    if (z.start && z.end) return formatTimeRange(z.start, z.end)
    switch (z.activation) {
      case undefined: return null
      case 'permanent': return $T('zone.permanent')
      case 'active': return $T('zone.active')
      case 'inactive': return $T('zone.inactive')
      case 'becoming': return $T('zone.becoming')
      default: return $T('zone.unknownActivation')
    }
  }
</script>

<Sheet title={$T('zone.title')} {onClose}>
  <h2>{$T('zone.title')}</h2>
  <ul class="list">
    {#each zones as z, i (i)}
      {@const valid = validity(z)}
      <li>
        <span class="sw" style="background: {ZONE_BAR_COLOURS[z.kind] ?? '#9ca3af'}"></span>
        <div class="body">
          <div class="name">{z.name}</div>
          {#if $T(kindKey(z.kind)) !== kindKey(z.kind)}<div class="muted">{$T(kindKey(z.kind))}</div>{/if}
          <dl class="kv">
            {#if z.code && z.code !== z.name}<dt>{$T('zone.code')}</dt><dd>{z.code}</dd>{/if}
            {#if z.floor}<dt>{$T('zone.lower')}</dt><dd>{alt(z.floor)}</dd>{/if}
            {#if z.ceiling}<dt>{$T('zone.upper')}</dt><dd>{alt(z.ceiling)}</dd>{/if}
            <dt>{$T('zone.here')}</dt>
            <dd>{z.ceiling_m == null
              ? $T('zone.rangeOpen', { floor: Math.round(z.floor_m) })
              : $T('zone.range', { floor: Math.round(z.floor_m), ceiling: Math.round(z.ceiling_m) })}</dd>
            {#if z.uas_max_agl_m != null}<dt>{$T('zone.uasMax')}</dt><dd>{Math.round(z.uas_max_agl_m)} m</dd>{/if}
            {#if valid}<dt>{$T('zone.valid')}</dt><dd>{valid}</dd>{/if}
            {#if z.activity}<dt>{$T('zone.activity')}</dt><dd>{z.activity}</dd>{/if}
            {#if z.source}<dt>{$T('zone.source')}</dt><dd>{SOURCES[z.source] ?? z.source}</dd>{/if}
          </dl>
          {#if z.conditions}<p class="cond">{z.conditions}</p>{/if}
        </div>
      </li>
    {/each}
  </ul>
</Sheet>

<style>
  h2 { margin: 4px 0 10px; font-size: 18px; }
  .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 16px; }
  li { display: flex; gap: 10px; align-items: flex-start; }
  .body { min-width: 0; flex: 1; }
  .sw { width: 12px; height: 12px; border-radius: 3px; margin-top: 4px; flex: none; }
  .name { font-weight: 700; }
  .muted { color: var(--muted); }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 14px; margin: 6px 0 0; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; font-weight: 600; }
  .cond { margin: 8px 0 0; font-size: 14px; line-height: 1.4; white-space: pre-line; }
</style>
