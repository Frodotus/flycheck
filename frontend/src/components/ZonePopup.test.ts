import { render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import ZonePopup from './ZonePopup.svelte'

describe('ZonePopup', () => {
  it('lists each zone with its type and vertical limits above ground', () => {
    render(ZonePopup, {
      zones: [
        { name: 'TSA 9', kind: 'TSA', floor_m: 150, ceiling_m: null },
        { name: 'EFD 123', kind: 'D', floor_m: 60.4, ceiling_m: 299.6 },
      ],
      onClose: vi.fn(),
    })
    expect(screen.getByText('EFD 123')).toBeTruthy()
    expect(screen.getByText('Vaara-alue (D)')).toBeTruthy()
    expect(screen.getByText('60–300 m maanpinnasta')).toBeTruthy()
    expect(screen.getByText('TSA 9')).toBeTruthy()
    expect(screen.getByText('150 m maanpinnasta ylöspäin')).toBeTruthy()
  })
  it('unknown kind still shows the name', () => {
    render(ZonePopup, { zones: [{ name: 'X', kind: 'WEIRD', floor_m: 0, ceiling_m: 50 }], onClose: vi.fn() })
    expect(screen.getByText('X')).toBeTruthy()
    expect(screen.getByText('0–50 m maanpinnasta')).toBeTruthy()
  })
})
