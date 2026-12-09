<script lang="ts">
  import { ink } from '../lib/format'
  // Right-edge gauge: free airspace in the verdict colour, the zones above the checked point drawn in their map colours,
  // their floor/ceiling heights as small labels, ONE marker + number for max_agl_m,
  // a hatch above the profile's own maximum, and a plane icon when traffic is near.
  import { BAR_SCALE_M, barPct, zoneLabels, zoneSegments } from '../lib/altitude'
  import { T } from '../lib/i18n'
  import type { ZoneBand } from '../lib/types'

  let { maxAgl, traffic, color, greyed = false, zones = [], profileMax = 120, height = null, gauge = $bindable(), onZoneClick }: {
    maxAgl: number | null; traffic: boolean; color: string; greyed?: boolean
    zones?: ZoneBand[]; profileMax?: number
    /** px; null = CSS default; 0 = hidden (no room below the category panel). */
    height?: number | null
    /** Zero-size anchor at the bar's bottom (bound by the app to measure it, also while hidden). */
    gauge?: HTMLElement
    /** Tap on a zone segment: its height band (m AGL). */
    onZoneClick?: (band: { from: number; to: number }) => void
  } = $props()

  const scale = BAR_SCALE_M
  const pctOf = (m: number) => barPct(m, scale)
  const pct = $derived(maxAgl == null ? 0 : pctOf(maxAgl))
  const segs = $derived(zoneSegments(zones, scale))
  const labels = $derived(zoneLabels(zones, scale, maxAgl))
</script>

<div class="anchor" data-testid="bar-anchor" aria-hidden="true" bind:this={gauge}></div>
{#if height !== 0}
<div class="gauge glass" class:greyed style:height={height == null ? undefined : `${height}px`}>
  {#if traffic}<div class="plane" title={$T('bar.traffic')}>✈︎</div>{/if}
  <div class="track">
    <div class="gbar">
      <div class="seg" data-testid="free" style="bottom: 0%; height: {pctOf(profileMax)}%; background: {color}"></div>
      {#each segs as s (s.from)}
        <div class="seg" data-testid="zone-seg" title={s.name}
             style="bottom: {pctOf(s.from)}%; height: {pctOf(s.to) - pctOf(s.from)}%; background: {s.colour}"></div>
      {/each}
      {#if profileMax < scale}
        <div class="above" data-testid="above-profile" style="bottom: {pctOf(profileMax)}%"></div>
      {/if}
    </div>
    {#each segs as s (s.from)}
      <button type="button" class="hit" aria-label={s.name} title={s.name}
        style="bottom: {pctOf(s.from)}%; height: {pctOf(s.to) - pctOf(s.from)}%"
        onclick={() => onZoneClick?.({ from: s.from, to: s.to })}></button>
    {/each}
    {#each labels as v (v)}
      <span class="zl" style="bottom: {pctOf(v)}%">{Math.round(v)}</span>
    {/each}
    {#if maxAgl != null}
      <div class="mk" data-testid="alt-marker" style="bottom: {pct}%">
        <span class="n glass" style="color: {ink(color)}">{Math.round(maxAgl)} m</span>
      </div>
    {:else}
      <span class="n none glass">–</span>
    {/if}
  </div>
</div>
{/if}

<style>
  .anchor {
    position: absolute; width: 0; height: 0; pointer-events: none;
    right: calc(10px + env(safe-area-inset-right)); bottom: calc(110px + env(safe-area-inset-bottom));
  }
  .greyed { filter: grayscale(1); opacity: 0.6; }
  .gauge {
    /* below the panel (z 10): row values outrank the bar; App hides it when there is no room */
    position: absolute; z-index: 9; right: calc(10px + env(safe-area-inset-right));
    bottom: calc(110px + env(safe-area-inset-bottom));
    width: 40px; height: min(240px, 34dvh); border-radius: 16px;
  }
  .plane { position: absolute; top: 2px; left: 0; right: 0; text-align: center; font-size: 15px; filter: drop-shadow(0 1px 2px #000); }
  .track { position: absolute; left: 0; right: 0; top: 24px; bottom: 14px; }
  .gbar {
    position: absolute; left: 16px; top: 0; bottom: 0; width: 8px; border-radius: 4px; overflow: hidden;
    background: var(--track);
  }
  .seg { position: absolute; left: 0; right: 0; opacity: 0.9; }
  .above {
    position: absolute; left: 0; right: 0; top: 0;
    background: repeating-linear-gradient(45deg, rgba(154, 164, 178, 0.75) 0 2px, transparent 2px 5px);
  }
  .hit {
    /* invisible tap target over a zone segment, the whole gauge width; at least 16 px tall */
    position: absolute; left: 0; right: 0; min-height: 16px;
    padding: 0; margin: 0; border: none; background: transparent; cursor: pointer; z-index: 2;
  }
  .hit:focus-visible { outline: 2px solid var(--sel); border-radius: 4px; }
  .zl {
    position: absolute; right: 2px; transform: translateY(50%);
    font-size: 9px; line-height: 1; color: var(--fg-soft); text-shadow: var(--label-shadow);
  }
  .mk { position: absolute; left: 8px; right: 8px; height: 2px; background: var(--sel); transform: translateY(1px); z-index: 1; }
  .n {
    position: absolute; right: 36px; top: 50%; transform: translateY(-50%);
    font-size: 12px; font-weight: 700; padding: 2px 6px; border-radius: 6px; white-space: nowrap;
  }
  .none { top: 50%; color: var(--muted); }
</style>
