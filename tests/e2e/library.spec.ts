import { readFile } from 'node:fs/promises'

import { expect, test, type Locator, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'
import { t as tEs } from '../../src/client/copy/es.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  ALICE_SONGS,
  enrollAlice,
  launch,
  newProfile,
  readDatabase,
  removeProfile,
  waitForShell,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * Slice B2 in a real browser (PLAN.md §11): enroll alice online, then do everything offline —
 * create, import, search, export, archive and delete — and check what was saved and handed over.
 */
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'b2-library',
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
  await session?.close()
  session = undefined
  await removeProfile(profile)
})

/** Enrolls alice online, then cuts the network: everything after runs offline. */
async function enrolledOffline(): Promise<Page> {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await session.context.setOffline(true)
  return page
}

async function outboxCount(page: Page): Promise<number | undefined> {
  return (await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))?.counts.outbox
}

async function chooseSongAction(page: Page, label: string): Promise<void> {
  await page.getByTestId('song-more').click()
  await page.getByTestId('song-menu').getByRole('menuitem', { name: label }).click()
}

async function downloadFromSong(
  page: Page,
  label: string,
): Promise<{ name: string; bytes: Buffer }> {
  await chooseSongAction(page, label)
  const panel = page.getByTestId('export-panel')
  const save = panel.getByRole('button', { name: t('export.save') })
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()])
  const path = await file.path()
  return { name: file.suggestedFilename(), bytes: await readFile(path) }
}

async function download(page: Page, label: string): Promise<{ name: string; bytes: Buffer }> {
  // The panel's button text changes once the file is ready; its label attribute doesn't.
  const panel = page.locator(`[data-testid="export-panel"][data-label="${label}"]`).first()
  await panel.getByRole('button', { name: label }).click()
  const save = panel.getByRole('button', { name: t('export.save') })
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()])
  const path = await file.path()
  return { name: file.suggestedFilename(), bytes: await readFile(path) }
}

const BOM_CHART = Buffer.concat([
  Buffer.from([0xef, 0xbb, 0xbf]),
  Buffer.from(
    '{title: Ñandutí del Alba}\r\n{key: G}\r\n[G]Te doy mi co[C]razón ñandutí\r\n',
    'utf8',
  ),
])

async function createTitles(page: Page, titles: readonly string[]): Promise<void> {
  for (const title of titles) {
    await page
      .getByRole('link', { name: t('action.newSong') })
      .first()
      .click()
    await page.locator('input[name="title"]').fill(title)
    await page.getByRole('button', { name: t('action.save') }).click()
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
  }
}

for (const standalone of [false, true]) {
  test(`Private Library search: offline return, reload and peer invalidation (${standalone ? 'standalone' : 'browser'}) @webkit`, async () => {
    session = await launch(profile)
    const { page, context } = session
    const phrase = 'eNgLiSh'
    const marker = 'private48'
    const leaks = new Set<string>()
    function check(surface: string, value: string) {
      if (value.includes(phrase) || value.includes(marker)) leaks.add(surface)
    }
    context.on('request', (request) => {
      check('request', request.url() + (request.postData() ?? ''))
    })
    page.on('console', (message) => {
      check('console', message.text())
      if (message.text() === 'Private history write') leaks.add('history')
    })
    page.on('framenavigated', (frame) => {
      check('URL', frame.url())
    })
    await page.addInitScript(
      ({ standalone, phrase, marker }) => {
        if (standalone) Object.defineProperty(navigator, 'standalone', { value: true })
        for (const method of ['pushState', 'replaceState'] as const) {
          const write = history[method].bind(history)
          history[method] = (...args: Parameters<History['pushState']>) => {
            const data = JSON.stringify(args)
            if (data.includes(phrase) || data.includes(marker))
              console.error('Private history write')
            write(...args)
          }
        }
      },
      { standalone, phrase, marker },
    )
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)
    const search = page.getByTestId('library-search')
    const rows = page.getByTestId('song-row')
    const open = async () => {
      await rows.first().getByRole('link').first().click()
      await expect(page.getByTestId('song-back')).toBeVisible()
    }
    const length = await page.evaluate(() => history.length)
    await search.fill(marker)
    await expect(rows).toHaveCount(0)
    await page.getByTestId('clear-search-button').click()
    await expect(search).toHaveValue('')
    await search.fill(phrase)
    await expect(page.getByTestId('song-sort-label')).toHaveText(t('library.sort.relevance'))
    await page.getByTestId('filter-favorites').click()
    await expect(rows).toHaveCount(10)
    await expect(page).toHaveURL(`${proxy.origin}/library?fav=1`)
    await open()
    if (standalone) {
      expect(await page.evaluate(() => history.length)).toBe(length)
      await page.getByTestId('song-back').click()
    } else await page.goBack()
    await expect(search).toHaveValue(phrase)
    await expect(rows).toHaveCount(10)
    await expect(page).toHaveURL(`${proxy.origin}/library?fav=1`)
    await page.getByTestId('filter-favorites').click()
    await expect(page).toHaveURL(`${proxy.origin}/library`)
    await open()
    await page
      .getByRole('link', { name: t('nav.library'), exact: true })
      .first()
      .click()
    await expect(search).toHaveValue('')
    await search.fill(marker)
    await expect(rows).toHaveCount(0)
    check(
      'storage',
      await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage])),
    )
    expect(await outboxCount(page)).toBe(0)
    await page.reload()
    await expect(search).toHaveValue('')
    await expect(page.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: ALICE_SONGS }),
    )

    await context.setOffline(false)
    await search.fill(marker)
    await expect(rows).toHaveCount(0)
    expect(
      await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('#library-search')
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        const value = input?.value
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
        return value
      }),
    ).toBe('')
    await expect(search).toHaveValue('')
    await expect(page.getByTestId('library-content')).not.toHaveAttribute('inert', '')
    const peer = await context.newPage()
    await search.fill(marker)
    await expect(rows).toHaveCount(0)
    await peer.goto(`${proxy.origin}/library`)
    await expect(peer.getByTestId('library-search')).toHaveValue('')
    await peer.goto(`${proxy.origin}/settings`)
    // Settings can show the button before the peer finishes opening the enrolled library.
    await waitForShell(peer, 'verified')
    await expect(peer.getByTestId('app-shell')).toHaveAttribute('data-library', 'complete')
    await expect(peer.getByTestId('account-owner')).toHaveText(
      format('account.owner', { email: 'alice@example.test' }),
    )
    await peer.getByTestId('account-sign-out').click()
    await expect(peer.getByTestId('sign-out-dialog')).toBeVisible()
    await expect(search).toHaveValue(marker)
    await peer.getByTestId('sign-out-confirm').click()
    await expect(peer).toHaveURL(/\/cdn-cgi\/access\/logout/)
    await expect(search).toHaveValue('')
    await search.fill(marker)
    await expect(rows).toHaveCount(0)
    proxy.mode = signedIn('bob')
    await peer.goto(`${proxy.origin}/settings`)
    await peer
      .getByTestId('account-notice')
      .getByRole('button', {
        name: format('account.switchAction', { current: 'bob@example.test' }),
      })
      .click()
    await peer.getByTestId('switch-confirm').click()
    await expect(peer.getByTestId('account-owner')).toHaveText(
      format('account.owner', { email: 'bob@example.test' }),
    )
    await page.bringToFront()
    await expect(page.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: 12 }),
    )
    await expect(search).toHaveValue('')
    await peer.close()
    expect([...leaks]).toEqual([])
  })
}

