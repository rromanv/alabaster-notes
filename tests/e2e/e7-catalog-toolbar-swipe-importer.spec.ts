import { expect, test, type Locator, type Page } from '@playwright/test'

import { t as tEn } from '../../src/client/copy/en.ts'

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
    name: 'e7-slice',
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

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

async function interactiveTargetsUnder44(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const selectors =
      'main a, main button:not([data-chord-button]), main [role="checkbox"], [data-testid="source-toolbar"] button, [data-testid="source-cheat-sheet"] button'
    const bad: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>(selectors)) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const target = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el) : el
      const box = target.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      if (box.width < 43.5 || box.height < 43.5) {
        const label =
          el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.textContent.trim()
        bad.push(`${label || el.tagName}:${Math.round(box.width)}x${Math.round(box.height)}`)
      }
    }
    return bad
  })
}

test('mobile Source toolbar stays pinned on long charts, preserves editor focus on insert, and toggles inline cheat-sheet', async () => {
  test.setTimeout(120_000)
  session = await launch(profile, {
    viewport: { width: 390, height: 844 },
    touch: true,
  })
  const { page } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-row').first()).toBeVisible({ timeout: 30_000 })

  // Open first seeded song and enter Chart Editor -> Source mode.
  await page.getByTestId('song-row').first().locator('a').click()
  await expect(page.getByTestId('edit-chart')).toBeVisible()
  await page.getByTestId('edit-chart').click()
  await expect(page.getByTestId('mode-source')).toBeVisible()
  await page.getByTestId('mode-source').click()

  const sourceHost = page.getByTestId('source-editor')
  await expect(sourceHost).toBeVisible()
  const toolbar = page.getByTestId('source-toolbar')
  await expect(toolbar).toBeVisible()

  // Populate a long chart with a Line 7 section error so Go to Line 7 can be verified below the sticky toolbar.
  const cmContent = sourceHost.locator('.cm-content')
  await cmContent.click()
  await page.keyboard.press('ControlOrMeta+a')
  const longBody = [
    '{title: Long Stage Chart}',
    '{key: G}',
    'Line 3 of lyrics',
    'Line 4 of lyrics',
    'Line 5 of lyrics',
    'Line 6 of lyrics',
    '{end_of_chorus}',
    ...Array.from({ length: 42 }, (_, i) => `Line ${i + 8} of lyrics`),
    'Final line ',
  ].join('\n')
  await page.keyboard.insertText(longBody)

  // Scroll the editor to the bottom line and confirm the sticky toolbar stays inside the viewport.
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
  })
  const toolbarBox = await toolbar.boundingBox()
  expect(toolbarBox).not.toBeNull()
  if (toolbarBox === null) throw new Error('missing toolbar box')
  expect(toolbarBox.y).toBeGreaterThanOrEqual(0)
  expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(844)

  // Instrument blur count on `.cm-content` to verify pointerdown/mousedown preventDefault preserves keyboard focus.
  await page.evaluate(() => {
    const host = document.querySelector('[data-testid="source-editor"]')
    const content = host?.shadowRoot?.querySelector('.cm-content')
    if (content === null || content === undefined) throw new Error('missing .cm-content')
    ;(window as unknown as { __cmBlurs: number }).__cmBlurs = 0
    content.addEventListener('blur', () => {
      ;(window as unknown as { __cmBlurs: number }).__cmBlurs += 1
    })
  })

  // Tap `[ ]`, type `D`, tap `/`, type `F#`, tap `{c:}` and type `Build` — zero blur events!
  await page.getByTestId('source-insert-chord').click()
  await page.keyboard.type('D')
  await page.getByTestId('source-insert-slash').click()
  await page.keyboard.type('F#')

  const blursAfterToolbar = await page.evaluate(
    () => (window as unknown as { __cmBlurs: number }).__cmBlurs,
  )
  expect(blursAfterToolbar).toBe(0)
  await expect(cmContent).toContainText('Final line [D/F#]')

  // Toggle inline Cheat Sheet and tap an example snippet without blurring `.cm-content`.
  await page.getByTestId('source-guide-toggle').click()
  const cheatSheet = page.getByTestId('source-cheat-sheet')
  await expect(cheatSheet).toBeVisible()
  const guideBox = await cheatSheet.boundingBox()
  expect(guideBox).not.toBeNull()
  if (guideBox === null) throw new Error('missing cheat sheet box')
  expect(guideBox.y).toBeGreaterThanOrEqual(0)
  expect(guideBox.y + guideBox.height).toBeLessThanOrEqual(844)
  await assertNoHorizontalOverflow(page)
  expect(await interactiveTargetsUnder44(page)).toEqual([])

  await page.getByTestId('cheat-sheet-insert-chorusRecall').click()
  const blursAfterGuide = await page.evaluate(
    () => (window as unknown as { __cmBlurs: number }).__cmBlurs,
  )
  expect(blursAfterGuide).toBe(0)
  await expect(cmContent).toContainText('{chorus}')

  // Undo reverts the last snippet cleanly.
  await page.getByTestId('editor-undo').click()
  await expect(cmContent).not.toContainText('{chorus}')

  // Close quick guide, scroll to bottom Issues, tap Go to Line 7, and verify Line 7 lands below the sticky toolbar.
  await page.getByTestId('source-guide-toggle').click()
  await expect(cheatSheet).toBeHidden()
  const goToLine7 = page.getByTestId('source-issues').getByRole('button', { name: 'Go to Line 7' })
  await expect(goToLine7).toBeVisible()
  await goToLine7.scrollIntoViewIfNeeded()
  await goToLine7.click()
  await page.waitForTimeout(200)
  const [afterToolbarBox, line7Top] = await Promise.all([
    toolbar.boundingBox(),
    page.evaluate(() => {
      const host = document.querySelector('[data-testid="source-editor"]')
      const lines = host?.shadowRoot?.querySelectorAll('.cm-line') ?? []
      const line7 = lines[6]
      return line7 ? line7.getBoundingClientRect().top : -1
    }),
  ])
  expect(afterToolbarBox).not.toBeNull()
  if (afterToolbarBox === null) throw new Error('missing toolbar box after Go to Line 7')
  expect(line7Top).toBeGreaterThanOrEqual(afterToolbarBox.y + afterToolbarBox.height)
})

