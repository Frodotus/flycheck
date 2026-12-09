import { describe, expect, it } from 'vitest'
import { drawNoPhoto } from './noPhotoIcon'

describe('no-photography icon', () => {
  it('is a white disc with a red ring and slash over a dark camera, scaled to the size', () => {
    const calls: string[] = []
    const g = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(k); void a }),
      set: (t, k: string, v) => { if (k === 'strokeStyle' || k === 'fillStyle') calls.push(`${k}=${v}`); t[k] = v; return true },
    })
    drawNoPhoto(g as unknown as CanvasRenderingContext2D, 48)
    expect(calls).toContain('scale')
    const white = calls.indexOf('fillStyle=#ffffff')
    const camera = calls.indexOf('fillStyle=#1f2937')
    const red = calls.lastIndexOf('strokeStyle=#dc2626')
    expect(white).toBeGreaterThanOrEqual(0)
    expect(camera).toBeGreaterThan(white) // camera on the disc
    expect(red).toBeGreaterThan(camera) // ring and slash on top of the camera
    expect(calls.slice(red)).toContain('lineTo') // the slash
  })
})
