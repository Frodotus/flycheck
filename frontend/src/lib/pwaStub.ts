// The Tauri app build has no service worker: virtual:pwa-register resolves here (vite.config.ts).
export function registerSW(): (reload?: boolean) => Promise<void> {
  return async () => {}
}
