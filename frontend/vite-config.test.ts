import { describe, expect, it } from 'vitest'
import config from './vite.config.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const resolve = async (mode: string): Promise<any> =>
  (config as unknown as (e: { mode: string; command: string }) => unknown)({ mode, command: 'build' })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const names = (c: any): string[] => (c.plugins as any[]).flat(Infinity).map((p) => p?.name)

describe('vite config modes', () => {
  it('app mode: relative base, dist-app, no PWA', async () => {
    const c = await resolve('app')
    expect(c.base).toBe('./')
    expect(c.build.outDir).toBe('dist-app')
    expect(names(c).some((n) => /pwa/i.test(n ?? ''))).toBe(false)
  })

  it('default mode keeps the PWA and the default output', async () => {
    const c = await resolve('production')
    expect(c.base).toBeUndefined()
    expect(c.build?.outDir).toBeUndefined()
    expect(names(c).some((n) => /pwa/i.test(n ?? ''))).toBe(true)
  })
})

describe('updates', () => {
  it('web build: a new version waits for the user (banner), registered by the app itself', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('vite.config.ts', 'utf8')
    expect(src).toMatch(/registerType: 'prompt'/)
    expect(src).toMatch(/injectRegister: false/)
  })
  it('app build: the PWA register module is a no-op stub (no service worker in the app)', async () => {
    const c = await resolve('app')
    expect(String(c.resolve.alias['virtual:pwa-register'])).toMatch(/pwaStub\.ts$/)
  })
})

describe('app env', () => {
  it('.env.app sets only VITE_APP: data and traffic resolve to the production URLs', async () => {
    const { readFileSync } = await import('node:fs')
    const { configFromEnv, DEFAULTS } = await import('./src/lib/local/config.ts')
    const env = Object.fromEntries(
      readFileSync('.env.app', 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => l.split('=') as [string, string]),
    )
    expect(env).toEqual({ VITE_APP: '1' })
    const c = configFromEnv(env)
    expect(c.dataBase).toBe('https://data.flycheck.fi')
    expect(c.trafficUrl).toBe('https://api.flycheck.fi/traffic')
    expect(DEFAULTS.dataBase).toBe(c.dataBase)
  })
})
