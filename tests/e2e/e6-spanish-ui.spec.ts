import { expect, test, type Locator, type Page } from '@playwright/test'

import { t as tEn } from '../../src/client/copy/en.ts'
import { t as tEs } from '../../src/client/copy/es.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import { launch, newProfile, removeProfile, waitForShell, type AppSession } from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'e6-spanish-ui',
    env: 'production',
    assets: BUILD_A.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
    seeds: ['tests/fixtures/d1/seed-content.sql'],
  })
  proxy = await AccessProxy.start(dev.origin)
})

test.afterAll(async () => {
  await proxy.stop()
  await dev.stop()
})

test.beforeEach(async () => {
  proxy.mode = signedIn('alice')
  profile = await newProfile()
})

test.afterEach(async () => {
  await session?.close()
  session = undefined
  await removeProfile(profile)
})

async function touchSwipeRight(locator: Locator, distance = 130): Promise<void> {
  await expect.poll(async () => Math.abs((await locator.boundingBox())?.x ?? 999)).toBeLessThan(60)
  const box = await locator.boundingBox()
  if (box === null) throw new Error('missing swipe target bounding box')
  const startX = Math.max(48, box.x + 60)
  const endX = startX + distance
  const y = box.y + box.height / 2

  await locator.evaluate(
    (el, params) => {
      const dispatch = (
        type: 'pointerdown' | 'pointermove' | 'pointerup',
        clientX: number,
        clientY: number,
      ) => {
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            clientX,
            clientY,
          }),
        )
      }
      dispatch('pointerdown', params.startX, params.y)
      dispatch('pointermove', (params.startX + params.endX) / 2, params.y)
      dispatch('pointermove', params.endX, params.y)
      dispatch('pointerup', params.endX, params.y)
    },
    { startX, endX, y },
  )
}

async function interactiveTargetsUnder44(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const selectors =
      'main a, main button:not([data-chord-button]), main [role="checkbox"], [data-slot="popover-content"] button, [data-slot="popover-content"] select, [data-testid="tab-bar"] a'
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>(selectors)) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const target = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el) : el
      const box = target.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      if (box.width < 43.5 || box.height < 43.5) {
        bad.push(
          `${el.tagName}(${el.getAttribute('data-testid') ?? el.textContent.trim().slice(0, 20)}): ${Math.round(box.width)}x${Math.round(box.height)}`,
        )
      }
    }
    return bad
  })
}

