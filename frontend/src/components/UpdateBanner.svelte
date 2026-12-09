<script lang="ts">
  import { T } from '../lib/i18n'

  let { onUpdate, onDismiss }: { onUpdate: () => void; onDismiss: () => void } = $props()
</script>

<div class="banner glass" role="status">
  <span class="txt">{$T('update.available')}</span>
  <button type="button" class="go" onclick={onUpdate}>{$T('update.reload')}</button>
  <button type="button" class="x" aria-label={$T('sheet.close')} onclick={onDismiss}>✕</button>
</div>

<style>
  .banner {
    position: absolute; z-index: 15; left: 50%; transform: translateX(-50%);
    bottom: calc(var(--disclaimer-h) + 76px + env(safe-area-inset-bottom));
    display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 14px; border-radius: 14px;
    max-width: calc(100% - 24px); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25); font-size: 14px;
  }
  .txt { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .go { min-height: 40px; padding: 0 14px; border-radius: 10px; border: none; background: var(--accent);
    color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
  .x { min-width: 40px; min-height: 40px; border: none; background: none; color: var(--muted); font-size: 16px; cursor: pointer; }
</style>
