import { describe, it, expect } from 'vitest'
import { fillMissingImage } from './missingImage'

function fakeMap(has: string[] = []) {
  const added: { id: string; img: { width: number; height: number; data: Uint8Array } }[] = []
  return {
    added,
    hasImage: (id: string) => has.includes(id) || added.some((a) => a.id === id),
    addImage: (id: string, img: { width: number; height: number; data: Uint8Array }) => { added.push({ id, img }) },
  }
}

describe('fillMissingImage', () => {
  it('adds a transparent 1x1 stand-in for an image the basemap style names but its sprite lacks', () => {
    const m = fakeMap()
    fillMissingImage(m, 'wood-pattern')
    expect(m.added).toHaveLength(1)
    expect(m.added[0].id).toBe('wood-pattern')
    expect(m.added[0].img.width).toBe(1)
    expect(m.added[0].img.height).toBe(1)
    expect([...m.added[0].img.data]).toEqual([0, 0, 0, 0])
  })
  it('leaves an image that already exists alone', () => {
    const m = fakeMap(['wood-pattern'])
    fillMissingImage(m, 'wood-pattern')
    expect(m.added).toHaveLength(0)
  })
})
