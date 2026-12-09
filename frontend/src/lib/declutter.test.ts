import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYER_SETTINGS } from './layerSettings'

describe('declutter', () => {
  it('density layer is off by default', () => {
    expect(DEFAULT_LAYER_SETTINGS.density).toBe(false)
  })
})
