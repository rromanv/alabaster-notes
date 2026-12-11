import { expect, test, type Locator, type Page } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  enrollAlice,
  ENGINE,
  launch,
  newProfile,
  readDatabase,
  removeProfile,
  type AppSession,
  type LaunchOptions,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * Slice B3 in a real browser (B3 PLAN.md §13.3): the chart editor, enrolled and then offline.
 * Every test also checks that nothing broke the Content Security Policy. B3-7 and B3-9 are tagged
 * `@webkit`: CI runs them again on WebKit (§18 AM14).
 */
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const LIBRARY_DB = `alabaster-library-${ALICE_LIBRARY}`
const songOf = (i: number) => `50000001-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const arrangementOf = (i: number) => `60000001-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const seeded = (i: number) => `{title: Song ${i}}\n[G]Amazing [C]grace, ¿cómo [D]suena?`

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'b3-editor',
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
  proxy.overrides = []
  proxy.faults = []
  profile = await newProfile()
})

test.afterEach(async () => {
  if (session !== undefined) {
    for (const page of session.context.pages()) {
      const violations = await page.evaluate(
        () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
      )
      expect(violations).toEqual([])
    }
  }
  await session?.close()
  session = undefined
  await removeProfile(profile)
})

async function enrolledOffline(options: LaunchOptions = {}): Promise<Page> {
  session = await launch(profile, options)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await session.context.setOffline(true)
  return page
}

async function openEditor(page: Page, i: number): Promise<void> {
  await page.goto(`${proxy.origin}/songs/${songOf(i)}`)
  await page.getByTestId('edit-chart').click()
  await expect(page.getByTestId('chart-editor')).toBeVisible()
}

const visual = (page: Page): Locator => page.locator('.ce-visual')

/** A lyric line's words as shown, without its chord labels (they carry screen-reader text). */
async function words(line: Locator): Promise<string> {
  return line.evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement
    for (const chord of copy.querySelectorAll('.ce-chord')) chord.remove()
    return copy.textContent
  })
}

/** Puts the caret after `prefix` in the first text node of `line` containing `word`. */
async function caretAfter(line: Locator, prefix: string, word: string): Promise<void> {
  await line.evaluate(
    (element, [before, within]) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(within) ?? -1
        if (at !== -1 && node.parentElement?.closest('.ce-chord') === null) {
          document.getSelection()?.collapse(node, at + before.length)
          return
        }
      }
      throw new Error(`no "${within}"`)
    },
    [prefix, word] as const,
  )
  // ProseMirror reads the new selection on `selectionchange`.
  await line.page().waitForTimeout(50)
}

/** Waits until one of `pages` shows the conflict banner, and returns that page. */
async function conflicted(pages: readonly Page[]): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(
      async () => {
        for (const candidate of pages) {
          if (await candidate.getByTestId('editor-conflict').isVisible()) {
            found = candidate
            return true
          }
        }
        return false
      },
      { timeout: 10_000 },
    )
    .toBe(true)
  if (found === undefined) throw new Error('no banner')
  return found
}
const sourceContent = (page: Page): Locator =>
  page.locator('[data-testid="source-editor"] .cm-content')

async function savedState(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved', {
    timeout: 10_000,
  })
}

async function storedSource(page: Page, id: string): Promise<string | undefined> {
  const read = await readDatabase(page, LIBRARY_DB, { store: 'arrangements', key: id })
  return (read?.record as { source?: string } | undefined)?.source
}

async function outboxFor(page: Page, entityId: string): Promise<number> {
  return page.evaluate(
    ([name, id]) =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => {
          const db = request.result
          const all = db.transaction('outbox').objectStore('outbox').getAll()
          all.onsuccess = () => {
            db.close()
            resolve(
              (all.result as { entityId: string }[]).filter((entry) => entry.entityId === id)
                .length,
            )
          }
          all.onerror = () => {
            reject(all.error ?? new Error('read failed'))
          }
        }
        request.onerror = () => {
          reject(request.error ?? new Error('open failed'))
        }
      }),
    [LIBRARY_DB, entityId] as const,
  )
}

