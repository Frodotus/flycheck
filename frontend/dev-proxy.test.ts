import { describe, expect, it } from 'vitest'
import { DEFAULT_DEV_BACKEND, devProxy } from './dev-proxy'

describe('dev proxy', () => {
  it('forwards /data and /api to the local FastAPI by default', () => {
    const p = devProxy({})
    expect(p['/data'].target).toBe(DEFAULT_DEV_BACKEND)
    expect(p['/api'].target).toBe('http://127.0.0.1:8765')
  })
  it('VITE_DEV_BACKEND overrides (blank ignored)', () => {
    expect(devProxy({ VITE_DEV_BACKEND: 'http://127.0.0.1:9000' })['/data'].target).toBe('http://127.0.0.1:9000')
    expect(devProxy({ VITE_DEV_BACKEND: ' ' })['/data'].target).toBe(DEFAULT_DEV_BACKEND)
  })
})
