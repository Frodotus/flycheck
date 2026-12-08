import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const openUrl = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

import { installExternalLinks } from './externalLinks'

const flush = () => new Promise((r) => setTimeout(r, 0))
let dispose: () => void

function click(html: string): MouseEvent {
  document.body.innerHTML = html
  const target = document.querySelector('[data-t]') as HTMLElement
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
  target.dispatchEvent(ev)
  return ev
}

describe('external links', () => {
  beforeEach(() => openUrl.mockReset().mockResolvedValue(undefined))
  afterEach(() => {
    dispose?.()
    vi.unstubAllEnvs()
  })

  describe('app mode', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_APP', '1')
      dispose = installExternalLinks(document)
    })

    it('opens a target=_blank link via openUrl and prevents navigation', async () => {
      const ev = click('<a data-t href="https://www.openstreetmap.org/copyright" target="_blank">x</a>')
      await flush()
      expect(ev.defaultPrevented).toBe(true)
      expect(openUrl).toHaveBeenCalledWith('https://www.openstreetmap.org/copyright')
    })

    it.each(['https://flyk.com/x', 'http://example.org/', 'tel:+358100', 'mailto:a@b.fi'])('opens %s', async (href) => {
      const ev = click(`<a href="${href}"><span data-t>x</span></a>`)
      await flush()
      expect(ev.defaultPrevented).toBe(true)
      expect(openUrl).toHaveBeenCalledWith(href)
    })

    it('leaves internal links and anchors alone', async () => {
      for (const html of ['<a data-t href="#main">x</a>', '<a data-t href="./about">x</a>', '<button data-t>x</button>']) {
        const ev = click(html)
        await flush()
        expect(ev.defaultPrevented).toBe(false)
      }
      expect(openUrl).not.toHaveBeenCalled()
    })

    it('does not open other schemes', async () => {
      const ev = click('<a data-t href="javascript:alert(1)">x</a>')
      await flush()
      expect(openUrl).not.toHaveBeenCalled()
      expect(ev.defaultPrevented).toBe(false)
    })
  })

  it('web mode: installs nothing', async () => {
    vi.stubEnv('VITE_APP', '')
    dispose = installExternalLinks(document)
    const ev = click('<a data-t href="https://flyk.com/x" target="_blank">x</a>')
    await flush()
    expect(ev.defaultPrevented).toBe(false)
    expect(openUrl).not.toHaveBeenCalled()
  })
})
