import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { documentTitle, t } from '@/copy/en'
import AppShell from '@/layouts/AppShell.vue'
import { applyAppTheme } from '@/lib/theme'
import { createAppRouter, createStandaloneWebHistory, isStandalonePwa } from '@/router'

import { mountWithApp, type Mounted } from './mount'

let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

describe('AppShell', () => {
  it('renders a skip link first, then labeled navigation landmarks', async () => {
    mounted = await mountWithApp(AppShell)
    const focusable = mounted.wrapper.element.querySelector('a, button')
    expect(focusable?.getAttribute('href')).toBe('#main')
    expect(focusable?.textContent.trim()).toBe(t('a11y.skipToContent'))
    expect(mounted.wrapper.find('main#main').attributes('tabindex')).toBe('-1')

    const navs = mounted.wrapper.findAll('nav')
    expect(navs).toHaveLength(2)
    for (const nav of navs) {
      expect(nav.attributes('aria-label')).toBe(t('nav.landmark'))
      expect(nav.findAll('a').map((link) => link.text())).toEqual([
        'Library',
        'Drafts',
        'Setlists',
        'Settings',
      ])
    }
  })

  it('marks the current destination with aria-current="page"', async () => {
    mounted = await mountWithApp(AppShell, '/setlists')
    const current = mounted.wrapper.findAll('[aria-current="page"]')
    expect(current.map((link) => link.text())).toEqual(['Setlists', 'Setlists'])
    await mounted.router.push('/drafts')
    await flushPromises()
    expect(mounted.wrapper.findAll('[aria-current="page"]').map((link) => link.text())).toEqual([
      'Drafts',
      'Drafts',
    ])
  })

  it('exposes readiness data attributes for tests, not as text', async () => {
    mounted = await mountWithApp(AppShell, '/library', (store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'verified'
    })
    const root = mounted.wrapper.get('[data-testid="app-shell"]')
    expect(root.attributes()).toMatchObject({
      'data-state': 'setup-incomplete',
      'data-shell': 'verified',
      'data-database': 'open',
      'data-library': 'absent',
    })
  })

  it('shows the chunk-failure recovery with a Reload action', async () => {
    mounted = await mountWithApp(AppShell, '/library', (store) => {
      store.recovery = 'chunk-failed'
    })
    const notice = mounted.wrapper.get('[role="status"]')
    expect(notice.text()).toContain(t('recovery.chunkFailed'))
    await notice.get('button').trigger('click')
    expect(mounted.services.calls).toEqual(['reload'])
  })

  it('renders the adaptive BrandMark in the sidebar and Settings About card', async () => {
    mounted = await mountWithApp(AppShell, '/settings')
    const sidebarBrand = mounted.wrapper.get('[data-testid="sidebar-brand"]')
    expect(sidebarBrand.find('[data-testid="brand-mark"]').exists()).toBe(true)
    expect(sidebarBrand.text()).toContain(t('app.name'))

    const aboutBrand = mounted.wrapper.get('[data-testid="about-brand"]')
    expect(aboutBrand.find('[data-testid="brand-mark"]').exists()).toBe(true)
    expect(aboutBrand.text()).toContain(t('app.name'))
    expect(aboutBrand.text()).toContain(t('app.tagline'))
  })

  it('syncs both theme-color metas and adaptive SVG favicon links across light, dark, and system themes', () => {
    document.head.innerHTML = `
      <meta name="theme-color" content="#FCF8F3" media="(prefers-color-scheme: light)" />
      <meta name="theme-color" content="#141210" media="(prefers-color-scheme: dark)" />
      <link rel="icon" href="/icon-light.svg" type="image/svg+xml" media="(prefers-color-scheme: light)" data-theme-icon="light" />
      <link rel="icon" href="/icon-dark.svg" type="image/svg+xml" media="(prefers-color-scheme: dark)" data-theme-icon="dark" />
    `
    try {
      applyAppTheme('dark')
      expect(document.documentElement.dataset.theme).toBe('dark')
      const darkMetas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
      expect(darkMetas.map((m) => [m.content, m.getAttribute('media')])).toEqual([
        ['#141210', null],
        ['#141210', null],
      ])
      const darkIcons = [...document.querySelectorAll<HTMLLinkElement>('link[data-theme-icon]')]
      expect(darkIcons.map((l) => [l.getAttribute('href'), l.getAttribute('media')])).toEqual([
        ['/icon-dark.svg', null],
        ['/icon-dark.svg', null],
      ])

      applyAppTheme('light')
      expect(document.documentElement.dataset.theme).toBe('light')
      const lightIcons = [...document.querySelectorAll<HTMLLinkElement>('link[data-theme-icon]')]
      expect(lightIcons.map((l) => [l.getAttribute('href'), l.getAttribute('media')])).toEqual([
        ['/icon-light.svg', null],
        ['/icon-light.svg', null],
      ])

      applyAppTheme('system')
      expect(document.documentElement.dataset.theme).toBeUndefined()
      const systemIcons = [...document.querySelectorAll<HTMLLinkElement>('link[data-theme-icon]')]
      expect(systemIcons.map((l) => [l.getAttribute('href'), l.getAttribute('media')])).toEqual([
        ['/icon-light.svg', '(prefers-color-scheme: light)'],
        ['/icon-dark.svg', '(prefers-color-scheme: dark)'],
      ])
    } finally {
      delete document.documentElement.dataset.theme
      document.head.innerHTML = ''
    }
  })
})

