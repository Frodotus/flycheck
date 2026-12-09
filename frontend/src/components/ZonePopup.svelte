<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { ZONE_BAR_COLOURS } from '../lib/altitude'
  import { T } from '../lib/i18n'
  import type { ZoneBand } from '../lib/types'

  let { zones, onClose }: { zones: ZoneBand[]; onClose: () => void } = $props()

  const kindKey = (k: string) => `zone.kind.${k}`
</script>

<Sheet title={$T('zone.title')} {onClose}>
  <h2>{$T('zone.title')}</h2>
  <ul class="list">
    {#each zones as z, i (i)}
      <li>
        <span class="sw" style="background: {ZONE_BAR_COLOURS[z.kind] ?? '#9ca3af'}"></span>
        <div>
          <div class="name">{z.name}</div>
          {#if $T(kindKey(z.kind)) !== kindKey(z.kind)}<div class="muted">{$T(kindKey(z.kind))}</div>{/if}
          <div class="muted">{z.ceiling_m == null
            ? $T('zone.rangeOpen', { floor: Math.round(z.floor_m) })
            : $T('zone.range', { floor: Math.round(z.floor_m), ceiling: Math.round(z.ceiling_m) })}</div>
        </div>
      </li>
    {/each}
  </ul>
</Sheet>

<style>
  h2 { margin: 4px 0 10px; font-size: 18px; }
  .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  li { display: flex; gap: 10px; align-items: flex-start; }
  .sw { width: 12px; height: 12px; border-radius: 3px; margin-top: 4px; flex: none; }
  .name { font-weight: 700; }
  .muted { color: var(--muted); }
</style>
