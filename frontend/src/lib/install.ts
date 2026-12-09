// "Install app" for the web build: catches the browser's own install offer (beforeinstallprompt, Chrome/Edge/
// Samsung) so a button can open the install dialog whatever the browser menu looks like. iOS has no such
// event: there the state is 'ios' and the UI shows the Share → Add to Home Screen hint; Android without an
// offer is 'android' (the ⋮ menu hint). Not used in the apps.
import { writable, type Readable } from 'svelte/store'

export type InstallState = 'none' | 'prompt' | 'ios' | 'android'

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export interface Installer {
  state: Readable<InstallState>
  /** Opens the browser's install dialog (only while state is 'prompt'). */
  install(): Promise<void>
}

const isIos = (nav: Navigator) =>
  /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1)

export function createInstaller(win: Window): Installer {
  const state = writable<InstallState>('none')
  let offer: InstallPromptEvent | null = null
  const standalone = win.matchMedia?.('(display-mode: standalone)').matches
    || (win.navigator as Navigator & { standalone?: boolean }).standalone === true
  if (!standalone) {
    if (isIos(win.navigator)) state.set('ios')
    // Chrome on Android withholds the offer when FlyCheck is already installed, after an earlier
    // dismissal, or before its engagement rules are met: the button then explains the browser menu.
    else if (/Android/.test(win.navigator.userAgent)) state.set('android')
    win.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault() // keep the offer for the button instead of Chrome's own mini-infobar
      offer = e as InstallPromptEvent
      state.set('prompt')
    })
    win.addEventListener('appinstalled', () => { offer = null; state.set('none') })
  }
  return {
    state: { subscribe: state.subscribe },
    async install() {
      if (!offer) return
      const o = offer
      await o.prompt()
      if ((await o.userChoice).outcome === 'accepted') { offer = null; state.set('none') }
    },
  }
}

const none: Installer = { state: { subscribe: writable<InstallState>('none').subscribe }, install: async () => {} }

/** The app's installer; created at start-up (main.ts) so an early install offer is not missed. */
export const installer: Installer =
  typeof window === 'undefined' || import.meta.env.VITE_APP === '1' ? none : createInstaller(window)