describe('router focus and titles', () => {
  it('does not move focus on the initial load', async () => {
    mounted = await mountWithApp(AppShell, '/library')
    expect(document.activeElement).toBe(document.body)
    expect(document.title).toBe('Library · Alabaster Notes')
  })

  it('moves focus to the new view’s heading on navigation, and updates the title', async () => {
    mounted = await mountWithApp(AppShell, '/library')
    await mounted.router.push('/settings')
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const heading = mounted.wrapper.get('main h1')
    expect(heading.text()).toBe('Settings')
    expect(document.activeElement).toBe(heading.element)
    expect(document.title).toBe('Settings · Alabaster Notes')
  })

  it('renders the not-found view for unknown paths', async () => {
    mounted = await mountWithApp(AppShell, '/no/such/page')
    expect(mounted.wrapper.get('main h1').text()).toBe(t('notFound.title'))
    expect(mounted.wrapper.get('main p').text()).toBe(t('notFound.body'))
    expect(mounted.wrapper.get('main a').text()).toBe(t('notFound.action'))
    expect(document.title).toBe(`${t('notFound.title')} · Alabaster Notes`)
  })

  it('never repeats the app name in the document title', () => {
    expect(documentTitle('app.name')).toBe('Alabaster Notes')
    expect(documentTitle('nav.drafts')).toBe('Drafts · Alabaster Notes')
  })

  it('detects standalone PWAs and keeps history replaceState-only to disable edge-swipe back/forward', async () => {
    expect(
      isStandalonePwa({
        navigator: { standalone: true } as unknown as Navigator,
      } as unknown as Window),
    ).toBe(true)
    expect(
      isStandalonePwa({
        navigator: {} as Navigator,
        matchMedia: (query: string) => ({ matches: query === '(display-mode: standalone)' }),
      } as unknown as Window),
    ).toBe(true)
    expect(
      isStandalonePwa({
        navigator: {} as Navigator,
        matchMedia: () => ({ matches: false }),
      } as unknown as Window),
    ).toBe(false)

    const pushSpy = vi.spyOn(window.history, 'pushState')
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    const history = createStandaloneWebHistory()
    const router = createAppRouter(history)
    try {
      await router.push('/library')
      await router.isReady()
      await router.push('/settings')
      await router.push('/drafts')
      expect(router.currentRoute.value.path).toBe('/drafts')
      expect(window.location.pathname).toBe('/drafts')
      expect(pushSpy).not.toHaveBeenCalled()
      expect(replaceSpy).toHaveBeenCalled()
    } finally {
      history.destroy()
      pushSpy.mockRestore()
      replaceSpy.mockRestore()
    }
  })
})