/** A clipboard paste of `text` (and optionally HTML) into `target`, as a browser sends one. */
async function paste(
  target: Locator,
  text: string | null,
  html: string | null = null,
): Promise<void> {
  await target.evaluate(
    (element, [plain, markup]) => {
      const data = new DataTransfer()
      if (plain !== null) data.setData('text/plain', plain)
      if (markup !== null) data.setData('text/html', markup)
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    },
    [text, html] as const,
  )
}

/** Copies the current selection inside `target` and returns the text put on the clipboard. */
async function copy(target: Locator): Promise<string> {
  return target.evaluate((element) => {
    const data = new DataTransfer()
    element.dispatchEvent(
      new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    return data.getData('text/plain')
  })
}

/** Replaces the whole chart from Source mode, as pasting over a selection does. */
async function replaceChart(page: Page, text: string): Promise<void> {
  await page.getByTestId('mode-source').click()
  await sourceContent(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await paste(sourceContent(page), text)
  await savedState(page)
}

/** The palette on screen: the aside on wide screens, the Chords panel on narrow ones. */
const palette = (page: Page): Locator =>
  page.getByTestId('chord-palette').locator('visible=true').first()

async function chooseChord(page: Page, name: string): Promise<void> {
  const entry = palette(page).locator('#palette-entry')
  await entry.fill(name)
}

test('B3-1. offline round trip: Visual, Source and Preview edit one exact text that survives a relaunch', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 1)
  const lyric = visual(page).locator('.ce-lyric').first()
  await expect.poll(() => words(lyric)).toBe('Amazing grace, ¿cómo suena?')

  // Type at the end of the line: a double space and a trailing space stay as typed.
  await lyric.click()
  await page.keyboard.press('End')
  await page.keyboard.type('  amén ')
  // Insert a chord mid-word: after "gr" in "grace", where a tap would put the caret.
  await caretAfter(lyric, 'gr', 'grace')
  await chooseChord(page, 'Em7')
  await palette(page).getByTestId('palette-insert').click()
  // Replace C with D: select the chord by its label, choose D, Replace.
  const chordNamed = (name: string) =>
    visual(page)
      .locator('.ce-chord')
      .filter({ has: page.locator('.ce-chord-name', { hasText: new RegExp(`^${name}$`) }) })
  await chordNamed('C').first().locator('.ce-chord-label').click()
  await chooseChord(page, 'D')
  await palette(page).getByTestId('palette-replace').click()
  // Remove G.
  await chordNamed('G').first().locator('.ce-chord-label').click()
  await palette(page).getByTestId('palette-remove').click()
  await savedState(page)
  await expect(page.getByTestId('save-status')).toHaveText(t('save.savedOnDevice'))
  const afterVisual = '{title: Song 1}\nAmazing [D]gr[Em7]ace, ¿cómo [D]suena?  amén '
  expect(await storedSource(page, arrangementOf(1))).toBe(afterVisual)
  expect(afterVisual).not.toContain('\u00a0')

  // Source shows the same text; typing there edits it.
  await page.getByTestId('mode-source').click()
  await expect(sourceContent(page)).toContainText('Amazing [D]gr[Em7]ace')
  await sourceContent(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('fin')
  await savedState(page)
  const final = `${afterVisual}fin`
  expect(await storedSource(page, arrangementOf(1))).toBe(final)

  // Preview shows the chord above its word.
  await page.getByTestId('mode-preview').click()
  await expect(page.getByTestId('editor-preview')).toContainText('Em7')
  expect(await outboxFor(page, arrangementOf(1))).toBe(1)

  // A cold relaunch offline keeps every edit.
  await session?.close()
  session = await launch(profile, { offline: true })
  const relaunched = session.page
  await relaunched.goto(`${proxy.origin}/songs/${songOf(1)}/chart`)
  await expect(relaunched.getByTestId('chart-editor')).toBeVisible()
  expect(await storedSource(relaunched, arrangementOf(1))).toBe(final)
  expect(await outboxFor(relaunched, arrangementOf(1))).toBe(1)
})

test('B3-2. sections: add, rename, duplicate, move, drag, delete and undo, all as exact text', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 2)
  const panel = page.getByTestId('sections-panel')
  await panel.getByTestId('section-add').click()
  await panel.getByTestId('section-kind').selectOption('chorus')
  await panel.getByTestId('section-add').click()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(2))).toBe(
    `${seeded(2)}\n\n{start_of_verse: Verse 1}\n\n{end_of_verse}\n\n{start_of_chorus: Chorus}\n\n{end_of_chorus}`,
  )
  // Rename.
  await panel
    .getByRole('button', { name: format('action.renameSection', { name: 'Verse 1' }) })
    .click()
  await page.locator('#rename-name').fill('Opening')
  await page.getByRole('button', { name: t('action.rename') }).click()
  // Duplicate the chorus, then move it up with the button and with the keyboard.
  await panel
    .getByRole('button', { name: format('action.duplicateSection', { name: 'Chorus' }) })
    .click()
  await panel
    .getByRole('button', { name: format('action.moveUp', { name: 'Opening' }) })
    .isDisabled()
  const up = panel
    .getByRole('button', { name: format('action.moveUp', { name: 'Chorus' }) })
    .first()
  await up.click()
  await panel
    .getByRole('button', { name: format('action.moveDown', { name: 'Chorus' }) })
    .first()
    .focus()
  await page.keyboard.press('Enter')
  await savedState(page)
  // Drag the last section onto the first.
  const rows = panel.getByTestId('section-row')
  await rows.nth(2).dragTo(rows.nth(0))
  await savedState(page)
  const before = await storedSource(page, arrangementOf(2))
  expect(before?.match(/\{start_of_/g)).toHaveLength(3)
  // Delete asks first; Undo brings it back.
  await panel
    .getByRole('button', { name: format('action.deleteSection', { name: 'Opening' }) })
    .click()
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.delete') })
    .click()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(2))).not.toContain('Opening')
  await page.getByTestId('editor-undo').click()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(2))).toBe(before)
})

