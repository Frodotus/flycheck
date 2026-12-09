<script lang="ts">
  import Sheet from './Sheet.svelte'
  import { CATEGORY_IDS, CATEGORY_LABELS } from '../lib/categories'
  import { T, categoryLabel, lang } from '../lib/i18n'

  let { selected, onChange, onClose }: {
    selected: string[]
    onChange: (ids: string[]) => void
    onClose: () => void
  } = $props()

  const isOpen = (id: string) => /^a\d_/.test(id)
  const GROUPS = [ // Open first: the common case
    { key: 'cats.open', ids: CATEGORY_IDS.filter(isOpen) },
    { key: 'cats.sil16', ids: CATEGORY_IDS.filter((id) => !isOpen(id)) },
  ]

  function toggle(id: string) {
    const on = selected.includes(id)
    if (on && selected.length <= 1) return // at least one stays ticked
    const next = on ? selected.filter((x) => x !== id) : [...selected, id]
    onChange(CATEGORY_IDS.filter((x) => next.includes(x)))
  }
</script>

<Sheet title={$T('cats.title')} {onClose}>
  <h2>{$T('cats.title')}</h2>
  <p class="hint">{$T('cats.hint')}</p>
  {#each GROUPS as g (g.key)}
    <h3>{$T(g.key)}</h3>
    {#each g.ids as id (id)}
      <label class="opt">
        <input type="checkbox" checked={selected.includes(id)}
          disabled={selected.length <= 1 && selected.includes(id)} onchange={() => toggle(id)} />
        <span>{categoryLabel(id, CATEGORY_LABELS[id], $lang)}</span>
      </label>
    {/each}
  {/each}
</Sheet>

<style>
  h2 { margin: 4px 0 4px; font-size: 20px; }
  h3 { margin: 16px 0 4px; font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .hint { margin: 0 0 4px; color: var(--muted); font-size: 13px; }
  .opt {
    display: flex; align-items: center; gap: 14px; min-height: 52px; padding: 0 6px; font-size: 16px;
    border-bottom: 1px solid var(--line); cursor: pointer;
  }
  .opt input { width: 24px; height: 24px; accent-color: #4ade80; margin: 0; flex: none; }
  .opt input:disabled { opacity: 0.6; }
</style>
