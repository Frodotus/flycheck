// "New version" for the web build: the service worker waits with a downloaded update (registerType
// 'prompt') until the user taps Päivitä; an app left open checks hourly and on returning to the
// foreground. The Tauri app has no service worker (virtual:pwa-register is a no-op stub there).
import { writable, type Readable } from 'svelte/store'

export type RegisterSW = (o: {
  onNeedRefresh?: () => void
  onRegisteredSW?: (url: string, reg: ServiceWorkerRegistration | undefined) => void
}) => (reload?: boolean) => Promise<void>

export interface Updater {
  needRefresh: Readable<boolean>
  apply(): void
  dismiss(): void
}

const HOUR = 60 * 60 * 1000

export function createUpdater(register: RegisterSW, win: Window): Updater {
  const needRefresh = writable(false)
  const check = (reg: ServiceWorkerRegistration) => { reg.update().catch(() => { /* offline: next time */ }) }
  const updateSW = register({
    onNeedRefresh: () => needRefresh.set(true),
    onRegisteredSW: (_url, reg) => {
      if (!reg) return
      setInterval(() => check(reg), HOUR)
      win.document.addEventListener('visibilitychange', () => {
        if (win.document.visibilityState === 'visible') check(reg)
      })
    },
  })
  return {
    needRefresh,
    apply: () => { void updateSW(true) },
    dismiss: () => needRefresh.set(false),
  }
}