test('B3-3. undo works across modes', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 3)
  await visual(page).locator('.ce-lyric').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' uno')
  await page.getByTestId('mode-source').click()
  await sourceContent(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' dos')
  await savedState(page)
  expect(await storedSource(page, arrangementOf(3))).toBe(`${seeded(3)} uno dos`)
  await page.getByTestId('editor-undo').click()
  await page.getByTestId('editor-undo').click()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(3))).toBe(seeded(3))
  await page.getByTestId('editor-redo').click()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(3))).toBe(`${seeded(3)} uno`)
})

test('B3-4. unsupported content stays exactly as written, and Visual says what it can’t edit', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 4)
  const custom = '{title: Odd}\n{new_page}\n{foo: bar}\n[G]Hola'
  await replaceChart(page, custom)
  await page.reload()
  await expect(page.getByTestId('source-editor')).toBeVisible()
  await expect(page.getByTestId('editor-notice')).toHaveText(t('editor.customFormatting'))
  await page.getByTestId('mode-visual').click()
  const ask = page.getByTestId('confirm-dialog')
  await expect(ask).toContainText(t('editor.visualConfirmTitle'))
  await ask.getByRole('button', { name: t('action.keepSource') }).click()
  await expect(page.getByTestId('source-editor')).toBeVisible()

  // Only an x_ directive: Visual, that line locked, no warning.
  const kept = '{title: Kept}\n{x_custom: keep me}\n[G]Hola mundo'
  await replaceChart(page, kept)
  await page.reload()
  // Source was the last mode used here; Visual opens without asking.
  await page.getByTestId('mode-visual').click()
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
  await expect(visual(page)).toBeVisible()
  await expect(page.getByTestId('editor-notice')).toHaveCount(0)
  await expect(visual(page).locator('.ce-kept-meta')).toContainText('{x_custom: keep me}')
  const lyric = visual(page).locator('.ce-lyric').first()
  await lyric.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' y más')
  // `{` and `#` never reach the screen, and the hint is announced (§18 AM5).
  await page.keyboard.type('{#')
  expect(await words(lyric)).toBe('Hola mundo y más')
  await expect(page.getByRole('status').filter({ hasText: t('editor.hint.syntax') })).toBeAttached()
  await savedState(page)
  expect(await storedSource(page, arrangementOf(4))).toBe(`${kept} y más`)

  // A chart that can't be read is offered in Source only.
  const raw = Array.from({ length: 30 }, () => '[G unclosed').join('\n')
  await page.getByTestId('mode-source').click()
  await replaceChart(page, raw)
  await page.reload()
  await expect(page.getByTestId('source-editor')).toBeVisible()
  await expect(page.getByTestId('editor-notice')).toHaveText(t('editor.visualUnavailable'))
  await page.getByTestId('mode-visual').click()
  await expect(page.getByTestId('source-editor')).toBeVisible()
})