async function seedFolders(page: Page, count = 425, language = 'en'): Promise<void> {
  await page.evaluate(
    async ({ libraryId, count, language }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(`alabaster-library-${libraryId}`)
        open.onsuccess = () => {
          resolve(open.result)
        }
        open.onerror = () => {
          reject(open.error ?? new Error('open'))
        }
      })
      try {
        const tx = db.transaction(['songs', 'arrangements'], 'readwrite')
        const base = { libraryId, revision: 1, deletedAt: null }
        for (let number = 1; number <= count; number++) {
          const title = `Folder54 ${String(number).padStart(3, '0')}`
          const id = crypto.randomUUID()
          tx.objectStore('songs').add({
            ...base,
            id,
            title,
            titleSort: title.toLowerCase(),
            updatedAt: 1000 + number,
            language,
            isDraft: 1,
            isArchived: 0,
            isFavorite: 1,
          })
          if (number === 350) {
            tx.objectStore('arrangements').add({
              ...base,
              id: crypto.randomUUID(),
              songId: id,
              updatedAt: 1350,
              name: 'Checklist',
              source: 'Inspect folders',
            })
          }
        }
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => {
            resolve()
          }
          tx.onabort = () => {
            reject(tx.error ?? new Error('seed'))
          }
        })
      } finally {
        db.close()
      }
    },
    { libraryId: ALICE_LIBRARY, count, language },
  )
}

for (const action of ['remove favorite', 'show last page']) {
  test(`Library keyboard traversal: ${action} @webkit`, async () => {
    const page = await enrolledOffline()
    await seedFolders(page, 101)
    await page.goto(`${proxy.origin}/library?status=drafts&fav=1&lang=en`)
    const rows = page.getByTestId('song-row')
    const summary = page.getByTestId('song-count')
    const more = page.getByTestId('show-more-songs')
    await page.getByTestId('library-search').fill('Folder54')
    await expect(page.getByTestId('song-sort-label')).toHaveText(t('library.sort.relevance'))
    await expect(summary).toHaveText(format('drafts.count.other', { count: 101 }))
    await expect(rows).toHaveCount(100)

    const removing = action === 'remove favorite'
    const index = removing ? 59 : 100
    const target = removing ? rows.nth(index).locator('button[aria-pressed]') : more
    const nextId = removing ? await rows.nth(index + 1).getAttribute('data-song') : null
    if (removing && !nextId) throw new Error('Missing next result')
    await target.focus()
    await expect(target).toBeInViewport({ ratio: 1 })
    await expect(summary).not.toBeInViewport()
    await page.keyboard.press(removing ? 'Space' : 'Enter')
    await expect(more).not.toBeAttached()
    await expect(rows).toHaveCount(removing ? 100 : 101)
    const row = rows.nth(index)
    if (nextId) {
      await expect(summary).toHaveText(format('drafts.count.other', { count: 100 }))
      await expect(row).toHaveAttribute('data-song', nextId)
    }

    const title = row.getByRole('link')
    await expect.soft(title).toBeFocused({ timeout: 3000 })
    await expect.soft(page.locator(':focus')).toBeInViewport({ ratio: 1, timeout: 3000 })
    await page.keyboard.press('Tab')
    const favorite = row.locator('button[aria-pressed]')
    await expect(favorite).toBeFocused({ timeout: 3000 })
    await expect(favorite).toBeInViewport({ ratio: 1 })
  })
}

