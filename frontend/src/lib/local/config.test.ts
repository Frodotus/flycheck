import { describe, expect, it } from 'vitest'
import { DEFAULTS, configFromEnv } from './config'

describe('config', () => {
  it('production defaults: data.flycheck.fi, the api.flycheck.fi traffic relay, Flyk and Open-Meteo directly', () => {
    expect(configFromEnv({})).toEqual(DEFAULTS)
    expect(DEFAULTS.dataBase).toBe('https://data.flycheck.fi')
    expect(DEFAULTS.trafficUrl).toBe('https://api.flycheck.fi/traffic')
    expect(DEFAULTS.elevationUrl).toBe('https://api.open-meteo.com/v1/elevation')
  })

  it('local hosting: /data and no traffic relay (VITE_TRAFFIC_URL=off)', () => {
    const c = configFromEnv({ VITE_DATA_BASE: '/data', VITE_TRAFFIC_URL: 'off' })
    expect(c.dataBase).toBe('/data')
    expect(c.trafficUrl).toBeNull()
  })

  it('Vite env overrides (blank values ignored)', () => {
    const c = configFromEnv({ VITE_DATA_BASE: 'https://cdn.example/data', VITE_TRAFFIC_URL: 'https://relay.example/t', VITE_OPEN_METEO_URL: ' ' })
    expect(c.dataBase).toBe('https://cdn.example/data')
    expect(c.trafficUrl).toBe('https://relay.example/t')
    expect(c.elevationUrl).toBe(DEFAULTS.elevationUrl)
  })
})
