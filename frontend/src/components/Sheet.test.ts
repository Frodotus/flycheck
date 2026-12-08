import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import CategorySheet from './CategorySheet.svelte'

const props = () => ({
  selected: ['rc_1_5'], onChange: vi.fn(), onClose: vi.fn(),
})

describe('Sheet behaviour (via CategorySheet)', () => {
  it('Escape closes', async () => {
    const p = props()
    render(CategorySheet, p)
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalledTimes(1)
  })

  it('moves focus into the sheet and returns it on close', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const r = render(CategorySheet, props())
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    r.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
