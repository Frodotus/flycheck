import { describe, expect, it, vi } from 'vitest'
import { announcementPoint, linkHash, parseLocation, shareLocation, shareUrl } from './shareLink'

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
  it('toimintailmoitus circle: r + metres, with or without a zoom', () => {
    expect(p('/#61.0136,25.465,r1300')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null, radiusM: 1300 })
    expect(p('/#61.0136,25.465,14,r1300')).toEqual({ lat: 61.0136, lon: 25.465, zoom: 14, radiusM: 1300 })
    expect(p('/#61.0136,25.465,r1349')).toMatchObject({ radiusM: 1300 }) // 100 m steps
  })
  it('a circle out of range (or unreadable) is dropped, not the point', () => {
    expect(p('/#61,25,r50')).toEqual({ lat: 61, lon: 25, zoom: null })
    expect(p('/#61,25,r20000')).toEqual({ lat: 61, lon: 25, zoom: null })
    expect(p('/#61,25,rx')).toEqual({ lat: 61, lon: 25, zoom: null })
    expect(p('/#61,25,14,r1000,9')).toBeNull()
  })
  it('an announcement: a + its Flyk id, last', () => {
    expect(p('/#61.0136,25.465,a5f3c9e01ab')).toEqual({ lat: 61.0136, lon: 25.465, zoom: null, announcementId: '5f3c9e01ab' })
    expect(p('/#61,25,14,r500,aX_1-2')).toEqual({ lat: 61, lon: 25, zoom: 14, radiusM: 500, announcementId: 'X_1-2' })
  })
  it('an unreadable announcement id is dropped, not the point', () => {
    expect(p('/#61,25,a')).toEqual({ lat: 61, lon: 25, zoom: null })
    expect(p('/#61,25,a<b>')).toEqual({ lat: 61, lon: 25, zoom: null })
    expect(p(`/#61,25,a${'x'.repeat(65)}`)).toEqual({ lat: 61, lon: 25, zoom: null })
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
  it('the circle rides along as r + metres', () => {
    expect(linkHash(61.0136, 25.465, 1300)).toBe('#61.01360,25.46500,r1300')
    expect(linkHash(61.0136, 25.465, null)).toBe('#61.01360,25.46500')
    expect(shareUrl('https://flycheck.fi', 61.0136, 25.465, 500)).toBe('https://flycheck.fi/#61.01360,25.46500,r500')
  })
  it('an announcement id rides along last as a + id', () => {
    expect(linkHash(61.0136, 25.465, null, 'abc123')).toBe('#61.01360,25.46500,aabc123')
    expect(shareUrl('https://flycheck.fi', 61.0136, 25.465, null, 'abc123')).toBe('https://flycheck.fi/#61.01360,25.46500,aabc123')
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
  it('a drawn circle is shared too', async () => {
    const writeText = vi.fn(async () => {})
    await shareLocation({ ...at, radiusM: 1300 }, 'https://flycheck.fi', { clipboard: { writeText } } as unknown as Navigator)
    expect(writeText).toHaveBeenCalledWith('https://flycheck.fi/#61.01360,25.46500,r1300')
  })
  it('share fails for another reason: fall back to copying; neither works: failed', async () => {
    const writeText = vi.fn(async () => {})
    const share = vi.fn(async () => { throw new TypeError('not allowed') })
    expect(await shareLocation(at, 'https://flycheck.fi', { share, clipboard: { writeText } } as unknown as Navigator)).toBe('copied')
    expect(await shareLocation(at, 'https://flycheck.fi', {} as Navigator)).toBe('failed')
  })
})

describe('announcementPoint', () => {
  it('the centre of an announcement in Finland, nothing else', () => {
    expect(announcementPoint({ id: 'n1', lat: 65.0121, lon: 25.4651, radius_m: 500, description: 'x' }))
      .toEqual({ lat: 65.0121, lon: 25.4651, announcementId: 'n1' })
  })
  it('an id that cannot go into a link is left out (the place still can)', () => {
    expect(announcementPoint({ id: 'a b', lat: 65.0121, lon: 25.4651 })).toEqual({ lat: 65.0121, lon: 25.4651 })
  })
  it('missing, non-numeric or outside Finland → null', () => {
    expect(announcementPoint({ id: 'n1' })).toBeNull()
    expect(announcementPoint({ lat: 'x', lon: 25 })).toBeNull()
    expect(announcementPoint({ lat: null, lon: 25 })).toBeNull()
    expect(announcementPoint({ lat: 48.85, lon: 2.35 })).toBeNull()
  })
  it('accepts numeric strings (map feature properties)', () => {
    expect(announcementPoint({ lat: '61.5', lon: '23.75' })).toEqual({ lat: 61.5, lon: 23.75 })
  })
  it('shareLocation puts the id in the link', async () => {
    const writeText = vi.fn(async () => {})
    await shareLocation({ lat: 65.0121, lon: 25.4651, announcementId: 'n1' }, 'https://flycheck.fi', { clipboard: { writeText } } as unknown as Navigator)
    expect(writeText).toHaveBeenCalledWith('https://flycheck.fi/#65.01210,25.46510,an1')
  })
})
