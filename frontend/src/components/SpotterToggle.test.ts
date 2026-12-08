import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SpotterToggle from './SpotterToggle.svelte'

beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('SpotterToggle', () => {
  it('aria-pressed follows the prop and the label is Tarkkailija', () => {
    const { unmount } = render(SpotterToggle, { on: true, onToggle: vi.fn() })
    expect(screen.getByRole('button', { name: 'Tarkkailija' }).getAttribute('aria-pressed')).toBe('true')
    unmount()
    render(SpotterToggle, { on: false, onToggle: vi.fn() })
    expect(screen.getByRole('button', { name: 'Tarkkailija' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('click toggles and flashes the new state for ~1 s', async () => {
    const onToggle = vi.fn()
    render(SpotterToggle, { on: true, onToggle })
    await fireEvent.click(screen.getByRole('button', { name: 'Tarkkailija' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Ei tarkkailijaa')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(1100)
    expect(screen.getByText('Ei tarkkailijaa')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(200)
    expect(screen.queryByText('Ei tarkkailijaa')).toBeNull()
  })

  it('off → on flashes "Tarkkailija mukana"', async () => {
    render(SpotterToggle, { on: false, onToggle: vi.fn() })
    await fireEvent.click(screen.getByRole('button', { name: 'Tarkkailija' }))
    expect(screen.getByText('Tarkkailija mukana')).toBeTruthy()
  })

  it('is the eye button', () => {
    render(SpotterToggle, { on: true, onToggle: vi.fn() })
    const b = screen.getByRole('button', { name: 'Tarkkailija' })
    expect(b.className).toContain('eye')
  })
})
