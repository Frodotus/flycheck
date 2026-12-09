import { describe, expect, it, vi } from 'vitest'
import { DRONE_ROTORS, drawArt16, drawDrone } from './droneIcon'

describe('drone icon', () => {
  it('is a quadcopter: four rotors, symmetric around the centre', () => {
    expect(DRONE_ROTORS).toHaveLength(4)
    const cx = DRONE_ROTORS.reduce((a, r) => a + r.x, 0) / 4
    const cy = DRONE_ROTORS.reduce((a, r) => a + r.y, 0) / 4
    expect([cx, cy]).toEqual([12, 12])
  })
  it('draws a dark outline pass first, then the coloured pass, scaled to the size', () => {
    const calls: string[] = []
    const g = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(k); void a }),
      set: (t, k: string, v) => { if (k === 'strokeStyle') calls.push(`stroke=${v}`); t[k] = v; return true },
    })
    drawDrone(g as unknown as CanvasRenderingContext2D, 48, '#a78bfa')
    expect(calls).toContain('scale')
    const dark = calls.indexOf('stroke=#0b0f14'), colour = calls.indexOf('stroke=#a78bfa')
    expect(dark).toBeGreaterThanOrEqual(0)
    expect(colour).toBeGreaterThan(dark)
    expect(calls.filter((c) => c === 'arc').length).toBe(8) // 4 rotors × 2 passes
  })
  it('Art. 16 badge: a dark disc with a coloured ring and "16" in white', () => {
    const calls: string[] = []
    const g = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(k === 'fillText' ? `text=${a[0]}` : k) }),
      set: (t, k: string, v) => { if (k === 'strokeStyle' || k === 'fillStyle') calls.push(`${k}=${v}`); t[k] = v; return true },
    })
    drawArt16(g as unknown as CanvasRenderingContext2D, 48, '#a78bfa')
    expect(calls).toContain('arc')
    expect(calls).toContain('fillStyle=#0b0f14')
    expect(calls).toContain('strokeStyle=#a78bfa')
    expect(calls.indexOf('fillStyle=#ffffff')).toBeLessThan(calls.indexOf('text=16'))
    expect(calls).toContain('text=16')
  })
})
