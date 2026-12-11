import { render, screen } from '@testing-library/svelte'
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

  it('shows the details and the contact at once, from memory', () => {
    vi.mocked(getContact).mockReturnValue({ name: 'Matti M', phone: '+358 40 123' })
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    expect(screen.getByText(/7\.12\. 10:00–12:00/)).toBeTruthy()
    expect(screen.getByText('150 m')).toBeTruthy()
    expect(screen.getByText('500 m')).toBeTruthy()
    expect(screen.getByText('Kuvauslento')).toBeTruthy()
    expect(getContact).toHaveBeenCalledWith('n1')
    expect(screen.getByText('Matti M')).toBeTruthy()
    expect(screen.getByRole('link', { name: '+358 40 123' }).getAttribute('href')).toBe('tel:+35840123')
    expect(screen.queryByRole('button', { name: 'Näytä yhteystiedot' })).toBeNull()
  })

  it('contact not in memory (feed not fetched this session) → "Yhteystietoja ei saatu"', () => {
    vi.mocked(getContact).mockReturnValue(null)
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    expect(screen.getByText('Yhteystietoja ei saatu')).toBeTruthy()
  })

  it('heading shows the drone icon, not the flying saucer', () => {
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    const h2 = screen.getByRole('heading', { level: 2 })
    expect(h2.textContent).not.toContain('🛸')
    expect(h2.querySelector('svg[data-testid="drone-icon"]')).toBeTruthy()
  })

  it('Art. 16 flight says so; an ordinary one does not', () => {
    vi.mocked(getContact).mockReturnValue(null)
    const { unmount } = render(AnnouncementPopup, { announcement: { ...ann, type: 'art16' }, onClose: vi.fn() })
    expect(screen.getByText('Art. 16 (kerho tai yhdistys)')).toBeTruthy()
    unmount()
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    expect(screen.queryByText(/Art\. 16/)).toBeNull()
  })
})

describe('AnnouncementPopup share', () => {
  it('a share button next to ✕ calls onShare', async () => {
    const onShare = vi.fn()
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn(), onShare })
    const b = screen.getByRole('button', { name: 'Jaa sijainti' })
    b.click()
    expect(onShare).toHaveBeenCalledOnce()
  })
  it('no onShare → no share button', () => {
    render(AnnouncementPopup, { announcement: ann, onClose: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Jaa sijainti' })).toBeNull()
  })
})
