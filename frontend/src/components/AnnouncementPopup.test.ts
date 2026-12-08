import { fireEvent, render, screen } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/local/app', () => ({ getContact: vi.fn() }))
import { getContact } from '../lib/local/app'
import AnnouncementPopup from './AnnouncementPopup.svelte'

const ann = {
  id: 'n1', start: '2026-12-07T08:00:00Z', end: '2026-12-07T10:00:00Z',
  max_alt_m: 150, radius_m: 500, description: 'Kuvauslento', type: 'drone',
}

describe('AnnouncementPopup', () => {
  beforeEach(() => vi.mocked(getContact).mockReset())

  it('shows details, hides contact until tapped, then shows it from memory', async () => {
    vi.mocked(getContact).mockReturnValue({ name: 'Matti M', phone: '+358 40 123' })
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    expect(screen.getByText(/7\.12\. 10:00–12:00/)).toBeTruthy()
    expect(screen.getByText('150 m')).toBeTruthy()
    expect(screen.getByText('500 m')).toBeTruthy()
    expect(screen.getByText('Kuvauslento')).toBeTruthy()
    expect(screen.queryByText('Matti M')).toBeNull()
    expect(getContact).not.toHaveBeenCalled() // not even read before the tap
    await fireEvent.click(screen.getByRole('button', { name: 'Näytä yhteystiedot' }))
    expect(getContact).toHaveBeenCalledWith('n1')
    expect(screen.getByText('Matti M')).toBeTruthy()
    const tel = screen.getByRole('link', { name: '+358 40 123' })
    expect(tel.getAttribute('href')).toBe('tel:+35840123')
  })

  it('contact not in memory (feed not fetched this session) → "Yhteystietoja ei saatu"', async () => {
    vi.mocked(getContact).mockReturnValue(null)
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    await fireEvent.click(screen.getByRole('button', { name: 'Näytä yhteystiedot' }))
    expect(screen.getByText('Yhteystietoja ei saatu')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Näytä yhteystiedot' })).toBeTruthy() // may retry later
  })

  it('heading shows the drone icon, not the flying saucer', () => {
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    const h2 = screen.getByRole('heading', { level: 2 })
    expect(h2.textContent).not.toContain('🛸')
    expect(h2.querySelector('svg[data-testid="drone-icon"]')).toBeTruthy()
  })
})
