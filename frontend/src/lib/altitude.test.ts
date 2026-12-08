import { describe, expect, it } from 'vitest'
import { BAR_SCALE_M, barPct, zoneSegments, zoneLabels, zonesAt, ZONE_BAR_COLOURS } from './altitude'
import type { ZoneBand } from './types'

const z = (kind: string, floor_m: number, ceiling_m: number | null, name = kind): ZoneBand =>
  ({ name, kind, floor_m, ceiling_m })

describe('bar scale', () => {
  it('is 700 m for every profile', () => {
    expect(BAR_SCALE_M).toBe(700)
  })
  it('square-root positions: 0 → 0 %, 700 → 100 %, 120 ≈ 41 %, clipped', () => {
    expect(barPct(0)).toBe(0)
    expect(barPct(700)).toBe(100)
    expect(barPct(120)).toBeCloseTo(41.4, 1)
    expect(barPct(900)).toBe(100)
    expect(barPct(-5)).toBe(0)
  })
})

describe('zoneSegments', () => {
  it('no zones → empty', () => {
    expect(zoneSegments([], 150)).toEqual([])
  })
  it('clips to scale and uses map colour', () => {
    expect(zoneSegments([z('UAS_RESTRICTIVE', 120, null)], 150)).toEqual([
      { from: 120, to: 150, colour: ZONE_BAR_COLOURS.UAS_RESTRICTIVE, name: 'UAS_RESTRICTIVE' },
    ])
  })
  it('overlap: most restrictive wins per slice', () => {
    const segs = zoneSegments([z('D', 0, 200, 'EFD507'), z('UAS_PROHIBITING', 120, null, 'P1')], 150)
    expect(segs).toEqual([
      { from: 0, to: 120, colour: ZONE_BAR_COLOURS.D, name: 'EFD507' },
      { from: 120, to: 150, colour: ZONE_BAR_COLOURS.UAS_PROHIBITING, name: 'P1' },
    ])
  })
  it('zone entirely above scale dropped', () => {
    expect(zoneSegments([z('R', 400, null)], 150)).toEqual([])
  })
  it('adjacent equal slices merge', () => {
    expect(zoneSegments([z('D', 0, 60), z('D', 60, 100)], 150)).toEqual([
      { from: 0, to: 100, colour: ZONE_BAR_COLOURS.D, name: 'D' },
    ])
  })
})

describe('zoneLabels', () => {
  it('floors and ceilings inside the scale, not 0 or top', () => {
    expect(zoneLabels([z('D', 0, 200), z('UAS_RESTRICTIVE', 120, null)], 150, null)).toEqual([120])
  })
  it('hides labels within 6 % of bar height of the max marker', () => {
    expect(zoneLabels([z('UAS_RESTRICTIVE', 130, 300)], 700, 120)).toEqual([300])
  })
  it('hides labels too close to each other, keeping the lower', () => {
    expect(zoneLabels([z('D', 400, 420)], 700, null)).toEqual([400])
  })
})

describe('zonesAt', () => {
  it('returns every zone overlapping the band, most restrictive first', () => {
    const zs = [z('D', 0, 300, 'EFD1'), z('TSA', 150, null, 'TSA9'), z('P', 400, 600, 'EFP')]
    expect(zonesAt(zs, 150, 300).map((x) => x.name)).toEqual(['TSA9', 'EFD1'])
    expect(zonesAt(zs, 0, 150).map((x) => x.name)).toEqual(['EFD1'])
    expect(zonesAt(zs, 300, 400).map((x) => x.name)).toEqual(['TSA9'])
  })
})
