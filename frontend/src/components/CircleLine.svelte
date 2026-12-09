<script lang="ts">
  // The toimintailmoitus circle's line in the panel: its radius and what it touches (zones with their
  // verdict for the selected type, overlapping Flyk announcements); ✕ removes the circle.
  import { T, lang } from '../lib/i18n'
  import { formatRadius } from '../lib/circle'
  import { shortAreaName, verdictColor } from '../lib/format'
  import type { CircleWire, Verdict } from '../lib/types'

  let { radiusM, result, verdict = result?.verdict ?? null, failed, onRemove }: {
    radiusM: number; result: CircleWire | null
    /** colour; the app passes one never greener than the point answer */
    verdict?: Verdict | null
    failed: boolean; onRemove: () => void
  } = $props()

  const text = $derived.by(() => {
    const r = formatRadius(radiusM, $lang)
    if (failed) return $T('circle.failed', { r })
    if (!result) return r
    const items = [
      ...result.hits.map((h) => `${shortAreaName(h.name)} (${$T(`verdict.${h.verdict}`).toLowerCase()})`),
      ...result.announcements.map(() => $T('circle.announcement')),
    ]
    const main = items.length ? $T('circle.hits', { r, list: items.join(', ') }) : $T('circle.clear', { r })
    return result.landuse_short ? `${main} · ${$T('circle.landuseShort')}` : main
  })
  const colour = $derived(!failed && verdict ? verdictColor(verdict) : '#9ca3af')
</script>

<div class="circle-line" data-testid="circle-line">
  <span class="ring" style="border-color: {colour}" aria-hidden="true"></span>
  <span class="text" data-testid="circle-text">{text}</span>
  <button type="button" class="x" aria-label={$T('circle.remove')} title={$T('circle.remove')} onclick={onRemove}>✕</button>
</div>

<style>
  .circle-line { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 14px; line-height: 1.35; }
  .ring { flex: none; width: 14px; height: 14px; border-radius: 50%; border: 2px solid; box-sizing: border-box; }
  .text { flex: 1; min-width: 0; }
  .x {
    flex: none; width: 32px; height: 32px; border-radius: 10px; border: 1px solid var(--line-strong);
    background: var(--fill); color: var(--fg-soft); cursor: pointer; font-size: 14px;
  }
</style>
