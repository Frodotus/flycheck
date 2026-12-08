<script lang="ts">
  import Sheet from './Sheet.svelte'
  import DroneIcon from './DroneIcon.svelte'
  import { getContact } from '../lib/local/app'
  import { formatTimeRange } from '../lib/format'
  import { T } from '../lib/i18n'
  import type { Contact } from '../lib/types'

  let { announcement, onClose }: {
    announcement: Record<string, unknown>
    onClose: () => void
  } = $props()

  const a = $derived(announcement)
  const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null)
  const maxAlt = $derived(num(a.max_alt_m))
  const radius = $derived(num(a.radius_m))

  let contact = $state<Contact | null>(null)
  let failed = $state(false)

  // Only after the explicit tap, and only from memory (the Flyk feed fetched this session; contacts
  // are never stored on the device).
  function showContact() {
    contact = getContact(String(a.id))
    failed = contact === null
  }
</script>

<Sheet title={$T('ann.title')} {onClose}>
  <h2><DroneIcon /> {$T('ann.title')}</h2>
  <dl class="kv">
    <dt>{$T('ann.time')}</dt><dd>{formatTimeRange(String(a.start ?? ''), String(a.end ?? ''))}</dd>
    <dt>{$T('ann.maxHeight')}</dt><dd>{maxAlt == null ? '–' : `${maxAlt} m`}</dd>
    <dt>{$T('ann.radius')}</dt><dd>{radius == null ? '–' : `${radius} m`}</dd>
  </dl>
  {#if a.description}<p class="desc">{String(a.description)}</p>{/if}

  {#if contact}
    <div class="contact">
      <div>{contact.name}</div>
      <a href="tel:{contact.phone.replace(/[^\d+]/g, '')}">{contact.phone}</a>
    </div>
  {:else}
    <button type="button" class="btn" onclick={showContact}>{$T('ann.showContact')}</button>
    {#if failed}<p class="err">{$T('ann.noContact')}</p>{/if}
  {/if}
</Sheet>

<style>
  h2 { margin: 4px 0 10px; font-size: 18px; color: #c4b5fd; }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; }
  .kv dt { color: #9aa4b2; }
  .kv dd { margin: 0; font-weight: 700; }
  .desc { margin: 12px 0; }
  .btn {
    width: 100%; min-height: 48px; border-radius: 12px; border: none; margin-top: 8px;
    background: #a78bfa; color: #0b0f14; font: inherit; font-weight: 700; cursor: pointer;
  }
  .contact { margin-top: 12px; font-size: 16px; display: grid; gap: 6px; }
  .contact a { color: #93c5fd; font-weight: 700; font-size: 18px; min-height: 44px; display: inline-flex; align-items: center; }
  .err { color: #f87171; }
</style>
