/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { svelteTesting } from '@testing-library/svelte/vite'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { devProxy } from './dev-proxy.ts'

// Cloudflare Web Analytics for the website only (cookieless; no IP addresses stored): the beacon goes into
// index.html of the production web build. The site token comes from the deploy workflow (secret
// CF_BEACON_TOKEN); without it (forks, self-hosting, local builds) there is no beacon.
const cfWebAnalytics = (token: string): Plugin => ({
  name: 'cf-web-analytics',
  transformIndexHtml: (html: string) => html.replace('</body>',
    `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${token}"}'></script></body>`),
})

// https://vite.dev/config/
// `--mode app` (npm run build:app): the Tauri webview build. Relative base (assets load from the
// app origin), its own output dir, and no service worker / manifest (the app bundles its assets).
export default defineConfig(({ mode }) => {
  const app = mode === 'app'
  const beacon = process.env.VITE_CF_BEACON_TOKEN ?? ''
  return {
  ...(app ? {
    base: './', build: { outDir: 'dist-app' },
    // no service worker in the app: the update check registers nothing there
    resolve: { alias: { 'virtual:pwa-register': '/src/lib/pwaStub.ts' } },
  } : {}),
  server: { proxy: devProxy() },
  plugins: [
    svelte(),
    svelteTesting(),
    ...(mode === 'production' && /^[0-9a-f]{32}$/.test(beacon) ? [cfWebAnalytics(beacon)] : []),
    ...(app ? [] : [VitePWA({
      // a new version waits for the user's Päivitä (lib/update.ts registers the worker itself)
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'FlyCheck',
        short_name: 'FlyCheck',
        lang: 'fi',
        theme_color: '#0f1216',
        background_color: '#0f1216',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        // App shell only (precached: the app opens offline). Map tiles and the Flyk feeds are
        // never cached by the SW; the static data (/data/<version>/*) and the last-good live
        // state are cached by the app itself in IndexedDB (sha-verified, with the current.json +
        // manifest of the accepted version for an offline cold start), so a SW copy would only
        // double the storage. Flyk answers carry names and phone numbers: network-only and
        // no-store, never on disk.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,mjs}'],
        navigateFallback: '/index.html',
        // the standalone privacy page is a real page, not an app route
        navigateFallbackDenylist: [/^\/privacy(\/|$)/],
        runtimeCaching: [{
          urlPattern: ({ url }) => url.hostname === 'flyk.com' || url.hostname.endsWith('.flyk.com'),
          handler: 'NetworkOnly',
          options: { fetchOptions: { cache: 'no-store' } },
        }],
      },
    })]),
  ],
  // tests run against same-origin /data and no traffic relay (as `npm run dev` / `build:local`)
  test: { env: { VITE_DATA_BASE: '/data', VITE_TRAFFIC_URL: 'off' }, environment: 'jsdom', setupFiles: ['src/test/setup.ts'], include: ['src/**/*.test.ts', 'dev-proxy.test.ts', 'vite-config.test.ts'] },
}
})