test('B3-5. two windows: a clean one follows, an edited one keeps both versions or loads the latest', async () => {
  const first = await enrolledOffline()
  if (session === undefined) throw new Error('no session')
  const second = await session.context.newPage()
  await openEditor(first, 5)
  await openEditor(second, 5)

  // A clean window follows the other's save.
  await visual(second).locator('.ce-lyric').first().click()
  await second.keyboard.press('End')
  await second.keyboard.type(' dos')
  await savedState(second)
  await expect.poll(() => words(visual(first).locator('.ce-lyric').first())).toContain('suena? dos')

  // Both edit: the second to save is told, and Save as New Arrangement keeps both.
  await visual(first).locator('.ce-lyric').first().click()
  await first.keyboard.press('End')
  await first.keyboard.type(' uno')
  await visual(second).locator('.ce-lyric').first().click()
  await second.keyboard.press('End')
  await second.keyboard.type(' tres')
  const loser = await conflicted([first, second])
  await loser
    .getByTestId('editor-conflict')
    .getByRole('button', { name: t('action.saveAsArrangement') })
    .click()
  await expect(loser.getByTestId('editor-conflict')).toHaveCount(0)
  await savedState(loser)
  const sources = await loser.evaluate(
    ([name, song]) =>
      new Promise<string[]>((resolve) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => {
          const all = request.result
            .transaction('arrangements')
            .objectStore('arrangements')
            .getAll()
          all.onsuccess = () => {
            resolve(
              (all.result as { songId: string; source: string; deletedAt: number | null }[])
                .filter((entry) => entry.songId === song && entry.deletedAt === null)
                .map((entry) => entry.source)
                .sort(),
            )
          }
        }
      }),
    [LIBRARY_DB, songOf(5)] as const,
  )
  expect(sources).toHaveLength(2)
  expect(sources.some((source) => source.endsWith(' uno'))).toBe(true)
  expect(sources.some((source) => source.endsWith(' tres'))).toBe(true)

  // Load Latest asks first; then Undo can't reach past it.
  const other = loser === first ? second : first
  await loser.goto(`${proxy.origin}/songs/${songOf(5)}/chart?arrangement=${arrangementOf(5)}`)
  await expect(loser.getByTestId('chart-editor')).toBeVisible()
  await visual(loser).locator('.ce-lyric').first().click()
  await loser.keyboard.press('End')
  await loser.keyboard.type(' mío')
  await visual(other).locator('.ce-lyric').first().click()
  await other.keyboard.press('End')
  await other.keyboard.type(' suyo')
  const behind = await conflicted([loser, other])
  await behind.getByTestId('load-latest').click()
  await behind
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.loadLatest') })
    .click()
  await expect(behind.getByTestId('editor-conflict')).toHaveCount(0)
  await expect(behind.getByTestId('editor-undo')).toBeDisabled()
})

