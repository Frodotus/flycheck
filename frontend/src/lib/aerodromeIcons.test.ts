import { describe, expect, it } from 'vitest'
import { AERODROME_KINDS, drawAerodrome } from './aerodromeIcons'

function record(kind: (typeof AERODROME_KINDS)[number]) {
  const calls: string[] = []
  const g = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(`${k}(${a.join(' ')})`) }),
    set: (t, k: string, v) => { if (k === 'strokeStyle' || k === 'fillStyle') calls.push(`${k}=${v}`); t[k] = v; return true },
  })
  drawAerodrome(g as unknown as CanvasRenderingContext2D, kind, 36)
  return calls
}

describe('aerodrome icons', () => {
  it('kinds: airport, airfield, heliport, closed', () => {
    expect([...AERODROME_KINDS]).toEqual(['airport', 'airfield', 'heliport', 'closed'])
  })
  it('every kind has a dark outline for contrast and its own drawing; heliport says H', () => {
    const seen = new Set<string>()
    for (const k of AERODROME_KINDS) {
      const calls = record(k)
      expect(calls.some((c) => c.endsWith('=#0b0f14')), k).toBe(true)
      seen.add(calls.join(','))
    }
    expect(seen.size).toBe(AERODROME_KINDS.length)
    expect(record('heliport').some((c) => c.startsWith('fillText(H'))).toBe(true)
  })
})
