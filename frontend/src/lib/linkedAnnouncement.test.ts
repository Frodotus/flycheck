import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findAnnouncement } from './linkedAnnouncement'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const ann = (id: string, end = '2026-12-11T14:00:00Z') => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [25.4651, 65.0121] },
  properties: { id, start: '2026-12-11T10:00:00Z', end, lat: 65.0121, lon: 25.4651, radius_m: 500 },
})
const fc = (...features: unknown[]) => ({ type: 'FeatureCollection', features }) as never

function deps(layers: unknown[]) {
  let listener: ((w: 'static' | 'feeds') => void) | null = null
  const getLayer = vi.fn(async () => { const l = layers.shift(); if (l instanceof Error) throw l; return l as never })
  return {
    d: { getLayer, onDataChange: (cb: (w: 'static' | 'feeds') => void) => { listener = cb; return () => { listener = null } }, now: () => NOW, timeoutMs: 10_000 },
    change: (w: 'static' | 'feeds') => listener?.(w),
    getLayer,
  }
}

describe('findAnnouncement', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('in the feed and not ended: its properties, asked around its centre', async () => {
    const { d, getLayer } = deps([fc(ann('x'), ann('n1'))])
    expect(await findAnnouncement('n1', 65.0121, 25.4651, d)).toMatchObject({ id: 'n1', radius_m: 500 })
    const bbox = getLayer.mock.calls[0] as unknown as [string, number[]]
    expect(bbox[0]).toBe('announcements')
    const [w, s, e, n] = bbox[1]
    expect(w < 25.4651 && e > 25.4651 && s < 65.0121 && n > 65.0121).toBe(true)
  })
  it('ended: null at once', async () => {
    const { d } = deps([fc(ann('n1', '2026-12-11T11:00:00Z'))])
    expect(await findAnnouncement('n1', 65.0121, 25.4651, d)).toBeNull()
  })
  it('not in the stored feed yet: found after the fresh feed arrives', async () => {
    const { d, change } = deps([fc(), fc(ann('n1'))])
    const p = findAnnouncement('n1', 65.0121, 25.4651, d)
    await vi.advanceTimersByTimeAsync(0)
    change('static') // not the feeds: keeps waiting
    await vi.advanceTimersByTimeAsync(0)
    change('feeds')
    expect(await p).toMatchObject({ id: 'n1' })
  })
  it('layer unavailable, then the feed: found', async () => {
    const { d, change } = deps([new Error('unavailable'), fc(ann('n1'))])
    const p = findAnnouncement('n1', 65.0121, 25.4651, d)
    await vi.advanceTimersByTimeAsync(0)
    change('feeds')
    expect(await p).toMatchObject({ id: 'n1' })
  })
  it('no fresh feed within the timeout: null', async () => {
    const { d } = deps([fc()])
    const p = findAnnouncement('n1', 65.0121, 25.4651, d)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await p).toBeNull()
  })
  it('still missing after the fresh feed: null', async () => {
    const { d, change } = deps([fc(), fc(ann('other'))])
    const p = findAnnouncement('n1', 65.0121, 25.4651, d)
    await vi.advanceTimersByTimeAsync(0)
    change('feeds')
    expect(await p).toBeNull()
  })
})