for (const standalone of [false, true]) {
  test(`Library return: deep filtered result, Edit, rotation and peer deletion (${standalone ? 'standalone' : 'browser'}) @webkit`, async () => {
    session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
    const { page, context } = session
    if (standalone)
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'standalone', { value: true }),
      )
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)
    await seedFolders(page)
    const origin = `${proxy.origin}/library?sort=recent&status=drafts&fav=1&lang=en`
    await page.goto(origin)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const search = page.getByTestId('library-search')
    const rows = page.getByTestId('song-row')
    const order = page.getByTestId('song-sort-label')
    const phrase = 'fOLder54'
    await search.fill(phrase)
    await expect(order).toHaveText(t('library.sort.relevance'))
    await expect(page.getByTestId('song-count')).toHaveText(
      format('drafts.count.other', { count: 425 }),
    )
    await page.getByTestId('filters-trigger').click()
    await page.locator('#library-sort').selectOption('title')
    await page.keyboard.press('Escape')
    await expect(order).toHaveText(t('library.sort.title'))
    for (const count of [200, 300, 400]) {
      await page.getByTestId('show-more-songs').click()
      await expect(rows).toHaveCount(count)
    }
    const id = await rows.nth(349).getAttribute('data-song')
    if (!id) throw new Error('Missing row 350')
    const row = page.locator(`[data-song="${id}"]`)
    const link = row.getByRole('link', { name: 'Folder54 350' })
    const marked = row.locator('[data-return-highlight]')
    const top = () => row.evaluate((element) => element.getBoundingClientRect().top)
    const length = await page.evaluate(() => history.length)
    await link.focus()
    await row.evaluate((element) => {
      window.scrollBy(0, element.getBoundingClientRect().top - 208)
    })
    const before = await top()
    expect(Math.abs(before - 208)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('song-back')).toBeVisible()
    if (standalone) await page.getByTestId('song-back').click()
    else await page.goBack()
    await expect(link).toBeFocused()
    await expect(marked).toBeVisible()
    await expect(marked).toHaveCSS('animation-name', 'none')
    await expect(marked).toHaveCSS('transition-duration', '0s')
    await expect(rows).toHaveCount(400)
    await expect(page).toHaveURL(origin)
    await expect(search).toHaveValue(phrase)
    await expect(order).toHaveText(t('library.sort.title'))
    await expect(marked).toHaveCount(0)
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2)
    await expect(link).toBeFocused()

    await row.evaluate((element) => {
      window.scrollBy(0, element.getBoundingClientRect().top - 612)
    })
    await link.click()
    await page.getByTestId('edit-chart').click()
    await expect(page.getByTestId('chart-editor')).toBeVisible()
    await page.setViewportSize({ width: 740, height: 360 })
    await page.getByTestId('editor-done').click()
    await page.getByTestId('song-back').click()
    await expect(link).toBeFocused()
    await expect(rows).toHaveCount(400)
    await expect(page).toHaveURL(origin)
    await expect(search).toHaveValue(phrase)
    await expect(order).toHaveText(t('library.sort.title'))
    const bar = await page
      .getByTestId('tab-bar')
      .evaluate((element) => element.getBoundingClientRect().top)
    const bounds = await link.evaluate(
      (element) => element.getBoundingClientRect().toJSON() as { top: number; bottom: number },
    )
    expect(bounds.top).toBeGreaterThanOrEqual(3)
    expect(bounds.bottom).toBeLessThanOrEqual(bar - 3)
    if (standalone) expect(await page.evaluate(() => history.length)).toBe(length)
    expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(phrase)

    await link.click()
    await expect(page.getByTestId('song-back')).toBeVisible()
    const peer = await context.newPage()
    await peer.goto(page.url())
    await chooseSongAction(peer, t('action.deleteSong'))
    await peer
      .getByTestId('confirm-dialog')
      .getByRole('button', { name: t('action.deleteSong') })
      .click()
    await expect(peer).toHaveURL(/\/library/)
    await page.bringToFront()
    await expect(page.getByRole('heading', { name: t('song.notFound') })).toBeVisible()
    if (standalone) await page.getByRole('button', { name: t('song.backToLibrary') }).click()
    else await page.goBack()
    await expect(page).toHaveURL(origin)
    await expect(search).toHaveValue('')
    await expect(order).toHaveText(t('library.sort.recent'))
    await expect(page.getByTestId('song-count')).toBeFocused()
    await expect(page.getByTestId('song-count')).toBeInViewport()
    await expect(row).toHaveCount(0)
    await expect(rows).toHaveCount(400)
    await expect(page.locator('[data-return-highlight]')).toHaveCount(0)
    await peer.close()
  })
}

