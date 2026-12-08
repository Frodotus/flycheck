import { describe, expect, it } from 'vitest'
import { parseTemporary } from '../src/flyk'
import { acceptTemporary, emptyTemporaryState, updateTemporary, temporaryAreas, type TemporaryState } from '../src/temporaryState'
import { broken, feat, fc } from './feedHelpers'

const NOW = new Date('2026-12-07T12:00:00Z')
const at = (s: number) => new Date(NOW.getTime() + s * 1000)
const PAST = new Date(NOW.getTime() - 3600_000).toISOString()
const FUTURE = new Date(NOW.getTime() + 3600_000).toISOString()
const STRAY = [[24.99, 61.99], [25.01, 61.99], [25.0, 62.01]]

/** A little feed driver: state in, body at time t. */
class Driver {
  state: TemporaryState | null = null
  constructor(public interval = 120) {}
  push(body: string, t = 0) {
    const d = updateTemporary(this.state, { ok: true, parsed: parseTemporary(body) }, at(t), this.interval)
    this.state = d.state
    return d
  }
  fail(t = 0) {
    const d = updateTemporary(this.state, { ok: false }, at(t), this.interval)
    this.state = d.state
    return d
  }
  /** Poll the same body every `step` s from `from` to `to` (exclusive of `to`), as the phone would. */
  poll(body: string, from: number, to: number, step = 120) {
    for (let t = from; t < to; t += step) this.push(body, t)
  }
  codes() {
    return temporaryAreas(this.state).map((a) => a.code).sort()
  }
}
const R = (c: string, o = {}) => feat(c, 'TEMPO R', o)
const four = () => {
  const d = new Driver()
  expect(d.push(fc(...[0, 1, 2, 3].map((i) => R(`A${i}`)))).accepted).toBe(true)
  return d
}

describe('skip-ratio rejection', () => {
  it('feed-wide breakage rejected, 1 of 10 accepted', () => {
    const d = new Driver()
    d.push(fc(feat('A'), feat('B')))
    const bad = (c: string) => broken(c, 'TEMPO D')
    expect(d.push(fc(bad('A'), bad('B'), bad('C'))).accepted).toBe(false)
    expect(d.codes()).toEqual(['A', 'B'])
    expect(d.push(fc(...[0, 1, 2, 3].map((i) => feat(`G${i}`)), bad('A'), bad('B'))).accepted).toBe(false) // 33 %
    const ok = d.push(fc(...Array.from({ length: 9 }, (_, i) => feat(`G${i}`)), bad('A')))
    expect(ok.accepted).toBe(true)
    expect(d.codes()).toHaveLength(9)
  })

  it('exactly 20 % is accepted', () => {
    const d = new Driver()
    expect(d.push(fc(...Array.from({ length: 4 }, (_, i) => feat(`G${i}`, 'TEMPO D', { active: false })), broken('X', 'TEMPO D', { active: false }))).accepted).toBe(true)
  })

  it('records unreadable codes', () => {
    const d = new Driver()
    expect(d.push(fc(broken('X', 'TEMPO R', {}, STRAY), ...Array.from({ length: 9 }, (_, i) => feat(`OK${i}`, 'TEMPO D', { active: false })))).accepted).toBe(true)
    expect(d.state!.unreadable).toEqual(['X'])
    expect(d.push(fc()).accepted).toBe(false) // X is live
  })

  it('only unreadable at first fetch is rejected', () => {
    expect(new Driver().push(fc(broken('X', 'TEMPO R', {}, STRAY))).accepted).toBe(false)
  })
})

