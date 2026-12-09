import { describe, expect, it } from 'vitest'
import { DEFAULT_DEV_DATA, devProxy } from './dev-proxy'

describe('dev proxy', () => {
  it('forwards /data to the published data by default (no local backend any more)', () => {
    const p = devProxy({})
    expect(DEFAULT_DEV_DATA).toBe('https://data.flycheck.fi')
    expect(p['/data'].target).toBe(DEFAULT_DEV_DATA)
    expect(p['/data'].changeOrigin).toBe(true)
    expect(p['/data'].rewrite('/data/current.json')).toBe('/current.json')
    expect(Object.keys(p)).toEqual(['/data'])
  })
  it('VITE_DEV_DATA overrides (blank ignored)', () => {
    expect(devProxy({ VITE_DEV_DATA: 'http://127.0.0.1:9000' })['/data'].target).toBe('http://127.0.0.1:9000')
    expect(devProxy({ VITE_DEV_DATA: ' ' })['/data'].target).toBe(DEFAULT_DEV_DATA)
  })
})