for (const action of ['keyboard favorite', 'peer with wheel', 'peer without wheel']) {
  test(`Library return: 500 songs, ${action} @webkit`, async () => {
    const page = await enrolledOffline()
    // Isolate exactly 500 results from the enrollment fixtures, without a Favorites filter.
    await seedFolders(page, 500, 'en-GB')
    const peer = action === 'keyboard favorite' ? null : await page.context().newPage()
    for (const tab of peer ? [peer, page] : [page]) {
      await tab.goto(`${proxy.origin}/library?sort=recent&lang=en-GB`)
      if (peer) {
        await tab.getByTestId('library-search').fill('Folder54')
        await expect(tab.getByTestId('song-sort-label')).toHaveText(t('library.sort.relevance'))
        await tab.getByTestId('filters-trigger').click()
        await tab.locator('#library-sort').selectOption('recent')
        await tab.keyboard.press('Escape')
      }
      await expect(tab.getByTestId('song-sort-label')).toHaveText(t('library.sort.recent'))
      await expect(tab.getByTestId('song-count')).toHaveText(
        format('library.count.other', { count: 500 }),
      )
      for (const count of [200, 300, 400]) {
        await tab.getByTestId('show-more-songs').click()
        await expect(tab.getByTestId('song-row')).toHaveCount(count)
      }
    }
    await page.bringToFront()
    const rows = page.getByTestId('song-row')
    const id = await rows.nth(349).getAttribute('data-song')
    if (!id) throw new Error('Missing row 350')
    const selector = `[data-song="${id}"]`
    const link = page.locator(selector).getByRole('link')
    const toggle = (tab: Page) => tab.locator(selector).locator('button[aria-pressed]')
    if (peer) await expect(toggle(peer)).toBeAttached()
    await link.focus()
    await link.evaluate((element) => {
      element.scrollIntoView({ block: 'center', behavior: 'instant' })
    })
    const top = () => link.evaluate((element) => element.getBoundingClientRect().top)
    const before = await top()
    await page.keyboard.press('Enter')
    await page.getByTestId('song-back').click()
    await expect(link).toBeFocused()
    await expect(rows).toHaveCount(400)
    await expect(rows.nth(349)).toHaveAttribute('data-song', id)
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2)

    if (!peer) {
      await page.keyboard.press('Tab')
      await expect(toggle(page)).toBeFocused()
      await page.keyboard.press('Space')
      await expect(rows.first()).toHaveAttribute('data-song', id)
      await expect(toggle(page)).toBeFocused()
      await expect(toggle(page)).toBeInViewport({ ratio: 1, timeout: 3000 })
      return
    }

    const trace = action === 'peer with wheel' ? await wheelDuringRead(link, 30) : null
    await toggle(peer).evaluate((button: HTMLButtonElement) => {
      button.click()
    })
    await expect(rows.first()).toHaveAttribute('data-song', id)
    await expect(link).toBeFocused()
    await expect(page.getByTestId('library-search')).toHaveValue('Folder54')
    if (trace) {
      await expect(page.locator('[data-return-highlight]')).toHaveCount(0)
      const state = await trace.evaluate(({ result }) => ({ ...result, scroll: window.scrollY }))
      expect(state.gesture).toBe(true)
      expect(state.afterWheel).toBe(state.top + 30)
      // Browser scroll anchoring may compensate for one row moving above the viewport.
      expect(Math.abs(state.scroll - state.afterWheel)).toBeLessThan(100)

      // A later independent keyboard edit in the same search still follows its row.
      const later = rows.nth(349)
      const laterId = await later.getAttribute('data-song')
      if (!laterId) throw new Error('Missing later result')
      const star = page.locator(`[data-song="${laterId}"] button[aria-pressed]`)
      await star.focus()
      await page.keyboard.press('Space')
      await expect(rows.first()).toHaveAttribute('data-song', laterId)
      await expect(star).toBeFocused()
      await expect(star).toBeInViewport({ ratio: 1 })
    } else {
      await expect(link).toBeInViewport({ ratio: 1 })
    }
    await peer.close()
  })
}

test('Library return: a peer reorder retains keyboard focus after a wheel gesture @webkit', async () => {
  const page = await enrolledOffline()
  const titles = ['Tray54 A', 'Tray54 B', 'Tray54 C']
  await createTitles(page, titles)
  const peer = await page.context().newPage()
  const origin = `${proxy.origin}/library?sort=recent`
  for (const tab of [peer, page]) {
    await tab.goto(origin)
    await expect(tab.getByTestId('song-row').getByRole('link').first()).toHaveText('Tray54 C')
  }
  await page.bringToFront()
  const links = page.getByTestId('song-row').getByRole('link')
  const title = page.getByRole('link', { name: 'Tray54 A', exact: true })
  const toggle = peer
    .getByTestId('song-row')
    .filter({ hasText: 'Tray54 A' })
    .locator('button[aria-pressed]')
  await expect(toggle).toBeAttached()
  await title.focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('song-back').click()
  await expect(title).toBeFocused()
  await expect(links.nth(2)).toHaveText('Tray54 A')

  const trace = await wheelDuringRead(title)
  await toggle.evaluate((button: HTMLButtonElement) => {
    button.click()
  })
  await expect(links.first()).toHaveText('Tray54 A')
  await expect(links.nth(1)).toHaveText('Tray54 C')
  await expect(page.locator('[data-return-highlight]')).toHaveCount(0)
  const state = await trace.evaluate(({ link, result }) => ({
    ...result,
    connected: link.isConnected,
    focused: document.activeElement === link,
    scroll: window.scrollY,
  }))
  expect(state).toMatchObject({
    gesture: true,
    removed: true,
    reinserted: true,
    connected: true,
    scroll: state.top,
  })
  expect(state.focused).toBe(true)
  expect(state.focusEvents).toBe(1)
  await expect(title).toBeFocused()
  await peer.close()
})

