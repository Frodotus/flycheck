import { describe, expect, it } from 'vitest'
import { bufferOutline, simplify, type PlanarBox, type PlanarPolygon } from '../src/buffer'
import { distanceToGeometry } from '../src/geo'

const R = 150
const square = (x: number, y: number, w: number, hgt = w): PlanarPolygon =>
  [[[x, y], [x + w, y], [x + w, y + hgt], [x, y + hgt], [x, y]]]

/** Distance from a point to the union of the polygons (0 inside). */
const dist = (p: number[], polys: PlanarPolygon[]) =>
  Math.min(...polys.map((rings) => distanceToGeometry([p[0], p[1]], { type: 'Polygon', coordinates: rings })))

/** Every vertex and segment midpoint of the outline lies in [r, r + 7 h] from the polygons. */
function expectWithinBound(lines: number[][][], polys: PlanarPolygon[], h: number) {
  expect(lines.length).toBeGreaterThan(0)
  for (const l of lines) {
    for (let i = 0; i < l.length; i++) {
      const pts = i + 1 < l.length ? [l[i], [(l[i][0] + l[i + 1][0]) / 2, (l[i][1] + l[i + 1][1]) / 2]] : [l[i]]
      for (const p of pts) {
        const d = dist(p, polys)
        expect(d, `${p}`).toBeGreaterThanOrEqual(R) // never inside the true buffer
        expect(d, `${p}`).toBeLessThanOrEqual(R + 7 * h)
      }
    }
  }
}
const closed = (l: number[][]) => l[0][0] === l[l.length - 1][0] && l[0][1] === l[l.length - 1][1]
const WIN: PlanarBox = [-2000, -2000, 2000, 2000]

describe('bufferOutline (planar buffer + union on a distance raster)', () => {
  it('one square: one closed ring between r and r + 7h from it', () => {
    const polys = [square(0, 0, 100)]
    const { lines, cellM } = bufferOutline(polys, R, WIN)
    expect(cellM).toBeGreaterThanOrEqual(1)
    expect(lines).toHaveLength(1)
    expect(closed(lines[0])).toBe(true)
    expectWithinBound(lines, polys, cellM)
  })

  it('still bounded with a coarse raster (few nodes)', () => {
    const polys = [square(0, 0, 100), square(500, 300, 40, 300)]
    const { lines, cellM } = bufferOutline(polys, R, WIN, { maxNodes: 20_000 })
    expect(cellM).toBeGreaterThan(10)
    expectWithinBound(lines, polys, cellM)
  })

  it('areas closer than 2r merge into one outline; farther apart they stay two', () => {
    const near = [square(0, 0, 100), square(350, 0, 100)] // 250 m gap
    expect(bufferOutline(near, R, WIN).lines).toHaveLength(1)
    const far = [square(0, 0, 100), square(500, 0, 100)] // 400 m gap
    const out = bufferOutline(far, R, WIN)
    expect(out.lines).toHaveLength(2)
    expectWithinBound(out.lines, far, out.cellM)
  })

  it('a hole wider than 2r keeps an inner outline; a narrow one is filled', () => {
    const ring = (hole: number): PlanarPolygon => {
      const o = (1000 - hole) / 2
      return [square(-500, -500, 1000)[0], [[-500 + o, -500 + o], [-500 + o, 500 - o], [500 - o, 500 - o], [500 - o, -500 + o], [-500 + o, -500 + o]]]
    }
    const wide = bufferOutline([ring(600)], R, WIN)
    expect(wide.lines).toHaveLength(2)
    expectWithinBound(wide.lines, [ring(600)], wide.cellM)
    expect(bufferOutline([ring(200)], R, WIN).lines).toHaveLength(1)
  })

  it('a sliver thinner than the raster is still buffered', () => {
    const sliver: PlanarPolygon[] = [[[[0, 0], [600, 0], [600, 0.5], [0, 0.5], [0, 0]]]]
    const out = bufferOutline(sliver, R, WIN, { maxNodes: 50_000 })
    expect(out.lines).toHaveLength(1)
    expectWithinBound(out.lines, sliver, out.cellM)
  })

  it('clipped to the window widened by r; an area just outside the window still counts', () => {
    const win: PlanarBox = [0, 0, 500, 500]
    const polys = [square(-200, 200, 100)] // left of the window, its buffer reaches in
    const { lines, cellM } = bufferOutline(polys, R, win)
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) for (const [x, y] of l) {
      expect(x).toBeGreaterThanOrEqual(-R - 1e-9)
      expect(x).toBeLessThanOrEqual(500 + R + 1e-9)
      expect(y).toBeGreaterThanOrEqual(-R - 1e-9)
      expect(y).toBeLessThanOrEqual(500 + R + 1e-9)
    }
    expectWithinBound(lines, polys, cellM)
  })

  it('no polygons: no outline', () => {
    expect(bufferOutline([], R, WIN).lines).toEqual([])
  })

  it('simplify keeps the ends and drops points within the tolerance', () => {
    expect(simplify([[0, 0], [1, 0.1], [2, 0], [3, 5], [4, 0]], 0.5)).toEqual([[0, 0], [2, 0], [3, 5], [4, 0]])
  })
})