test('B3-6. leaving saves first; switching arrangements never moves edits between them', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 6)
  await visual(page).locator('.ce-lyric').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' adiós')
  await page.getByTestId('editor-done').click()
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
  await expect(page.getByTestId('edit-chart')).toBeVisible()
  expect(await storedSource(page, arrangementOf(6))).toBe(`${seeded(6)} adiós`)

  // Hiding the page saves at once.
  await page.getByTestId('edit-chart').click()
  await visual(page).locator('.ce-lyric').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' oculto')
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect
    .poll(() => storedSource(page, arrangementOf(6)), { timeout: 2000 })
    .toBe(`${seeded(6)} adiós oculto`)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  // A second arrangement, then typing in the first and choosing the second at once.
  await page.getByTestId('editor-more').click()
  await page.getByTestId('save-as-arrangement').click()
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: format('editor.savedAsArrangement', { name: 'Original (copy)' }) }),
  ).toBeAttached()
  await page.goto(`${proxy.origin}/songs/${songOf(6)}/chart?arrangement=${arrangementOf(6)}`)
  await expect(page.getByTestId('chart-editor')).toBeVisible()
  await visual(page).locator('.ce-lyric').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' A')
  const select = page.getByTestId('editor-arrangement')
  const options = await select
    .locator('option')
    .evaluateAll((entries) => entries.map((entry) => (entry as HTMLOptionElement).value))
  const otherId = options.find((value) => value !== arrangementOf(6))
  if (otherId === undefined) throw new Error('no second arrangement')
  const otherBefore = await storedSource(page, otherId)
  await select.selectOption(otherId)
  await expect(page).toHaveURL(new RegExp(`arrangement=${otherId}`))

  expect(await storedSource(page, arrangementOf(6))).toBe(`${seeded(6)} adiós oculto A`)
  expect(await storedSource(page, otherId)).toBe(otherBefore)
  await expect(page.getByTestId('editor-undo')).toBeDisabled()
})

for (const device of [
  { name: 'iPhone', viewport: { width: 390, height: 844 } },
  { name: 'iPad', viewport: { width: 820, height: 1180 } },
]) {
  test(`B3-7. ${device.name} smoke: touch editing, the palette, modes, Undo, Sections and Lines to check @webkit`, async () => {
    const page = await enrolledOffline({ viewport: device.viewport, touch: true })
    await openEditor(page, 7)
    // Mobile bottom tab bar is hidden in the focused chart editor so it never covers the keyboard.
    await expect(page.getByTestId('tab-bar')).toHaveCount(0)
    await visual(page).locator('.ce-lyric').first().tap()
    await page.keyboard.press('End')
    await page.keyboard.type(' toque')
    const isNarrow = await page.getByTestId('toggle-chords').isVisible()
    if (isNarrow) await page.getByTestId('toggle-chords').tap()
    await chooseChord(page, 'Am')
    await palette(page).getByTestId('palette-insert').tap()
    // On narrow screens, inserting a chord closes the palette so typing resumes immediately.
    if (isNarrow) await expect(page.getByTestId('chord-palette')).toHaveCount(0)
    await savedState(page)
    expect(await storedSource(page, arrangementOf(7))).toBe(`${seeded(7)} toque[Am]`)
    await page.getByTestId('editor-undo').tap()
    await savedState(page)
    expect(await storedSource(page, arrangementOf(7))).toBe(`${seeded(7)} toque`)
    if (isNarrow) {
      // Chords and Sections are mutually exclusive on mobile.
      await page.getByTestId('toggle-chords').tap()
      await expect(page.getByTestId('chord-palette')).toBeVisible()
      await page.getByTestId('toggle-sections').tap()
      await expect(page.getByTestId('chord-palette')).toHaveCount(0)
    }
    await expect(page.getByTestId('sections-panel').locator('visible=true').first()).toBeVisible()
    await page.getByTestId('mode-source').tap()
    await sourceContent(page).tap()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type('\n{key: Q}')
    await expect(page.getByTestId('source-issues')).toContainText(t('lint.invalidKey'))
    await page.getByTestId('mode-preview').tap()
    await expect(page.getByTestId('editor-preview')).toContainText('Amazing')

    // Every toolbar control is at least 44 by 44, fits on a single row at 390 px+, and never
    // overflows sideways at 320 px.
    const toolbarBoxes = await page
      .getByRole('toolbar')
      .locator('button:visible')
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const rect = button.getBoundingClientRect()
          return { width: rect.width, height: rect.height, top: rect.top }
        }),
      )
    for (const box of toolbarBoxes) {
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(Math.abs(box.top - (toolbarBoxes[0]?.top ?? box.top))).toBeLessThanOrEqual(2)
    }
    if (device.name === 'iPhone') {
      await page.setViewportSize({ width: 320, height: 700 })
      for (const mode of ['mode-visual', 'mode-source', 'mode-preview']) {
        await page.getByTestId(mode).tap()
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, mode).toBeLessThanOrEqual(0)
      }
    }
  })
}