function wheelDuringRead(title: Locator, distance = 0) {
  return title.evaluateHandle((link, distance) => {
    const row = link.closest('[data-song]')
    if (!row?.parentElement || !row.querySelector('[data-return-highlight]'))
      throw new Error('Expected the highlighted return row')
    const result = {
      gesture: false,
      removed: false,
      reinserted: false,
      focusEvents: 0,
      top: window.scrollY,
      afterWheel: window.scrollY,
    }
    link.addEventListener('focus', () => {
      result.focusEvents++
    })
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if ([...change.removedNodes].includes(row)) result.removed = true
        if ([...change.addedNodes].includes(row)) result.reinserted = true
      }
      if (result.reinserted) observer.disconnect()
    })
    observer.observe(row.parentElement, { childList: true })

    // Deliver the gesture inside the real list read, before IndexedDB can finish it.
    const objectStore = Reflect.get(IDBTransaction.prototype, 'objectStore')
    IDBTransaction.prototype.objectStore = new Proxy(objectStore, {
      apply(open, tx: IDBTransaction, args: [string]) {
        const store = open.apply(tx, args)
        if (
          tx.mode === 'readonly' &&
          store.name === 'songs' &&
          tx.objectStoreNames.contains('songTags')
        ) {
          IDBTransaction.prototype.objectStore = open
          result.gesture =
            document.activeElement === link && !!row.querySelector('[data-return-highlight]')
          link.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: distance || 60 }))
          if (distance) window.scrollBy({ top: distance, behavior: 'instant' })
          result.afterWheel = window.scrollY
        }
        return store
      },
    })
    return { link, result }
  }, distance)
}

test('Private Library search: Forward and confirmed Back from offline details @webkit', async () => {
  const page = await enrolledOffline()
  await createTitles(page, ['Folder48'])
  const search = page.getByTestId('library-search')
  const row = page.getByTestId('song-row').getByRole('link', { name: 'Folder48' })
  const label = page.getByTestId('song-sort-label')
  await page.getByTestId('filters-trigger').click()
  await page.locator('#library-sort').selectOption('recent')
  await page.keyboard.press('Escape')
  const origin = `${proxy.origin}/library?sort=recent`
  await expect(page).toHaveURL(origin)
  await search.fill('folder48')
  await expect(label).toHaveText(t('library.sort.relevance'))
  await row.click()
  await expect(page.getByTestId('song-back')).toBeVisible()
  await page.goBack()
  await expect(search).toHaveValue('folder48')
  await page.goForward()
  await page.getByTestId('song-back').click()
  await expect(page).toHaveURL(origin)
  await expect(search).toHaveValue('')

  await search.fill('folder48')
  await expect(label).toHaveText(t('library.sort.relevance'))
  await page.getByTestId('filters-trigger').click()
  await page.locator('#library-sort').selectOption('title')
  await page.keyboard.press('Escape')
  await row.click()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('#field-title').fill('Changed folder')
  const edit = page.url()
  await page.goBack()
  const dialog = page.getByTestId('confirm-dialog')
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(edit)
  await dialog.getByRole('button', { name: t('action.leave') }).click()
  await expect(page).toHaveURL(origin)
  await expect(search).toHaveValue('folder48')
  await expect(label).toHaveText(t('library.sort.title'))
  await expect(row).toBeVisible()
  await expect(row).toBeFocused()
})

