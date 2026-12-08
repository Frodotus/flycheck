<script lang="ts">
  import { onDestroy } from 'svelte'
  import { T } from '../lib/i18n'

  let { on, onToggle }: { on: boolean; onToggle: () => void } = $props()

  let flash = $state<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined

  function click() {
    // the new state is the opposite of the current one
    flash = on ? 'spotter.off' : 'spotter.on'
    clearTimeout(timer)
    timer = setTimeout(() => (flash = null), 1200)
    onToggle()
  }
  onDestroy(() => clearTimeout(timer))
</script>

<div class="wrap">
  <button type="button" class="eye" class:on aria-pressed={on} aria-label={$T('spotter.label')} onclick={click}>
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" />
      <circle cx="12" cy="12" r="3.2" />
      {#if !on}<path d="M3 3l18 18" stroke="#f87171" stroke-width="2.6" />{/if}
    </svg>
  </button>
  <div class="flash" role="status">
    {#if flash}<span class="glass">{$T(flash)}</span>{/if}
  </div>
</div>

<style>
  .wrap { position: relative; flex: none; }
  .eye {
    width: 36px; height: 36px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
    border: 1px solid rgba(255, 255, 255, 0.18); background: rgba(255, 255, 255, 0.05);
    color: #9aa4b2; cursor: pointer; padding: 0; -webkit-tap-highlight-color: transparent;
  }
  .eye.on { background: rgba(74, 222, 128, 0.18); border-color: rgba(74, 222, 128, 0.6); color: #4ade80; }
  .eye:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
  .flash { position: absolute; top: calc(100% + 6px); right: 0; z-index: 12; pointer-events: none; }
  .flash span {
    display: block; white-space: nowrap; padding: 7px 12px; border-radius: 10px; font-size: 14px; font-weight: 600;
    color: #e8ecf1;
  }
</style>
