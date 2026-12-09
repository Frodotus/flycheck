// Base map styles: OpenFreeMap street map (dark/light) and Maanmittauslaitos open WMTS rasters.
import type { StyleSpecification } from 'maplibre-gl'
import type { Basemap, Theme } from './prefs'

const OFM = 'https://tiles.openfreemap.org'
const MML_WMTS = 'https://avoin-karttakuva.maanmittauslaitos.fi/avoin/wmts/1.0.0'
export const MML_ATTRIBUTION = '© Maanmittauslaitos (CC BY 4.0)'
export const MML_HOST = 'avoin-karttakuva.maanmittauslaitos.fi'

const MML_LAYERS = {
  topo: { layer: 'maastokartta', ext: 'png', maxzoom: 18 },
  aerial: { layer: 'ortokuva', ext: 'jpg', maxzoom: 18 },
} as const

/** Stand-in when a base style cannot be loaded (offline): no tiles, so it always loads and our layers come back. */
export const BLANK_STYLE: StyleSpecification = { version: 8, glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`, sources: {}, layers: [] }

export function mapStyle(basemap: Basemap, theme: Theme, mmlKey: string): string | StyleSpecification {
  if (basemap === 'street' || !mmlKey) return `${OFM}/styles/${theme === 'dark' ? 'dark' : 'positron'}`
  const { layer, ext, maxzoom } = MML_LAYERS[basemap]
  const tile = `${MML_WMTS}/${layer}/default/WGS84_Pseudo-Mercator/{z}/{y}/{x}.${ext}?api-key=${encodeURIComponent(mmlKey)}`
  // the topo map's own reds, oranges and greens compete with our zones: muted, so the overlays stand
  // out (and dimmed on the dark theme, where a bright paper map glares); the photo stays as shot
  const paint = basemap !== 'topo' ? {}
    : theme === 'dark' ? { 'raster-saturation': -0.6, 'raster-brightness-max': 0.75 }
    : { 'raster-saturation': -0.6, 'raster-brightness-min': 0.15 }
  return {
    version: 8,
    glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
    sources: { mml: { type: 'raster', tiles: [tile], tileSize: 256, maxzoom, attribution: MML_ATTRIBUTION } },
    layers: [{ id: 'mml', type: 'raster', source: 'mml', paint }],
  }
}
