<script lang="ts">
  import SpotterToggle from './SpotterToggle.svelte'
  import CircleLine from './CircleLine.svelte'
  import { CATEGORY_SHORT, FPV_CATEGORIES } from '../lib/categories'
  import { ink, shortAreaName, shortReason } from '../lib/format'
  import { T, categoryLabel, categoryShort, lang, reasonText } from '../lib/i18n'
  import { rowDisplay, type Mode, type View } from '../lib/state.svelte'
  import type { CategoryRow, CircleWire, MultiResult, PlaceArea, Verdict } from '../lib/types'
  import { ZONE_BAR_COLOURS } from '../lib/altitude'
  import { AERIAL_COLOUR, AIRSPACE_COLOURS } from '../lib/layers'

  let {
    view, mode, spotter, selectedId, onSelect, onToggleSpotter, onOpenDetails, onOpenCategories, onOpenMenu, onShare, circle = null,
    categories, bottom = $bindable(0),
  }: {
    view: View
    mode: Mode
    spotter: boolean
    selectedId: string | null
    onSelect: (id: string) => void
    onToggleSpotter: () => void
    onOpenDetails: () => void
    /** Share the checked location (absent: no location yet, no button). */
    onShare?: () => void
    onOpenCategories: () => void
    /** Toimintailmoitus circle drawn on the map (null: none). */
    circle?: { radiusM: number; result: CircleWire | null; verdict: Verdict | null; failed: boolean; onRemove: () => void } | null
    onOpenMenu: () => void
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
  // Areas in effect at the point: one small chip each (the details sheet explains them).
  const areas = $derived<PlaceArea[]>(result?.place.areas ?? [])
  const placeKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenDetails() }
  }
  const areaShort = (a: PlaceArea) => shortAreaName(a.name)
  const areaColour = (a: PlaceArea): string =>
    a.kind === 'AERIAL' ? AERIAL_COLOUR
      : ZONE_BAR_COLOURS[a.kind] ?? (AIRSPACE_COLOURS as Record<string, string>)[a.kind] ?? '#9ca3af'
  const areaTitle = (a: PlaceArea) => {
    const k = a.kind === 'AERIAL' ? 'place.aerial' : `zone.kind.${a.kind}`
    return `${$T(k) !== k ? $T(k) : a.kind} – ${a.name}`
  }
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
  function densityKind(p: MultiResult['place']): 'sparse' | 'dense' | 'unknown' {
    return !p.density ? 'unknown' : p.dense ? 'dense' : 'sparse'
  }
  function placeText(p: MultiResult['place']): string {
    if (!p.density) return $T('place.unknown') // dense rules apply, but we don't know it is dense
    return p.dense ? $T('place.dense') : $T('place.sparse')
  }
</script>

