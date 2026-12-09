import { describe, expect, it } from 'vitest'
import { formatDistance, formatTimeRange, nearestLimitText, verdictColor, verdictLabel } from './format'

describe('verdict', () => {
  it('labels', () => {
    expect(verdictLabel('voit')).toBe('Voit lentää')
    expect(verdictLabel('tarkista')).toBe('Tarkista')
    expect(verdictLabel('ei')).toBe('Ei')
  })
  it('colours', () => {
    expect(verdictColor('voit')).toBe('#4ade80')
    expect(verdictColor('tarkista')).toBe('#facc15')
    expect(verdictColor('ei')).toBe('#f87171')
  })
})

describe('formatDistance', () => {
  it('metres', () => {
    expect(formatDistance(850)).toBe('850 m')
    expect(formatDistance(849.6)).toBe('850 m')
    expect(formatDistance(0)).toBe('0 m')
  })
  it('km with decimal comma', () => {
    expect(formatDistance(1000)).toBe('1,0 km')
    expect(formatDistance(2840)).toBe('2,8 km')
    expect(formatDistance(12345)).toBe('12,3 km')
  })
})

describe('nearestLimitText', () => {
  it('formats', () => {
    expect(
      nearestLimitText({ name: 'EFJY CTR', kind: 'CTR', distance_m: 2800, bearing: 'W' }),
    ).toBe('↔ 2,8 km W · EFJY CTR')
  })
  it('null -> empty', () => {
    expect(nearestLimitText(null)).toBe('')
  })
  it('null distance (inf) -> empty', () => {
    expect(nearestLimitText({ name: 'X', kind: 'CTR', distance_m: null, bearing: 'W' })).toBe('')
  })
})

describe('formatTimeRange (Europe/Helsinki)', () => {
  it('same day', () => {
    expect(formatTimeRange('2026-12-07T08:00:00+00:00', '2026-12-07T10:30:00+00:00')).toBe('7.12. 10:00–12:30')
  })
  it('spanning days', () => {
    expect(formatTimeRange('2026-12-07T20:00:00Z', '2026-12-08T06:05:00Z')).toBe('7.12. 22:00 – 8.12. 08:05')
  })
  it('invalid input falls back to raw strings', () => {
    expect(formatTimeRange('x', 'y')).toBe('x – y')
  })
})

describe('shortReason', () => {
  it('cuts the explanation after " – "; keeps plain reasons; null → empty', async () => {
    const { shortReason } = await import('./format')
    expect(shortReason('Ilmakuvausrajoitusalue X – kuvaaminen vaatii luvan')).toBe('Ilmakuvausrajoitusalue X')
    expect(shortReason('Paino 2 kg ylittää sallitun 1,5 kg (tiheästi asuttu)')).toBe('Paino 2 kg ylittää sallitun 1,5 kg (tiheästi asuttu)')
    expect(shortReason(null)).toBe('')
  })
})

describe('ink: verdict colours as text follow the theme', () => {
  it('maps the three verdict colours to theme variables, passes others through', async () => {
    const { ink } = await import('./format')
    expect(ink('#4ade80')).toBe('var(--ok-ink)')
    expect(ink('#facc15')).toBe('var(--warn-ink)')
    expect(ink('#f87171')).toBe('var(--bad-ink)')
    expect(ink('#9aa4b2')).toBe('#9aa4b2')
  })
})
