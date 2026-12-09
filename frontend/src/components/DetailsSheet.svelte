<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { formatTimeRange, ink } from '../lib/format'
  import { T, categoryLabel, lang, reasonTexts } from '../lib/i18n'
  import type { Status } from '../lib/state.svelte'
  import type { Announcement, CategoryRow, MultiResult } from '../lib/types'

  let { result, row, status, onClose }: {
    result: MultiResult | null
    row: CategoryRow | null
    status: Status
    onClose: () => void
  } = $props()

  const ft = (v: number | null) => (v == null ? '–' : `${Math.round(v * 0.3048)} m`)
  const m = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '–' : `${Math.round(v)} m`)

  const SOURCES = ['airspace', 'uas', 'population', 'flyk', 'reservations', 'temporary', 'aerial', 'aerodromes', 'obstacles', 'powerlines']
  const sourceName = (id: string) => (SOURCES.includes(id) ? $T(`source.${id}`) : id)

  // Reasons common to all rows first, then the selected row's own.
  // (rendered in the current language from the codes; the text list is the fallback)
  const reasons = $derived.by(() => {
    if (!result || !row) return []
    const shared = reasonTexts(result.shared.reasons, result.shared.reason_codes, $lang)
    const own = reasonTexts(row.reasons, row.reason_codes, $lang)
    const all = [...shared, ...own.filter((r) => !shared.includes(r))]
    // "don't photograph or record" is easy to miss among the info lines: it goes first
    const aerial = new Set([
      ...shared.filter((_, i) => result.shared.reason_codes?.[i]?.code === 'aerial_photo'),
      ...own.filter((_, i) => row.reason_codes?.[i]?.code === 'aerial_photo'),
    ])
    return [...all.filter((r) => aerial.has(r)), ...all.filter((r) => !aerial.has(r))]
  })

  const annMeta = (a: Announcement) =>
    [a.description, `max ${m(a.max_alt_m)}`, `r ${m(a.radius_m)}`].filter(Boolean).join(' · ')
</script>

<Sheet title={$T('details.title')} {onClose}>
  <h2 style="color: {ink(status.color)}">{status.label}</h2>
  {#if status.detail}<p class="detail">{status.detail}</p>{/if}

  {#if result}
    <div class="body" class:greyed={status.offline}>
    {#if row}<p class="cat">{categoryLabel(row.category, row.label, $lang)}</p>{/if}
    {#if reasons.length}
      <ol class="reasons">
        {#each reasons as r, i (i)}<li data-testid="reason">{r}</li>{/each}
      </ol>
    {/if}

    {#if row}
      <dl class="kv">
        <dt>{$T('details.maxHeight')}</dt><dd>{row.max_agl_m == null ? '–' : `${Math.round(row.max_agl_m)} m`}</dd>
        <dt>{$T('details.maxWeight')}</dt><dd>{row.max_kg == null ? '–' : `${row.max_kg} kg`}</dd>
        {#if result.place.density}
          <dt>{$T('details.residents')}</dt><dd>{result.place.density.residents}</dd>
        {/if}
      </dl>
      {#if row.observer_above_m != null}
        <p class="note">{$T('details.observer', { n: Math.round(row.observer_above_m) })}</p>
      {/if}
    {/if}

    {#if result.announcements_near.length}
      <h3>{$T('details.announcements')}</h3>
      <ul class="list">
        {#each result.announcements_near as a (a.id)}
          <li>
            <div>{formatTimeRange(a.start, a.end)}</div>
            <div class="muted" data-testid="announcement-meta">{annMeta(a)}</div>
          </li>
        {/each}
      </ul>
    {/if}

    <h3>{$T('details.traffic')}</h3>
    {#if !result.traffic_available}
      <p class="muted">{$T('details.noTrafficData')}</p>
    {:else if result.traffic_near.length}
      <ul class="list">
        {#each result.traffic_near as t (t.hex)}
          <li>✈︎ {t.callsign || t.hex} <span class="muted">· {ft(t.alt_ft)}</span></li>
        {/each}
      </ul>
    {:else}
      <p class="muted">{$T('details.noTraffic')}</p>
    {/if}

    {#if result.shared.stale.length}
      <h3>{$T('details.missing')}</h3>
      <p class="warn">{result.shared.stale.map(sourceName).join(', ')}</p>
    {/if}
    </div>
  {/if}
</Sheet>

<style>
  .greyed { filter: grayscale(1); opacity: 0.65; }
  h2 { margin: 4px 0 6px; font-size: 20px; }
  h3 { margin: 16px 0 6px; font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .cat { margin: 0; color: var(--muted); font-size: 14px; }
  .detail { margin: 0 0 8px; }
  .reasons { margin: 8px 0; padding-left: 20px; line-height: 1.45; }
  .reasons li { margin-bottom: 4px; }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 12px 0 0; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; font-weight: 700; }
  .note { margin: 8px 0 0; color: var(--warn-ink); }
  .list { list-style: none; margin: 0; padding: 0; }
  .list li { padding: 6px 0; border-bottom: 1px solid var(--line); }
  .muted { color: var(--muted); font-size: 13px; }
  .warn { color: var(--warn-ink); margin: 0; }
</style>
