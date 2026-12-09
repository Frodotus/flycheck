import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { installExternalLinks } from './lib/externalLinks'
import { prefs } from './lib/prefs'
import { registerSW } from 'virtual:pwa-register'
import { createUpdater } from './lib/update'

installExternalLinks()

// browser chrome colour follows the theme (prefs already set html[data-theme])
prefs.effective.subscribe((t) => {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0f1216' : '#f3f5f8')
})

const updater = createUpdater(registerSW, window)

const app = mount(App, {
  target: document.getElementById('app')!,
  props: { updater },
})

export default app
