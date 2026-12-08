import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import AltitudeBar from './AltitudeBar.svelte'

describe('AltitudeBar', () => {
  it('shows a single marker with max_agl_m text', () => {
    const { container } = render(AltitudeBar, { maxAgl: 110, traffic: false, color: '#4ade80' })
    expect(screen.getByText('110 m')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="alt-marker"]').length).toBe(1)
    expect(screen.queryByText('✈︎')).toBeNull()
  })
  it('null → "–" and no marker', () => {
    const { container } = render(AltitudeBar, { maxAgl: null, traffic: false, color: '#4ade80' })
    expect(screen.getByText('–')).toBeTruthy()
    expect(container.querySelector('[data-testid="alt-marker"]')).toBeNull()
  })
  it('plane icon iff traffic', () => {
    render(AltitudeBar, { maxAgl: 50, traffic: true, color: '#4ade80' })
    expect(screen.getByText('✈︎')).toBeTruthy()
  })
  it('has no other labels', () => {
    const { container } = render(AltitudeBar, { maxAgl: 120, traffic: false, color: '#4ade80' })
    expect(container.textContent?.trim()).toBe('120 m')
  })
})

describe('AltitudeBar zones', () => {
  const zones = [
    { name: 'EFD507', kind: 'D', floor_m: 0, ceiling_m: 200 },
    { name: 'C', kind: 'UAS_RESTRICTIVE', floor_m: 60, ceiling_m: null },
  ]
  it('draws one segment per zone slice with the map colour', () => {
    const { container } = render(AltitudeBar, { maxAgl: 120, traffic: false, color: '#facc15', zones, profileMax: 120 })
    const segs = container.querySelectorAll('[data-testid="zone-seg"]')
    expect(segs.length).toBe(2) // D below 60 m, the restrictive UAS zone (a drone limit) above it
    expect((segs[0] as HTMLElement).style.background).toBe('rgb(251, 146, 60)')
    expect((segs[1] as HTMLElement).style.background).toBe('rgb(253, 186, 116)')
  })
  it('labels zone boundaries in metres', () => {
    render(AltitudeBar, { maxAgl: 120, traffic: false, color: '#facc15',
      zones: [{ name: 'C', kind: 'UAS_RESTRICTIVE', floor_m: 60, ceiling_m: null }], profileMax: 120 })
    expect(screen.getByText('60')).toBeTruthy()
  })
  it('hatches above the profile max', () => {
    const { container } = render(AltitudeBar, { maxAgl: 120, traffic: false, color: '#4ade80', zones: [], profileMax: 120 })
    const h = container.querySelector('[data-testid="above-profile"]') as HTMLElement
    expect(h).toBeTruthy()
    expect(parseFloat(h.style.bottom)).toBeCloseTo(41.4, 1)
  })
  it('hatch starts higher for a 300 m profile', () => {
    const { container } = render(AltitudeBar, { maxAgl: 300, traffic: false, color: '#4ade80', zones: [], profileMax: 300 })
    const h = container.querySelector('[data-testid="above-profile"]') as HTMLElement
    expect(parseFloat(h.style.bottom)).toBeCloseTo(65.5, 1)
  })
  it('free airspace takes the verdict colour (red when the answer is Ei, e.g. too heavy)', () => {
    const { container } = render(AltitudeBar, { maxAgl: 50, traffic: false, color: '#f87171', zones: [], profileMax: 50 })
    const f = container.querySelector('[data-testid="free"]') as HTMLElement
    expect(f.style.background).toBe('rgb(248, 113, 113)')
  })
  it('free airspace below the profile max is green', () => {
    const { container } = render(AltitudeBar, { maxAgl: 120, traffic: false, color: '#4ade80', zones: [], profileMax: 120 })
    const f = container.querySelector('[data-testid="free"]') as HTMLElement
    expect(parseFloat(f.style.height)).toBeCloseTo(41.4, 1)
    expect(f.style.background).toBe('rgb(74, 222, 128)')
  })
  it('a zone on the bar is a button that reports its height band', async () => {
    const onZoneClick = vi.fn()
    render(AltitudeBar, {
      maxAgl: 60, traffic: false, color: '#4ade80', onZoneClick,
      zones: [{ name: 'EFD 123', kind: 'D', floor_m: 60, ceiling_m: 300 }],
    })
    await fireEvent.click(screen.getByRole('button', { name: /EFD 123/ }))
    expect(onZoneClick).toHaveBeenCalledWith({ from: 60, to: 300 })
  })
})
