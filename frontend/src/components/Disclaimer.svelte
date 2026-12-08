<script lang="ts">
  import { T } from '../lib/i18n'
</script>

<footer class="disclaimer">{$T('disclaimer')}</footer>

<style>
  .disclaimer {
    position: fixed; z-index: 40; left: 0; right: 0; bottom: 0; pointer-events: none;
    box-sizing: border-box; min-height: calc(var(--disclaimer-h) + env(safe-area-inset-bottom));
    padding: 3px 8px calc(3px + env(safe-area-inset-bottom));
    text-align: center; font-size: 11px; color: #c3cad4;
    background: rgba(11, 15, 20, 0.7);
  }
</style>
