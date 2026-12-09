<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { LAYER_LABELS, type LayerSettings } from '../lib/layerSettings'
  import { T, lang, setLang, type Lang } from '../lib/i18n'
  import type { InstallState } from '../lib/install'

  const LANGS: Lang[] = ['fi', 'en']

  let { settings, onChange, onClose, onAbout, install = 'none', onInstall }: {
    settings: LayerSettings
    onChange: (s: LayerSettings) => void
    onClose: () => void
    onAbout?: () => void
    /** 'prompt': the browser offers install; 'ios': show the Add to Home Screen hint */
    install?: InstallState
    onInstall?: () => void
  } = $props()

  let iosHint = $state(false)
</script>

<Sheet title={$T('layers.title')} {onClose}>
  <h2>{$T('layers.title')}</h2>
  {#each LAYER_LABELS as [key] (key)}
    <label class="row">
      <input type="checkbox" checked={settings[key]}
        onchange={(e) => onChange({ ...settings, [key]: e.currentTarget.checked })} />
      <span>{$T(`layer.${key}`)}</span>
    </label>
    {#if key === 'aerial'}
      <p class="note">{$T('layers.aerialNote')}</p>
    {/if}
  {/each}
  <div class="langs" role="radiogroup" aria-label={$T('lang.label')}>
    <span class="lbl">{$T('lang.label')}</span>
    {#each LANGS as l (l)}
      <button type="button" role="radio" class="lang" class:on={$lang === l} aria-checked={$lang === l}
        onclick={() => setLang(l)}>{$T(`lang.${l}`)}</button>
    {/each}
  </div>
  {#if install !== 'none'}
    <button type="button" class="about install" onclick={() => (install === 'ios' ? (iosHint = !iosHint) : onInstall?.())}>
      {$T('layers.install')}
    </button>
    {#if install === 'ios' && iosHint}<p class="note">{$T('layers.installIos')}</p>{/if}
  {/if}
  {#if onAbout}
    <button type="button" class="about" onclick={onAbout}>{$T('layers.about')}</button>
  {/if}
</Sheet>

<style>
  h2 { margin: 4px 0 8px; font-size: 18px; }
  .row { display: flex; align-items: center; gap: 12px; min-height: 48px; cursor: pointer; }
  .row input { width: 22px; height: 22px; }
  .langs { display: flex; align-items: center; gap: 8px; min-height: 52px; margin-top: 8px; }
  .lbl { flex: 1; }
  .lang { min-height: 40px; padding: 0 16px; border-radius: 999px; border: 1.5px solid rgba(255, 255, 255, 0.25);
    background: none; color: inherit; font: inherit; cursor: pointer; }
  .lang.on { border-color: #60a5fa; color: #60a5fa; font-weight: 700; }
  .about { width: 100%; min-height: 48px; margin-top: 8px; border-radius: 12px; border: 1.5px solid rgba(255, 255, 255, 0.25);
    background: none; color: inherit; font: inherit; cursor: pointer; }
  .note { margin: -6px 0 8px 34px; font-size: 13px; opacity: 0.7; }
</style>