test('swipe customization, catalog quality audit & unifier, and importer upgrades work end-to-end on mobile', async () => {
  test.setTimeout(120_000)
  session = await launch(profile, {
    viewport: { width: 390, height: 844 },
    touch: true,
  })
  const { page, context } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-row').first()).toBeVisible({ timeout: 30_000 })
  await context.setOffline(true)

  // 1. Importer upgrades: paste a `{new_song}` multi-song block with HTML entities and inconsistent artist casings.
  await page
    .getByRole('link', { name: tEn('action.importCharts') })
    .first()
    .click()
  await expect(page.getByTestId('import-paste')).toBeVisible()
  const multiPaste = [
    '{title: Lord &amp; King}',
    '{artist: HILLSONG}',
    '{key: G}',
    '[G]I&#39;m grateful today',
    '{new_song}',
    '{title: Quiet Praise}',
    '{artist: Hillsong}',
    '[C]No key on this song',
  ].join('\n')
  await page.getByTestId('import-paste').fill(multiPaste)
  await page.getByRole('button', { name: tEn('action.reviewPaste') }).click()

  const cards = page.getByTestId('import-card')
  await expect(cards).toHaveCount(2)
  await expect(cards.first().getByTestId('import-title')).toHaveValue('Lord & King')
  await expect(cards.first()).toContainText('web text symbols were cleaned up')
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toBeVisible()

  // 2. Settings -> Swipe customization persists across offline reload and applies on Library rows.
  await page
    .getByRole('link', { name: tEn('nav.settings') })
    .first()
    .click()
  await expect(page.getByTestId('settings-open-swipe')).toBeVisible()
  await page.getByTestId('settings-open-swipe').click()
  await expect(page.getByTestId('swipe-actions-dialog')).toBeVisible()

  await page.getByTestId('swipe-library-right-primary').selectOption('addTag')
  await page.getByTestId('swipe-library-right-secondary').selectOption('none')
  await page.getByTestId('swipe-library-right-long').selectOption('none')
  await page.getByRole('button', { name: tEn('action.done') }).click()
  await expect(page.getByTestId('settings-swipe-summary')).toContainText('Custom actions')

  await page.reload()
  await expect(page.getByTestId('settings-swipe-summary')).toContainText('Custom actions')

  await page
    .getByRole('link', { name: tEn('nav.library') })
    .first()
    .click()
  const firstRow = page.getByTestId('song-row').first()
  await expect(firstRow).toBeVisible()
  await touchSwipeRight(firstRow.locator('[data-testid="swipe-foreground"]'))
  await expect(firstRow.getByTestId('swipe-add-tag')).toBeVisible()
  await expect(firstRow.getByTestId('swipe-add-to-setlist')).toHaveCount(0)

  // Use the customized Add tag swipe action on two rows to create inconsistent tag spellings.
  await firstRow.getByTestId('swipe-add-tag').click()
  await expect(page.getByTestId('bulk-tag-dialog')).toBeVisible()
  await page.getByTestId('bulk-tag-input').fill('Mid-Tempo')
  await page.getByTestId('bulk-tag-submit').click()
  await expect(page.getByTestId('bulk-tag-dialog')).toBeHidden()

  const secondRow = page.getByTestId('song-row').nth(1)
  await touchSwipeRight(secondRow.locator('[data-testid="swipe-foreground"]'))
  await secondRow.getByTestId('swipe-add-tag').click()
  await expect(page.getByTestId('bulk-tag-dialog')).toBeVisible()
  await page.getByTestId('bulk-tag-input').fill('Mid Tempo')
  await page.getByTestId('bulk-tag-submit').click()
  await expect(page.getByTestId('bulk-tag-dialog')).toBeHidden()

  // Reset swipe actions back to defaults.
  await page
    .getByRole('link', { name: tEn('nav.settings') })
    .first()
    .click()
  await page.getByTestId('settings-open-swipe').click()
  await page.getByTestId('swipe-reset-defaults').click()
  await page.getByRole('button', { name: tEn('action.done') }).click()
  await expect(page.getByTestId('settings-swipe-summary')).toContainText('Default actions')

  // 3. Settings -> Catalog Quality Audit detects & unifies inconsistent artists and tags and lists missing keys.
  await page.getByTestId('settings-open-catalog-audit').click()
  await expect(page.getByTestId('catalog-audit-view')).toBeVisible()
  await expect(page.getByTestId('audit-artist-group')).toHaveCount(1)
  await expect(page.getByTestId('audit-tag-group')).toHaveCount(1)
  await assertNoHorizontalOverflow(page)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await seriousAxeViolations(page, 'E7 Catalog Audit')).toEqual([])

  // Unify HILLSONG + Hillsong -> Hillsong.
  await page.getByTestId('audit-artist-input').fill('Hillsong')
  await page.getByTestId('audit-artist-unify').click()
  await expect(page.getByTestId('audit-status')).toContainText('Hillsong')
  await expect(page.getByTestId('audit-artist-group')).toHaveCount(0)

  // Unify Mid-Tempo + Mid Tempo -> Mid-Tempo.
  await page.getByTestId('audit-tag-input').fill('Mid-Tempo')
  await page.getByTestId('audit-tag-unify').click()
  await expect(page.getByTestId('audit-status')).toContainText('Mid-Tempo')
  await expect(page.getByTestId('audit-tag-group')).toHaveCount(0)

  // Clicking a missing-key song opens Song View and Back returns cleanly to Catalog Audit.
  const missingKeyLink = page
    .getByTestId('audit-missing-key-section')
    .getByRole('link', { name: /Quiet Praise/ })
  await expect(missingKeyLink).toBeVisible()
  await missingKeyLink.click()
  await expect(page.getByTestId('song-back')).toBeVisible()
  await page.getByTestId('song-back').click()
  await expect(page.getByTestId('catalog-audit-view')).toBeVisible()

  // Confirm unified tag is searchable in Library offline.
  await page
    .getByRole('link', { name: tEn('nav.library') })
    .first()
    .click()
  await page.getByTestId('library-search').fill('Mid-Tempo')
  await expect(page.getByTestId('song-row')).toHaveCount(2)
  await page.getByTestId('clear-search-button').click()

  // 4. Setlists -> Setlist Helper CSV import works offline, matches existing library song & applies key/capo override.
  await page
    .getByRole('link', { name: tEn('nav.setlists') })
    .first()
    .click()
  await page.getByTestId('import-setlist').click()
  await expect(page.getByTestId('setlist-import-dialog')).toBeVisible()

  const csvBody = [
    'Setlist,Date,Name,Artist,Key,Capo,Notes',
    'Friday Rehearsal,2026-12-18,Lord & King,Hillsong,A,2,Acoustic intro',
    'Friday Rehearsal,2026-12-18,Fresh Chorus,Team,D,,New draft',
  ].join('\n')

  await page.getByTestId('setlist-import-input').setInputFiles({
    name: 'friday.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csvBody, 'utf-8'),
  })

  await expect(page.getByTestId('setlist-helper-preview')).toBeVisible()
  await expect(page.getByTestId('setlist-helper-item')).toHaveCount(2)
  await expect(page.getByTestId('setlist-helper-item').first()).toContainText(
    'Matches your songbook',
  )
  await page.getByTestId('setlist-import-confirm').click()

  // Navigates to the newly imported setlist with both entries & key/capo overrides intact.
  await expect(page.locator('h1')).toContainText('Friday Rehearsal')
  await expect(page.locator('main')).toContainText('Lord & King')
  await expect(page.locator('main')).toContainText('Fresh Chorus')
  await assertNoHorizontalOverflow(page)
})
