// Review focus 5: switching the language mid-session re-renders without any new check or fetch.
import { describe, expect, it, vi } from 'vitest'
import { makeMulti } from '../test/fixtures'

vi.mock('./local/app', () => ({
  checkMulti: vi.fn(), getTraffic: vi.fn(), getContact: vi.fn(), getLayer: vi.fn(), onDataChange: vi.fn(() => () => {}),
}))

import { checkMulti, getTraffic } from './local/app'
import { AppState, requestKey } from './state.svelte'
import { lang } from './i18n'

describe('language switch and the app state', () => {
  it('status texts follow the language; no checker or traffic call is made', () => {
    const cleanup = $effect.root(() => {
      const app = new AppState()
      app.mode = 'point'
      app.point = { lat: 60, lon: 24 }
      app.record = {
        mode: 'point', target: { lat: 60, lon: 24 }, reqKey: requestKey(app.categories, app.spotter),
        at: Date.now(), seq: 1, result: makeMulti({ stale: ['uas'] }),
      }
      app.now = Date.now()
      expect(app.view.status.label).toBe('Tarkista')
      expect(app.view.status.detail).toBe('Tietoja puuttuu')
      lang.set('en')
      expect(app.view.status.label).toBe('Check')
      expect(app.view.status.detail).toBe('Data missing')
      expect(checkMulti).not.toHaveBeenCalled()
      expect(getTraffic).not.toHaveBeenCalled()
    })
    cleanup()
  })
})
