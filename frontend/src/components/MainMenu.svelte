<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { T, lang, setLang, type Lang } from '../lib/i18n'
  import type { InstallState } from '../lib/install'
  import type { ThemePref } from '../lib/prefs'

  const THEMES: ThemePref[] = ['auto', 'dark', 'light']
  const LANGS: Lang[] = ['fi', 'en']

  let { theme, onTheme, onClose, onAbout, install = 'none', onInstall }: {
    theme: ThemePref
    onTheme: (t: ThemePref) => void
    onClose: () => void
    onAbout: () => void
    /** 'prompt': the browser offers install; 'ios' / 'android': show how to install from the browser */
    install?: InstallState
    onInstall?: () => void
  } = $props()

  let hint = $state(false)
</script>

<Sheet title={$T('menu.title')} {onClose}>
  <h2>{$T('menu.title')}</h2>
  <div class="seg" role="radiogroup" aria-label={$T('theme.label')}>
    <span class="lbl">{$T('theme.label')}</span>
    <div class="opts">
      {#each THEMES as t (t)}
        <button type="button" role="radio" class="opt" class:on={theme === t} aria-checked={theme === t}
          onclick={() => onTheme(t)}>{$T(`theme.${t}`)}</button>
      {/each}
    </div>
  </div>
  <div class="seg" role="radiogroup" aria-label={$T('lang.label')}>
    <span class="lbl">{$T('lang.label')}</span>
    <div class="opts">
      {#each LANGS as l (l)}
        <button type="button" role="radio" class="opt" class:on={$lang === l} aria-checked={$lang === l}
          onclick={() => setLang(l)}>{$T(`lang.${l}`)}</button>
      {/each}
    </div>
  </div>
  {#if install !== 'none'}
    <button type="button" class="wide" onclick={() => (install === 'prompt' ? onInstall?.() : (hint = !hint))}>
      {$T('menu.install')}
    </button>
    {#if install === 'ios' && hint}<p class="note">{$T('menu.installIos')}</p>{/if}
    {#if install === 'android' && hint}<p class="note">{$T('menu.installAndroid')}</p>{/if}
  {/if}
  <button type="button" class="wide" onclick={onAbout}>{$T('menu.about')}</button>
</Sheet>

<style>
  h2 { margin: 4px 0 8px; font-size: 18px; }
  .seg { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 10px; }
  .lbl { font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .opts { display: flex; gap: 6px; }
  .opt { flex: 1; min-height: 44px; padding: 0 6px; border-radius: 12px; border: 1.5px solid var(--line-bold);
    background: none; color: inherit; font: inherit; font-size: 14px; cursor: pointer; }
  .opt.on { border-color: var(--accent); color: var(--accent); font-weight: 700; background: var(--fill); }
  .wide { width: 100%; min-height: 48px; margin-top: 8px; border-radius: 12px; border: 1.5px solid var(--line-bold);
    background: none; color: inherit; font: inherit; cursor: pointer; }
  .note { margin: 6px 0 0; font-size: 13px; opacity: 0.7; }
</style>
