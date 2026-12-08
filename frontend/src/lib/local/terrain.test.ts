// @vitest-environment node
// Open-Meteo elevation cached per 100 m EPSG:3067 square; failures are not cached.
import { describe, expect, it } from 'vitest'
import { fromXY, toXY } from '@flycheck/engine'
import { Terrain } from './terrain'
import { DEFAULTS, TERRAIN_TTL_S } from './config'
import { memoryDb } from './idb'
import { NOW, json, mockNet } from './testkit'

const [x0, y0] = toXY(60.0, 25.5).map((v) => Math.floor(v / 100) * 100)
const pt = (dx: number, dy: number): [number, number] => {
  const [lon, lat] = fromXY(x0 + dx, y0 + dy)
  return [lat, lon]
}

describe('terrain', () => {
  it('one request per 100 m square', async () => {
    const net = mockNet()
    const t = new Terrain({ url: DEFAULTS.elevationUrl, fetch: net.fetch, db: memoryDb(), clock: () => NOW })
    expect(await t.elevation(...pt(50, 50))).toBe(85)
    expect(await t.elevation(...pt(5, 95))).toBe(85)
    expect(await t.elevation(...pt(95, 5))).toBe(85)
    const elev = () => net.calls.filter((u) => u.startsWith(DEFAULTS.elevationUrl)).length
    expect(elev()).toBe(1)
    expect(await t.elevation(...pt(150, 50))).toBe(85)
    expect(await t.elevation(...pt(50, -50))).toBe(85)
    expect(elev()).toBe(3)
  })

  it('failures are not cached; a malformed answer is a failure', async () => {
    const net = mockNet()
    let n = 0
    net.use((u) => (u.includes('elevation') && n++ < 2 ? (n === 1 ? new Response('', { status: 500 }) : json({ elevation: ['x'] })) : undefined))
    const t = new Terrain({ url: DEFAULTS.elevationUrl, fetch: net.fetch, db: memoryDb(), clock: () => NOW })
    expect(await t.elevation(...pt(50, 50))).toBeNull()
    expect(await t.elevation(...pt(50, 50))).toBeNull()
    expect(await t.elevation(...pt(50, 50))).toBe(85)
  })

  it('persisted across instances, refetched after the TTL', async () => {
    const net = mockNet()
    let now = NOW
    const db = memoryDb()
    await new Terrain({ url: DEFAULTS.elevationUrl, fetch: net.fetch, db, clock: () => now }).elevation(...pt(50, 50))
    net.offline = true
    const t = new Terrain({ url: DEFAULTS.elevationUrl, fetch: net.fetch, db, clock: () => now })
    expect(await t.elevation(...pt(50, 50))).toBe(85)
    now = new Date(NOW.getTime() + (TERRAIN_TTL_S + 1) * 1000)
    expect(await t.elevation(...pt(50, 50))).toBeNull()
  })
})
