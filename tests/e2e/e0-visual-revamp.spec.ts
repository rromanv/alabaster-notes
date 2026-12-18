import { expect, test, type Locator, type Page } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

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
    name: 'e0-visual-revamp',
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

async function enrolled(
  options: Parameters<typeof launch>[1] = {},
): Promise<{ page: Page; initialCount: number }> {
  session = await launch(profile, options)
  const { page } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(/^\d+ songs$/, { timeout: 30_000 })
  const countText = (await page.getByTestId('song-count').textContent()) ?? ''
  const initialCount = Number.parseInt(countText, 10)
  expect(initialCount).toBeGreaterThanOrEqual(100)
  return { page, initialCount }
}

async function touchSwipe(
  locator: Locator,
  direction: 'left' | 'right',
  distance = 130,
): Promise<void> {
  const viewportWidth = locator.page().viewportSize()?.width ?? 390
  await expect.poll(async () => Math.abs((await locator.boundingBox())?.x ?? 999)).toBeLessThan(60)
  const box = await locator.boundingBox()
  if (box === null) throw new Error('missing swipe target bounding box')
  const startX =
    direction === 'right'
      ? Math.max(48, box.x + 60)
      : Math.min(viewportWidth - 48, box.x + box.width - 60)
  const endX = direction === 'right' ? startX + distance : startX - distance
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
    // Inline lyric-anchored chord tokens (`[data-chord-button]`) follow WCAG 2.5.8 Inline Exception
    // to preserve PERF-02 chord-over-word spacing; all chrome & popover buttons remain >=44×44.
    const selectors =
      'main a, main button:not([data-chord-button]), main [role="checkbox"], [data-slot="popover-content"] button, [data-slot="popover-content"] select, [data-testid="bulk-action-bar"] button'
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

test('E0-1 & E0-2: compact mobile Library header/rows, Filters Popover, touch swipe actions & Setlists swipe @webkit', async () => {
  test.setTimeout(120_000)
  const { page, initialCount } = await enrolled({
    viewport: { width: 390, height: 844 },
    touch: true,
  })

  // Compact row geometry (~60–72 px for typical songs, well below legacy ~120 px) with >=44px targets.
  const firstRow = page.getByTestId('song-row').first()
  const rowBox = await firstRow.boundingBox()
  expect(rowBox?.height).toBeLessThan(88)
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // Portaled Filters Popover stays inside 390 px, updates sort, and dismisses cleanly on Escape.
  await page.getByTestId('filters-trigger').click()
  await expect(page.getByTestId('filters-popover')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect.poll(() => interactiveTargetsUnder44(page)).toEqual([])
  await page.locator('#library-sort').selectOption('recent')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('filters-popover')).toHaveCount(0)
  await expect(page.getByTestId('song-sort-label')).toHaveText(t('library.sort.recent'))

  // Touch swipe right reveals Favorite + Add to Setlist; toggling Favorite updates row state.
  const firstFg = firstRow.getByTestId('swipe-foreground')
  const favToggle = firstRow.locator('[aria-pressed]').first()
  const wasFav = (await favToggle.getAttribute('aria-pressed')) === 'true'
  await touchSwipe(firstFg, 'right')
  await expect(firstRow.getByTestId('swipe-favorite')).toBeVisible()
  await expect(firstRow.getByTestId('swipe-add-to-setlist')).toBeVisible()
  await firstRow.getByTestId('swipe-favorite').click()
  await expect(favToggle).toHaveAttribute('aria-pressed', wasFav ? 'false' : 'true')

  // Touch swipe left reveals Archive + Delete; confirming Delete reduces song count by 1.
  await touchSwipe(firstFg, 'left')
  await expect(firstRow.getByTestId('swipe-archive')).toBeVisible()
  await expect(firstRow.getByTestId('swipe-delete')).toBeVisible()
  await firstRow.getByTestId('swipe-delete').click()
  await expect(page.getByTestId('confirm-dialog')).toBeVisible()
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.delete'), exact: true })
    .click()
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: initialCount - 1 }),
  )

  // Bulk Select mode on >100 songs: Show more songs clears fixed BulkActionBar + tab bar on 390px.
  await page.getByRole('button', { name: t('library.select') }).click()
  await expect(page.getByTestId('bulk-action-bar')).toBeVisible()
  expect(await interactiveTargetsUnder44(page)).toEqual([])
  const showMoreBtn = page.getByTestId('show-more-songs')
  await expect(showMoreBtn).toBeVisible()
  await showMoreBtn.scrollIntoViewIfNeeded()
  await showMoreBtn.focus()
  const showMoreClearance = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('[data-testid="bulk-action-bar"]')
    const active = document.activeElement as HTMLElement | null
    if (bar === null || active === null) return null
    return {
      activeBottom: active.getBoundingClientRect().bottom,
      barTop: bar.getBoundingClientRect().top,
    }
  })
  expect(showMoreClearance).not.toBeNull()
  if (showMoreClearance !== null) {
    expect(showMoreClearance.activeBottom).toBeLessThanOrEqual(showMoreClearance.barTop + 1)
  }
  await page.getByRole('button', { name: t('library.selectDone') }).click()

  // Filtered Bulk Select mode: bottom row clears fixed BulkActionBar + tab bar when scrolled & focused.
  await page.getByTestId('library-search').fill('Song 10')
  await expect.poll(() => page.getByTestId('song-row').count()).toBeLessThan(20)
  await expect(page.getByTestId('song-row').first()).toBeVisible()
  await page.getByRole('button', { name: t('library.select') }).click()
  await expect(page.getByTestId('bulk-action-bar')).toBeVisible()
  expect(await interactiveTargetsUnder44(page)).toEqual([])

  const lastRowLink = page.getByTestId('song-row').last().locator('a').first()
  await lastRowLink.scrollIntoViewIfNeeded()
  await lastRowLink.focus()
  const clearance = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('[data-testid="bulk-action-bar"]')
    const active = document.activeElement as HTMLElement | null
    if (bar === null || active === null) return null
    return {
      activeBottom: active.getBoundingClientRect().bottom,
      barTop: bar.getBoundingClientRect().top,
    }
  })
  expect(clearance).not.toBeNull()
  if (clearance !== null) {
    expect(clearance.activeBottom).toBeLessThanOrEqual(clearance.barTop + 1)
  }

  // Bulk Add Tag + Bulk Add to Setlist (new inline setlist) + Bulk Delete.
  const firstBox = page.getByTestId('song-row').first().locator('label').first()
  await firstBox.click()
  await page.getByTestId('bulk-add-tag').click()
  await page.getByTestId('bulk-tag-input').fill('E0 Bulk Tag')
  await page.getByTestId('bulk-tag-submit').click()
  await expect(page.getByTestId('song-row').first()).toContainText('E0 Bulk Tag')

  await page.getByRole('button', { name: t('library.select') }).click()
  await page.getByTestId('song-row').first().locator('label').first().click()
  await page.getByTestId('bulk-add-to-setlist').click()
  await page.getByTestId('add-setlist-mode-new').click()
  await page.getByTestId('bulk-setlist-name').fill('E0 Bulk Setlist')
  await page.getByTestId('bulk-setlist-submit').click()
  await expect(page.getByTestId('add-to-setlist-dialog')).toHaveCount(0)

  // Bulk Add to Setlist opens the newly created setlist immediately.
  await expect(page).toHaveURL(/\/setlists\//)
  await expect(page.getByRole('heading', { name: 'E0 Bulk Setlist' })).toBeVisible()

  // Return to Library for Bulk Delete, then verify the setlist in Setlists supports right-swipe Perform.
  await page
    .getByRole('link', { name: t('nav.library') })
    .first()
    .click()
  await page.getByTestId('library-search').fill('Song 10')
  await expect.poll(() => page.getByTestId('song-row').count()).toBeLessThan(20)
  const filteredCountBefore = await page.getByTestId('song-row').count()
  await page.getByRole('button', { name: t('library.select') }).click()
  await page.getByTestId('song-row').last().locator('label').first().click()
  await page.getByTestId('bulk-delete').click()
  await expect(page.getByTestId('confirm-dialog')).toBeVisible()
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.delete'), exact: true })
    .click()
  await expect(page.getByTestId('song-row')).toHaveCount(filteredCountBefore - 1)

  await page
    .getByRole('link', { name: t('nav.setlists') })
    .first()
    .click()
  const newSetlistRow = page.getByTestId('setlist-row').filter({ hasText: 'E0 Bulk Setlist' })
  await expect(newSetlistRow).toBeVisible()
  await touchSwipe(newSetlistRow.getByTestId('swipe-foreground'), 'right')
  await expect(newSetlistRow.getByTestId('setlist-swipe-perform')).toBeVisible()
})

