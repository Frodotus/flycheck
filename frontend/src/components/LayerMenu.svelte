<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { LAYER_GROUPS, type LayerSettings } from '../lib/layerSettings'
  import { T } from '../lib/i18n'
  import type { Basemap } from '../lib/prefs'

  let { settings, onChange, onClose, basemap = 'street', basemaps = ['street'], onBasemap }: {
    settings: LayerSettings
    onChange: (s: LayerSettings) => void
    onClose: () => void
    basemap?: Basemap
    /** Base maps on offer (MML ones only with an API key); one → no choice shown. */
    basemaps?: readonly Basemap[]
    onBasemap?: (b: Basemap) => void
  } = $props()
</script>

{#snippet toggle(key: keyof LayerSettings)}
  <label class="row" class:wide={key === 'aerial'}>
    <input type="checkbox" checked={settings[key]}
      onchange={(e) => onChange({ ...settings, [key]: e.currentTarget.checked })} />
    <span>{$T(`layer.${key}`)}</span>
  </label>
{/snippet}

<Sheet title={$T('layers.title')} {onClose}>
  <h2>{$T('layers.title')}</h2>
  {#if basemaps.length > 1}
    <div class="seg" role="radiogroup" aria-label={$T('basemap.label')}>
      <span class="lbl">{$T('basemap.label')}</span>
      <div class="opts">
        {#each basemaps as b (b)}
          <button type="button" role="radio" class="opt" class:on={basemap === b} aria-checked={basemap === b}
            onclick={() => onBasemap?.(b)}>{$T(`basemap.${b}`)}</button>
        {/each}
      </div>
    </div>
  {/if}
  {#each LAYER_GROUPS as [id, keys] (id)}
    <section role="group" aria-labelledby="lg-{id}">
      <h3 id="lg-{id}">{$T(`layers.group.${id}`)}</h3>
      <div class="grid">
        {#each keys as key (key)}
          {@render toggle(key)}
          {#if key === 'aerial'}<p class="note">{$T('layers.aerialNote')}</p>{/if}
        {/each}
      </div>
    </section>
  {/each}
  <div class="all">{@render toggle('showAll')}</div>
</Sheet>

<style>
  h2 { margin: 4px 0 8px; font-size: 18px; }
  h3 { margin: 14px 0 2px; font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 12px; }
  .wide { grid-column: 1 / -1; } /* long name, and its note goes right below it */
  .row { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; font-size: 15px; line-height: 1.2; }
  .row input { width: 22px; height: 22px; flex: none; margin: 0; }
  .note { grid-column: 1 / -1; margin: -4px 0 6px 32px; font-size: 13px; opacity: 0.7; }
  .all { margin-top: 10px; padding-top: 6px; border-top: 1px solid var(--line); }
  .seg { display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px; }
  .lbl { font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .opts { display: flex; gap: 6px; }
  .opt { flex: 1; min-height: 44px; padding: 0 6px; border-radius: 12px; border: 1.5px solid var(--line-bold);
    background: none; color: inherit; font: inherit; font-size: 14px; cursor: pointer; }
  .opt.on { border-color: var(--accent); color: var(--accent); font-weight: 700; background: var(--fill); }
</style>
