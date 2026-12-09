import { expect, test, type Page } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'
import { LIMITS } from '../../src/shared/limits.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  holdDatabase,
  launch,
  newProfile,
  removeProfile,
  waitForShell,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * The mid-review accessibility fixes in a real browser (MR PLAN-MIDREVIEW.md W2): focus that
 * jsdom can't model (focus fixup on disabled buttons, headings that render after a read), touch
 * targets, reduced motion, and axe on the song screens in both themes.
 */
const ALICE_SONGS = 150
const ALICE_DB = 'alabaster-library-20000000-0000-4000-8000-000000000001'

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

async function chooseSongAction(page: Page, label: string): Promise<void> {
  await page.getByTestId('song-more').click()
  await page.getByTestId('song-menu').getByRole('menuitem', { name: label }).click()
}

test('MR-1. route focus reaches headings that render after their song is read (F9)', async () => {
  const page = await enrolled()
  const first = page.getByTestId('song-row').first().getByRole('link').first()
  const title = (await first.textContent())?.trim() ?? ''
  await first.click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await chooseSongAction(page, t('action.editDetails'))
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
    await page.getByTestId('song-more').click()
    await expect(page.getByTestId('song-menu')).toBeVisible()
    expect(await seriousAxeViolations(page, `song menu ${colorScheme}`)).toEqual([])
    await page
      .getByTestId('song-menu')
      .getByRole('menuitem', { name: t('action.deleteSong') })
      .click()
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    expect(await seriousAxeViolations(page, `delete ${colorScheme}`)).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('song-more')).toBeFocused()
    await chooseSongAction(page, t('action.renameArrangement'))
    await expect(page.getByTestId('rename-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('song-more')).toBeFocused()
    await chooseSongAction(page, t('export.chordpro'))
    await expect(page.getByRole('button', { name: t('export.save') })).toBeFocused()
    await page
      .getByTestId('export-panel')
      .getByRole('button', { name: t('action.done') })
      .click()
    await expect(page.getByTestId('song-more')).toBeFocused()
    await chooseSongAction(page, t('action.editDetails'))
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
  await chooseSongAction(page, t('export.chordpro'))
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

test('MR-6. with Reduce Motion, dialogs fade without zooming or sliding, and the spinner stops (F15, A10)', async () => {
  const motionOf = (page: Page) =>
    page.getByTestId('confirm-dialog').evaluate((element) => {
      const style = getComputedStyle(element)
      return ['--tw-enter-scale', '--tw-enter-translate-x', '--tw-enter-translate-y'].map((name) =>
        style.getPropertyValue(name).trim(),
      )
    })
  const spinnerAnimations = (page: Page) =>
    page
      .locator('[data-slot="spinner"]')
      .first()
      .evaluate((element) => element.getAnimations().length)
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const page = await enrolled()
    await page.emulateMedia({ reducedMotion })

    // The spinner is held on screen by a songbook read that can't finish yet.
    await page.getByRole('button', { name: t('library.select') }).click()
    await page.getByTestId('song-row').first().locator('label').first().click()
    const release = await holdDatabase(page, ALICE_DB)
    await page.getByRole('button', { name: t('export.chordpro') }).click()
    await expect(page.locator('[data-slot="spinner"]').first()).toBeVisible()
    // Control: without Reduce Motion it does spin, so the zero below means something.
    expect(await spinnerAnimations(page)).toBe(reducedMotion === 'reduce' ? 0 : 1)
    await release()

    await page.getByTestId('song-row').first().getByRole('link').first().click()
    await chooseSongAction(page, t('action.deleteSong'))
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    const [scale, x, y] = await motionOf(page)
    expect(scale).toBe(reducedMotion === 'reduce' ? '1' : '.95')
    if (reducedMotion === 'reduce') {
      expect([x, y]).toEqual(['0', '0'])
    }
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

test('MR-8. focus waits for a heading held back by storage, and yields to the musician (F9, A20)', async () => {
  const page = await enrolled()
  const rows = page.getByTestId('song-row')
  const songHeading = page.locator('#song-heading')

  // Held: no heading until the read finishes, then focus lands on it.
  let release = await holdDatabase(page, ALICE_DB)
  const title = (await rows.first().getByRole('link').first().textContent())?.trim() ?? ''
  await rows.first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/songs\//)
  await page.waitForTimeout(300) // the read stays held; nothing may render meanwhile
  await expect(songHeading).toHaveCount(0)
  await release()
  await expect(songHeading).toHaveText(title)
  await expect(songHeading).toBeFocused()

  // Focus moved before the heading arrived: the heading never takes it back. Navigation stays
  // in the app, so the hold (which lives in the page) survives it.
  const library = page.getByRole('link', { name: t('nav.library') })
  await library.click()
  await expect(rows.first()).toBeVisible()
  release = await holdDatabase(page, ALICE_DB)
  await rows.first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/songs\//)
  await library.focus()
  await release()
  await expect(songHeading).toBeVisible()
  await expect(library).toBeFocused()

  // Navigated away before the heading arrived: the old request never lands on the next screen.
  await library.click()
  await expect(rows.first()).toBeVisible()
  release = await holdDatabase(page, ALICE_DB)
  await rows.first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/songs\//)
  await page.getByRole('link', { name: t('nav.settings') }).click()
  await expect(page).toHaveURL(/\/settings/)
  await release()
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  expect(await focusedText(page)).not.toBe(title)
})

test('MR-9. a held save or import freezes what it took, so nothing typed meanwhile is lost (F11)', async () => {
  const page = await enrolled()
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await chooseSongAction(page, t('action.editDetails'))
  const title = page.locator('input[name="title"]')
  await title.fill('Held title')
  let release = await holdDatabase(page, ALICE_DB)
  await title.press('Enter')
  const save = page.getByRole('button', { name: t('action.save') })
  await expect(save).toHaveAttribute('aria-busy', 'true')
  // The field is frozen and focus waits on the busy Save button.
  await expect(title).toBeDisabled()
  await expect(save).toBeFocused()
  await release()
  await expect(page.locator('#song-heading')).toHaveText('Held title')

  await page.goto(`${proxy.origin}/import`)
  const paste = page.getByTestId('import-paste')
  await paste.fill('{title: Luz retenida}\n[G]Luz')
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  const commit = page.getByTestId('import-commit')
  await expect(commit).toBeEnabled()
  release = await holdDatabase(page, ALICE_DB)
  await commit.click()
  await expect(commit).toHaveAttribute('aria-busy', 'true')
  await expect(paste).toBeDisabled()
  // The card being imported is frozen too: its title, its import choice and the drafts checkbox.
  const card = page.getByTestId('import-card')
  await expect(card.getByTestId('import-title')).toBeDisabled()
  await expect(card.getByRole('radio', { name: t('import.choice.new') })).toBeDisabled()
  await expect(page.getByRole('checkbox', { name: t('import.drafts') })).toBeDisabled()
  // A second press while it runs imports nothing more (Playwright waits on aria-disabled; force).
  await commit.click({ force: true })
  await release()
  await expect(page.getByTestId('import-done')).toContainText(t('import.done.one'))
  await page.getByRole('link', { name: t('nav.library') }).click()
  await expect(page.getByTestId('song-row').filter({ hasText: 'Luz retenida' })).toHaveCount(1)
})

test('MR-10. a 60-character tag with no spaces wraps on a phone, clipped nowhere (WCAG 1.4.10)', async () => {
  const page = await enrolled({ viewport: { width: 390, height: 844 }, touch: true })
  // The longest tag allowed, as one word: nothing to break at but the letters.
  const longTag = 'Adoración'.repeat(7).slice(0, LIMITS.tag)
  const longAlternateTitle = 'Subtitulo'.repeat(9).slice(0, 74)
  expect(longTag).toHaveLength(LIMITS.tag)
  expect(longAlternateTitle).toHaveLength(74)
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('input[name="alternateTitle"]').fill(longAlternateTitle)
  await page.locator('input[name="newTags"]').fill(longTag)
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(page.getByTestId('song-view')).toBeVisible()

  /**
   * Every element showing a long value keeps its text inside its own box, with nothing scrolled
   * away, and the page is no wider than the phone (the layout viewport grows with content, so 390).
   */
  const allFit = (value: string) =>
    page.evaluate((needle) => {
      const holders = [
        ...document.querySelectorAll<HTMLElement>('main *, [data-slot="popover-content"] *'),
      ].filter((element) => {
        const box = element.getBoundingClientRect()
        return (
          box.width > 0 &&
          box.height > 0 &&
          [...element.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes(needle),
          )
        )
      })
      const clipped = holders.filter((element) => {
        const box = element.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(element)
        const text = range.getBoundingClientRect()
        return (
          element.scrollWidth > element.clientWidth + 1 ||
          text.left < box.left - 1 ||
          text.right > box.right + 1
        )
      })
      return {
        holders: holders.length,
        clipped: clipped.map((element) => element.outerHTML.slice(0, 80)),
        page: document.documentElement.scrollWidth,
      }
    }, value)
  const expectFits = async (screen: string, expectedHolders: number, value = longTag) => {
    const result = await allFit(value)
    expect(result.holders, screen).toBe(expectedHolders)
    expect(result.clipped, screen).toEqual([])
    expect(result.page, screen).toBeLessThanOrEqual(390)
  }

  // Even a 74-character unbroken alternate title wraps inside the narrow phone viewport.
  await expectFits('song screen alternate title', 1, longAlternateTitle)
  await page.getByTestId('toggle-details').click()
  await expect(page.getByTestId('song-details-panel')).toBeVisible()
  await expectFits('song screen badge', 1)
  await chooseSongAction(page, t('action.editDetails'))
  await expect(page.getByTestId('song-form')).toBeVisible()
  await expectFits('edit form tag chip', 1)
  await page.getByRole('link', { name: t('nav.library') }).click()
  await expect(page.getByTestId('song-row').filter({ hasText: longTag })).toBeVisible()
  await page.getByTestId('filters-trigger').click()
  await expect(page.getByTestId('filters-popover')).toBeVisible()
  await expect(page.getByRole('button', { name: longTag })).toBeVisible()
  // The library shows the tag twice (on the row and inside the open Filters popover) and the alternate title once.
  await expectFits('library row badge and tag filter', 2)
  await expectFits('library row alternate title', 1, longAlternateTitle)
})

test('MR-11. an invalid Rename keeps the dialog open and moves focus to the name (F10)', async () => {
  const page = await enrolled()
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await chooseSongAction(page, t('action.renameArrangement'))
  const dialog = page.getByTestId('rename-dialog')
  const name = dialog.locator('#rename-name')
  await name.fill('   ')
  await dialog.getByRole('button', { name: t('action.rename'), exact: true }).click()
  await expect(dialog).toBeVisible()
  await expect(name).toBeFocused()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toHaveAttribute('aria-describedby', 'rename-error')
})