test('B3-8. chord labels on a dense line never overlap and start at their anchors', async () => {
  const page = await enrolledOffline({ viewport: { width: 390, height: 844 } })
  await openEditor(page, 8)
  await replaceChart(page, '{title: Dense}\n[C]a[G]b[Am]c[F]d[Dsus4]e[G7]f[Cmaj7]g h i j')
  await page.getByTestId('mode-visual').click()
  const measure = () =>
    visual(page)
      .locator('.ce-lyric')
      .first()
      .locator('.ce-chord')
      .evaluateAll((chords) =>
        chords.map((chord) => {
          const anchor = chord.getBoundingClientRect()
          const label = chord.querySelector('.ce-chord-label')?.getBoundingClientRect()
          return {
            anchor: anchor.left,
            left: label?.left ?? 0,
            right: label?.right ?? 0,
            top: label?.top ?? 0,
          }
        }),
      )
  // Labels are spaced on the next frame after the line renders.
  const overlaps = async (): Promise<number> => {
    const boxes = await measure()
    let count = 0
    for (const [index, box] of boxes.entries()) {
      const previous = boxes[index - 1]
      if (
        previous !== undefined &&
        Math.abs(previous.top - box.top) < 2 &&
        box.left < previous.right - 0.5
      ) {
        count += 1
      }
    }
    return count
  }
  await expect.poll(overlaps).toBe(0)
  const boxes = await measure()
  expect(boxes).toHaveLength(7)
  for (const box of boxes) expect(Math.abs(box.left - box.anchor)).toBeLessThanOrEqual(1)
})

test('B3-9. accessibility in light and dark: Visual, Source with a diagnostic, and Preview @webkit', async () => {
  const page = await enrolledOffline({ colorScheme: 'light' })
  await openEditor(page, 9)
  await expect(visual(page)).toBeVisible()

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.getByTestId('mode-visual').click()
    await expect(visual(page)).toBeVisible()
    expect(await seriousAxeViolations(page, `visual ${colorScheme}`)).toEqual([])
    await page.getByTestId('editor-more').click()
    await expect(page.getByTestId('editor-menu')).toBeVisible()
    expect(await seriousAxeViolations(page, `editor menu ${colorScheme}`)).toEqual([])
    await page.keyboard.press('Escape')
    await page.getByTestId('mode-source').click()
    if (colorScheme === 'light') {
      await sourceContent(page).click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.type('\n{key: Q}')
      await expect(page.getByTestId('source-issues')).toContainText(t('lint.invalidKey'))
      // The underline is the override, not CodeMirror's background image, which CSP would block.
      const underline = page.locator('[data-testid="source-editor"] .cm-lintRange-warning').first()
      await expect(underline).toBeVisible()
      expect(
        await underline.evaluate((element) => {
          const style = getComputedStyle(element)
          return [style.backgroundImage, style.textDecorationLine, style.textDecorationStyle]
        }),
      ).toEqual(['none', 'underline', 'wavy'])
      // CodeMirror's own styles reached its shadow root (a constructed stylesheet, §4.1).
      const display = await page
        .locator('[data-testid="source-editor"] .cm-editor')
        .evaluate((element) => getComputedStyle(element).display)
      expect(display).toBe('flex')
    } else {
      await expect(page.getByTestId('source-issues')).toContainText(t('lint.invalidKey'))
    }
    expect(await seriousAxeViolations(page, `source ${colorScheme}`)).toEqual([])
    await page.getByTestId('mode-preview').click()
    expect(await seriousAxeViolations(page, `preview ${colorScheme}`)).toEqual([])
  }
  test.info().annotations.push({ type: 'engine', description: ENGINE })
})

