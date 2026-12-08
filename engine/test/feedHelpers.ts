import { parseTemporary } from '../src/flyk'

export const LAT = 62.0
export const LON = 25.0
export type Obj = Record<string, unknown>

export function ring(cx = LON, cy = LAT, d = 0.01): number[][] {
  return [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]
}
export function feat(code: string | null = 'T1', cls: string | null = 'TEMPO D', o: Obj = {}): Obj {
  const { coords, name, ...extra } = o
  return {
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [coords ?? ring()] },
    properties: {
      code, name: name ?? code, airspaceclass: cls, lower: 'GND', upper: '700 FT MSL', start: null, end: null,
      active: true, becomingActive: false, ...extra,
    },
  }
}
export const fc = (...features: Obj[]) => JSON.stringify({ type: 'FeatureCollection', features })
export const one = (code = 'T1', cls: string | null = 'TEMPO D', o: Obj = {}) => parseTemporary(fc(feat(code, cls, o))).areas[0]
export function broken(code = 'LAT', cls: string | null = 'TEMPO R', o: Obj = {}, verts: number[][] = []): Obj {
  const f = feat(code, cls, o)
  ;(f.geometry as Obj).coordinates = [['1,2NaN', ...verts]]
  return f
}
