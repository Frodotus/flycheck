/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { svelteTesting } from '@testing-library/svelte/vite'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { devProxy } from './dev-proxy.ts'

// https://vite.dev/config/
export default defineConfig({
  server: { proxy: devProxy() },
  plugins: [
    svelte(),
    svelteTesting(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Lennätys',
        short_name: 'Lennätys',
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
        runtimeCaching: [{
          urlPattern: ({ url }) => url.hostname === 'flyk.com' || url.hostname.endsWith('.flyk.com'),
          handler: 'NetworkOnly',
          options: { fetchOptions: { cache: 'no-store' } },
        }],
      },
    }),
  ],
  // tests run against same-origin /data and no traffic relay (as `npm run dev` / `build:local`)
  test: { env: { VITE_DATA_BASE: '/data', VITE_TRAFFIC_URL: 'off' }, environment: 'jsdom', setupFiles: ['src/test/setup.ts'], include: ['src/**/*.test.ts', 'dev-proxy.test.ts'] },
})