describe('vanish rule', () => {
  it('no count-drop rule for inactive areas; empty valid feed accepted', () => {
    const d = new Driver()
    d.push(fc(...Array.from({ length: 20 }, (_, i) => feat(`C${i}`, 'TEMPO D', { active: false }))))
    expect(d.push(fc(feat('C0', 'TEMPO D', { active: false }))).accepted).toBe(true)
    expect(d.codes()).toEqual(['C0'])
    expect(d.push(fc()).accepted).toBe(true)
    expect(d.codes()).toEqual([])
  })

  it('empty feed rejected when active areas known', () => {
    const d = new Driver()
    d.push(fc(R('EFR1919'), feat('D1', 'TEMPO D', { active: false })))
    const r = d.push(fc(), 120)
    expect(r.accepted).toBe(false)
    expect(r.reason).toMatch(/empty feed/)
    expect(d.codes()).toEqual(['D1', 'EFR1919'])
  })

  it('empty feed rejected for becoming and unknown', () => {
    for (const f of [R('B', { active: false, becomingActive: true, start: FUTURE }), feat('U', 'Other', { active: null })]) {
      const d = new Driver()
      d.push(fc(f))
      expect(d.push(fc()).accepted).toBe(false)
    }
  })

  it('empty feed rejected when only unreadable known', () => {
    const d = new Driver()
    d.push(fc(broken('X', 'TEMPO R', {}, STRAY), ...Array.from({ length: 9 }, (_, i) => feat(`OK${i}`, 'TEMPO D', { active: false }))))
    expect(d.push(fc()).accepted).toBe(false)
  })

  it('empty feed accepted when nothing active remains', () => {
    const d = new Driver()
    d.push(fc(feat('OFF', 'TEMPO D', { active: false }), R('OLD', { end: PAST }), feat('NT', null), R('UO', { active: null, end: PAST })))
    expect(d.push(fc()).accepted).toBe(true)
    expect(d.codes()).toEqual([])
    expect(new Driver().push(fc()).accepted).toBe(true) // first fetch may be empty
  })

  it('more than half vanishing rejected; exactly 50 % accepted', () => {
    const d = new Driver()
    d.push(fc(...[0, 1, 2, 3].map((i) => R(`A${i}`)), feat('OFF', 'TEMPO D', { active: false })))
    expect(d.push(fc(R('A0'), feat('NEW', 'TEMPO D'))).accepted).toBe(false) // 3 of 4 gone
    expect(d.codes()).toHaveLength(5)
    expect(d.push(fc(R('A0'), R('A1'))).accepted).toBe(true) // 2 of 4 gone
    expect(d.codes()).toEqual(['A0', 'A1'])
  })

  it('baseline stays the last accepted set', () => {
    const d = four()
    expect(d.push(fc(R('A0'))).accepted).toBe(false)
    expect(d.push(fc(R('A0'))).accepted).toBe(false)
  })

  it('single disappearance accepted', () => {
    let d = new Driver()
    d.push(fc(R('ONLY'), feat('OFF', 'TEMPO D', { active: false })))
    expect(d.push(fc(feat('OFF', 'TEMPO D', { active: false }))).accepted).toBe(true)
    expect(d.codes()).toEqual(['OFF'])
    d = new Driver()
    d.push(fc(R('A'), R('B')))
    expect(d.push(fc(R('A'), feat('C', 'TEMPO D'))).accepted).toBe(true)
    expect(d.codes()).toEqual(['A', 'C'])
  })

  it('two of two rejected, but turning inactive is not vanishing', () => {
    const d = new Driver()
    d.push(fc(R('A'), R('B')))
    expect(d.push(fc(feat('C', 'TEMPO D'))).accepted).toBe(false)
    expect(d.push(fc(R('A', { active: false }), R('B', { active: false }))).accepted).toBe(true)
    expect(d.codes()).toEqual(['A', 'B'])
  })

  it('expired areas not counted as vanished', () => {
    const d = new Driver()
    d.push(fc(R('A', { end: FUTURE }), R('B', { end: FUTURE }), R('C')))
    expect(d.push(fc(R('C')), 2 * 3600).accepted).toBe(true)
    expect(d.codes()).toEqual(['C'])
  })
})

