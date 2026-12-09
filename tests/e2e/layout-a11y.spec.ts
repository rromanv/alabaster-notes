import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import { launch, newProfile, removeProfile, waitForShell } from './support/app.ts'
import { BUILD_A } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'

let server: StaticServer
let profile: string

test.beforeEach(async () => {
  server = await StaticServer.start(BUILD_A.dir)
  profile = await newProfile()
})

test.afterEach(async () => {
  await server.stop()
  await removeProfile(profile)
})

const SCREENS = [
  ['/library', 'Library'],
  ['/drafts', 'Drafts'],
  ['/setlists', 'Setlists'],
  ['/settings', 'Settings'],
  ['/missing', t('notFound.title')],
] as const

async function targetsAtLeast44(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const small: string[] = []
    for (const element of document.querySelectorAll<HTMLElement>('a[href], button')) {
      // A checkbox is a small box; its target is the 44×44 label around it (MR F13).
      const target =
        element.getAttribute('role') === 'checkbox'
          ? (element.closest('label') ?? element)
          : element
      const box = target.getBoundingClientRect()
      const style = getComputedStyle(element)
      // Skip hidden targets: the inactive navigation and the unfocused skip link.
      if (style.display === 'none' || box.width <= 1 || box.height <= 1) continue
      if (box.width < 44 || box.height < 44) {
        small.push(`${element.textContent.trim()} ${String(box.width)}×${String(box.height)}`)
      }
    }
    return small
  })
}

test('9. responsive navigation, 44×44 targets, skip link, and no focus move on load', async () => {
  for (const viewport of [
    { width: 390, height: 844, touch: true, nav: 'tab-bar', labels: true },
    { width: 820, height: 1180, touch: false, nav: 'sidebar', labels: false },
    { width: 1280, height: 800, touch: false, nav: 'sidebar', labels: true },
  ] as const) {
    const session = await launch(profile, {
      viewport: { width: viewport.width, height: viewport.height },
      touch: viewport.touch,
    })
    const { page } = session
    await page.goto(`${server.origin}/library`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')

    const other = viewport.nav === 'tab-bar' ? 'sidebar' : 'tab-bar'
    await expect(page.getByTestId(viewport.nav)).toBeVisible()
    await expect(page.getByTestId(other)).toBeHidden()
    const navigation = page.getByRole('navigation', { name: t('nav.landmark') })
    await expect(navigation).toHaveCount(1)
    await expect(navigation.getByRole('link')).toHaveText([
      'Library',
      'Drafts',
      'Setlists',
      'Settings',
    ])
    await expect(navigation.getByRole('link', { name: 'Library' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    const label = navigation.getByText('Drafts', { exact: true })
    if (viewport.labels) await expect(label).toBeVisible()
    else await expect(label).toHaveClass(/sr-only/)

    expect(await targetsAtLeast44(page)).toEqual([])
    // Initial load never moves focus.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: t('a11y.skipToContent') })
    await expect(skip).toBeFocused()
    await expect(skip).toBeVisible()
    const box = await skip.boundingBox()
    expect(box === null ? 0 : Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Enter')
    await expect(page.locator('main#main')).toBeFocused()

    // Route changes move focus to the new heading.
    await navigation.getByRole('link', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    await expect(page).toHaveTitle('Settings · Alabaster Notes')
    expect(await targetsAtLeast44(page)).toEqual([])
    await session.close()
  }
})

test('10. no serious accessibility issues in light or dark, and zero CSP violations', async () => {
  const waitForMe = (page: Page) =>
    page.waitForEvent('requestfinished', (req) => new URL(req.url()).pathname === '/api/me')

  for (const colorScheme of ['light', 'dark'] as const) {
    const session = await launch(profile, { colorScheme })
    const { page } = session
    const warmupMe = waitForMe(page)
    await page.goto(`${server.origin}/library`)
    await waitForShell(page, 'verified')
    await warmupMe
    for (const [path, heading] of SCREENS) {
      const meDone = waitForMe(page)
      await page.goto(`${server.origin}${path}`)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
      await expect(page.getByTestId('app-shell')).toHaveAttribute(
        'data-state',
        /checking|setup-incomplete/,
      )
      if (path === '/library') {
        // A3: the static server answers /api signed out, so this is the sign-in state.
        await expect(page.getByTestId('library-gate')).toContainText(t('enroll.signInToFinish'))
      }
      await meDone
      const results = await new AxeBuilder({ page }).analyze()
      const serious = results.violations.filter(
        (violation) => violation.impact === 'serious' || violation.impact === 'critical',
      )
      expect(
        serious.map((violation) => `${colorScheme} ${path}: ${violation.id} ${violation.help}`),
      ).toEqual([])
    }
    expect(await session.violations()).toEqual([])
    expect(session.failedRequests).toEqual([])
    await session.close()
  }
})

test('10. CSP positive control: an injected inline script is blocked and reported', async () => {
  const session = await launch(profile)
  const { page } = session
  await page.goto(`${server.origin}/library`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  expect(await session.violations()).toEqual([])
  await page.addScriptTag({ content: 'window.__inlineRan = true' }).catch(() => undefined)
  expect(
    await page.evaluate(() => (window as unknown as { __inlineRan?: boolean }).__inlineRan),
  ).toBeUndefined()
  await expect.poll(() => session.violations()).toEqual([expect.stringMatching(/^script-src/)])
  await session.close()
})