<div class="panel glass" class:greyed={view.offline} bind:this={panel}>
  <div class="hd">
    <!-- Tools float right so the place chips wrap around them and later lines use the full width. -->
    <div class="tools">
      {#if showSpotter}<SpotterToggle on={spotter} onToggle={onToggleSpotter} />{/if}
      {#if onShare}
        <button type="button" class="menu" aria-label={$T('panel.share')} onclick={onShare}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
          </svg>
        </button>
      {/if}
      <button type="button" class="menu" aria-label={$T('panel.menu')} onclick={onOpenMenu}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
          stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
      </button>
    </div>
    <!-- A div (not a button) so its inline chips flow around the floated tools. -->
    <div class="place" role="button" tabindex="0" onclick={onOpenDetails} onkeydown={placeKey}>
      <span class="dot" data-testid="status-dot"
        style="background: {view.status.color}; box-shadow: 0 0 10px {view.status.color}"></span>
      <span class="sr">{mode === 'gps' ? $T('place.gps') : $T('place.point')}</span>
      {#if mode === 'gps'}
        <svg class="gps" data-testid="gps-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"
          fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22" />
        </svg>
      {/if}
      {#if result}
        {@const dk = densityKind(result.place)}
        <!-- Icon only (keeps the line short); the words are in the tooltip and for screen readers. -->
        <span class="achip dchip" data-testid="density-chip" data-density={dk} title={placeText(result.place)}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor"
            stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
            {#if dk === 'dense'}
              <path d="M3 21V9h8v12M11 21V4h10v17M2 21h20" />
              <path d="M6 12.5h2M6 16h2M14 7.5h4M14 11h4M14 14.5h4M14 18h4" />
            {:else if dk === 'sparse'}
              <path d="M8 3 3.5 11H6l-3 6h10l-3-6h2.5zM8 17v4" />
              <path d="M17 7l-3.2 5H16l-2.5 4.5h7L18 12h2.2zM17 16.5V21M2 21h20" />
            {:else}
              <path d="M8.8 9a3.2 3.2 0 1 1 4.5 2.9c-.8.4-1.3 1.1-1.3 2v.8" /><path d="M12 19h.01" stroke-width="2.6" />
            {/if}
          </svg>
          <span class="sr">{placeText(result.place)}</span>
        </span>
      {/if}
      {#each areas as a (a.kind + a.name)}
        <span class="achip" data-testid="area-chip" title={areaTitle(a)} style="border-color: {areaColour(a)}">
          {#if a.kind === 'AERIAL'}
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
              <circle cx="12" cy="12" r="10.5" fill="#fff" />
              <rect x="6.5" y="9" width="11" height="7.5" rx="1.2" fill="#1f2937" />
              <rect x="9.5" y="7.5" width="4" height="2" rx="0.6" fill="#1f2937" />
              <circle cx="12" cy="12.75" r="2.2" fill="#fff" />
              <circle cx="12" cy="12" r="9.3" fill="none" stroke="#dc2626" stroke-width="2.4" />
              <path d="M5.4 5.4 18.6 18.6" stroke="#dc2626" stroke-width="2.4" stroke-linecap="round" />
            </svg>
          {/if}
          <span class="aname">{areaShort(a)}</span>
        </span>
      {/each}
    </div>
  </div>

  {#if !result}
    <div class="line" style="color: {ink(view.status.color)}">{view.status.label}</div>
  {/if}
  {#if warning}
    <button type="button" class="line warn" onclick={onOpenDetails}><span aria-hidden="true">⚠</span> <span>{warning}</span></button>
  {/if}

  <div class="chips">
    {#if result}
      {#each [...flyable, ...blocked] as r (r.category)}
        <button type="button" class="chip" class:ei={r.verdict === 'ei'} class:sel={r.category === selected?.category}
          data-testid="chip" aria-pressed={r.category === selected?.category} aria-label={ariaOf(r)}
          style="color: {ink(disp(r).colour)}; border-color: {disp(r).colour}"
          onclick={() => onSelect(r.category)}>
          <span class="nm">{short(r)}</span> <b>{chipValue(r)}</b>
        </button>
      {/each}
    {/if}
    <button type="button" class="chip types" aria-label={$T('panel.types')} title={$T('panel.types')}
      onclick={onOpenCategories}>
      <svg data-icon="cog" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </svg>
    </button>
  </div>
  {#if circle}
    <CircleLine radiusM={circle.radiusM} result={circle.result} verdict={circle.verdict} failed={circle.failed} onRemove={circle.onRemove} />
  {/if}
  {#if result}
    {#if why}
      <button type="button" class="why" data-testid="why" style="color: {ink(disp(selected!).colour)}"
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
    background: var(--glass-strong); /* a touch more opaque than the other glass: readable in sunlight */
  }
  .greyed { filter: grayscale(1); opacity: 0.7; }
  .hd { display: flow-root; }
  .tools { float: right; display: flex; align-items: center; gap: 8px; min-height: 40px; margin: 0 0 -5px 6px; } /* footprint = first place line (5 + 30px) */
  button { font: inherit; color: inherit; background: none; border: none; text-align: left; cursor: pointer;
    -webkit-tap-highlight-color: transparent; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .place { display: block; min-height: 40px; padding: 5px 0; line-height: 30px; cursor: pointer; outline-offset: -2px; }
  .place:focus-visible { outline: 2px solid var(--accent); }
  .place > * { vertical-align: middle; margin-right: 5px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .achip {
    display: inline-flex; align-items: center; gap: 4px; max-width: 14em; padding: 0 8px; font-size: 14px;
    line-height: 22px; border: 1.5px solid #9ca3af; border-radius: 999px; color: var(--fg-soft); background: var(--fill);
  }
  .dchip { padding: 0 5px; }
  .achip .aname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .achip svg { flex: none; }
  .dot { display: inline-block; width: 12px; height: 12px; border-radius: 50%; margin: 0 9px 0 0; }
  .gps { color: var(--fg-soft); }
  .line { display: block; width: 100%; padding: 6px 2px 8px; font-size: 16px; font-weight: 600; line-height: 1.3; }
  .line.warn { color: var(--warn-ink); font-size: 14px; padding: 2px 2px 6px; }
  .menu {
    flex: none; width: 36px; height: 36px; border-radius: 10px; display: flex; align-items: center;
    justify-content: center; padding: 0; color: var(--fg-soft); border: 1px solid var(--line-strong);
    background: var(--fill);
  }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 0 6px; }
  .chip {
    display: inline-flex; align-items: center; gap: 5px; min-height: 36px; padding: 0 10px;
    border: 1.5px solid; border-radius: 999px; background: var(--fill); font-size: 14px;
  }
  .chip .nm { color: var(--fg); font-weight: 500; }
  .chip b { font-weight: 800; }
  .chip.ei { opacity: 0.75; background: rgba(248, 113, 113, 0.06); }
  .chip.types { color: var(--fg-soft); border: 1.5px dashed var(--line-bold); font-weight: 600; display: inline-flex; align-items: center; justify-content: center; }
  .chip.sel { background: var(--fill-strong); box-shadow: 0 0 0 2px var(--sel) inset; }
  .why { display: block; width: 100%; font-size: 14px; line-height: 1.35; padding: 0 2px 8px; }
</style>
