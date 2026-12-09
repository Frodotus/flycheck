import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import UpdateBanner from './UpdateBanner.svelte'

describe('UpdateBanner', () => {
  it('says a new version is available; Päivitä updates, ✕ dismisses', async () => {
    const onUpdate = vi.fn(), onDismiss = vi.fn()
    render(UpdateBanner, { onUpdate, onDismiss })
    expect(screen.getByRole('status').textContent).toContain('Uusi versio saatavilla')
    await fireEvent.click(screen.getByRole('button', { name: 'Päivitä' }))
    expect(onUpdate).toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Sulje' }))
    expect(onDismiss).toHaveBeenCalled()
  })
})
