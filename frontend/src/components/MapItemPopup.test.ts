import { render, screen } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lang } from '../lib/i18n'
import MapItemPopup from './MapItemPopup.svelte'

describe('MapItemPopup', () => {
  beforeEach(() => lang.set('fi'))

  it('plane: callsign, altitude, speed, heading, data age and a link to adsb.lol', () => {
    render(MapItemPopup, {
      item: { kind: 'aircraft', props: { hex: '4ca7b3', callsign: 'FIN1AM', alt_ft: 3500, gs_kt: 250, track: 45, seen_s: 3 } },
      onClose: vi.fn(),
    })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('FIN1AM')
    expect(screen.getByText('1067 m (3500 ft)')).toBeTruthy()
    expect(screen.getByText('250 kt (463 km/h)')).toBeTruthy()
    expect(screen.getByText('045°')).toBeTruthy()
    expect(screen.getByText('3 s sitten')).toBeTruthy()
    expect(screen.getByText('4CA7B3')).toBeTruthy()
    expect(screen.getByRole('link', { name: /adsb\.lol/ }).getAttribute('href')).toBe('https://globe.adsb.lol/?icao=4ca7b3')
  })
  it('plane without callsign or altitude: hex as the title, dashes for the unknowns', () => {
    render(MapItemPopup, { item: { kind: 'aircraft', props: { hex: 'abc123', callsign: '', alt_ft: null } }, onClose: vi.fn() })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('ABC123')
    expect(screen.getAllByText('–').length).toBeGreaterThan(0)
  })
  it('obstacle: type in words, heights above ground and sea level, lit, id, source', () => {
    render(MapItemPopup, {
      item: { kind: 'obstacle', props: { id: 'EFINOB 10031', type: 'Chimney', height_agl_m: 130, elev_msl_m: 212, lit: true } },
      onClose: vi.fn(),
    })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Savupiippu')
    expect(screen.getByText('130 m')).toBeTruthy()
    expect(screen.getByText('212 m MSL')).toBeTruthy()
    expect(screen.getByText('Kyllä')).toBeTruthy()
    expect(screen.getByText('EFINOB 10031')).toBeTruthy()
    expect(screen.getByText('Fintraffic (AIS)')).toBeTruthy()
  })
  it('airfield: readable name, ICAO, type in words, source', () => {
    render(MapItemPopup, { item: { kind: 'aerodrome', props: { name: 'HELSINKI MALMI', icao: 'EFHF', type: 8 } }, onClose: vi.fn() })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Helsinki Malmi')
    expect(screen.getByText('EFHF')).toBeTruthy()
    expect(screen.getByText('Suljettu lentopaikka')).toBeTruthy()
    expect(screen.getByText('OpenAIP')).toBeTruthy()
  })
  it('in English too', () => {
    lang.set('en')
    render(MapItemPopup, { item: { kind: 'aerodrome', props: { name: 'JYVÄSKYLÄ', icao: 'EFJY', type: 3 } }, onClose: vi.fn() })
    expect(screen.getByText('International airport')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Jyväskylä')
  })
})