test('Library search: offline ordering, reload and browse restoration in both languages @webkit', async () => {
  session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
  const { page, context } = session
  await enrollAlice(page, proxy.origin)
  await context.setOffline(true)
  await createTitles(page, ['Folder53', 'Amber Folder53 storage box', 'Blue Folder53'])
  const sort = page.locator('#library-sort')
  const label = page.getByTestId('song-sort-label')
  const status = page.getByTestId('song-results-status')
  const rows = page.getByTestId('song-row').getByRole('link')
  for (const copy of [t, tEs]) {
    if (copy === tEs) {
      await page
        .getByRole('link', { name: t('nav.settings') })
        .first()
        .click()
      await page.getByTestId('settings-language-es').click()
      await page
        .getByRole('link', { name: tEs('nav.library') })
        .first()
        .click()
    }
    await page.getByTestId('filters-trigger').click()
    await expect(sort.locator('option[value="relevance"]')).toHaveCount(0)
    await sort.selectOption('recent')
    await page.keyboard.press('Escape')
    await expect(label).toHaveText(copy('library.sort.recent'))
    const search = page.getByTestId('library-search')
    await search.fill('folder53')
    await expect(label).toHaveText(copy('library.sort.relevance'))
    await expect(search).toBeFocused()
    await expect(rows).toContainText(['Folder53', 'Blue Folder53', 'Amber Folder53'])
    await page.getByTestId('filters-trigger').click()
    await expect(sort).toHaveValue('relevance')
    await sort.selectOption('recent')
    await expect(rows).toContainText(['Blue Folder53', 'Amber Folder53', 'Folder53'])
    await sort.selectOption('title')
    await expect(rows).toContainText(['Amber Folder53', 'Blue Folder53', 'Folder53'])
    await page.keyboard.press('Escape')
    await rows.first().click()
    await page.getByTestId('song-back').click()
    await expect(search).toHaveValue('folder53')
    await expect(label).toHaveText(copy('library.sort.title'))
    await expect(status).toContainText(copy('library.sort.title'))
    await expect(rows).toContainText(['Amber Folder53', 'Blue Folder53', 'Folder53'])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByTestId('clear-search-button').click()
    await expect(label).toHaveText(copy('library.sort.recent'))
    await expect(rows.first()).toContainText('Blue Folder53')
    await search.fill('folder53')
    await expect(label).toHaveText(copy('library.sort.relevance'))
    await page.reload()
    await expect(search).toHaveValue('')
    await expect(label).toHaveText(copy('library.sort.recent'))
    await expect(rows.first()).toContainText('Blue Folder53')
    const longQuery = 'a'.repeat(199)
    await search.fill(longQuery)
    const miss = page.getByRole('heading', { level: 2 }).filter({ hasText: longQuery })
    await expect(miss).toBeVisible()
    expect(await miss.evaluate((heading) => heading.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByTestId('clear-search-button').click()
    await expect(label).toHaveText(copy('library.sort.recent'))
  }

  // A keyboard favorite moves a deep result to the top in Recently edited order.
  await page.getByTestId('library-search').fill('english')
  await expect(label).toHaveText(tEs('library.sort.relevance'))
  await page.getByTestId('filters-trigger').click()
  await sort.selectOption('recent')
  await page.keyboard.press('Escape')
  await expect(sort).not.toBeVisible()
  await expect(label).toHaveText(tEs('library.sort.recent'))
  const results = page.getByTestId('song-row')
  const row = results.nth(40)
  await expect(row).toBeAttached()
  const id = await row.getAttribute('data-song')
  if (!id) throw new Error('Missing search result ID')
  const star = page.locator(`[data-song="${id}"] button[aria-pressed]`)
  await star.scrollIntoViewIfNeeded()
  await star.focus()
  await expect(star).toBeFocused()
  await expect(star).toBeInViewport()
  await expect(results.first()).not.toBeInViewport()
  await page.keyboard.press('Space')
  await expect(results.first()).toHaveAttribute('data-song', id)
  await expect(star).toBeFocused()
  await expect(star).toBeInViewport({ ratio: 1, timeout: 3000 })
})

test('Library search: peer edits keep keyboard focus clear of the mobile bars @webkit', async () => {
  session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
  const { page, context } = session
  await enrollAlice(page, proxy.origin)
  await context.setOffline(true)
  const titles = Array.from({ length: 16 }, (_, index) => `Folder53 ${index + 1}`)
  await createTitles(page, titles)
  const peer = await context.newPage()
  for (const tab of [peer, page]) {
    await tab.goto(`${proxy.origin}/library`)
    await tab.getByTestId('library-search').fill('folder53')
    await expect(tab.getByTestId('song-sort-label')).toHaveText(t('library.sort.relevance'))
    await tab.getByTestId('filters-trigger').click()
    await tab.locator('#library-sort').selectOption('recent')
    await tab.keyboard.press('Escape')
    await expect(tab.getByTestId('song-sort-label')).toHaveText(t('library.sort.recent'))
  }
  await page.bringToFront()
  const rows = page.getByTestId('song-row')
  await expect(rows).toHaveCount(titles.length)
  await expect(peer.getByTestId('song-row')).toHaveCount(titles.length)

  const resetScroll = () =>
    page.evaluate(() => {
      window.scrollTo(0, 0)
    })

  async function moveLastToTop(): Promise<void> {
    const id = await rows.last().getAttribute('data-song')
    if (!id) throw new Error('Missing peer target')
    // Activate in the background without switching tabs or moving keyboard focus.
    await peer
      .locator(`[data-song="${id}"] button[aria-pressed]`)
      .evaluate((button: HTMLButtonElement) => {
        button.click()
      })
    await expect(rows.first()).toHaveAttribute('data-song', id)
  }

  await page.getByRole('button', { name: t('library.select'), exact: true }).click()
  for (const barId of ['bulk-action-bar', 'tab-bar']) {
    const bar = page.getByTestId(barId)
    await expect(bar).toBeVisible()
    await resetScroll()
    const barTop = await bar.evaluate((element) => element.getBoundingClientRect().top)
    const index = await rows
      .locator('button[aria-pressed]')
      .evaluateAll(
        (buttons, top) =>
          buttons.findLastIndex((button) => button.getBoundingClientRect().bottom < top - 4),
        barTop,
      )
    expect(index).toBeGreaterThan(0)
    const row = rows.nth(index)
    const id = await row.getAttribute('data-song')
    if (!id) throw new Error('Missing focused result')
    const star = page.locator(`[data-song="${id}"] button[aria-pressed]`)
    await row.getByRole('link').focus()
    await page.keyboard.press('Tab')
    await expect(star).toBeFocused()
    // At the scroll origin browser scroll anchoring cannot mask a downward move.
    await resetScroll()
    expect(await star.evaluate((button) => button.getBoundingClientRect().bottom)).toBeLessThan(
      barTop,
    )
    await moveLastToTop()
    await moveLastToTop()
    await expect(rows.nth(index + 2)).toHaveAttribute('data-song', id)
    await expect(star).toBeFocused()
    const clearance = await star.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return { top: rect.top, bottom: rect.bottom, unobstructed: button.contains(hit) }
    })
    expect(clearance.top).toBeGreaterThanOrEqual(0)
    expect(clearance.bottom).toBeLessThanOrEqual(barTop)
    expect(clearance.unobstructed).toBe(true)
    if (barId === 'bulk-action-bar') {
      await page.getByRole('button', { name: t('library.selectDone'), exact: true }).click()
      await expect(bar).not.toBeAttached()
    }
  }

  const first = rows.first().locator('button[aria-pressed]')
  await first.focus()
  await resetScroll()
  await moveLastToTop()
  await expect(rows.nth(1).locator('button[aria-pressed]')).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  const search = page.getByTestId('library-search')
  await search.focus()
  await moveLastToTop()
  await expect(search).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('B2-1. offline: create, import, search, export, archive and delete, all saved on this device', async () => {
  const page = await enrolledOffline()

  // Create a song offline.
  await page
    .getByRole('link', { name: t('action.newSong') })
    .first()
    .click()
  await page.locator('input[name="title"]').fill('Canción Nueva')
  await page.locator('input[name="tempo"]').fill('90')
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Canción Nueva' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Canción Nueva' })).toBeVisible()

  // Import several files at once; two are rejected by name.
  await page.goto(`${proxy.origin}/import`)
  await page.getByTestId('import-files').setInputFiles([
    { name: 'nanduti.chordpro', mimeType: 'text/plain', buffer: BOM_CHART },
    {
      name: 'gracia.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Verse 1:\nG     C\nGracia sublime\n'),
    },
    {
      name: 'alba.onsong',
      mimeType: 'text/plain',
      buffer: Buffer.from('Title: Alba Serena\nKey: D\n\nVerse 1:\n[D]Alba serena\n'),
    },
    { name: 'notes.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('sample') },
    { name: 'broken.txt', mimeType: 'text/plain', buffer: Buffer.from([0xc3, 0x28]) },
  ])
  await expect(page.getByTestId('import-card')).toHaveCount(3)
  await expect(page.getByTestId('import-rejected').locator('li')).toHaveCount(2)
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toContainText(
    format('import.done.other', { count: 3 }),
  )

  // Search finds the imported chart by an accent-free lyric.
  await page.goto(`${proxy.origin}/library`)
  await page.getByTestId('library-search').fill('nanduti')
  await expect(page.getByTestId('song-row')).toHaveCount(1)

  // Export it: the ChordPro file is the original bytes, BOM and CRLF included.
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ñandutí del Alba' })).toBeVisible()
  // Mid-word chords (`co[C]razón`) keep the whole word on one baseline (formerly B2-6).
  const baselineTops = await page
    .getByTestId('chart-lyrics')
    .first()
    .getByTestId('chart-text')
    .evaluateAll((pieces) => pieces.map((piece) => Math.round(piece.getBoundingClientRect().top)))
  expect(baselineTops.length).toBeGreaterThan(1)
  expect(new Set(baselineTops).size).toBe(1)
  const chordpro = await downloadFromSong(page, t('export.chordpro'))
  expect(chordpro.name).toBe('Ñandutí del Alba.chordpro')
  expect(chordpro.bytes.equals(BOM_CHART)).toBe(true)
  const text = await downloadFromSong(page, t('export.plainText'))
  // `co[C]razón`: the C sits over the r, column 12.
  expect(text.bytes.toString('utf8')).toContain(`G${' '.repeat(11)}C\nTe doy mi corazón ñandutí`)

  // Archive, restore, delete — each confirmed where it should be.
  await chooseSongAction(page, t('action.archive'))
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.archive') })
    .click()
  await expect(page.getByTestId('song-status')).toHaveText(t('song.archived'))
  await chooseSongAction(page, t('action.restore'))
  await expect(page.getByTestId('song-status')).toHaveText(t('song.finished'))
  await chooseSongAction(page, t('action.deleteSong'))
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.deleteSong') })
    .click()
  await expect(page).toHaveURL(/\/library/)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS + 3 }),
  )

  // Every change waits in the outbox for sync (C3).
  expect(await outboxCount(page)).toBeGreaterThan(0)
  expect(await session?.violations()).toEqual([])
})