test('E0-3 & E0-4: SongView header, Song Map jump, Edit Chart -> Done -> Back, and Light/Dark axe + 44x44 + overflow sweeps @webkit', async () => {
  test.setTimeout(120_000)
  const { page } = await enrolled({ viewport: { width: 390, height: 844 }, touch: true })

  // Create a multi-section song with Capo hint, CCLI metadata, and mixed {c:} + explicit sections.
  await page.goto(`${proxy.origin}/import`)
  await page
    .getByTestId('import-paste')
    .fill(
      [
        '{title: E0 Sanctuary Hymn}',
        '{artist: Worship Collective}',
        '{key: G}',
        '{capo: 2}',
        '{tempo: 72}',
        '{time: 4/4}',
        '{ccli: 7148126}',
        '{c: Intro}',
        '[G]   [C2]   [D]',
        '',
        '{c: Verse 1}',
        '[G]Open our eyes to see',
        '',
        '{start_of_chorus: Chorus}',
        '[C]Holy is Your [G]name',
        '{end_of_chorus}',
        '',
        '{c: Bridge}',
        '[Em]Worthy of all [D]praise',
      ].join('\n'),
    )
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toBeVisible()

  // Open a search result, go through Edit Chart -> Done, then Back.
  await page
    .getByRole('link', { name: t('nav.library') })
    .first()
    .click()
  await page.getByTestId('library-search').fill('Sanctuary')
  await expect(page.getByTestId('song-row')).toHaveCount(1)
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await expect(page.getByTestId('song-view')).toBeVisible()

  // Verify compact musical header pills, unified section cards, and Song Map jump.
  await expect(page.getByTestId('song-key-pill')).toHaveText('G')
  await expect(page.getByTestId('song-capo-pill')).toHaveText('Capo 2')
  await expect(page.getByTestId('chart-section-card')).toHaveCount(4)
  await expect(page.getByTestId('song-map-ribbon')).toBeVisible()
  const bridgeChip = page.getByTestId('song-map-chip').nth(3)
  await bridgeChip.click()
  await expect(bridgeChip).toHaveAttribute('aria-current', 'location')
  await expect(page.getByTestId('chart-section-card').nth(3).locator('h3')).toBeFocused()

  // Edit Chart opens directly in Visual mode with tonal section cards + all 4 sections in Sections panel.
  await page.getByTestId('edit-chart').click()
  await expect(page.getByTestId('chart-editor')).toBeVisible()
  await expect(page.getByTestId('visual-editor')).toBeVisible()
  await expect(page.getByTestId('editor-notice')).toHaveCount(0)
  await expect(page.getByTestId('visual-editor').locator('.ce-card-start')).toHaveCount(4)
  await page.getByTestId('toggle-sections').click()
  await expect(page.getByTestId('section-row')).toHaveCount(4)
  await page.getByTestId('editor-done').click()
  await expect(page.getByTestId('song-view')).toBeVisible()
  await page.getByTestId('song-back').click()
  await expect(page).toHaveURL(`${proxy.origin}/library`)
  await expect(page.getByTestId('library-search')).toHaveValue('Sanctuary')
  await expect(page.getByTestId('song-row')).toHaveCount(1)

  // Light and Dark axe + 44x44 audits across Library, Song View, and Setlists.
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.goto(`${proxy.origin}/library`)
    await expect(page.getByTestId('song-row').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousAxeViolations(page, `E0 Library (${colorScheme})`)).toEqual([])
    expect(await interactiveTargetsUnder44(page)).toEqual([])

    await page.getByTestId('filters-trigger').click()
    await expect(page.getByTestId('filters-popover')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousAxeViolations(page, `E0 Filters Popover (${colorScheme})`)).toEqual([])
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: t('library.select') }).click()
    await expect(page.getByTestId('bulk-action-bar')).toBeVisible()
    expect(await seriousAxeViolations(page, `E0 BulkActionBar (${colorScheme})`)).toEqual([])
    await page.getByRole('button', { name: t('library.selectDone') }).click()

    await page.getByTestId('library-search').fill('Sanctuary')
    await expect(page.getByTestId('song-row')).toHaveCount(1)
    await page.getByTestId('song-row').first().getByRole('link').first().click()
    await expect(page.getByTestId('song-map-ribbon')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousAxeViolations(page, `E0 SongView (${colorScheme})`)).toEqual([])
    expect(await interactiveTargetsUnder44(page)).toEqual([])

    await page
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await expect(page.getByTestId('setlist-row').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await interactiveTargetsUnder44(page)).toEqual([])

    await page
      .getByRole('link', { name: t('nav.settings') })
      .first()
      .click()
    await expect(page.getByTestId('settings-appearance')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await interactiveTargetsUnder44(page)).toEqual([])
  }

  // App-wide Appearance switch updates document.documentElement.dataset.theme cleanly.
  await page.getByTestId('settings-appearance-dark').click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await page.getByTestId('settings-appearance-light').click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
  await page.getByTestId('settings-appearance-system').click()
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? null))
    .toBeNull()

  for (const width of [820, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${proxy.origin}/library`)
    await expect(page.getByTestId('song-row').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }

  expect(await session?.violations()).toEqual([])
})
