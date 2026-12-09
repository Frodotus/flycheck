import { describe, expect, it, vi } from 'vitest'
import { attachRadiusDrag, formatRadius, roundRadius } from './circle'

const CENTRE = { lat: 62, lon: 25 }
/** 1 px = 10 m northwards from the centre */
const toLatLon = (_x: number, y: number) => ({ lat: CENTRE.lat + (y * 10) / 111_195, lon: CENTRE.lon })
const ev = (type: string, x: number, y: number) => new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })

function setup() {
  const parent = document.createElement('div')
  const el = document.createElement('div')
  parent.appendChild(el)
  document.body.appendChild(parent)
  const onRadius = vi.fn(), onEnd = vi.fn(), onTap = vi.fn()
  const detach = attachRadiusDrag(el, { centre: () => CENTRE, toLatLon, onRadius, onEnd, onTap })
  return { parent, el, onRadius, onEnd, onTap, detach }
}

describe('roundRadius', () => {
  it('rounds to 100 m and clamps to 100 m – 10 km', () => {
    expect(roundRadius(1349)).toBe(1300)
    expect(roundRadius(1350)).toBe(1400)
    expect(roundRadius(20)).toBe(100)
    expect(roundRadius(25000)).toBe(10000)
  })
})

describe('formatRadius', () => {
  it('metres under 1 km, else one-decimal km with the language decimal mark', () => {
    expect(formatRadius(800, 'fi')).toBe('800 m')
    expect(formatRadius(1300, 'fi')).toBe('1,3 km')
    expect(formatRadius(1300, 'en')).toBe('1.3 km')
    expect(formatRadius(10000, 'fi')).toBe('10,0 km')
  })
})

describe('attachRadiusDrag', () => {
  it('pointerdown on the marker stops propagation (the map does not pan)', () => {
    const { parent, el } = setup()
    const seen = vi.fn()
    parent.addEventListener('pointerdown', seen)
    el.dispatchEvent(ev('pointerdown', 0, 0))
    expect(seen).not.toHaveBeenCalled()
  })

  it('a press that moves less than 8 px calls neither onRadius nor onEnd: it is a tap there', () => {
    const { el, onRadius, onEnd, onTap } = setup()
    el.dispatchEvent(ev('pointerdown', 0, 0))
    window.dispatchEvent(ev('pointermove', 0, 7))
    window.dispatchEvent(ev('pointerup', 0, 7))
    expect(onRadius).not.toHaveBeenCalled()
    expect(onEnd).not.toHaveBeenCalled()
    expect(onTap).toHaveBeenCalledWith(0, 7)
  })

  it('dragging reports the rounded distance from the centre and onEnd on release', () => {
    const { el, onRadius, onEnd, onTap } = setup()
    el.dispatchEvent(ev('pointerdown', 0, 0))
    window.dispatchEvent(ev('pointermove', 0, 133))
    expect(onRadius).toHaveBeenLastCalledWith(1300)
    window.dispatchEvent(ev('pointerup', 0, 133))
    expect(onEnd).toHaveBeenCalledWith(1300)
    expect(onTap).not.toHaveBeenCalled()
    window.dispatchEvent(ev('pointermove', 0, 300))
    expect(onRadius).toHaveBeenCalledTimes(1) // released: no more updates
  })

  it("the click the browser sends after a drag never reaches the map (it would move the point)", () => {
    const { parent, el } = setup()
    const seen = vi.fn()
    parent.addEventListener('click', seen)
    el.dispatchEvent(ev('pointerdown', 0, 0))
    window.dispatchEvent(ev('pointermove', 0, 133))
    window.dispatchEvent(ev('pointerup', 0, 133))
    parent.dispatchEvent(ev('click', 0, 133))
    expect(seen).not.toHaveBeenCalled()
    parent.dispatchEvent(ev('click', 0, 200)) // only that one click
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('a cancelled pointer (system gesture, call) ends the drag at the last radius', () => {
    const { el, onEnd, onTap } = setup()
    el.dispatchEvent(ev('pointerdown', 0, 0))
    window.dispatchEvent(ev('pointermove', 0, 133))
    window.dispatchEvent(ev('pointercancel', 0, 133))
    expect(onEnd).toHaveBeenCalledWith(1300)
    expect(onTap).not.toHaveBeenCalled()
  })

  it('detach removes the listeners', () => {
    const { el, onRadius, detach } = setup()
    detach()
    el.dispatchEvent(ev('pointerdown', 0, 0))
    window.dispatchEvent(ev('pointermove', 0, 133))
    expect(onRadius).not.toHaveBeenCalled()
  })
})