test('B2-2. offline: a batch ZIP of chart files, and the licenses page', async () => {
  const page = await enrolledOffline()
  await page.getByRole('button', { name: t('library.select') }).click()
  await page
    .getByRole('button', { name: format('library.selectAll', { count: ALICE_SONGS }) })
    .click()
  const zip = await download(page, t('export.chordpro'))
  expect(zip.name).toMatch(/^alabaster-charts-\d{4}-\d{2}-\d{2}\.zip$/)
  const archive = await JSZip.loadAsync(zip.bytes)
  const names = Object.keys(archive.files)
  const chartNames = names.filter((name) => name.endsWith('.chordpro'))
  expect(chartNames.length).toBe(ALICE_SONGS)
  expect(names).toContain('charts.json')
  expect(names.length).toBe(ALICE_SONGS + 1)
  const manifestText = await archive.file('charts.json')?.async('string')
  expect(manifestText).toBeDefined()
  const parsedManifest = JSON.parse(manifestText ?? '') as {
    format: string
    schemaVersion: number
    entries: unknown[]
  }
  expect(parsedManifest.format).toBe('alabaster-charts')
  expect(parsedManifest.schemaVersion).toBe(1)
  expect(parsedManifest.entries.length).toBe(ALICE_SONGS)

  await page.goto(`${proxy.origin}/settings`)
  await page.getByTestId('notices').getByRole('link', { name: 'dexie 4.4.7 · Apache-2.0' }).click()
  await expect(page.getByTestId('license-text').first()).toContainText('Apache License')
  expect(await seriousAxeViolations(page, 'license')).toEqual([])
  expect(await session?.violations()).toEqual([])
})