test('B3-10. the clipboard carries plain ChordPro text only', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 10)
  const lyric = visual(page).locator('.ce-lyric').first()
  await lyric.click()
  await page.keyboard.press('End')
  // HTML and plain text differ: only the plain text goes in.
  await paste(visual(page), ' plain words', '<b>bold</b><img src=x onerror="alert(1)">')
  await expect.poll(() => words(lyric)).toContain('suena? plain words')
  // ProseMirror's own separator image aside, no pasted markup reached the page.
  await expect(visual(page).locator('b, img:not(.ProseMirror-separator)')).toHaveCount(0)
  // HTML only: nothing goes in, and the hint says why.
  await paste(visual(page), null, '<p>only html</p>')
  await expect(
    page.getByRole('status').filter({ hasText: t('editor.hint.plainOnly') }),
  ).toBeAttached()
  await savedState(page)
  const text = `${seeded(10)} plain words`
  expect(await storedSource(page, arrangementOf(10))).toBe(text)

  // Copy every line in Visual, paste into Source over everything, and back again: the same text.
  await visual(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  const copied = await copy(visual(page))
  expect(copied).toBe(text)
  await page.getByTestId('mode-source').click()
  await sourceContent(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await paste(sourceContent(page), copied)
  await page.getByTestId('mode-visual').click()
  await visual(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await paste(visual(page), copied)
  await savedState(page)
  expect(await storedSource(page, arrangementOf(10))).toBe(text)
})

test("B3-11. wide, narrow & large default font: [ in Visual opens the palette's chord field, and Enter inserts", async () => {
  const page = await enrolledOffline({ viewport: { width: 1280, height: 900 } })
  const cdp = await page.context().newCDPSession(page)
  for (const [index, size] of [
    { song: 5, viewport: { width: 1280, height: 900 }, fontSize: 16 },
    { song: 6, viewport: { width: 390, height: 844 }, fontSize: 16 },
    // A larger default font moves Tailwind's 64rem breakpoint past 1100 px: the layout and the
    // palette's placement must agree on it (Opus R2).
    { song: 11, viewport: { width: 1100, height: 800 }, fontSize: 20 },
  ].entries()) {
    await page.setViewportSize(size.viewport)
    if (index > 0 || size.fontSize !== 16) {
      await cdp.send('Page.setFontSizes', { fontSizes: { standard: size.fontSize } })
    }
    await openEditor(page, size.song)
    const lyric = visual(page).locator('.ce-lyric').first()
    await lyric.click()
    await caretAfter(lyric, 'Amaz', 'Amazing')
    await page.keyboard.press('[')
    const entry = palette(page).locator('#palette-entry')
    await expect(entry).toBeVisible()
    await expect(entry).toBeFocused()
    await page.keyboard.type('Am')
    await page.keyboard.press('Enter')
    // Typing immediately after inserting a chord continues right after the chord, never at the top.
    await page.keyboard.type('!')
    await savedState(page)
    expect(await storedSource(page, arrangementOf(size.song))).toBe(
      seeded(size.song).replace('Amazing', 'Amaz[Am]!ing'),
    )
  }
})

test('B3-12. while a confirmed switch waits on the network, the chart takes nothing and a second Switch waits', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  proxy.mode = signedIn('bob')
  await openEditor(page, 1)
  const notice = page.getByTestId('editor-account-notice')
  await expect(notice.getByRole('button')).toBeVisible()
  // The switch waits for /api/me; nothing goes into the outgoing songbook meanwhile (Sol R8).
  let release = (): void => undefined
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/me', async (request) => {
    await pending
    await request.continue().catch(() => undefined)
  })
  try {
    await page.getByTestId('mode-source').click()
    const content = sourceContent(page)
    await notice.getByRole('button').click()
    await page.getByTestId('switch-confirm').click()
    await expect(page.getByTestId('switch-dialog')).toBeHidden()
    // Back in Source: Enter, Shift+Enter and typing change nothing, on screen or stored.
    await content.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('x')
    expect(await content.evaluate((element) => element.textContent)).toBe(
      seeded(1).replaceAll('\n', ''),
    )
    // Switch again while the first waits: it can't be confirmed, so nothing unlocks the chart.
    await notice.getByRole('button').click()
    await expect(page.getByTestId('switch-confirm')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('switch-dialog')).toBeHidden()
    await content.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    // Single negative wait past DEBOUNCE_MS (800 ms) verifying neither locked attempt persisted.
    await page.waitForTimeout(950)
    expect(await storedSource(page, arrangementOf(1))).toBe(seeded(1))
    expect(await content.evaluate((element) => element.textContent)).toBe(
      seeded(1).replaceAll('\n', ''),
    )
  } finally {
    release()
  }
})