test('E6: Spanish UI switch, offline persistence, localized dates, 390px layout & axe checks @webkit', async () => {
  test.setTimeout(120_000)
  session = await launch(profile, {
    viewport: { width: 390, height: 844 },
    touch: true,
  })
  const { page, context } = session

  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-row').first()).toBeVisible({ timeout: 30_000 })

  // Switch to Spanish from Settings → Preferences (grouped below Appearance).
  await page
    .getByRole('link', { name: tEn('nav.settings') })
    .first()
    .click()
  await expect(page.getByTestId('settings-language')).toBeVisible()
  await page.getByTestId('settings-language-es').click()

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tEs('nav.settings'))
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('es')
  await expect(page).toHaveTitle(`${tEs('nav.settings')} · Alabaster Notes`)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await seriousAxeViolations(page, 'E6 Settings (es)')).toEqual([])

  // Reload offline and confirm Spanish persists immediately on cold launch.
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tEs('nav.settings'))
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('es')

  // Library in Spanish: verify 390px fit, bottom tab bar, swipe labels (Favorita & Quitar) unclipped, and axe.
  await page
    .getByRole('link', { name: tEs('nav.library') })
    .first()
    .click()
  await expect(page.getByTestId('song-row').first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await seriousAxeViolations(page, 'E6 Library (es)')).toEqual([])

  // Check both non-favorited ("Favorita") and favorited ("Quitar") 72px swipe buttons stay unclipped.
  const firstRow = page.getByTestId('song-row').first()
  const firstFg = firstRow.getByTestId('swipe-foreground')
  const favToggle = firstRow.locator('[aria-pressed]').first()
  const wasFavorite = (await favToggle.getAttribute('aria-pressed')) === 'true'
  if (wasFavorite) {
    await favToggle.click()
    await expect(favToggle).toHaveAttribute('aria-pressed', 'false')
  }
  await touchSwipeRight(firstFg)
  const favSwipeBtn = firstRow.getByTestId('swipe-favorite')
  await expect(favSwipeBtn).toContainText(tEs('action.favorite'))
  const unfavedClip = await favSwipeBtn.evaluate((el) => {
    const label = el.querySelector('span > span')
    return label ? label.scrollWidth <= label.clientWidth + 1 : false
  })
  expect(unfavedClip).toBe(true)

  await favSwipeBtn.click()
  await expect(favToggle).toHaveAttribute('aria-pressed', 'true')
  await touchSwipeRight(firstFg)
  await expect(favSwipeBtn).toContainText(tEs('library.swipe.unfavoriteLabel'))
  const favedClip = await favSwipeBtn.evaluate((el) => {
    const label = el.querySelector('span > span')
    return label ? label.scrollWidth <= label.clientWidth + 1 : false
  })
  expect(favedClip).toBe(true)
  // Close the open swipe drawer (restoring favorite state), then open an unswiped song row.
  await favSwipeBtn.click()
  await expect(favToggle).toHaveAttribute('aria-pressed', 'false')

  // Song View + Chord Diagram Popover + Chart Editor ("Fuente") + Performance Mode + Print Preview in Spanish.
  await page.getByTestId('song-row').nth(1).getByRole('link').first().click()
  await expect(page.getByTestId('song-view')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await seriousAxeViolations(page, 'E6 SongView (es)')).toEqual([])

  const chordBtn = page.locator('[data-chord-button]').first()
  if ((await chordBtn.count()) > 0) {
    await chordBtn.click()
    await expect(page.getByTestId('chord-diagram-popover')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')
  }

  await page.getByTestId('edit-chart').click()
  await expect(page.getByTestId('mode-source')).toBeVisible()
  await expect(page.getByTestId('mode-source')).toHaveText(tEs('editor.mode.source'))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByTestId('editor-done').click()
  await expect(page.getByTestId('song-view')).toBeVisible()

  // Performance Mode in Spanish.
  await page.getByTestId('perform-song').click()
  await expect(page.getByTestId('perf-footer')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(page.getByTestId('perf-exit')).toHaveAttribute('aria-label', tEs('perform.exit'))
  await page.getByTestId('perf-exit').click()
  await expect(page.getByTestId('song-view')).toBeVisible()

  // Print Preview in Spanish.
  await page.getByTestId('song-more').click()
  await page.getByTestId('song-print').click()
  await expect(page.getByTestId('print-sheet-single')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('link', { name: tEs('print.backToSong') }).click()
  await expect(page.getByTestId('song-view')).toBeVisible()

  // Setlists in Spanish: create a dated setlist and confirm localized Spanish calendar date.
  await page
    .getByRole('link', { name: tEs('nav.setlists') })
    .first()
    .click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tEs('nav.setlists'))
  await page.getByTestId('create-setlist').click()
  await page.getByTestId('setlist-name-input').fill('Domingo en Español')
  await page.getByTestId('setlist-date-input').fill('2026-12-20')
  await page.getByTestId('setlist-form-submit').click()
  await expect(page.getByTestId('setlist-date')).toHaveAttribute('datetime', '2026-12-20')
  await expect(page.getByTestId('setlist-date')).toContainText(/dic/i)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await seriousAxeViolations(page, 'E6 SetlistDetail (es)')).toEqual([])

  // Tools in Spanish.
  await page
    .getByRole('link', { name: tEs('nav.tools') })
    .first()
    .click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tEs('nav.tools'))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await seriousAxeViolations(page, 'E6 Tools (es)')).toEqual([])

  // Switch back to English cleanly.
  await page
    .getByRole('link', { name: tEs('nav.settings') })
    .first()
    .click()
  await page.getByTestId('settings-language-en').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(tEn('nav.settings'))
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('en')

  await context.setOffline(false)
  expect(await session.violations()).toEqual([])
})