test('B2-3. a cold relaunch offline: import, edit, search and a first ZIP, all from the device', async () => {
  // Enroll online, let the service worker take everything, then quit.
  session = await launch(profile)
  await enrollAlice(session.page, proxy.origin)
  await session.close()

  // Start again with no network at all: the whole songbook is still on the device.
  session = await launch(profile, { offline: true })
  const { page } = session
  await page.goto(`${proxy.origin}/library`)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
  )
  await page.goto(`${proxy.origin}/import`)
  await page.getByTestId('import-paste').fill('{title: Relaunch Song}\n[G]Sung after relunch')
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  // Fix the typo in the card's text box, then import straight away.
  await page.getByRole('button', { name: t('action.editChartText') }).click()
  await page
    .getByTestId('import-card')
    .locator('textarea')
    .fill('{title: Relaunch Song}\n[G]Sung after relaunch')
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toContainText(t('import.done.one'))

  await page.getByTestId('import-done').getByRole('link', { name: 'Relaunch Song' }).click()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('input[name="tempo"]').fill('88')
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Relaunch Song' })).toBeVisible()

  await page.goto(`${proxy.origin}/library`)
  await page.getByTestId('library-search').fill('relaunch')
  await expect(page.getByTestId('song-row')).toHaveCount(1)

  // The ZIP module loads for the first time here, offline.
  await page.getByRole('button', { name: t('library.select') }).click()
  await page.getByRole('button', { name: format('library.selectAll', { count: 1 }) }).click()
  const zip = await download(page, t('export.chordpro'))
  const archive = await JSZip.loadAsync(zip.bytes)
  const [entry] = Object.values(archive.files)
  expect(await entry?.async('string')).toBe(
    '{title: Relaunch Song}\n{tempo: 88}\n[G]Sung after relaunch',
  )
  expect(await session.violations()).toEqual([])
})

test('B2-4. two tabs: a song deleted in one keeps the other tab’s edits, with Export a Copy', async () => {
  const page = await enrolledOffline()
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/songs\/[^/]+$/)
  const songUrl = page.url()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('input[name="alternateTitle"]').fill('Kept in this tab')

  const other = await session?.context.newPage()
  if (other === undefined) throw new Error('no second tab')
  await other.goto(songUrl)
  await chooseSongAction(other, t('action.deleteSong'))
  await other
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.deleteSong') })
    .click()
  await expect(other).toHaveURL(/\/library/)

  await expect(page.getByTestId('deleted-elsewhere')).toBeVisible()
  await expect(page.locator('input[name="alternateTitle"]')).toHaveValue('Kept in this tab')
  await expect(page.getByRole('button', { name: t('action.save') })).toBeDisabled()
  const copy = page.getByTestId('deleted-elsewhere').getByRole('button', {
    name: t('action.exportCopy'),
  })
  const [file] = await Promise.all([page.waitForEvent('download'), copy.click()])
  expect(file.suggestedFilename()).toMatch(/\.txt$/)
  await other.close()
})

test('B2-5. the switch warning counts a real edit, and offers Export Songs First', async () => {
  session = await launch(profile)
  let { page } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
    { timeout: 30_000 },
  )
  // A real edit through the app: favorite the first song.
  await page.getByTestId('song-row').first().locator('[aria-pressed]').click()
  await expect(page.getByTestId('song-row').first().locator('[aria-pressed]')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await outboxCount(page)).toBe(1)
  await session.close()

  proxy.mode = signedIn('bob')
  session = await launch(profile)
  page = session.page
  await page.goto(`${proxy.origin}/settings`)
  const notice = page.getByTestId('account-notice')
  await notice
    .getByRole('button', { name: format('account.switchAction', { current: 'bob@example.test' }) })
    .click()
  const dialog = page.getByTestId('switch-dialog')
  await expect(dialog).toContainText(
    format('account.switch.unsynced', { owner: 'alice@example.test' }),
  )
  await expect(dialog.getByRole('button', { name: t('export.songsFirst') })).toBeVisible()
  await dialog.getByRole('button', { name: t('action.cancel') }).click()
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'alice@example.test' }),
  )
})
