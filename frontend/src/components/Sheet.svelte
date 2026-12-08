<script lang="ts">
  import { onMount, type Snippet } from 'svelte'
  import { T } from '../lib/i18n'
  let { title, onClose, children }: { title?: string; onClose: () => void; children: Snippet } = $props()

  let el: HTMLDivElement

  onMount(() => {
    // move focus into the sheet; give it back to the opener on close
    const opener = document.activeElement as HTMLElement | null
    el.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  })
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') onClose() }} />

<div class="backdrop" role="presentation" onclick={onClose}></div>
<div class="sheet glass" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" bind:this={el}>
  <div class="grip" aria-hidden="true"></div>
  <button class="close" type="button" aria-label={$T('sheet.close')} onclick={onClose}>✕</button>
  {@render children()}
</div>

<style>
  .backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.35); z-index: 20; }
  .sheet {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 21;
    max-height: 80dvh; overflow-y: auto; overscroll-behavior: contain;
    border-radius: 20px 20px 0 0; border-bottom: none; outline: none;
    padding: 10px 18px calc(36px + env(safe-area-inset-bottom));
  }
  .grip { width: 40px; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, 0.25); margin: 0 auto 6px; }
  .close {
    position: absolute; top: 8px; right: 8px; width: 44px; height: 44px;
    background: none; border: none; color: #9aa4b2; font-size: 18px; cursor: pointer;
  }
</style>
