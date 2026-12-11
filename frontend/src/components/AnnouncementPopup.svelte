<script lang="ts">
  import Sheet from './Sheet.svelte'
  import DroneIcon from './DroneIcon.svelte'
  import ShareIcon from './ShareIcon.svelte'
  import { getContact } from '../lib/local/app'
  import { formatTimeRange } from '../lib/format'
  import { T } from '../lib/i18n'
  import type { Contact } from '../lib/types'

  let { announcement, onClose, onShare }: {
    announcement: Record<string, unknown>
    onClose: () => void
    /** share a link to the announcement's location; no button without it */
    onShare?: () => void
  } = $props()

  const a = $derived(announcement)
  const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null)
  const maxAlt = $derived(num(a.max_alt_m))
  const radius = $derived(num(a.radius_m))

  // From memory only (the Flyk feed fetched this session; contacts are never stored on the device).
  const contact = $derived<Contact | null>(getContact(String(a.id)))
</script>

<Sheet title={$T('ann.title')} {onClose}>
  {#if onShare}
    <button type="button" class="share" aria-label={$T('panel.share')} onclick={onShare}><ShareIcon /></button>
  {/if}
  <h2><DroneIcon /> {$T('ann.title')}</h2>
  <dl class="kv">
    <dt>{$T('ann.time')}</dt><dd>{formatTimeRange(String(a.start ?? ''), String(a.end ?? ''))}</dd>
    <dt>{$T('ann.maxHeight')}</dt><dd>{maxAlt == null ? '–' : `${maxAlt} m`}</dd>
    <dt>{$T('ann.radius')}</dt><dd>{radius == null ? '–' : `${radius} m`}</dd>
    {#if a.type === 'art16'}<dt>{$T('ann.operation')}</dt><dd>{$T('ann.art16')}</dd>{/if}
  </dl>
  {#if a.description}<p class="desc">{String(a.description)}</p>{/if}

  {#if contact}
    <div class="contact">
      <div>{contact.name}</div>
      <a href="tel:{contact.phone.replace(/[^\d+]/g, '')}">{contact.phone}</a>
    </div>
  {:else}
    <p class="err">{$T('ann.noContact')}</p>
  {/if}
</Sheet>

<style>
  /* next to the sheet's ✕ (44 px at top 8 px, right 8 px) */
  .share {
    position: absolute; top: 8px; right: 56px; width: 44px; height: 44px;
    background: none; border: none; color: var(--muted); cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  h2 { margin: 4px 0 10px; font-size: 18px; color: var(--violet); }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; font-weight: 700; }
  .desc { margin: 12px 0; }
  .contact { margin-top: 12px; font-size: 16px; display: grid; gap: 6px; }
  .contact a { color: var(--link); font-weight: 700; font-size: 18px; min-height: 44px; display: inline-flex; align-items: center; }
  .err { color: var(--bad-ink); }
</style>