test('E4-1. Visual ↔ Source round-trip preserves {define}, {chorus}, setup {comment}, and {soh}…{eoh} without spurious custom warning', async () => {
  const page = await enrolledOffline()
  await openEditor(page, 6)
  const e4Source = [
    '{title: E4 Round Trip}',
    '{key: G}',
    '{define: Cadd9 base-fret 1 frets x 3 2 0 3 3}',
    '{c: Acoustic intro}',
    '',
    '{soh: Intro}',
    '[G]Ooh',
    '{eoh}',
    '{start_of_chorus}',
    '[G]Every [Cadd9]note',
    '{soh: BGVs}',
    '[D]Hallelujah',
    '{eoh}',
    '{end_of_chorus}',
    '{chorus}',
  ].join('\n')

  await page.getByTestId('mode-source').click()
  await replaceChart(page, e4Source)
  await page.reload()

  // Switch back to Visual: zero unsupported-directive confirmation dialog or customFormatting warning
  await page.getByTestId('mode-visual').click()
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
  await expect(visual(page)).toBeVisible()
  await expect(page.getByTestId('editor-notice')).toHaveCount(0)
  await expect(visual(page).locator('.ce-kept-meta')).toContainText('{define: Cadd9')

  // Edit a lyric line inside Visual mode and verify directives round-trip byte-for-byte
  const lyric = visual(page).locator('.ce-lyric', { hasText: 'Ooh' })
  await lyric.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' ah')
  await savedState(page)

  const expected = e4Source.replace('[G]Ooh', '[G]Ooh ah')
  expect(await storedSource(page, arrangementOf(6))).toBe(expected)

  // Preview renders setup banner, vocal cue (both original & recalled chorus), and expanded chorus
  await page.getByTestId('mode-preview').click()
  await expect(page.getByTestId('chart-setup-banner')).toContainText('Acoustic intro')
  await expect(page.getByTestId('chart-vocal-cue')).toHaveCount(2)
  await expect(page.getByTestId('chart-vocal-cue').first()).toContainText('BGVs')
  await expect(page.locator('[data-recalled="true"]')).toContainText('Every')
})
