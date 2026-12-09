import { get } from 'svelte/store'
import { describe, expect, it, vi } from 'vitest'
import { createInstaller } from './install'

function fakeWin(o: { standalone?: boolean; ua?: string; touch?: number } = {}) {
  const handlers: Record<string, (e: Event) => void> = {}
  return {
    handlers,
    win: {
      matchMedia: () => ({ matches: !!o.standalone }),
      navigator: { userAgent: o.ua ?? 'Mozilla/5.0 (Linux; Android 15) Chrome/140', maxTouchPoints: o.touch ?? 5 },
      addEventListener: (n: string, f: (e: Event) => void) => { handlers[n] = f },
    } as unknown as Window,
  }
}
function bip(outcome: 'accepted' | 'dismissed') {
  return Object.assign(new Event('beforeinstallprompt'), {
    preventDefault: vi.fn(), prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome }),
  })
}

describe('installer', () => {
  it('offers install once the browser does, opens its dialog, and hides after accepting', async () => {
    const { win, handlers } = fakeWin()
    const i = createInstaller(win)
    expect(get(i.state)).toBe('android')
    const e = bip('accepted')
    handlers.beforeinstallprompt(e)
    expect(e.preventDefault).toHaveBeenCalled()
    expect(get(i.state)).toBe('prompt')
    await i.install()
    expect(e.prompt).toHaveBeenCalled()
    expect(get(i.state)).toBe('none')
  })
  it('dismissed: the offer stays', async () => {
    const { win, handlers } = fakeWin()
    const i = createInstaller(win)
    handlers.beforeinstallprompt(bip('dismissed'))
    await i.install()
    expect(get(i.state)).toBe('prompt')
  })
  it('installed elsewhere (appinstalled) hides it', () => {
    const { win, handlers } = fakeWin()
    const i = createInstaller(win)
    handlers.beforeinstallprompt(bip('dismissed'))
    handlers.appinstalled(new Event('appinstalled'))
    expect(get(i.state)).toBe('none')
  })
  it('already running installed: nothing', () => {
    const { win, handlers } = fakeWin({ standalone: true })
    const i = createInstaller(win)
    expect(handlers.beforeinstallprompt).toBeUndefined()
    expect(get(i.state)).toBe('none')
  })
  it('Android without an install offer (already installed, offer dismissed earlier, …): the browser-menu hint', () => {
    expect(get(createInstaller(fakeWin().win).state)).toBe('android')
    expect(get(createInstaller(fakeWin({ ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140', touch: 0 }).win).state)).toBe('none')
  })
  it('iPhone and iPad (no install event there): the Add to Home Screen hint', () => {
    expect(get(createInstaller(fakeWin({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }).win).state)).toBe('ios')
    expect(get(createInstaller(fakeWin({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', touch: 5 }).win).state)).toBe('ios')
    expect(get(createInstaller(fakeWin({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', touch: 0 }).win).state)).toBe('none')
  })
})
