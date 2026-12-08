<script lang="ts">
  import SpotterToggle from './SpotterToggle.svelte'
  import { CATEGORY_SHORT, FPV_CATEGORIES } from '../lib/categories'
  import { shortReason } from '../lib/format'
  import { T, categoryLabel, categoryShort, lang, reasonText } from '../lib/i18n'
  import { rowDisplay, type Mode, type View } from '../lib/state.svelte'
  import type { CategoryRow, MultiResult } from '../lib/types'

  let {
    view, mode, spotter, selectedId, onSelect, onToggleSpotter, onOpenDetails, onOpenCategories,
    categories, bottom = $bindable(0),
  }: {
    view: View
    mode: Mode
    spotter: boolean
    selectedId: string | null
    onSelect: (id: string) => void
    onToggleSpotter: () => void
    onOpenDetails: () => void
    onOpenCategories: () => void
    /** Ticked categories: the spotter toggle is only shown with an FPV one (omitted: shown). */
    categories?: readonly string[]
    /** Viewport y of the panel's bottom edge (px), kept current for the altitude bar. */
    bottom?: number
  } = $props()

  let panel: HTMLElement | undefined = $state()
  $effect(() => {
    if (!panel) return
    const el = panel
    const measure = () => { bottom = el.getBoundingClientRect().bottom }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  })

  const result = $derived(view.result)
  const flyable = $derived((result?.rows ?? []).filter((r) => r.verdict !== 'ei'))
  const blocked = $derived((result?.rows ?? []).filter((r) => r.verdict === 'ei'))
  const rows = $derived([...flyable, ...blocked])
  let unfolded = $state(false)
  /** Blocked chips shown: all when unfolded, else only a selected one (so its explanation has a chip). */
  const shownBlocked = $derived(unfolded ? blocked : blocked.filter((r) => r.category === selected?.category))
  const place = $derived(
    (mode === 'gps' ? $T('place.gps') : $T('place.point')) +
      (result ? ` · ${placeText(result.place)}` : ''),
  )
  const showSpotter = $derived(!categories || categories.some((c) => FPV_CATEGORIES.has(c)))
  const reasonOf = (r: CategoryRow) =>
    r.reason != null ? reasonText(r.reason_code, r.reason, $lang) : reasonText(r.reason_codes?.[0], r.reasons[0] ?? '', $lang)
  const label = (r: CategoryRow) => categoryLabel(r.category, r.label, $lang)
  // The point name is already in the header; any other detail (missing data, offline, inaccurate) is a warning.
  const warning = $derived(view.status.detail && view.status.detail !== $T('status.point') ? view.status.detail : '')
  const disp = (r: CategoryRow) => rowDisplay(r, view)
  const short = (r: CategoryRow) => categoryShort(r.category, CATEGORY_SHORT[r.category] ?? label(r), $lang)
  const height = (r: CategoryRow) =>
    r.max_agl_m != null ? `${Math.round(r.max_agl_m)}` : r.line_m != null ? $T('panel.line', { n: Math.round(r.line_m) }) : '–'
  /** Chip value: "120" / "! 110" / "✗" (degraded voit → "! 120"). */
  function chipValue(r: CategoryRow): string {
    const d = disp(r)
    if (r.verdict === 'ei') return '✗'
    return d.glyph === '✓' ? height(r) : `${d.glyph} ${height(r)}`
  }
  function ariaOf(r: CategoryRow): string {
    if (r.verdict === 'ei') return `${label(r)}: ${$T('panel.notAllowed')}`
    const h = r.max_agl_m != null ? `${Math.round(r.max_agl_m)} m` : r.line_m != null ? `${$T('panel.line', { n: Math.round(r.line_m) })} m` : ''
    return `${label(r)}: ${disp(r).glyph === '✓' ? h : `${$T('panel.check')}, ${h}`}`
  }
  const selected = $derived(rows.find((r) => r.category === selectedId) ?? rows[0] ?? null)
  /** One line explaining the selected chip, or '' when it is a plain ✓. */
  const why = $derived.by(() => {
    const r = selected
    if (!r) return ''
    const d = disp(r)
    if (r.verdict === 'ei') return `${label(r)}: ✗ ${reasonOf(r)}`
    if (d.text) return `${label(r)}: ! ${d.text}`
    if (r.verdict === 'tarkista') return `${label(r)}: ! ${shortReason(reasonOf(r))}`
    if (!spotter && FPV_CATEGORIES.has(r.category) && r.max_agl_m != null)
      return `${label(r)}: ${$T('panel.noObserver', { n: Math.round(r.max_agl_m) })}`
    return ''
  })
  function placeText(p: MultiResult['place']): string {
    if (!p.density) return $T('place.unknown') // dense rules apply, but we don't know it is dense
    return p.dense ? $T('place.dense') : $T('place.sparse')
  }
