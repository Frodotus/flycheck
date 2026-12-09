<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { T } from '../lib/i18n'
  import { SOURCES } from '../lib/about'
  import { isApp } from '../lib/geo'

  let { onClose }: { onClose: () => void } = $props()

  const PRIVACY = [1, 2, 3, 4, 5]
  // the app has no web origin of its own: the absolute policy URL (opened via the system browser)
  const POLICY_URL = isApp() ? 'https://flycheck.fi/privacy/' : '/privacy/'
</script>

<Sheet title={$T('about.title')} {onClose}>
  <h2>{$T('about.title')}</h2>
  <p class="lead">{$T('disclaimer')}</p>

  <section aria-labelledby="about-privacy">
    <h3 id="about-privacy">{$T('about.privacy')}</h3>
    {#each PRIVACY as n (n)}
      <p>{$T(`about.privacy.${n}`)}</p>
    {/each}
    <p><a href={POLICY_URL} target="_blank" rel="noopener noreferrer">{$T('about.policy')}</a></p>
  </section>

  <section aria-labelledby="about-sources">
    <h3 id="about-sources">{$T('about.sources')}</h3>
    <ul aria-labelledby="about-sources">
      {#each SOURCES as s (s.id)}
        <li>
          <a class="name" href={s.url} target="_blank" rel="noopener noreferrer">
            {typeof s.provider === 'string' ? s.provider : $T(s.provider.key)}</a>
          <span class="use">{$T(`about.src.${s.id}`)}</span>
          <span class="licence">
            {#if s.licence}
              {$T('about.licence')}: <a href={s.licence.url} target="_blank" rel="noopener noreferrer">{s.licence.name}</a>
            {:else}
              {@const [before, after = ''] = $T(`about.terms.${s.id}`).split('{link}')}
              {before}{#if s.terms?.link}<a href={s.terms.link.url} target="_blank" rel="noopener noreferrer">{s.terms.link.name}</a>{/if}{after}
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  </section>
</Sheet>

<style>
  h2 { margin: 4px 0 8px; font-size: 18px; }
  h3 { margin: 16px 0 6px; font-size: 15px; }
  p { margin: 0 0 8px; line-height: 1.45; font-size: 14px; }
  .lead { opacity: 0.8; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-direction: column; gap: 2px; padding: 8px 0; border-top: 1px solid var(--line);
    font-size: 14px; }
  a { color: var(--accent); }
  .name { font-weight: 700; }
  .use, .licence { opacity: 0.8; }
</style>
