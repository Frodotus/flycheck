import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { installExternalLinks } from './lib/externalLinks'
import { prefs } from './lib/prefs'

installExternalLinks()

// browser chrome colour follows the theme (prefs already set html[data-theme])
prefs.effective.subscribe((t) => {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0f1216' : '#f3f5f8')
})

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
