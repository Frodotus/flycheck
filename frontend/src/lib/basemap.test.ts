import { describe, expect, it } from 'vitest'
import { MML_ATTRIBUTION, mapStyle } from './basemap'

type Raster = { glyphs: string; sources: Record<string, { type: string; tiles: string[]; attribution: string }>; layers: { type: string; paint?: Record<string, number> }[] }

describe('mapStyle', () => {
  it('street map follows the theme', () => {
    expect(mapStyle('street', 'dark', '')).toBe('https://tiles.openfreemap.org/styles/dark')
    expect(mapStyle('street', 'light', '')).toBe('https://tiles.openfreemap.org/styles/positron')
  })
  it('MML maps are raster styles on the MML host with the key and the CC BY attribution', () => {
    for (const [b, layer] of [['topo', 'maastokartta'], ['aerial', 'ortokuva']] as const) {
      const s = mapStyle(b, 'light', 'K1') as unknown as Raster
      const src = Object.values(s.sources)[0]
      expect(src.type).toBe('raster')
      expect(src.tiles[0]).toMatch(new RegExp(`^https://avoin-karttakuva\\.maanmittauslaitos\\.fi/avoin/wmts/1\\.0\\.0/${layer}/default/WGS84_Pseudo-Mercator/\\{z\\}/\\{y\\}/\\{x\\}\\.(png|jpg)\\?api-key=K1$`))
      expect(src.attribution).toBe(MML_ATTRIBUTION)
      expect(MML_ATTRIBUTION).toContain('© Maanmittauslaitos (CC BY 4.0)')
      // our overlays use text labels: a raster style still needs a glyph source
      expect(s.glyphs).toMatch(/^https:\/\/tiles\.openfreemap\.org\/fonts\//)
    }
  })
  it('the dark theme dims the topographic map, not the aerial photo', () => {
    const paint = (b: 'topo' | 'aerial', t: 'dark' | 'light') =>
      (mapStyle(b, t, 'K') as unknown as Raster).layers[0].paint ?? {}
    expect(paint('topo', 'dark')['raster-brightness-max']).toBeLessThan(1)
    expect(paint('topo', 'light')['raster-brightness-max'] ?? 1).toBe(1)
    expect(paint('aerial', 'dark')['raster-brightness-max'] ?? 1).toBe(1)
  })
  it('without a key an MML choice falls back to the street map', () => {
    expect(mapStyle('topo', 'dark', '')).toBe('https://tiles.openfreemap.org/styles/dark')
  })
})

describe('BLANK_STYLE', () => {
  it('is an inline style with no tiles: always loads, keeps the glyphs for our labels', async () => {
    const { BLANK_STYLE } = await import('./basemap')
    expect(BLANK_STYLE.sources).toEqual({})
    expect(BLANK_STYLE.glyphs).toMatch(/^https:\/\/tiles\.openfreemap\.org\/fonts\//)
  })
})

describe('MML zoom range', () => {
  it('both layers stop at zoom 18 (the WGS84_Pseudo-Mercator matrix set ends there; 19 is 404)', () => {
    for (const b of ['topo', 'aerial'] as const) {
      const s = mapStyle(b, 'light', 'K') as unknown as { sources: Record<string, { maxzoom: number }> }
      expect(Object.values(s.sources)[0].maxzoom).toBe(18)
    }
  })
})

describe('topo map under our overlays', () => {
  it('is muted (less saturated) so zones and lines stand out; the aerial photo stays as shot', () => {
    for (const t of ['light', 'dark'] as const) {
      const p = (mapStyle('topo', t, 'K') as unknown as { layers: { paint: Record<string, number> }[] }).layers[0].paint
      expect(p['raster-saturation']).toBeLessThan(0)
    }
    const a = (mapStyle('aerial', 'light', 'K') as unknown as { layers: { paint: Record<string, number> }[] }).layers[0].paint
    expect(a['raster-saturation'] ?? 0).toBe(0)
  })
})