</script>

<div class="panel glass" class:greyed={view.offline} bind:this={panel}>
  <div class="hd">
    <button type="button" class="place" onclick={onOpenDetails}>
      <span class="dot" data-testid="status-dot"
        style="background: {view.status.color}; box-shadow: 0 0 10px {view.status.color}"></span>
      <span class="ptext">{place}</span>
    </button>
    <button type="button" class="cats" aria-label={$T('panel.categories')} onclick={onOpenCategories}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
    </button>
    {#if showSpotter}<SpotterToggle on={spotter} onToggle={onToggleSpotter} />{/if}
  </div>

  {#if !result}
    <div class="line" style="color: {view.status.color}">{view.status.label}</div>
  {/if}
  {#if warning}
    <button type="button" class="line warn" onclick={onOpenDetails}><span aria-hidden="true">⚠</span> <span>{warning}</span></button>
  {/if}

  {#if result}
    <div class="chips">
      {#each [...flyable, ...shownBlocked] as r (r.category)}
        <button type="button" class="chip" class:ei={r.verdict === 'ei'} class:sel={r.category === selected?.category}
          data-testid="chip" aria-pressed={r.category === selected?.category} aria-label={ariaOf(r)}
          style="color: {disp(r).colour}; border-color: {disp(r).colour}"
          onclick={() => onSelect(r.category)}>
          <span class="nm">{short(r)}</span> <b>{chipValue(r)}</b>
        </button>
      {/each}
      {#if unfolded || blocked.length > shownBlocked.length}
        <button type="button" class="chip fold" aria-expanded={unfolded}
          aria-label={$T('panel.blockedCount', { n: blocked.length })} onclick={() => (unfolded = !unfolded)}>
          <b>{unfolded ? '▴' : `✗ ${blocked.length}`}</b>
        </button>
      {/if}
    </div>
    {#if why}
      <button type="button" class="why" data-testid="why" style="color: {disp(selected!).colour}"
        onclick={onOpenDetails}>{why}</button>
    {/if}
  {/if}
</div>

<style>
  .panel {
    position: absolute; z-index: 10;
    top: calc(10px + env(safe-area-inset-top)); left: calc(10px + env(safe-area-inset-left));
    right: calc(10px + env(safe-area-inset-right));
    border-radius: 18px; padding: 8px 10px 4px 12px;
    background: rgba(18, 22, 28, 0.92); /* a touch more opaque than the other glass: readable in sunlight */
  }
  .greyed { filter: grayscale(1); opacity: 0.7; }
  .hd { display: flex; align-items: center; gap: 8px; }
  button { font: inherit; color: inherit; background: none; border: none; text-align: left; cursor: pointer;
    -webkit-tap-highlight-color: transparent; }
  button:focus-visible { outline: 2px solid #60a5fa; outline-offset: -2px; }
  .place { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0; }
  .dot { width: 12px; height: 12px; border-radius: 50%; flex: none; }
  .ptext { font-size: 14px; color: #c3cbd6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { display: block; width: 100%; padding: 6px 2px 8px; font-size: 16px; font-weight: 600; line-height: 1.3; }
  .line.warn { color: #facc15; font-size: 14px; padding: 2px 2px 6px; }
  .cats {
    flex: none; width: 36px; height: 36px; border-radius: 10px; display: flex; align-items: center;
    justify-content: center; padding: 0; color: #c3cbd6; border: 1px solid rgba(255, 255, 255, 0.18);
    background: rgba(255, 255, 255, 0.05);
  }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 0 6px; }
  .chip {
    display: inline-flex; align-items: center; gap: 5px; min-height: 36px; padding: 0 10px;
    border: 1.5px solid; border-radius: 999px; background: rgba(255, 255, 255, 0.04); font-size: 14px;
  }
  .chip.fold { color: #f87171; border-color: rgba(248, 113, 113, 0.6); }
  .chip .nm { color: #e8ecf1; font-weight: 500; }
  .chip b { font-weight: 800; }
  .chip.ei { opacity: 0.75; background: rgba(248, 113, 113, 0.06); }
  .chip.sel { background: rgba(255, 255, 255, 0.14); box-shadow: 0 0 0 2px #fff inset; }
  .why { display: block; width: 100%; font-size: 14px; line-height: 1.35; padding: 0 2px 8px; }
</style>
