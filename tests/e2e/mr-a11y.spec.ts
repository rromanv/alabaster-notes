import { expect, test, type Page } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import { launch, newProfile, removeProfile, waitForShell, type AppSession } from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * The mid-review accessibility fixes in a real browser (MR PLAN-MIDREVIEW.md W2): focus that
 * jsdom can't model (focus fixup on disabled buttons, headings that render after a read), touch
 * targets, reduced motion, and axe on the song screens in both themes.
 */
const ALICE_SONGS = 150

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'mr-a11y',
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

async function enrolled(options: Parameters<typeof launch>[1] = {}): Promise<Page> {
  session = await launch(profile, options)
  const { page } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
    { timeout: 30_000 },
  )
  return page
}

const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent.trim())

test('MR-1. route focus reaches headings that render after their song is read (F9)', async () => {
  const page = await enrolled()
  const first = page.getByTestId('song-row').first().getByRole('link').first()
  const title = (await first.textContent())?.trim() ?? ''
  await first.click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await page.getByRole('link', { name: t('action.editDetails') }).click()
  await expect(page.getByRole('heading', { level: 1, name: t('form.editTitle') })).toBeFocused()
  // A query change on the same screen never moves focus.
  await page.goto(`${proxy.origin}/library`)
  const search = page.getByTestId('library-search')
  await search.fill('Long')
  await expect(search).toBeFocused()
})

test('MR-2. the song screens pass axe in light and dark (F10, F16–F21)', async () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await enrolled({ colorScheme })
    await page.getByTestId('song-row').first().getByRole('link').first().click()
    await expect(page.getByTestId('song-view')).toBeVisible()
    expect(await seriousAxeViolations(page, `song ${colorScheme}`)).toEqual([])
    await page.getByRole('button', { name: t('action.deleteSong') }).click()
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    expect(await seriousAxeViolations(page, `delete ${colorScheme}`)).toEqual([])
    await page.keyboard.press('Escape')
    await page.getByRole('link', { name: t('action.editDetails') }).click()
    await expect(page.getByTestId('song-form')).toBeVisible()
    expect(await seriousAxeViolations(page, `edit ${colorScheme}`)).toEqual([])
    await session?.close()
    session = undefined
    await removeProfile(profile)
    profile = await newProfile()
  }
})

test('MR-3. an invalid save names the error and moves focus to it (F10)', async () => {
  const page = await enrolled()
  await page.goto(`${proxy.origin}/songs/new`)
  const title = page.locator('input[name="title"]')
  // Nothing is marked wrong before anything was typed.
  await expect(title).not.toHaveAttribute('aria-invalid', 'true')
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute('aria-invalid', 'true')
  await expect(title).toHaveAttribute('aria-describedby', 'title-error')
  await expect(page.locator('#title-error')).toHaveText(t('form.error.title'))
})

test('MR-4. Export keeps focus while it prepares, then hands it to Save (F11)', async () => {
  const page = await enrolled()
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  const prepare = page.getByRole('button', { name: t('export.chordpro') })
  await prepare.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: t('export.save') })).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: '.chordpro' })).toBeVisible()
})

test('MR-5. the selection checkbox is a 44×44 target, and its edge toggles it (F13)', async () => {
  const page = await enrolled({ viewport: { width: 390, height: 844 }, touch: true })
  await page.getByRole('button', { name: t('library.select') }).click()
  const row = page.getByTestId('song-row').first()
  const label = row.locator('label').first()
  const box = await label.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  await label.click({ position: { x: 2, y: 2 } })
  await expect(row.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
})

test('MR-6. with Reduce Motion, dialogs fade without zooming (F15)', async () => {
  const scaleOf = async (page: Page) =>
    page
      .getByTestId('confirm-dialog')
      .evaluate((element) => getComputedStyle(element).getPropertyValue('--tw-enter-scale').trim())
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const page = await enrolled()
    await page.emulateMedia({ reducedMotion })
    await page.getByTestId('song-row').first().getByRole('link').first().click()
    await page.getByRole('button', { name: t('action.deleteSong') }).click()
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    expect(await scaleOf(page)).toBe(reducedMotion === 'reduce' ? '1' : '.95')
    await session?.close()
    session = undefined
    await removeProfile(profile)
    profile = await newProfile()
  }
})

test('MR-7. a finished import hands focus to what was added (A5)', async () => {
  const page = await enrolled()
  await page.goto(`${proxy.origin}/import`)
  await page.getByTestId('import-paste').fill('{title: Luz de focus}\n[G]Luz')
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  const commit = page.getByTestId('import-commit')
  await commit.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('import-done')).toBeFocused()
  expect(await focusedText(page)).toContain(t('import.done.one'))
})