describe('vanish recovery', () => {
  it('same truncated set accepted after 3 intervals', () => {
    const d = four()
    const body = fc(R('A0'), feat('NEW', 'TEMPO D'))
    for (const t of [0, 120, 240, 359]) expect(d.push(body, t).accepted).toBe(false)
    expect(d.push(body, 360).accepted).toBe(true)
    expect(d.codes()).toEqual(['A0', 'NEW'])
    expect(d.state!.pending).toBeNull()
  })

  it('different set resets the timer', () => {
    const d = four()
    expect(d.push(fc(R('A0')), 0).accepted).toBe(false)
    expect(d.push(fc(R('A1')), 300).accepted).toBe(false)
    d.poll(fc(R('A1')), 420, 660)
    expect(d.push(fc(R('A1')), 660).accepted).toBe(true)
    expect(d.codes()).toEqual(['A1'])
  })

  it('failed fetch in between resets the timer', () => {
    const d = four()
    expect(d.push(fc(R('A0')), 0).accepted).toBe(false)
    expect(d.fail(120).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 240).accepted).toBe(false) // restarted at 240 s
    d.poll(fc(R('A0')), 360, 600)
    expect(d.push(fc(R('A0')), 599).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 600).accepted).toBe(true)
    // control: without the failure it would have been accepted at 360 s
  })

  it('failure keeps last-good state and acceptedAt', () => {
    const d = four()
    const before = d.state!
    const r = d.fail(500)
    expect(r.accepted).toBe(false)
    expect(r.state.areas).toEqual(before.areas)
    expect(r.state.acceptedAt).toBe(before.acceptedAt)
    expect(updateTemporary(null, { ok: false }, at(0)).state).toEqual(emptyTemporaryState())
  })

  it('a skip-ratio rejection in between resets the timer', () => {
    const d = four()
    expect(d.push(fc(R('A0')), 0).accepted).toBe(false)
    expect(d.push(fc(broken('X', 'TEMPO D'), broken('Y', 'TEMPO D')), 200).accepted).toBe(false)
    expect(d.state!.pending).toBeNull()
    expect(d.push(fc(R('A0')), 400).accepted).toBe(false)
  })

  it('a 20-minute gap (suspension) restarts recovery', () => {
    const d = four()
    expect(d.push(fc(R('A0')), 0).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 1200).accepted).toBe(false) // seen again after 20 min: not "3 intervals"
    expect(d.push(fc(R('A0')), 1320).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 1440).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 1560).accepted).toBe(true) // 360 s after the restart at 1200
  })

  it('normal 120 s cadence recovers after 360 s', () => {
    const d = four()
    const body = fc(R('A0'))
    for (const t of [0, 120, 240]) expect(d.push(body, t).accepted).toBe(false)
    expect(d.push(body, 360).accepted).toBe(true)
  })

  it('empty feed needs 1800 s', () => {
    const d = four()
    expect(d.push(fc(), 0).accepted).toBe(false)
    d.poll(fc(), 120, 1799)
    expect(d.push(fc(), 1799).accepted).toBe(false)
    expect(d.push(fc(), 1800).accepted).toBe(true)
    expect(d.codes()).toEqual([])
  })

  it('uses the configured interval', () => {
    const d = new Driver(60)
    d.push(fc(...[0, 1, 2, 3].map((i) => R(`A${i}`))))
    expect(d.push(fc(R('A0')), 0).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 60).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 120).accepted).toBe(false)
    expect(d.push(fc(R('A0')), 180).accepted).toBe(true)
  })

  it('identity set is order- and duplicate-insensitive', () => {
    const d = four()
    expect(d.push(fc(R('A1'), R('A1', { name: 'dup' })), 0).accepted).toBe(false)
    d.poll(fc(R('A1')), 120, 360)
    expect(d.push(fc(R('A1', { name: 'x' }), R('A1')), 360).accepted).toBe(true)
  })
})

describe('state is JSON-serialisable', () => {
  it('round-trips with UNL, dates and pending timer', () => {
    const d = new Driver()
    const odd = R('A0', { upper: '999', end: FUTURE, start: PAST })
    d.push(fc(odd, R('A1'), R('A2'), R('A3')))
    d.push(fc(odd), 0)
    expect(d.state!.pending).not.toBeNull()
    const copy = JSON.parse(JSON.stringify(d.state)) as TemporaryState
    expect(copy).toEqual(d.state)
    const areas = temporaryAreas(copy)
    expect(areas[0].ceiling.valueM).toBe(Infinity)
    expect(areas[0].end).toBeInstanceOf(Date)
    // recovery continues from the persisted state
    const r = acceptTemporary(copy, parseTemporary(fc(odd)), at(120))
    expect(r.accepted).toBe(false)
    const r2 = acceptTemporary(r.state, parseTemporary(fc(odd)), at(240))
    expect(r2.accepted).toBe(false)
    const r3 = acceptTemporary(r2.state, parseTemporary(fc(odd)), at(360))
    expect(r3.accepted).toBe(true)
    expect(temporaryAreas(r3.state)[0].ceiling.valueM).toBe(Infinity)
  })

  it('empty state', () => {
    expect(temporaryAreas(null)).toEqual([])
    expect(emptyTemporaryState()).toEqual({ areas: [], unreadable: [], acceptedAt: null, pending: null })
  })
})
