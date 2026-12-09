import { describe, expect, it, vi } from 'vitest'
import { linkHash, parseLocation, shareLocation, shareUrl } from './shareLink'

describe('parseLocation', () => {
  const p = (u: string) => parseLocation(new URL(u, 'https://flycheck.fi/'))
  it('hash: lat,lon and an optional zoom', () => {
    expect(p('/#61.0136,25.465')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null })
    expect(p('/#61.0136,25.465,14')).toEqual({ lat: 61.0136, lon: 25.465, zoom: 14 })
    expect(p('/#61.0136, 25.465')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null }) // %20 after a comma
  })
  it('query: lat & lon, or q=lat,lon (map apps)', () => {
    expect(p('/?lat=61.0136&lon=25.465')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null })
    expect(p('/?lat=61.0136&lng=25.465&zoom=13')).toEqual({ lat: 61.0136, lon: 25.465, zoom: 13 })
    expect(p('/?q=61.0136,25.465')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null })
  })
  it('hash wins over the query', () => {
    expect(p('/?lat=60&lon=24#61,25')).toEqual({ lat: 61, lon: 25, zoom: null })
  })
  it('nothing, garbage or a point outside Finland: null', () => {
    for (const u of ['/', '/#', '/#abc', '/#61.0', '/#61,25,x,y', '/?lat=61', '/#91,25', '/#48.85,2.35', '/#61,NaN', '/?q=Helsinki'])
      expect(p(u), u).toBeNull()
  })
  it('zoom out of range is dropped, not the point', () => {
    expect(p('/#61,25,40')).toEqual({ lat: 61, lon: 25, zoom: null })
  })
})

describe('link building', () => {
  it('5 decimals (~1 m), in the hash so it never reaches a server', () => {
    expect(linkHash(61.0136, 25.465)).toBe('#61.01360,25.46500')
    expect(shareUrl('https://flycheck.fi', 61.013604, 25.4649999)).toBe('https://flycheck.fi/#61.01360,25.46500')
  })
})

describe('shareLocation', () => {
  const at = { lat: 61.0136, lon: 25.465 }
  it('phones: the native share sheet with a title, text and the link', async () => {
    const share = vi.fn(async () => {})
    expect(await shareLocation(at, 'https://flycheck.fi', { share } as unknown as Navigator)).toBe('shared')
    expect(share).toHaveBeenCalledWith({ title: 'FlyCheck', text: 'FlyCheck: 61.01360, 25.46500', url: 'https://flycheck.fi/#61.01360,25.46500' })
  })
  it('the user closing the share sheet is not an error and copies nothing', async () => {
    const writeText = vi.fn(async () => {})
    const share = vi.fn(async () => { throw new DOMException('x', 'AbortError') })
    expect(await shareLocation(at, 'https://flycheck.fi', { share, clipboard: { writeText } } as unknown as Navigator)).toBe('cancelled')
    expect(writeText).not.toHaveBeenCalled()
  })
  it('no share sheet (desktop): copy the link', async () => {
    const writeText = vi.fn(async () => {})
    expect(await shareLocation(at, 'https://flycheck.fi', { clipboard: { writeText } } as unknown as Navigator)).toBe('copied')
    expect(writeText).toHaveBeenCalledWith('https://flycheck.fi/#61.01360,25.46500')
  })
  it('share fails for another reason: fall back to copying; neither works: failed', async () => {
    const writeText = vi.fn(async () => {})
    const share = vi.fn(async () => { throw new TypeError('not allowed') })
    expect(await shareLocation(at, 'https://flycheck.fi', { share, clipboard: { writeText } } as unknown as Navigator)).toBe('copied')
    expect(await shareLocation(at, 'https://flycheck.fi', {} as Navigator)).toBe('failed')
  })
})
