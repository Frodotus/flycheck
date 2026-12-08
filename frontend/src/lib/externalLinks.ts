// In the app build (VITE_APP=1) the webview opens nothing for target="_blank" and shows external pages
// inside the app, so external links go to the system browser / dialer / mail app via Tauri's opener.
// Behind the compile-time VITE_APP branch: the web build drops the plugin chunk entirely.
const opener = (): Promise<typeof import('@tauri-apps/plugin-opener')> =>
  import.meta.env.VITE_APP === '1' ? import('@tauri-apps/plugin-opener') : Promise.reject(new Error('not the app'))

const EXTERNAL = /^(https?:|tel:|mailto:)/i

/** Install the click handler (app mode only); returns a function that removes it. */
export function installExternalLinks(doc: Document = document): () => void {
  if (import.meta.env.VITE_APP !== '1') return () => {}
  const onClick = (ev: MouseEvent) => {
    if (ev.defaultPrevented) return
    const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a) return
    const href = a.getAttribute('href') ?? ''
    // target=_blank opens a new window, which the webview does not provide; the allowlisted schemes would
    // otherwise navigate the app's own webview away.
    if (!EXTERNAL.test(href)) return
    ev.preventDefault()
    opener().then((o) => o.openUrl(a.href), () => {})
  }
  doc.addEventListener('click', onClick)
  return () => doc.removeEventListener('click', onClick)
}
