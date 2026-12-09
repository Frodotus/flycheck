import { describe, expect, it } from 'vitest'
import { OBSTACLE_KINDS, drawObstacle } from './obstacleIcons'

function record(kind: (typeof OBSTACLE_KINDS)[number], colour: string) {
  const calls: string[] = []
  const g = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(`${k}(${a.join(' ')})`) }),
    set: (t, k: string, v) => { if (k === 'strokeStyle' || k === 'fillStyle') calls.push(`${k}=${v}`); t[k] = v; return true },
  })
  drawObstacle(g as unknown as CanvasRenderingContext2D, kind, 40, colour)
  return calls
}

describe('obstacle icons', () => {
  it('one drawing per kind: turbine, mast, chimney, crane, other', () => {
    expect([...OBSTACLE_KINDS]).toEqual(['turbine', 'mast', 'chimney', 'crane', 'other'])
  })
  it('each kind draws a dark outline pass first, then the colour pass, and the kinds differ', () => {
    const seen = new Set<string>()
    for (const k of OBSTACLE_KINDS) {
      const calls = record(k, '#fb923c')
      const dark = calls.findIndex((c) => c.endsWith('=#0b0f14'))
      const colour = calls.findIndex((c) => c.endsWith('=#fb923c'))
      expect(dark, k).toBeGreaterThanOrEqual(0)
      expect(colour, k).toBeGreaterThan(dark)
      seen.add(calls.join(','))
    }
    expect(seen.size).toBe(OBSTACLE_KINDS.length)
  })
})
