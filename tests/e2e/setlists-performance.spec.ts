import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'
import { format as formatEs, t as tEs } from '../../src/client/copy/es.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  checkForUpdate,
  ENGINE,
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  readDatabase,
  removeProfile,
  waitForShell,
  workerStates,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const ALICE_SONG_1 = '50000001-0000-4000-8000-000000000001'
const ALICE_ARR_1 = '60000001-0000-4000-8000-000000000001'

test.describe('Slice C1: offline setlists & performance mode', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'c1-setlists-perf',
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

  async function openOfflineSetlist(): Promise<Page> {
    session = await launch(profile)
    const { page, context } = session
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)
    await page.goto(`${proxy.origin}/setlists/70000001-0000-4000-8000-000000000001`)
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)
    return page
  }

  async function failNextNoteWrite(page: Page): Promise<void> {
    await page.evaluate(() => {
      const original = Reflect.get(IDBObjectStore.prototype, 'put')
      IDBObjectStore.prototype.put = new Proxy(original, {
        apply(put, store: IDBObjectStore, args: Parameters<IDBObjectStore['put']>) {
          if (store.name === 'setlistEntries') {
            IDBObjectStore.prototype.put = put
            throw new DOMException('No space', 'QuotaExceededError')
          }
          return put.apply(store, args)
        },
      })
    })
  }

  test('#45 immediate Start, entry link and ordinary navigation flush offline', async () => {
    const page = await openOfflineSetlist()
    const rows = page.getByTestId('setlist-entry-row')
    const first = rows.first()
    const second = rows.last()
    await first.getByTestId('entry-expand').click()
    await first.getByTestId('entry-notes-input').fill('Check the table')
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Check the table')
    await page.getByTestId('perf-exit').click()
    await second.getByTestId('entry-expand').click()
    await second.getByTestId('entry-notes-input').fill('Open the door')
    await second.getByTestId('entry-perform').click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Open the door')
    await page.getByTestId('perf-exit').click()
    await first.getByTestId('entry-expand').click()
    await first.getByTestId('entry-notes-input').fill('Close the door')
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await expect(page.getByTestId('setlist-count')).toBeVisible()
    await page.goBack()
    await expect(first.getByTestId('entry-notes-preview')).toHaveText('Close the door')
  })

  async function holdNoteWrite(page: Page): Promise<void> {
    // Hold the real write at the account lock without changing its transaction or result.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          void navigator.locks.request(
            'alabaster-account',
            () =>
              new Promise<void>((release) => {
                window.addEventListener(
                  'release-write',
                  () => {
                    release()
                  },
                  { once: true },
                )
                resolve()
              }),
          )
        }),
    )
  }

  const checkId = '70000001-0000-4000-8000-000000000063'
  const checkUrl = `/setlists/${checkId}`
  const checkName = 'Room inspection'
  type Slot = 'timed' | 'untimed' | 'archived' | 'missing'

  async function offlineChecklist(
    slots: Slot[],
    options: { title?: string; cue?: string; cueIndex?: number; touch?: boolean } = {},
  ): Promise<Page> {
    session = await launch(profile, {
      viewport: { width: 390, height: 844 },
      touch: options.touch ?? true,
    })
    const { page, context } = session
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)
    await page.evaluate(
      async ({ slots, libraryId, setlistId, name, title, cue, cueIndex }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(`alabaster-library-${libraryId}`)
          request.onsuccess = () => {
            resolve(request.result)
          }
          request.onerror = () => {
            reject(request.error ?? new Error('open'))
          }
        })
        const tx = db.transaction(
          ['songs', 'arrangements', 'setlists', 'setlistEntries'],
          'readwrite',
        )
        const base = { libraryId, revision: 1, updatedAt: Date.now(), deletedAt: null }
        tx.objectStore('setlists').add({ ...base, id: setlistId, name, isArchived: false })
        const ids = new Map<string, string>()
        for (const [position, slot] of slots.entries()) {
          const arrangementId = ids.get(slot) ?? crypto.randomUUID()
          if (!ids.has(slot) && slot !== 'missing') {
            const songId = crypto.randomUUID()
            tx.objectStore('songs').add({
              ...base,
              id: songId,
              title: title ?? slot,
              titleSort: title ?? slot,
              language: 'en',
              isArchived: slot === 'archived' ? 1 : 0,
              isDraft: 0,
              isFavorite: 0,
            })
            const arrangement = {
              ...base,
              id: arrangementId,
              songId,
              name: 'Checklist',
              source: slot === 'timed' ? '{duration: 1:05}\nInspect windows' : 'Check locks',
            }
            tx.objectStore('arrangements').add(arrangement)
            if (slot === 'timed')
              tx.objectStore('arrangements').add({
                ...arrangement,
                id: crypto.randomUUID(),
                name: 'Alternate',
                source: 'Inspect lights',
              })
            ids.set(slot, arrangementId)
          }
          tx.objectStore('setlistEntries').add({
            ...base,
            id: crypto.randomUUID(),
            position,
            setlistId,
            arrangementId,
            notes: position === cueIndex && cue ? cue : `Station ${position + 1}`,
            arrangementName: 'Checklist',
            songTitle: title ?? slot,
            keyOverride: null,
            capoOverride: null,
          })
        }
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => {
            resolve()
          }
          tx.onabort = () => {
            reject(tx.error ?? new Error('seed'))
          }
        })
        db.close()
      },
      {
        slots,
        libraryId: ALICE_LIBRARY,
        setlistId: checkId,
        name: checkName,
        title: options.title,
        cue: options.cue,
        cueIndex: options.cueIndex ?? 0,
      },
    )
    await page.goto(`${proxy.origin}/setlists`)
    await expect(page.getByRole('link', { name: new RegExp(checkName) })).toBeVisible()
    return page
  }

  for (const language of ['en', 'es'] as const) {
    const copy = language === 'en' ? t : tEs
    const translate = language === 'en' ? format : formatEs

    async function openRows(page: Page, count = 2) {
      if (language === 'es') {
        await page
          .getByRole('link', { name: t('nav.settings') })
          .first()
          .click()
        await page.getByTestId('settings-language-es').click()
      }
      await page.goto(`${proxy.origin}${checkUrl}`)
      await expect(page.locator('html')).toHaveAttribute('lang', language)
      const rows = page.getByTestId('setlist-entry-row')
      await expect(rows).toHaveCount(count)
      return rows
    }

    test(`#65 ${language} offline keyboard reorder and removal distinguish duplicates @webkit`, async () => {
      const page = await offlineChecklist(['untimed', 'untimed'], { touch: false })
      const rows = await openRows(page)
      const first = rows.first()
      const last = rows.last()
      const id = await first.getAttribute('data-entry-id')
      const control = (action: string, n: number) =>
        translate('setlist.entry.control', { title: 'untimed', n, action })
      await expect(first.getByTestId('entry-perform')).toHaveAccessibleName(
        control(copy('setlist.entry.performFromHere'), 1),
      )
      await expect(first.getByTestId('entry-expand')).toHaveAccessibleName(
        control(copy('setlist.entry.editOverrides'), 1),
      )
      await expect(last.getByTestId('entry-expand')).toHaveAccessibleName(
        control(copy('setlist.entry.editOverrides'), 2),
      )
      await expect(first.getByTestId('entry-remove')).toHaveCount(0)
      await first.getByTestId('entry-perform').focus()
      await page.keyboard.press('Tab')
      await expect(first.getByTestId('entry-expand')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(first.getByTestId('entry-notes-input')).toHaveValue('Station 1')
      await page.keyboard.press('Escape')
      await expect(first.getByTestId('entry-controls')).toHaveCount(0)
      await page.keyboard.press('Tab')
      await expect(first.getByTestId('entry-actions')).toBeFocused()
      await page.keyboard.press('Space')
      await expect(first.getByTestId('entry-move-up')).toBeDisabled()
      await page.keyboard.press('Tab')
      await expect(first.getByTestId('entry-move-down')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(last).toHaveAttribute('data-entry-id', id ?? '')
      await expect(last).toBeFocused()
      await expect(page.getByTestId('entry-change-status')).toHaveText(
        translate('setlist.entry.moved', { title: 'untimed', from: 1, to: 2 }),
      )
      await expect(last.getByTestId('entry-move-down')).toBeDisabled()
      const remove = last.getByTestId('entry-remove')
      await expect(remove).toHaveAccessibleName(control(copy('setlist.entry.remove'), 2))
      for (let step = 0; step < 5; step++) await page.keyboard.press('Tab')
      await expect(remove).toBeFocused()
      await page.keyboard.press('Enter')
      const dialog = page.getByTestId('remove-entry-dialog')
      await expect(dialog).toHaveAccessibleName(
        translate('setlist.entry.confirmTitle', { title: 'untimed', n: 2 }),
      )
      await expect(dialog.getByRole('button', { name: copy('action.cancel') })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(remove).toBeFocused()
      await expect(last.getByTestId('entry-notes-preview')).toHaveText('Station 1')
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('button', { name: copy('action.cancel') })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('entry-confirm-remove')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(rows).toHaveCount(1)
      await expect(first).toBeFocused()
      await expect(page.getByTestId('entry-change-status')).toHaveText(
        translate('setlist.entry.removed', { title: 'untimed', n: 2 }),
      )
      await expect(page.getByTestId('entry-change-error')).toBeEmpty()
      await page.reload()
      await expect(rows).toHaveCount(1)
      await expect(first.getByTestId('entry-notes-preview')).toHaveText('Station 2')
    })

    for (const scenario of ['render first', 'reversed', 'handoff', 'handoff then blur'] as const) {
      test(`#65 ${language} successful move before receipt: ${scenario} @webkit`, async () => {
        const page = await offlineChecklist(['untimed', 'untimed', 'untimed'], { touch: false })
        const rows = await openRows(page, 3)
        const other = await page.context().newPage()
        await other.goto(page.url())
        const peer = other.getByTestId('setlist-entry-row')
        const middle = rows.nth(1)
        const id = await middle.getAttribute('data-entry-id')
        if (!id) throw new Error('Missing middle occurrence')
        await expect(peer.nth(1)).toHaveAttribute('data-entry-id', id)
        await middle.getByTestId('entry-actions').press('Enter')
        await holdWriteReceipt(page)
        await middle.getByTestId('entry-move-up').press('Enter')
        await expect(page.locator('html')).toHaveAttribute('data-receipt', 'held')
        await expect(rows.first()).toHaveAttribute('data-entry-id', id)
        await expect(peer.first()).toHaveAttribute('data-entry-id', id)
        if (scenario !== 'render first') {
          await peer.first().getByTestId('entry-actions').press('Enter')
          await peer.first().getByTestId('entry-move-down').press('Enter')
          await expect(peer.nth(1)).toHaveAttribute('data-entry-id', id)
          await expect(middle).toHaveAttribute('data-entry-id', id)
        }
        const add = page.getByTestId('add-song-to-setlist')
        if (scenario === 'handoff' || scenario === 'handoff then blur') await add.focus()
        if (scenario === 'handoff then blur') await add.blur()
        const status = page.getByTestId('entry-change-status')
        await expect(status).toBeEmpty()
        await page.evaluate(() => window.dispatchEvent(new Event('release-receipt')))
        await expect(status).toHaveText(
          translate('setlist.entry.moved', { title: 'untimed', from: 2, to: 1 }),
        )
        await expect(page.getByTestId('entry-change-error')).toBeEmpty()
        const target = page.locator(`[data-entry-id="${id}"]`)
        await expect(target.getByTestId('entry-notes-preview')).toHaveText('Station 2')
        if (scenario !== 'handoff then blur') {
          const focused = scenario === 'handoff' ? add : target
          await expect(focused).toBeFocused()
          await focused.blur()
        }

        // A later move of C must not revive B's original request, even with focus on BODY.
        await expect(page.locator('body')).toBeFocused()
        await peer.last().getByTestId('entry-actions').press('Enter')
        await peer.last().getByTestId('entry-move-up').press('Enter')
        await expect(middle.getByTestId('entry-notes-preview')).toHaveText('Station 3')
        await expect(page.locator('body')).toBeFocused()
      })
    }

    test(`#65 ${language} rejected removal stays visible below a tall peer row @webkit`, async () => {
      const cue = 'Check shelf\n'.repeat(81).trim()
      const page = await offlineChecklist(['untimed', 'untimed', 'untimed'], {
        touch: false,
        cue,
        cueIndex: 2,
      })
      await page.setViewportSize({ width: language === 'en' ? 1280 : 390, height: 900 })
      const rows = await openRows(page, 3)
      const other = await page.context().newPage()
      await other.goto(page.url())
      const peer = other.getByTestId('setlist-entry-row')
      await rows.first().getByTestId('entry-actions').press('Enter')
      await rows.first().getByTestId('entry-remove').press('Enter')
      const release = await holdPeerChanges(other)
      await peer.last().getByTestId('entry-actions').press('Enter')
      await peer.last().getByTestId('entry-move-up').press('Enter')
      await expect(peer.nth(1).getByTestId('entry-notes-preview')).toHaveText(cue)
      const up = peer.nth(1).getByTestId('entry-move-up')
      await expect(up).toBeEnabled()
      await up.press('Enter')
      await expect(peer.first().getByTestId('entry-notes-preview')).toHaveText(cue)
      await page.getByTestId('entry-confirm-remove').press('Enter')
      const remove = page.getByTestId('entry-remove')
      await expect(remove).toBeFocused()
      await expect(remove).toHaveAccessibleDescription(copy('setlist.entry.changed'))
      await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: 'instant' })
      })
      await expect(remove).toBeInViewport({ ratio: 1 })
      await release()
      await expect(rows.getByTestId('entry-notes-preview')).toHaveText([
        cue,
        'Station 1',
        'Station 2',
      ])
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      await expect(remove).toBeFocused()
      await expect(remove).toBeInViewport({ ratio: 1 })
      const bar = await page.getByTestId('tab-bar').boundingBox()
      if (bar)
        expect(await remove.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(bar.y)
    })

    test(`#65 ${language} failed moves show recovery guidance by the affected row @webkit`, async () => {
      const page = await offlineChecklist(Array<Slot>(20).fill('untimed'))
      const rows = await openRows(page, 20)
      const target = rows.nth(18)
      await target.getByTestId('entry-actions').tap()
      const down = target.getByTestId('entry-move-down')
      await failNextNoteWrite(page)
      await down.tap()
      const guidance = copy('song.storageFull')
      await expect(page.getByTestId('entry-change-error')).toHaveText(guidance)
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      await expect(target).toBeFocused()
      await expect(target).toHaveAccessibleDescription(guidance)
      await expect(target.getByText(guidance)).toBeInViewport({ ratio: 0.99 })
      await expect(target.getByTestId('entry-notes-preview')).toHaveText('Station 19')
      await down.tap()
      await expect(rows.last().getByTestId('entry-notes-preview')).toHaveText('Station 19')
      await expect(rows.last()).toBeFocused()
      await expect(rows.last()).not.toHaveAttribute('aria-describedby')
      await expect(page.getByTestId('entry-change-error')).toBeEmpty()
    })

    test(`#65 ${language} narrow offline touch handles long text, failed removal and retry @webkit`, async () => {
      const title = 'Inspection'.repeat(30)
      const cue = 'Location'.repeat(250)
      const page = await offlineChecklist(['untimed', 'untimed'], { title, cue })
      const rows = await openRows(page)
      await page.setViewportSize({ width: 320, height: 568 })
      await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText(cue)
      await rows.last().getByTestId('entry-actions').tap()
      const dimensions = await rows
        .last()
        .locator('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => {
            const box = button.getBoundingClientRect()
            return [box.width, box.height]
          }),
        )
      expect(dimensions).toHaveLength(6)
      expect(Math.min(...dimensions.flat())).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      )
      await rows.last().getByTestId('entry-move-up').tap()
      await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText('Station 2')
      const remove = rows.first().getByTestId('entry-remove')
      await page.setViewportSize({ width: 568, height: 320 })
      await remove.tap()
      const dialog = page.getByTestId('remove-entry-dialog')
      await expect(dialog).toBeVisible()
      await expect(dialog).toBeInViewport({ ratio: 0.99 })
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      const cancel = dialog.getByRole('button', { name: copy('action.cancel') })
      await expect(cancel).toBeFocused()
      await expect(cancel).toBeInViewport({ ratio: 0.99 })
      await expect(page.getByTestId('entry-confirm-remove')).toBeInViewport({ ratio: 0.99 })
      await cancel.tap()
      await expect(remove).toBeFocused()
      await remove.tap()
      await failNextNoteWrite(page)
      await page.getByTestId('entry-confirm-remove').tap()
      await expect(page.getByTestId('entry-change-error')).toHaveText(copy('song.storageFull'))
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      await expect(rows).toHaveCount(2)
      await expect(remove).toBeFocused()
      await expect(rows.first().getByText(copy('song.storageFull'))).toBeInViewport({ ratio: 0.99 })
      await expect(remove).toHaveAccessibleDescription(copy('song.storageFull'))
      await expect(rows.first().getByText(copy('song.storageFull'))).not.toHaveAttribute(
        'aria-hidden',
      )
      await remove.tap()
      await page.getByTestId('entry-confirm-remove').tap()
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toBeFocused()
      await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText(cue)
      await rows.first().getByTestId('entry-actions').tap()
      await remove.tap()
      await page.getByTestId('entry-confirm-remove').tap()
      await expect(page.getByTestId('setlist-empty-entries')).toBeVisible()
      await expect(page.getByTestId('add-song-to-setlist')).toBeFocused()
    })

    test(`#65 ${language} zoomed removal keeps the warning and both choices reachable @webkit`, async () => {
      const title = 'Inspection'.repeat(30)
      const page = await offlineChecklist(['untimed', 'untimed'], { title, touch: false })
      const rows = await openRows(page)
      // 1280 x 720 at 400% zoom.
      await page.setViewportSize({ width: 320, height: 180 })
      await rows.last().getByTestId('entry-actions').click()
      const remove = rows.last().getByTestId('entry-remove')
      await remove.click()
      const dialog = page.getByTestId('remove-entry-dialog')
      const cancel = dialog.getByRole('button', { name: copy('action.cancel') })
      const header = dialog.locator('[data-slot="alert-dialog-header"]')
      const heading = dialog.getByRole('heading')
      const warning = dialog.locator('[data-slot="alert-dialog-description"]')
      await expect(cancel).toBeFocused()
      await expect(cancel).toBeInViewport({ ratio: 0.99 })
      await expect(page.getByTestId('entry-confirm-remove')).toBeInViewport({ ratio: 0.99 })
      await expect(heading).toHaveText(translate('setlist.entry.confirmTitle', { title, n: 2 }))
      await expect(warning).toHaveText(copy('setlist.entry.confirmBody'))
      await expect(heading).toBeInViewport()
      expect(await header.evaluate((element) => element.clientHeight)).toBeGreaterThanOrEqual(56)
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      await page.keyboard.press('Shift+Tab')
      await expect(header).toBeFocused()
      await page.keyboard.press('End')
      await expect(warning).toBeInViewport()
      await expect
        .poll(() =>
          header.evaluate(
            (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        )
        .toBeLessThanOrEqual(1)
      await page.keyboard.press('Escape')
      await expect(remove).toBeFocused()
    })
  }

  test('#65 moving a row supersedes an older start confirmation without losing focus @webkit', async () => {
    const page = await offlineChecklist(['untimed', 'missing'], { touch: false })
    await page.goto(`${proxy.origin}${checkUrl}`)
    const rows = page.getByTestId('setlist-entry-row')
    const confirmation = page.getByTestId('confirm-start')
    await rows.first().getByTestId('entry-perform').click()
    await expect(confirmation).toBeFocused()
    await rows.first().getByTestId('entry-actions').click()
    await rows.first().getByTestId('entry-move-down').press('Enter')
    await expect(rows.last().getByTestId('entry-notes-preview')).toHaveText('Station 1')
    await expect(page.getByTestId('entry-change-status')).toHaveText(
      format('setlist.entry.moved', { title: 'untimed', from: 1, to: 2 }),
    )
    await expect(confirmation).toHaveCount(0)
    await expect(rows.last()).toBeFocused()
    await rows.last().getByTestId('entry-perform').click()
    await expect(confirmation).toHaveAccessibleName(format('setlist.check.start', { n: 2 }))
    await expect(confirmation).toBeFocused()
  })

  test('#65 an early drag render does not consume focus before the receipt @webkit', async () => {
    const page = await offlineChecklist(['untimed', 'untimed'], { touch: false })
    await page.goto(`${proxy.origin}${checkUrl}`)
    const rows = page.getByTestId('setlist-entry-row')
    const grip = rows.last().getByTestId('entry-actions')
    await grip.focus()
    await holdWriteReceipt(page)
    await grip.dragTo(rows.first())
    await expect(page.locator('html')).toHaveAttribute('data-receipt', 'held')
    await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText('Station 2')
    await expect(page.getByTestId('entry-change-status')).toBeEmpty()
    await page.evaluate(() => window.dispatchEvent(new Event('release-receipt')))
    await expect(page.getByTestId('entry-change-status')).not.toBeEmpty()
    await expect(rows.first()).toBeFocused()
  })

  test('#65 a second tab reorders via grip, invalidating consent, then deletes the list @webkit', async () => {
    const page = await offlineChecklist(['untimed', 'untimed'], { touch: false })
    await page.goto(`${proxy.origin}${checkUrl}`)
    const other = await page.context().newPage()
    await other.goto(page.url())
    const rows = page.getByTestId('setlist-entry-row')
    const others = other.getByTestId('setlist-entry-row')
    await rows.first().getByTestId('entry-actions').click()
    await rows.first().getByTestId('entry-remove').click()
    await expect(page.getByTestId('remove-entry-dialog')).toBeVisible()
    await others.first().getByTestId('entry-actions').dragTo(others.last())
    await expect(others.last().getByTestId('entry-notes-preview')).toHaveText('Station 1')
    await expect(rows.last().getByTestId('entry-notes-preview')).toHaveText('Station 1')
    await expect(page.getByTestId('remove-entry-dialog')).toHaveCount(0)
    await expect(page.getByTestId('entry-change-error')).toHaveText(t('setlist.entry.changed'))
    await expect(rows).toHaveCount(2)
    await rows.last().getByTestId('entry-remove').click()
    await other.getByTestId('setlist-more').click()
    await other.getByRole('menuitem', { name: t('setlist.delete') }).click()
    await other
      .getByTestId('confirm-dialog')
      .getByText(t('setlist.delete'), { exact: true })
      .click()
    await expect(page.getByTestId('remove-entry-dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: t('setlists.notFound') })).toBeFocused()
    await expect(page.getByTestId('entry-change-error')).toHaveText(t('setlist.entry.changed'))
  })

  // Delay only Dexie's cross-tab invalidation, not the winning write or the stale transaction.
  async function holdPeerChanges(other: Page) {
    await other.evaluate(() => {
      const send = Reflect.get(BroadcastChannel.prototype, 'postMessage')
      const delayed: (() => void)[] = []
      BroadcastChannel.prototype.postMessage = function (message: unknown) {
        const deliver = () => {
          send.call(this, message)
        }
        if (this.name === 'x-storagemutated-1') delayed.push(deliver)
        else deliver()
      }
      window.addEventListener(
        'release-change',
        () => {
          BroadcastChannel.prototype.postMessage = send
          for (const deliver of delayed) deliver()
        },
        { once: true },
      )
    })
    return () => other.evaluate(() => window.dispatchEvent(new Event('release-change')))
  }

  async function holdWriteReceipt(page: Page): Promise<void> {
    // Preserve both the real result and the real rejection, pausing only delivery to the view.
    await page.evaluate(() => {
      const locks = navigator.locks
      const original = locks.request.bind(locks)
      locks.request = new Proxy(original, {
        apply(request, manager: LockManager, args: Parameters<LockManager['request']>) {
          const receipt = request.apply(manager, args)
          if (args[0] !== 'alabaster-account' || args[1].mode !== 'shared') return receipt
          locks.request = original
          return receipt.finally(
            () =>
              new Promise<void>((resolve) => {
                window.addEventListener(
                  'release-receipt',
                  () => {
                    resolve()
                  },
                  { once: true },
                )
                document.documentElement.dataset.receipt = 'held'
              }),
          )
        },
      })
    })
  }

  async function deleteInOtherTab(other: Page, index: number | 'parent'): Promise<void> {
    if (index === 'parent') {
      await other.getByTestId('setlist-more').click()
      await other.getByRole('menuitem', { name: t('setlist.delete') }).click()
      await other
        .getByTestId('confirm-dialog')
        .getByText(t('setlist.delete'), { exact: true })
        .click()
      await expect(other).toHaveURL(`${proxy.origin}/setlists`)
      return
    }
    const peer = other.getByTestId('setlist-entry-row').nth(index)
    await peer.getByTestId('entry-actions').click()
    await peer.getByTestId('entry-remove').click()
    await other.getByTestId('entry-confirm-remove').click()
    await expect(other.getByTestId('entry-change-status')).not.toBeEmpty()
  }

  for (const action of ['move', 'remove', 'same index', 'new focus'] as const) {
    test(`#65 delayed peer reorder preserves focus after rejection: ${action} @webkit`, async () => {
      const page = await offlineChecklist(['untimed', 'untimed', 'untimed'], { touch: false })
      await page.goto(`${proxy.origin}${checkUrl}`)
      const other = await page.context().newPage()
      await other.goto(page.url())
      const rows = page.getByTestId('setlist-entry-row')
      const peer = other.getByTestId('setlist-entry-row')
      const middle = rows.nth(1)
      const id = await middle.getAttribute('data-entry-id')
      if (!id) throw new Error('Missing target occurrence')
      const target = page.locator(`[data-entry-id="${id}"]`)
      await target.getByTestId('entry-actions').click()
      const remove = target.getByTestId('entry-remove')
      if (action === 'remove') await remove.press('Enter')

      const release = await holdPeerChanges(other)
      await peer.nth(1).getByTestId('entry-actions').click()
      await peer.nth(1).getByTestId('entry-move-up').press('Enter')
      await expect(peer.first()).toHaveAttribute('data-entry-id', id)
      if (action === 'same index') {
        // ABC -> BAC -> CBA: Vue can reinsert B even though it ends up in the middle.
        await peer.last().getByTestId('entry-actions').dragTo(peer.first())
        await expect(peer.nth(1)).toHaveAttribute('data-entry-id', id)
      }
      await expect(middle).toHaveAttribute('data-entry-id', id)
      if (action === 'remove') await page.getByTestId('entry-confirm-remove').press('Enter')
      else await target.getByTestId('entry-move-down').press('Enter')
      await expect(page.getByTestId('entry-change-error')).toHaveText(t('setlist.entry.changed'))
      const restored = action === 'remove' ? remove : target
      await expect(restored).toBeFocused()
      const add = page.getByTestId('add-song-to-setlist')
      if (action === 'new focus') await add.focus()
      await release()

      await expect(rows.getByTestId('entry-notes-preview')).toHaveText(
        action === 'same index'
          ? ['Station 3', 'Station 2', 'Station 1']
          : ['Station 2', 'Station 1', 'Station 3'],
      )
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      await expect(action === 'new focus' ? add : restored).toBeFocused()
    })
  }

  for (const timing of ['receipt first', 'deletion first', 'new focus', 'parent'] as const) {
    test(`#65 concurrent deletion during a rejected move: ${timing} @webkit`, async () => {
      const page = await offlineChecklist(['untimed', 'untimed', 'untimed'], { touch: false })
      await page.goto(`${proxy.origin}${checkUrl}`)
      const other = await page.context().newPage()
      await other.goto(page.url())
      const rows = page.getByTestId('setlist-entry-row')
      const index = timing === 'deletion first' ? 2 : 1
      const target = rows.nth(index)
      await target.getByTestId('entry-actions').click()
      const move = target.getByTestId(index === 2 ? 'entry-move-up' : 'entry-move-down')
      await move.focus()
      const release = await holdPeerChanges(other)
      await deleteInOtherTab(other, timing === 'parent' ? 'parent' : index)
      await expect(rows).toHaveCount(3)
      const error = page.getByTestId('entry-change-error')
      const add = page.getByTestId('add-song-to-setlist')
      if (timing === 'deletion first') {
        await holdWriteReceipt(page)
        await move.press('Enter')
        await expect(page.locator('html')).toHaveAttribute('data-receipt', 'held')
        await release()
        await expect(rows).toHaveCount(2)
        await expect(error).toBeEmpty()
        await page.evaluate(() => window.dispatchEvent(new Event('release-receipt')))
      } else {
        await move.press('Enter')
        await expect(error).toHaveText(t('setlist.entry.changed'))
        await expect(target).toBeFocused()
        if (timing === 'new focus') await add.focus()
        await release()
      }
      await expect(rows).toHaveCount(timing === 'parent' ? 0 : 2)
      await expect(error).toHaveText(t('setlist.entry.changed'))
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      if (timing === 'parent') {
        await expect(page.getByRole('heading', { name: t('setlists.notFound') })).toBeFocused()
      } else if (timing === 'new focus') {
        await expect(add).toBeFocused()
      } else {
        await expect(rows.last().getByTestId('entry-notes-preview')).toHaveText(
          index === 2 ? 'Station 2' : 'Station 3',
        )
        await expect(rows.last()).toBeFocused()
      }
    })
  }

  test('#65 move announces the committed title after a same-ID replacement @webkit', async () => {
    const page = await offlineChecklist(['missing', 'untimed'], { touch: false })
    await page.goto(`${proxy.origin}${checkUrl}`)
    const rows = page.getByTestId('setlist-entry-row')
    const id = await rows.first().getAttribute('data-entry-id')
    await rows.first().getByTestId('entry-actions').click()
    const other = await page.context().newPage()
    await other.goto(page.url())
    const peer = other.getByTestId('setlist-entry-row').first()
    const release = await holdPeerChanges(other)
    await peer.getByTestId('entry-pick-another').click()
    await other
      .getByTestId('song-picker-row')
      .filter({ hasText: 'untimed' })
      .getByTestId('song-picker-select')
      .click()
    await expect(peer.getByTestId('entry-title')).toHaveText('untimed')
    await expect(peer).toHaveAttribute('data-entry-id', id ?? '')
    await expect(rows.first().getByTestId('entry-title')).toHaveText('missing')
    await rows.first().getByTestId('entry-move-down').press('Enter')
    await expect(page.getByTestId('entry-change-status')).toHaveText(
      format('setlist.entry.moved', { title: 'untimed', from: 1, to: 2 }),
    )
    await release()
    await expect(rows.last()).toHaveAttribute('data-entry-id', id ?? '')
    await expect(rows.last().getByTestId('entry-title')).toHaveText('untimed')
    await expect(rows.last().getByTestId('entry-notes-preview')).toHaveText('Station 1')
    await expect(rows.last()).toBeFocused()
  })

  for (const scenario of ['neighbor', 'empty', 'parent', 'new focus'] as const) {
    test(`#65 rejected removal before the winning tab's update: ${scenario} @webkit`, async () => {
      const page = await offlineChecklist(
        scenario === 'empty' ? ['untimed'] : ['untimed', 'untimed'],
        { touch: false },
      )
      await page.goto(`${proxy.origin}${checkUrl}`)
      const other = await page.context().newPage()
      await other.goto(page.url())
      const rows = page.getByTestId('setlist-entry-row')
      await rows.first().getByTestId('entry-actions').click()
      const remove = rows.first().getByTestId('entry-remove')
      await remove.click()
      const release = await holdPeerChanges(other)
      await deleteInOtherTab(other, scenario === 'parent' ? 'parent' : 0)
      await page.getByTestId('entry-confirm-remove').click()
      await expect(page.getByTestId('entry-change-error')).toHaveText(t('setlist.entry.changed'))
      await expect(remove).toBeFocused()
      await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText('Station 1')
      const add = page.getByTestId('add-song-to-setlist')
      if (scenario === 'new focus') await add.focus()
      await release()
      await expect(rows).toHaveCount(scenario === 'parent' || scenario === 'empty' ? 0 : 1)
      await expect(page.getByTestId('entry-change-status')).toBeEmpty()
      if (scenario === 'parent') {
        await expect(page.getByRole('heading', { name: t('setlists.notFound') })).toBeFocused()
      } else if (scenario === 'neighbor') {
        await expect(rows.first().getByTestId('entry-notes-preview')).toHaveText('Station 2')
        await expect(rows.first()).toBeFocused()
      } else {
        await expect(add).toBeFocused()
      }
    })
  }

  test('#65 a live deletion before its receipt cannot cancel our own confirmation @webkit', async () => {
    const page = await offlineChecklist(['missing', 'untimed'])
    await page.goto(`${proxy.origin}${checkUrl}`)
    const rows = page.getByTestId('setlist-entry-row')
    await rows.first().getByTestId('entry-actions').tap()
    await rows.first().getByTestId('entry-remove').tap()
    await holdWriteReceipt(page)
    await page.getByTestId('entry-confirm-remove').tap()
    await expect(page.locator('html')).toHaveAttribute('data-receipt', 'held')
    await expect(rows).toHaveCount(1)
    await expect(page.getByTestId('entry-confirm-remove')).toBeDisabled()
    await expect(page.getByTestId('entry-change-error')).toBeEmpty()
    await expect(page.getByTestId('entry-change-status')).toBeEmpty()
    await page.evaluate(() => window.dispatchEvent(new Event('release-receipt')))
    await expect(page.getByTestId('entry-change-status')).toHaveText(
      format('setlist.entry.removed', { title: 'missing', n: 1 }),
    )
    await expect(rows.first()).toBeFocused()
    await expect(page.getByTestId('entry-change-error')).toBeEmpty()
  })

  test('#65 Back hands removal focus to #45 draft recovery without deleting @webkit', async () => {
    const page = await offlineChecklist(['untimed', 'untimed'])
    await page.getByRole('link', { name: new RegExp(checkName) }).click()
    const rows = page.getByTestId('setlist-entry-row')
    const input = rows.first().getByTestId('entry-notes-input')
    await rows.first().getByTestId('entry-expand').tap()
    await failNextNoteWrite(page)
    await input.fill('Keep inspection details')
    await expect(rows.first().getByTestId('entry-save-notes')).toHaveText(t('action.tryAgain'))
    await rows.first().getByTestId('entry-actions').tap()
    await expect(rows.first().getByTestId('entry-remove')).toBeDisabled()
    await rows.last().getByTestId('entry-actions').tap()
    await rows.last().getByTestId('entry-remove').tap()
    await expect(page.getByTestId('remove-entry-dialog')).toBeVisible()
    await page.goBack()
    await expect(page.getByTestId('leave-notes')).toBeVisible()
    await expect(page.getByTestId('remove-entry-dialog')).toHaveCount(0)
    await page.getByTestId('leave-notes').getByText(t('setlist.notes.stay')).tap()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Keep inspection details')
    await expect(rows).toHaveCount(2)
    await expect(page.getByTestId('entry-change-error')).toBeEmpty()
  })

  async function swipeChecklist(page: Page, full: boolean): Promise<void> {
    const row = page.getByTestId('setlist-row').filter({ hasText: checkName })
    const foreground = row.getByTestId('swipe-foreground')
    await foreground.scrollIntoViewIfNeeded()
    await foreground.evaluate((element, long) => {
      const box = element.getBoundingClientRect()
      const dispatch = (type: string, distance: number) =>
        element.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerType: 'touch',
            isPrimary: true,
            pointerId: 1,
            clientX: box.x + 48 + distance,
            clientY: box.y + box.height / 2,
          }),
        )
      dispatch('pointerdown', 0)
      dispatch('pointermove', 45)
      dispatch('pointermove', long ? 295 : 98)
      dispatch('pointerup', long ? 295 : 98)
    }, full)
    if (!full) await row.getByTestId('setlist-swipe-perform').click()
  }

  test('#63 offline quick start shows the missing opener before stage and keeps every slot @webkit', async () => {
    const page = await offlineChecklist(['missing', 'timed', 'untimed'])
    const requests: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/')) requests.push(path)
    })
    const row = page.getByTestId('setlist-row').filter({ hasText: checkName })
    await row.getByTestId('setlist-quick-perform').click()
    await expect(page).toHaveURL(`${proxy.origin}${checkUrl}`)
    const check = page.getByTestId('setlist-check')
    await expect(check).toContainText(format('setlist.check.local', { usable: 2, total: 3 }))
    await expect(check).toContainText(format('setlist.check.unknown', { count: 2 }))
    await expect(check).toContainText(t('setlist.check.opener'))
    await expect(page.getByTestId('setlist-runtime')).toHaveText(
      format('setlist.runtime.partial', { duration: '1:05', timed: 1, total: 3 }),
    )
    const rows = page.getByTestId('setlist-entry-row')
    await check.locator('summary').click()
    await check.getByRole('button', { name: /Song 1/ }).click()
    await expect(rows.first()).toBeFocused()
    await expect(rows.first().getByTestId('entry-pick-another')).toBeEnabled()
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('confirm-start')).toBeFocused()
    await page.getByRole('button', { name: format('setlist.check.start', { n: 1 }) }).click()
    await expect(page.getByTestId('perf-missing-entry')).toBeVisible()
    await expect(page.getByTestId('perf-position')).toHaveText(
      format('perform.position', { current: 1, total: 3 }),
    )
    for (const position of [2, 3]) {
      await page.getByTestId('perf-next-song').click()
      await expect(page.getByTestId('perf-entry-notes')).toHaveText(`Station ${position}`)
      await expect(check).toHaveCount(0)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    expect(requests).toEqual([])
  })

  test('#63 offline swipe reviews a missing middle and keeps a selected repeated entry and note @webkit', async () => {
    const page = await offlineChecklist(['timed', 'missing', 'timed'])
    await swipeChecklist(page, true)
    await expect(page.getByTestId('setlist-check')).toContainText(t('setlist.check.order'))
    const last = page.getByTestId('setlist-entry-row').last()
    await last.getByTestId('entry-expand').click()
    await last.getByTestId('entry-notes-input').fill('Inspect stairs')
    await last.getByTestId('entry-perform').click()
    const confirm = page.getByTestId('confirm-start')
    await expect(confirm).toBeFocused()
    await confirm.getByText(t('action.cancel')).click()
    await expect(last.getByTestId('entry-perform')).toBeFocused()
    await last.getByTestId('entry-perform').click()
    await confirm.getByText(format('setlist.check.start', { n: 3 })).click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Inspect stairs')
    await page.getByTestId('perf-prev-song').click()
    await expect(page.getByTestId('perf-missing-entry')).toBeVisible()
    await page.getByTestId('perf-prev-song').click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Station 1')
  })

  test('#63 offline swipe button guides repair when nothing is available @webkit', async () => {
    const page = await offlineChecklist(['missing', 'missing'])
    await swipeChecklist(page, false)
    const check = page.getByTestId('setlist-check')
    await expect(check).toContainText(t('setlist.check.none'))
    await expect(page.getByTestId('start-performance')).toBeDisabled()
    await expect(page.getByTestId('entry-perform')).toHaveCount(0)
    await expect(page.getByTestId('setlist-runtime')).toHaveCount(0)
    await check.locator('summary').click()
    await check.locator('details button').last().click()
    const row = page.getByTestId('setlist-entry-row').last()
    await expect(row).toBeFocused()
    await row.getByTestId('entry-pick-another').click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('#63 offline archived items are usable; restoring re-enables a direct launch @webkit', async () => {
    const page = await offlineChecklist(['archived', 'timed'])
    const row = page.getByTestId('setlist-row').filter({ hasText: checkName })
    await row.getByTestId('setlist-quick-perform').click()
    await expect(page.getByTestId('setlist-check')).toContainText(
      format('setlist.check.archived', { count: 1 }),
    )
    await page.getByTestId('start-performance').click()
    await page
      .getByTestId('confirm-start')
      .getByText(format('setlist.check.start', { n: 1 }))
      .click()
    await expect(page.getByTestId('perf-archived-badge')).toBeVisible()
    await page.getByTestId('perf-exit').click()
    await page.getByTestId('entry-restore-song').click()
    await expect(page.getByTestId('entry-archived-notice')).toHaveCount(0)
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await row.getByTestId('setlist-quick-perform').click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Station 1')
    await page.getByTestId('perf-exit').click()
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await swipeChecklist(page, true)
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Station 1')
  })

  test('#63 Spanish repair links fit a narrow offline screen and focus the affected row @webkit', async () => {
    const page = await offlineChecklist(['timed', 'archived', 'missing'])
    await page
      .getByRole('link', { name: t('nav.settings') })
      .first()
      .click()
    await page.getByTestId('settings-language-es').click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await page.goto(`${proxy.origin}${checkUrl}`)
    const check = page.getByTestId('setlist-check')
    await expect(check).toContainText(formatEs('setlist.check.local', { usable: 2, total: 3 }))
    await expect(check).toContainText(tEs('setlist.check.order'))
    await check.getByText(tEs('setlist.check.review')).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousAxeViolations(page, 'setlist-check-es')).toEqual([])
    await check.locator('details button').last().click()
    const row = page.getByTestId('setlist-entry-row').last()
    await expect(row).toBeFocused()
    await expect(row.getByTestId('entry-pick-another')).toBeInViewport({ ratio: 1 })
  })

  test('#63 checks committed removal despite a delayed observer and preserves the failed draft @webkit', async () => {
    const page = await offlineChecklist(['timed', 'timed'])
    await page.goto(`${proxy.origin}${checkUrl}`)
    const rows = page.getByTestId('setlist-entry-row')
    await rows.first().getByTestId('entry-expand').click()
    await failNextNoteWrite(page)
    const input = rows.first().getByTestId('entry-notes-input')
    await input.fill('Keep this draft')
    await rows.last().getByTestId('entry-perform').click()
    const dialog = page.getByTestId('leave-notes')
    await expect(dialog).toBeVisible()
    // Native IDB commits without notifying Dexie liveQuery, reproducing observer lag.
    await page.evaluate(
      async ({ name, id }) => {
        if (!id) throw new Error('No selected entry')
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(name)
          request.onerror = () => {
            reject(request.error ?? new Error('open'))
          }
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('setlistEntries', 'readwrite')
            tx.objectStore('setlistEntries').delete(id)
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onabort = () => {
              reject(tx.error ?? new Error('remove'))
            }
          }
        })
      },
      {
        name: `alabaster-library-${ALICE_LIBRARY}`,
        id: await rows.last().getAttribute('data-entry-id'),
      },
    )
    await expect(rows).toHaveCount(2)
    await dialog.getByText(t('setlist.notes.discardLeave')).click()
    await expect(page.getByTestId('launch-notice')).toHaveText(t('setlist.check.changed'))
    await expect(page.getByTestId('launch-notice')).toBeFocused()
    await expect(input).toHaveValue('Keep this draft')
    await expect(input).toBeEditable()
    await expect(page).toHaveURL(`${proxy.origin}${checkUrl}`)
  })

  test('#63 immediate offline launch accepts the selected alternative queued behind notes @webkit', async () => {
    const page = await offlineChecklist(['timed'])
    await page.goto(`${proxy.origin}${checkUrl}`)
    await page.getByTestId('entry-expand').click()
    await holdNoteWrite(page)
    await page.getByTestId('entry-notes-input').fill('Inspect landing')
    await expect(page.getByTestId('entry-notes-status')).toHaveText(t('save.saving'))
    await page.getByTestId('entry-arrangement-select').selectOption({ label: 'Alternate' })
    await page.getByTestId('start-performance').click()
    await page.evaluate(() => window.dispatchEvent(new Event('release-write')))
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Inspect landing')
    await expect(page.getByTestId('performance-view')).toContainText('Inspect lights')
  })

  test('#45 edits made during a late save survive an immediate override and stage entry', async () => {
    const page = await openOfflineSetlist()
    const first = page.getByTestId('setlist-entry-row').first()
    await first.getByTestId('entry-expand').click()
    await holdNoteWrite(page)
    const input = first.getByTestId('entry-notes-input')
    await input.fill('Earlier')
    await expect(first.getByTestId('entry-notes-status')).toHaveText(t('save.saving'))
    await input.fill('Latest')
    await first.getByTestId('entry-capo-fret-1').click()
    await expect(input).toBeEditable()
    await page.getByTestId('start-performance').click()
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event('release-write')))
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Latest')
    await expect(page).toHaveURL(/\/perform\/setlist\//)
    await page.getByTestId('perf-exit').click()
    await expect(first.getByTestId('entry-capo-badge')).toBeVisible()
    await expect(first.getByTestId('entry-notes-preview')).toHaveText('Latest')
  })

  async function openWithHistory(): Promise<Page> {
    session = await launch(profile)
    const { page, context } = session
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)
    await page
      .getByTestId('sidebar')
      .getByRole('link', { name: t('nav.setlists') })
      .click()
    await page.getByTestId('setlist-row').first().locator('a').first().click()
    await page.getByTestId('entry-expand').first().click()
    return page
  }

  test('#45 overlapping Back movements during a save reach the latest destination', async () => {
    const page = await openWithHistory()
    await holdNoteWrite(page)
    await page.getByTestId('entry-notes-input').fill('Before back')
    await page.goBack()
    await expect(page.getByTestId('entry-notes-input')).not.toBeEditable()
    await page.goBack()
    await page.evaluate(() => window.dispatchEvent(new Event('release-write')))
    await expect(page.getByTestId('song-count')).toBeVisible()
    await expect(page).toHaveURL(/\/library$/)
    await page.goForward()
    await expect(page.getByTestId('setlist-count')).toBeVisible()
    await page.goForward()
    await expect(page.getByTestId('entry-notes-preview').first()).toHaveText('Before back')
  })

  test('#45 overlapping Back during a leave decision restores history on Stay and honors Discard', async () => {
    const page = await openWithHistory()
    const original = page.url()
    const dialog = page.getByTestId('leave-notes')
    await failNextNoteWrite(page)
    await page.getByTestId('entry-notes-input').fill('Keep on screen')
    await page.goBack()
    await expect(dialog).toBeVisible()
    await page.goBack()
    await dialog.getByText(t('setlist.notes.stay')).click()
    await expect(page).toHaveURL(original)
    await expect(page.getByTestId('entry-notes-input')).toHaveValue('Keep on screen')
    await expect(page.getByTestId('entry-notes-input')).toBeEditable()
    await page.getByTestId('start-performance').click()
    await expect(dialog).toBeVisible()
    await page.goBack()
    await dialog.getByText(t('setlist.notes.discardLeave')).click()
    await expect(page).toHaveURL(/\/setlists$/)
    await expect(page.getByTestId('setlist-count')).toBeVisible()
  })

  test('#45 returning with Forward cancels the leave dialog and preserves the next Back', async () => {
    const page = await openWithHistory()
    const original = page.url()
    const dialog = page.getByTestId('leave-notes')
    const input = page.getByTestId('entry-notes-input')
    await failNextNoteWrite(page)
    await input.fill('Check the window')
    await page.goBack()
    await expect(dialog).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(original)
    await expect(dialog).toHaveCount(0)
    await expect(input).toBeEditable()
    await expect(input).toHaveValue('Check the window')
    await page.goBack()
    await expect(dialog).toBeVisible()
    await dialog.getByText(t('setlist.notes.stay')).click()
    await expect(page).toHaveURL(original)
    await page.getByTestId('entry-save-notes').click()
    await expect(page.getByTestId('entry-notes-preview').first()).toHaveText('Check the window')
    await page.goBack()
    await expect(page).toHaveURL(/\/setlists$/)
    await expect(page.getByTestId('setlist-count')).toBeVisible()
  })

  test('#45 Forward during a held Back stops a late failure from reopening the dialog', async () => {
    const page = await openWithHistory()
    const original = page.url()
    const input = page.getByTestId('entry-notes-input')
    await holdNoteWrite(page)
    await failNextNoteWrite(page)
    await input.fill('Check the lights')
    await page.goBack()
    await expect(input).not.toBeEditable()
    await page.goForward()
    await expect(page).toHaveURL(original)
    await expect(input).toBeEditable()
    await page.evaluate(() => window.dispatchEvent(new Event('release-write')))
    await expect(page.getByTestId('entry-notes-status').first()).toHaveText(t('setlist.notes.full'))
    await expect(page.getByTestId('leave-notes')).toHaveCount(0)
    await expect(input).toHaveValue('Check the lights')
    await page.goBack()
    const dialog = page.getByTestId('leave-notes')
    await dialog.getByText(t('setlist.notes.retryLeave')).click()
    await expect(page.getByTestId('setlist-count')).toBeVisible()
    await expect(page).toHaveURL(/\/setlists$/)
  })

  for (const link of ['entry-perform', 'start-performance']) {
    test(`#45 ${link} after a pending Back preserves the original history slot`, async () => {
      const page = await openWithHistory()
      const original = page.url()
      const input = page.getByTestId('entry-notes-input')
      await holdNoteWrite(page)
      await input.fill('Close the window')
      await page.goBack()
      await expect(input).not.toBeEditable()
      await page.getByTestId(link).first().click()
      await page.evaluate(() => window.dispatchEvent(new Event('release-write')))
      await expect(page.getByTestId('perf-entry-notes')).toHaveText('Close the window')
      await page.goBack()
      // The row link pushes; the header link replaces the detail page.
      if (link === 'entry-perform') {
        await expect(page).toHaveURL(original)
        await expect(page.getByTestId('entry-notes-preview').first()).toHaveText('Close the window')
        await page.goBack()
      }
      await expect(page).toHaveURL(/\/setlists$/)
      await expect(page.getByTestId('setlist-count')).toBeVisible()
    })
  }

  test('#45 Back finishes active input composition before deciding whether to leave', async () => {
    const page = await openWithHistory()
    const input = page.getByTestId('entry-notes-input')
    await input.focus()
    await input.evaluate((node: HTMLTextAreaElement) => {
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      node.value = 'Check the doors'
      node.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
    })
    await page.goBack()
    await expect(page.getByTestId('setlist-count')).toBeVisible()
    await expect(page.getByTestId('leave-notes')).toHaveCount(0)
    await page.goForward()
    await expect(page.getByTestId('entry-notes-preview').first()).toHaveText('Check the doors')
  })

  test('#45 failed writes keep collapsed text, block snapshots, and allow stay, retry or discard', async () => {
    const page = await openOfflineSetlist()
    const first = page.getByTestId('setlist-entry-row').first()
    const input = first.getByTestId('entry-notes-input')
    const dialog = page.getByTestId('leave-notes')
    await first.getByTestId('entry-expand').click()
    await failNextNoteWrite(page)
    await input.fill('Pending text')
    await first.getByTestId('entry-expand').click()
    await page.getByTestId('start-performance').click()
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('performance-view')).toHaveCount(0)
    await dialog.getByText(t('setlist.notes.stay')).click()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Pending text')
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.duplicate') }).click()
    await expect(page.getByText(t('setlist.notes.review'))).toBeVisible()
    expect((await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))?.counts.setlists).toBe(
      3,
    )
    await first.getByTestId('entry-save-notes').click()
    await expect(first.getByTestId('entry-notes-preview')).toHaveText('Pending text')
    await expect(page.getByText(t('setlist.notes.review'))).toHaveCount(0)
    await failNextNoteWrite(page)
    await input.fill('Retry this note')
    await page.getByTestId('start-performance').click()
    await failNextNoteWrite(page)
    await dialog.getByText(t('setlist.notes.retryLeave')).click()
    await expect(dialog.getByRole('alert')).toHaveText(t('setlist.notes.review'))
    await dialog.getByText(t('setlist.notes.retryLeave')).click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Retry this note')
    await expect(dialog).toHaveCount(0)
    await page.getByTestId('perf-exit').click()
    await first.getByTestId('entry-expand').click()
    await failNextNoteWrite(page)
    await input.fill('Discard this')
    await page.getByTestId('start-performance').click()
    await dialog.getByText(t('setlist.notes.discardLeave')).click()
    await expect(page.getByTestId('perf-entry-notes')).toHaveText('Retry this note')
  })

  test('#45 conflicting tab changes stay reviewable even after entry and setlist deletion', async () => {
    const page = await openOfflineSetlist()
    const other = await page.context().newPage()
    await other.goto(page.url())
    const rows = page.getByTestId('setlist-entry-row')
    const otherRows = other.getByTestId('setlist-entry-row')
    await rows.first().getByTestId('entry-expand').click()
    await otherRows.first().getByTestId('entry-expand').click()
    await failNextNoteWrite(page)
    await rows.first().getByTestId('entry-notes-input').fill('Here')
    await expect(rows.first().getByTestId('entry-save-notes')).toHaveText(t('action.tryAgain'))
    await otherRows.first().getByTestId('entry-notes-input').fill('Elsewhere')
    await expect(rows.first().getByTestId('entry-notes-conflict')).toContainText('Elsewhere')
    await expect(rows.first().getByTestId('entry-notes-input')).toHaveValue('Here')
    await rows.first().getByText(t('setlist.notes.replace')).click()
    await expect(otherRows.first().getByTestId('entry-notes-preview')).toHaveText('Here')
    await failNextNoteWrite(page)
    await rows.first().getByTestId('entry-notes-input').fill('Copy before leaving')
    await expect(rows.first().getByTestId('entry-save-notes')).toHaveText(t('action.tryAgain'))
    await otherRows.first().getByTestId('entry-actions').click()
    await otherRows.first().getByTestId('entry-remove').click()
    await other.getByTestId('entry-confirm-remove').click()
    await expect(page.getByTestId('orphan-notes')).toContainText('Copy before leaving')
    await other.getByTestId('setlist-more').click()
    await other.getByRole('menuitem', { name: t('setlist.delete') }).click()
    await other
      .getByTestId('confirm-dialog')
      .getByText(t('setlist.delete'), { exact: true })
      .click()
    await expect(rows).toHaveCount(0)
    await expect(page.getByTestId('orphan-notes')).toContainText('Copy before leaving')
    await page
      .getByRole('link', { name: t('setlists.backToList') })
      .first()
      .click()
    await page.getByTestId('leave-notes').getByText(t('setlist.notes.stay')).click()
    await page
      .getByTestId('orphan-notes')
      .getByRole('button', { name: t('action.discard') })
      .click()
    await expect(page.getByTestId('orphan-notes')).toHaveCount(0)
  })

  test('#45 snapshot actions include the latest offline notes', async () => {
    const page = await openOfflineSetlist()
    const first = page.getByTestId('setlist-entry-row').first()
    await first.getByTestId('entry-expand').click()
    await first.getByTestId('entry-notes-input').fill('For the file')
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.exportBundle') }).click()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: t('export.save') }).click()
    const zip = await JSZip.loadAsync(await readFile(await (await downloading).path()))
    const manifest = await zip.file('setlist.json')?.async('string')
    expect(JSON.parse(manifest ?? '{}')).toMatchObject({ entries: [{ notes: 'For the file' }, {}] })
    await first.getByTestId('entry-notes-input').fill('For the copy')
    const original = page.url()
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.duplicate') }).click()
    await expect(page).not.toHaveURL(original)
    await expect(first.getByTestId('entry-notes-preview')).toHaveText('For the copy')
  })

  test('1. offline setlist CRUD, duplicate song overrides, reorder, SET-04 resolution, and SET-05 ZIP round-trip', async () => {
    // Enroll online, then switch completely offline
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    // The seeded entries are keyless. Use a known, keyed record for the effective-key assertion.
    await session.context.setOffline(true)
    const title = 'Inspection schedule'
    await session.page.getByRole('link', { name: t('action.newSong') }).click()
    await session.page.locator('input[name="title"]').fill(title)
    await session.page.locator('select[name="key"]').selectOption('G')
    await session.page.getByRole('button', { name: t('action.save') }).click()
    await expect(session.page.getByRole('heading', { name: title })).toBeVisible()
    const arrangementId = await session.page
      .getByTestId('edit-chart')
      .evaluate((link) => new URL((link as HTMLAnchorElement).href).searchParams.get('arrangement'))
    if (!arrangementId) throw new Error('No created arrangement')
    const originalArrRecord = await readDatabase(
      session.page,
      `alabaster-library-${ALICE_LIBRARY}`,
      { store: 'arrangements', key: arrangementId },
    )
    const originalSource = (originalArrRecord?.record as { source?: string } | undefined)?.source
    expect(originalSource).toBeTruthy()
    await session.close()

    session = await launch(profile, { offline: true })
    const { page } = session
    await page.goto(`${proxy.origin}/setlists`)
    await expect(page.getByTestId('setlist-count')).toHaveText(
      format('setlists.count.other', { count: 3 }),
    )

    // Verify seeded SET-04 missing arrangement displays COPY.md notice without silent deletion
    await page.getByTestId('setlist-row').last().locator('a').first().click()
    await expect(page.getByTestId('entry-missing-notice')).toBeVisible()
    await expect(page.getByTestId('entry-pick-another')).toBeVisible()

    // Create a new setlist offline with date & notes
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('Sunday Morning')
    await page.getByTestId('setlist-date-input').fill('2026-12-20')
    await page.getByTestId('setlist-notes-input').fill('Keep transitions calm')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sunday Morning')
    await expect(page.getByTestId('setlist-date')).toHaveAttribute('datetime', '2026-12-20')
    await expect(page.getByTestId('setlist-date')).toContainText('2026')
    await expect(page.getByTestId('setlist-notes')).toContainText('Keep transitions calm')

    // Add the SAME song twice (SET-02) with independent key/capo/notes overrides (SET-03)
    await page.getByTestId('add-song-to-setlist').click()
    await page.getByTestId('song-picker-search').fill(title)
    await expect(page.getByTestId('song-picker-row')).toHaveCount(1)
    await expect(page.getByTestId('song-picker-row').first()).toBeVisible()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)

    const firstRow = page.getByTestId('setlist-entry-row').nth(0)
    await expect(firstRow.getByTestId('entry-title')).toHaveText(title)
    await expect(firstRow.getByTestId('entry-key-badge')).toHaveText('G')
    await firstRow.getByTestId('entry-expand').click()
    await firstRow.getByTestId('entry-key-letter-A').click()
    await expect(firstRow.getByTestId('entry-key-badge')).toHaveText('A')
    await firstRow.getByTestId('entry-capo-fret-2').click()
    await expect(firstRow.getByTestId('entry-capo-badge')).toHaveText('Capo 2 (G)')
    await expect(firstRow.getByTestId('entry-override-note')).toHaveText(t('setlist.overrideNote'))
    await firstRow.getByTestId('entry-notes-input').fill('Acoustic opener')
    await firstRow.getByTestId('entry-save-notes').click()

    // Reorder entries using touch-accessible Move Down button
    await firstRow.getByTestId('entry-actions').click()
    await firstRow.getByTestId('entry-move-down').click()
    await expect(
      page.getByTestId('setlist-entry-row').nth(1).getByTestId('entry-key-badge'),
    ).toHaveText('A')

    // Canonical arrangement stays completely untouched
    const afterOverrideArr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: arrangementId,
    })
    expect((afterOverrideArr?.record as { source?: string } | undefined)?.source).toBe(
      originalSource,
    )

    // Export portable setlist bundle (.zip) offline and import it back (SET-05)
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.exportBundle') }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: t('export.save') }).click()
    const download = await downloadPromise
    const zipPath = await download.path()
    expect(zipPath).toBeTruthy()
    const zipBytes = await readFile(zipPath)

    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('import-setlist').click()
    await page.getByTestId('setlist-import-input').setInputFiles({
      name: 'sunday-morning-setlist.zip',
      mimeType: 'application/zip',
      buffer: zipBytes,
    })
    await expect(page.getByTestId('setlist-import-preview')).toBeVisible()
    await page.getByTestId('setlist-import-confirm').click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Sunday Morning')
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)
    expect(await session.violations()).toEqual([])
  })

  test('2. offline Performance Mode: display prefs, transposition + Save as New, auto-scroll, simulated Wake Lock failure/reacquire, zero API requests, light+dark axe', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    const beforeSong1Arr = await readDatabase(session.page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    const canonicalSource = (beforeSong1Arr?.record as { source?: string } | undefined)?.source
    await session.close()

    // Launch offline with simulated Wake Lock that fails while __wakeLockFail is true, then succeeds on visibility return
    session = await launch(profile, { offline: true })
    const { page, context } = session
    await context.addInitScript(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = true
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: () => {
            if ((window as unknown as { __wakeLockFail?: boolean }).__wakeLockFail === true) {
              return Promise.reject(new Error('Simulated low-power denial'))
            }
            return Promise.resolve({
              released: false,
              release: () => Promise.resolve(),
              addEventListener: () => undefined,
              removeEventListener: () => undefined,
            })
          },
        },
      })
    })

    const apiRequests: string[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests.push(req.url())
    })

    // Direct cold URL launch into Performance Mode for Alice's first seeded setlist
    await page.goto(`${proxy.origin}/perform/setlist/70000001-0000-4000-8000-000000000001`)
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await expect(page.getByTestId('sidebar')).toHaveCount(0)
    await expect(page.getByTestId('tab-bar')).toHaveCount(0)
    await expect(page.getByTestId('chart')).toBeVisible()

    // Simulated Wake Lock failure displays COPY.md banner; visibility return reacquires cleanly
    await expect(page.getByTestId('wake-lock-banner')).toContainText(
      t('perform.wakeLockUnavailable'),
    )
    await page.evaluate(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = false
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('wake-lock-banner')).toHaveCount(0)

    // Navigate Next / Previous song & Song Jump
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')
    await page.getByTestId('perf-next-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('2 of 2')
    await page.getByTestId('perf-prev-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')

    // Adjust Display Preferences: larger font, Dark + High Contrast theme, Lyrics only -> check dark popover axe
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-font-increase').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-perf-contrast', 'high')
    // Dark high-contrast axe check WITH portaled popover open!
    expect(await seriousAxeViolations(page, 'perf-dark-dialog')).toEqual([])
    await page.getByTestId('perf-mode-lyrics').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByTestId('chart-chord')).toHaveCount(0)

    // Reload offline -> display preferences persist!
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')

    // Switch back to chords and switch to Scroll mode to test continuous auto-scroll controls
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-mode-chords').click()
    await page.getByTestId('perf-layout-scroll').click()

    await page.getByTestId('perf-tab-chart').click()
    // Seeded song is keyless -> Save to This Setlist Entry is hidden per PLAN.md §4.
    await expect(page.getByTestId('perf-apply-setlist')).toHaveCount(0)
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-save-as-new').click()
    await page.getByTestId('perf-new-arr-name').fill('Performance Copy')
    await page.getByTestId('perf-save-transposed-confirm').click()
    await expect(page.getByTestId('perf-save-transposed-dialog')).toHaveCount(0)

    // Auto-scroll start, manual wheel pause, and reset
    await page.getByTestId('perf-autoscroll-toggle').click()
    await page.getByTestId('perf-scroll-area').dispatchEvent('wheel')
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await page.getByTestId('perf-autoscroll-reset').click()

    // Original arrangement untouched and zero API requests ever fired during performance
    const afterSong1Arr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterSong1Arr?.record as { source?: string } | undefined)?.source).toBe(canonicalSource)
    expect(apiRequests).toEqual([])
    expect(await session.violations()).toEqual([])
  })

  test('2b. Slice E1 offline stage performance: chord popover, Next Up, section drawer, 15%-overlap page turn + e.repeat, HID pedals, per-song zoom/speed & duration runtime @webkit', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    await session.close()

    session = await launch(profile, {
      offline: true,
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page } = session

    // Paste two multi-section songs with {duration}, {key}, {tempo} offline via Import Charts
    const fillerLines = Array.from(
      { length: 14 },
      (_, i) => `[G]Verse lyric line ${i + 1} [C]with chords`,
    ).join('\n')
    const songOneChart = [
      '{title: Stage Opener}',
      '{key: G}',
      '{tempo: 78}',
      '{duration: 3:00}',
      '{sov: Verse 1}',
      '[G/B]Grace [C]and peace [Weird99]forever',
      fillerLines,
      '{eov}',
      '{soc: Chorus}',
      '[D]Sing [Em]aloud [C]with joy',
      fillerLines,
      '{eoc}',
      '{sob: Bridge}',
      '[C]Lift [G]every voice',
      '{eob}',
    ].join('\n')

    const songTwoChart = [
      '{title: Quiet Closer}',
      '{key: D}',
      '{tempo: 72}',
      '{duration: 4:10}',
      '{sov: Verse 1}',
      '[D]Softly [A]now',
      '{eov}',
    ].join('\n')

    for (const raw of [songOneChart, songTwoChart]) {
      await page.goto(`${proxy.origin}/import`)
      await page.getByTestId('import-paste').fill(raw)
      await page.getByRole('button', { name: t('action.reviewPaste') }).click()
      await page.getByTestId('import-commit').click()
      await expect(page.getByTestId('import-done')).toBeVisible()
    }

    // Open Song View for Stage Opener -> verify duration pill and tap-any-chord popover + 44x44 + axe
    await page.goto(`${proxy.origin}/library`)
    await page.getByTestId('library-search').fill('Stage Opener')
    await page.getByRole('link', { name: /Stage Opener/ }).click()
    await expect(page.getByTestId('song-duration-pill')).toHaveText('3:00')

    await page.locator('button[data-chord-button]').first().click()
    await expect(page.getByTestId('chord-diagram-popover')).toBeVisible()
    await expect(page.getByTestId('chord-popover-title')).toHaveText('G/B')
    const guitarSize = await page.getByTestId('chord-diagram-popover').evaluate((el) => ({
      width: (el as HTMLElement).offsetWidth,
      height: (el as HTMLElement).offsetHeight,
    }))
    // Switch to Piano preview and verify card keeps the exact same dimensions & 3-octave SVG never overflows
    await page.getByTestId('chord-popover-piano').click()
    const pianoSize = await page.getByTestId('chord-diagram-popover').evaluate((el) => ({
      width: (el as HTMLElement).offsetWidth,
      height: (el as HTMLElement).offsetHeight,
    }))
    expect(pianoSize).toEqual(guitarSize)
    const pianoOverflow = await page.evaluate(() => {
      const pop = document.querySelector<HTMLElement>('[data-testid="chord-diagram-popover"]')
      const svg = pop?.querySelector('svg')
      if (!pop || !svg) return true
      return svg.getBoundingClientRect().right > pop.getBoundingClientRect().right + 1
    })
    expect(pianoOverflow).toBe(false)
    // Popover action buttons are all >=44×44
    const smallPopoverButtons = await page.evaluate(() => {
      const bad: string[] = []
      for (const btn of document.querySelectorAll<HTMLElement>(
        '[data-slot="popover-content"] button',
      )) {
        const box = btn.getBoundingClientRect()
        if (box.width < 43.5 || box.height < 43.5)
          bad.push(`${btn.textContent.trim()}:${box.width}x${box.height}`)
      }
      return bad
    })
    expect(smallPopoverButtons).toEqual([])
    expect(await seriousAxeViolations(page, 'e1-song-chord-popover')).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('chord-diagram-popover')).toHaveCount(0)

    // Create a setlist with both songs (override Key A + Capo 2 on Song 1; Key E + Capo 2 + Cue on Song 2)
    await page.goto(`${proxy.origin}/setlists`)
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('E1 Stage Run')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('E1 Stage Run')

    await page.getByTestId('add-song-to-setlist').click()
    await page.getByTestId('song-picker-search').fill('Stage Opener')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-search').fill('Quiet Closer')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()

    // Truthful total setlist runtime: 3:00 + 4:10 = 7:10
    await expect(page.getByTestId('setlist-runtime')).toHaveText(
      format('setlist.runtime.full', { duration: '7:10' }),
    )

    const row1 = page.getByTestId('setlist-entry-row').nth(0)
    await row1.getByTestId('entry-expand').click()
    await row1.getByTestId('entry-key-letter-A').click()
    await expect(row1.getByTestId('entry-key-badge')).toHaveText('A')
    await row1.getByTestId('entry-capo-fret-2').click()
    await expect(row1.getByTestId('entry-capo-badge')).toHaveText('Capo 2 (G)')

    const row2 = page.getByTestId('setlist-entry-row').nth(1)
    await row2.getByTestId('entry-expand').click()
    await row2.getByTestId('entry-key-letter-E').click()
    await expect(row2.getByTestId('entry-key-badge')).toHaveText('E')
    await row2.getByTestId('entry-capo-fret-2').click()
    await expect(row2.getByTestId('entry-capo-badge')).toHaveText('Capo 2 (D)')
    await row2.getByTestId('entry-notes-input').fill('Keys pad swell')
    await row2.getByTestId('entry-save-notes').click()
    await expect(row2.getByTestId('entry-notes-preview')).toHaveText('Keys pad swell')

    // Start Performance Mode at 390×844 mobile viewport
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await expect(page.getByTestId('perf-title')).toHaveText('Stage Opener')

    // Zero horizontal overflow at 390px mobile
    const overflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(overflow390).toBe(false)

    // Next Up footer displays title, effective key/capo, tempo, and cue
    await expect(page.getByTestId('perf-next-up-title')).toHaveText('Quiet Closer')
    await expect(page.getByTestId('perf-next-up-key')).toHaveText('E · Capo 2')
    await expect(page.getByTestId('perf-next-up-tempo')).toHaveText('72 BPM')
    await expect(page.getByTestId('perf-next-up-cue')).toHaveText('Keys pad swell')

    // Setlist Order dialog shows total runtime
    await page.getByTestId('perf-open-jump').click()
    await expect(page.getByTestId('perf-jump-runtime')).toHaveText(
      format('setlist.runtime.full', { duration: '7:10' }),
    )
    await page.getByRole('button', { name: t('action.done') }).click()

    // Chord popover honors transpose + capo, dark high-contrast axe clean with popover open
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-layout-scroll').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    // Per-song zoom on Song 1 -> 20px (isolated from Song 2)
    await page.getByTestId('perf-font-increase').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')

    await page.locator('button[data-chord-button]').first().click()
    await expect(page.getByTestId('chord-diagram-popover')).toBeVisible()
    await expect(page.getByTestId('chord-popover-subtitle')).toContainText('Capo 2')
    expect(await seriousAxeViolations(page, 'e1-perf-dark-chord-popover')).toEqual([])

    // Smart 15%-overlap PageDown closes popover & scrolls; repeated keyboard.down (e.repeat) does not re-scroll
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.down('PageDown')
    await expect(page.getByTestId('chord-diagram-popover')).toHaveCount(0)
    await expect
      .poll(() => page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100)
    const afterFirstTurn = await page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop)
    // Repeated keydown fires with repeat: true and must not advance further
    await page.keyboard.down('PageDown')
    await page.keyboard.up('PageDown')
    const afterRepeat = await page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop)
    expect(afterRepeat).toBe(afterFirstTurn)

    // Section-jump drawer jumps to Bridge and pauses auto-scroll
    await page.getByTestId('perf-autoscroll-toggle').click()
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('perf-open-sections').click()
    await expect(page.getByTestId('perf-section-drawer')).toBeVisible()
    await page.getByTestId('perf-section-item').nth(2).click()
    await expect(page.getByTestId('perf-section-drawer')).toHaveCount(0)
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    // Timed {duration} scroll pill shown and toggles cleanly
    await expect(page.getByTestId('perf-scroll-mode')).toContainText('Timed 3:00')
    await page.getByTestId('perf-scroll-mode').click()
    await expect(page.getByTestId('perf-scroll-mode')).toHaveAttribute('aria-pressed', 'false')

    // Configure pedal bindings via Settings -> Display -> Foot pedal & keys (Up & Down Arrows preset)
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-open-pedals').click()
    await page.getByTestId('pedal-preset-select').selectOption('arrowsVertical')
    await page.getByRole('button', { name: t('action.done') }).click()

    // Reload offline -> per-song zoom (20px on Song 1) and custom pedal preset persist
    await page.reload()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')
    await page.getByTestId('perf-autoscroll-reset').click()
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() => page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100)

    // Song 2 keeps default 18px zoom and displays End of setlist
    await page.getByTestId('perf-next-song').click()
    await expect(page.getByTestId('perf-title')).toHaveText('Quiet Closer')
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '18')
    await expect(page.getByTestId('perf-end-of-setlist')).toBeVisible()
    expect(await session.violations()).toEqual([])
  })

  test('2d. Two-column paginated Sheets view (default): zero vertical scroll, split-section borders, bottom dots, Song Map jump, swipe across sheets & setlist boundaries, and Scroll fallback', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    await session.close()

    session = await launch(profile, {
      offline: true,
      viewport: { width: 1024, height: 768 },
      touch: true,
    })
    const { page } = session

    const longSongOne = [
      '{title: I Thank God}',
      '{key: C}',
      '{tempo: 130}',
      '{time: 4/4}',
      '{sov: Verse 1}',
      '[C]Wandering into the night',
      'Wanting a place to hide',
      '[F]This weary soul',
      '[C]This bag of [F/C]bones',
      '{eov}',
      '{soc: Chorus}',
      '[C]You picked me up [Dm7]turned me around',
      '[C/E]Placed my feet on [F]solid ground',
      'I thank the [Am7]Master',
      'I thank the [F]Savior',
      'Because He [C]healed my heart',
      '[Dm7]He changed my name',
      '[C/E]Forever free [F]I am not the same',
      'I thank the [Am7]Master',
      'I thank the [F]Savior',
      'I thank God',
      '{eoc}',
      '{sov: Verse 2}',
      '[C]I tried with all my might',
      'But I just cannot win the fight',
      '[F]Slowly drifting a [C]vagabond',
      '[G]And just when I ran [Am7]out of road',
      '[F]I met a man [C]I did not know',
      '{eov}',
      '{sob: Bridge 1}',
      '[C]Hell lost another one',
      'I am free',
      'I am free',
      'I am free',
      '[G]Hell lost another one',
      '[Am7]I am free',
      '[F]I am free',
      'I am free',
      '{eob}',
      '{soc: Chorus 2}',
      '[C]You picked me up [Dm7]turned me around',
      '[C/E]Placed my feet on [F]solid ground',
      'I thank the [Am7]Master',
      'I thank the [F]Savior',
      'Because He [C]healed my heart',
      '[Dm7]He changed my name',
      '[C/E]Forever free [F]I am not the same',
      'I thank God',
      '{eoc}',
    ].join('\n')

    const songTwo = [
      '{title: The Blessing}',
      '{key: A}',
      '{tempo: 70}',
      '{time: 4/4}',
      '{sov: Verse}',
      '[A]Dios te guarde [D]y bendiga',
      '[A/C#]Que extienda [Esus4]Su amor',
      '{eov}',
      '{soc: Chorus}',
      '[F#m]A - [D]mén',
      '[A]Amén [E]amén',
      '{eoc}',
    ].join('\n')

    for (const raw of [longSongOne, songTwo]) {
      await page.goto(`${proxy.origin}/import`)
      await page.getByTestId('import-paste').fill(raw)
      await page.getByRole('button', { name: t('action.reviewPaste') }).click()
      await page.getByTestId('import-commit').click()
      await expect(page.getByTestId('import-done')).toBeVisible()
    }

    await page.goto(`${proxy.origin}/setlists`)
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('Sheets Run')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sheets Run')

    await page.getByTestId('add-song-to-setlist').click()
    await page.getByTestId('song-picker-search').fill('I Thank God')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-search').fill('The Blessing')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()

    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-layout', 'sheets')
    await expect(page.getByTestId('perf-sheet-pager')).toHaveAttribute('data-sheet-columns', '2')
    await expect(page.getByTestId('perf-sheet-column')).toHaveCount(2)
    await expect(page.getByTestId('perf-scroll-area')).toHaveCount(0)
    await expect(page.getByTestId('perf-song-map')).toBeVisible()

    // Zero vertical overflow on the sheet surface
    const surfaceScrollable = await page
      .getByTestId('perf-sheet-surface')
      .evaluate((el) => el.scrollHeight > el.clientHeight + 1)
    expect(surfaceScrollable).toBe(false)

    // Multiple sheets rendered with bottom pagination dots
    await expect.poll(() => page.getByTestId('perf-sheet-dot').count()).toBeGreaterThan(1)
    const totalSheets = await page.getByTestId('perf-sheet-dot').count()

    // Scan sheets and verify split-section continuation borders exist without repeating headers
    let foundSplitStart = false
    let foundSplitEnd = false
    for (let s = 0; s < totalSheets; s += 1) {
      await page.getByTestId('perf-sheet-dot').nth(s).click()
      await expect(page.getByTestId('perf-sheet-pager')).toHaveAttribute(
        'data-sheet-index',
        String(s),
      )
      const splitInfo = await page.evaluate(() => {
        let start = false
        let end = false
        for (const card of document.querySelectorAll<HTMLElement>(
          '[data-testid="chart-section-card"]',
        )) {
          if (card.getAttribute('data-continues-to-next') === 'true') {
            const style = getComputedStyle(card)
            if (parseFloat(style.borderBottomWidth) === 0) start = true
          }
          if (card.getAttribute('data-continues-from-prev') === 'true') {
            const style = getComputedStyle(card)
            if (parseFloat(style.borderTopWidth) === 0 && card.querySelector('h3') === null) {
              end = true
            }
          }
        }
        return { start, end }
      })
      if (splitInfo.start) foundSplitStart = true
      if (splitInfo.end) foundSplitEnd = true
    }
    expect(foundSplitStart).toBe(true)
    expect(foundSplitEnd).toBe(true)

    // Axe WCAG check on Sheets view
    expect(await seriousAxeViolations(page, 'perf-sheets-default')).toEqual([])

    // On last sheet of Song 1, pressing PageDown (or advancing sheet) moves to Song 2 sheet 1
    await page
      .getByTestId('perf-sheet-dot')
      .nth(totalSheets - 1)
      .click()
    await page.keyboard.press('PageDown')
    await expect(page.getByTestId('perf-title')).toHaveText('The Blessing')
    await expect(page.getByTestId('perf-sheet-pager')).toHaveAttribute('data-sheet-index', '0')

    // On Sheet 1 of Song 2, pressing PageUp returns to Song 1 on its LAST sheet
    await page.keyboard.press('PageUp')
    await expect(page.getByTestId('perf-title')).toHaveText('I Thank God')
    await expect(page.getByTestId('perf-sheet-pager')).toHaveAttribute(
      'data-sheet-index',
      String(totalSheets - 1),
    )

    // Inline Song Map jumps back to Verse 1 (Sheet 1)
    await page.getByTestId('perf-song-map').getByTestId('song-map-chip').first().click()
    await expect(page.getByTestId('perf-sheet-pager')).toHaveAttribute('data-sheet-index', '0')

    // Switch to Scroll view via Display settings and verify scroll view works & persists on reload
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-layout-scroll').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-layout', 'scroll')
    await expect(page.getByTestId('perf-scroll-area')).toBeVisible()
    await expect(page.getByTestId('perf-autoscroll-toggle')).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-layout', 'scroll')
    expect(await session.violations()).toEqual([])
  })

  test('2c. Slice E2 offline BPM pulse strip, 1-bar count-in, silent fallback, synthetic-waveform tuner & responsive/axe checks @webkit', async () => {
    test.setTimeout(120_000)

    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    await session.close()

    session = await launch(profile, {
      offline: true,
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page } = session

    // Inject controllable Web Audio (for deterministic silent-fallback & synthetic tuner waveforms)
    await page.addInitScript(() => {
      type E2TestState = {
        mode: 'blocked' | 'tuner'
        freqHz: number
        stoppedTracks: number
      }
      const state: E2TestState = { mode: 'blocked', freqHz: 82.407, stoppedTracks: 0 }
      ;(window as unknown as { __e2Audio: E2TestState }).__e2Audio = state

      class MockAudioContext {
        state = state.mode === 'blocked' ? 'suspended' : 'running'
        sampleRate = 48_000
        currentTime = 0
        destination = {}
        resume() {
          if (state.mode === 'blocked') {
            return Promise.reject(new Error('autoplay-blocked'))
          }
          this.state = 'running'
          return Promise.resolve()
        }
        close() {
          this.state = 'closed'
          return Promise.resolve()
        }
        createMediaStreamSource() {
          return { connect: () => undefined, disconnect: () => undefined }
        }
        createAnalyser() {
          return {
            fftSize: 4096,
            smoothingTimeConstant: 0,
            disconnect: () => undefined,
            getFloatTimeDomainData(target: Float32Array) {
              const f = state.freqHz
              const sr = 48_000
              for (let i = 0; i < target.length; i++) {
                const tSec = i / sr
                target[i] =
                  0.35 *
                  (Math.sin(2 * Math.PI * f * tSec) + 0.55 * Math.sin(2 * Math.PI * f * 2 * tSec))
              }
            },
          }
        }
      }

      Object.defineProperty(window, 'AudioContext', {
        value: MockAudioContext,
        configurable: true,
        writable: true,
      })

      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: () =>
            Promise.resolve({
              getTracks: () => [
                {
                  stop: () => {
                    state.stoppedTracks += 1
                  },
                  addEventListener: () => undefined,
                  removeEventListener: () => undefined,
                },
              ],
            }),
        },
        configurable: true,
      })
    })

    await page.clock.install()
    await page.goto(`${proxy.origin}/perform/song/${ALICE_SONG_1}`)
    await expect(page.getByTestId('perf-timing-strip')).toBeVisible()

    const checkViewportTargetsAndOverflow = async (width: number) => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const els = document.querySelectorAll<HTMLElement>(
              '[data-testid="perf-timing-strip"] button, [data-testid="perf-timing-popover"] button, [data-testid="tuner-dialog"] button, [data-testid="tools-view"] button',
            )
            const bad: string[] = []
            for (const el of els) {
              const style = getComputedStyle(el)
              if (style.display === 'none' || style.visibility === 'hidden') continue
              const box = el.getBoundingClientRect()
              if (box.width === 0 || box.height === 0) continue
              if (box.width < 43.5 || box.height < 43.5) {
                bad.push(
                  `${el.getAttribute('data-testid') ?? el.textContent.trim()}: ${Math.round(box.width)}x${Math.round(box.height)}`,
                )
              }
            }
            return bad
          }),
        )
        .toEqual([])
    }

    // Set 120 BPM & 12/8 meter via popover and verify 390 px overflow + 44x44 targets during 1-bar count-in
    await page.getByTestId('perf-timing-trigger').click()
    await expect(page.getByTestId('perf-timing-popover')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('perf-meter-12-8').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('perf-timing-popover')).toHaveCount(0)
    await expect(page.getByTestId('perf-beat-pip')).toHaveCount(12)

    // Switch back to 4/4 for deterministic 4-beat count-in & advance with page.clock (zero real sleeps)
    await page.getByTestId('perf-timing-trigger').click()
    await page.getByTestId('perf-meter-4-4').click()
    await page.keyboard.press('Escape')

    const pageNow = await page.evaluate(() => Date.now())
    await page.clock.pauseAt(pageNow + 5_000)
    await page.getByTestId('perf-count-in').click()
    await expect(page.getByTestId('perf-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 1, total: 4 }),
    )
    await checkViewportTargetsAndOverflow(390)

    // Toggle audible click ON while AudioContext is blocked -> graceful silent fallback notice while visual count-in advances
    const triggerText = (await page.getByTestId('perf-timing-trigger').textContent()) ?? ''
    const activeBpm = Number.parseInt(triggerText, 10)
    expect(activeBpm).toBeGreaterThanOrEqual(20)
    const oneBeatMs = Math.round(60_000 / activeBpm)

    await page.getByTestId('perf-click-toggle').click()
    await expect(page.getByTestId('perf-audio-fallback')).toBeVisible()
    await page.clock.runFor(oneBeatMs + 40)
    await expect(page.getByTestId('perf-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 2, total: 4 }),
    )

    // Verify 820 px tablet and 1280 px desktop fit cleanly with zero overflow
    await page.setViewportSize({ width: 820, height: 1180 })
    await checkViewportTargetsAndOverflow(820)
    await page.setViewportSize({ width: 1280, height: 800 })
    await checkViewportTargetsAndOverflow(1280)
    await page.setViewportSize({ width: 390, height: 844 })

    // Switch mock audio to tuner mode, open offline Tuner, verify synthetic Guitar E2 + sharp A4 pitch detection & clean track stop
    await page.evaluate(() => {
      ;(window as unknown as { __e2Audio: { mode: string; freqHz: number } }).__e2Audio.mode =
        'tuner'
    })
    await page.getByTestId('perf-open-tuner').click()
    await expect(page.getByTestId('tuner-dialog')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tuner-preset-guitar').click()
    await page.getByTestId('tuner-toggle').click()
    await page.clock.runFor(120)
    await expect(page.getByTestId('tuner-note')).toHaveText('E2')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.inTune'))
    await expect(page.getByTestId('tuner-needle')).toBeVisible()

    // Switch to Chromatic and feed sharp A4 (+18 cents)
    await page.getByTestId('tuner-preset-chromatic').click()
    await page.evaluate(() => {
      ;(window as unknown as { __e2Audio: { freqHz: number } }).__e2Audio.freqHz =
        440 * 2 ** (18 / 1200)
    })
    await page.clock.runFor(180)
    await expect(page.getByTestId('tuner-note')).toHaveText('A4')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.tuneDown'))

    // Resume virtual clock before axe-core (axe uses setTimeout internally)
    await page.clock.resume()

    // Light mode axe scan with Tuner open
    expect(await seriousAxeViolations(page, 'e2-tuner-light')).toEqual([])

    // Close Tuner -> microphone track stopped cleanly
    await page.getByTestId('tuner-close').click()
    await expect(page.getByTestId('tuner-dialog')).toHaveCount(0)
    const stoppedCount = await page.evaluate(
      () => (window as unknown as { __e2Audio: { stoppedTracks: number } }).__e2Audio.stoppedTracks,
    )
    expect(stoppedCount).toBeGreaterThanOrEqual(1)

    // Dark high-contrast axe scan with timing strip active
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await page.getByTestId('perf-settings-done').click()
    expect(await seriousAxeViolations(page, 'e2-timing-dark-high-contrast')).toEqual([])

    // Standalone Tools tab offline: Metronome + Tuner without any song selected & /drafts redirect
    await page.goto(`${proxy.origin}/tools`)
    await expect(page.getByTestId('tools-view')).toBeVisible()
    await expect(page.getByTestId('tools-metro-bpm')).toHaveText('80')
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tools-meter-6-8').click()
    await expect(page.getByTestId('tools-beat-pip')).toHaveCount(6)
    await page.getByTestId('tools-metro-count-in').click()
    await expect(page.getByTestId('tools-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 1, total: 6 }),
    )
    await page.getByTestId('tools-metro-click').click()
    await expect(page.getByTestId('tools-audio-fallback')).toBeVisible()
    expect(await seriousAxeViolations(page, 'e2-tools-metronome')).toEqual([])

    await page.evaluate(() => {
      const audio = (window as unknown as { __e2Audio: { mode: string; freqHz: number } }).__e2Audio
      audio.mode = 'tuner'
      audio.freqHz = 440
    })
    await page.getByTestId('tools-tab-tuner').click()
    await expect(page.getByTestId('tools-tuner-panel')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tuner-toggle').click()
    await expect(page.getByTestId('tuner-note')).toHaveText('A4')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.inTune'))
    expect(await seriousAxeViolations(page, 'e2-tools-tuner')).toEqual([])
    await page.getByTestId('tools-tab-metronome').click()
    const stoppedAfterTools = await page.evaluate(
      () => (window as unknown as { __e2Audio: { stoppedTracks: number } }).__e2Audio.stoppedTracks,
    )
    expect(stoppedAfterTools).toBeGreaterThanOrEqual(1)

    await page.goto(`${proxy.origin}/drafts`)
    await expect(page).toHaveURL(/\/library\?status=drafts$/)

    expect(await session.violations()).toEqual([])
  })

  test('2d. Slice E3: offline pure-CSS @media print layouts (Single Transposed Chart, Stage Floor Sheet, Chart Booklet), Dark-to-Light ink & Letter PDF page counts @webkit', async () => {
    const countPdfPages = (pdf: Buffer): number => {
      const latin1 = pdf.toString('latin1')
      const matches = latin1.match(/\/Type\s*\/Page\b(?!s)/g)
      return matches?.length ?? 0
    }

    const ALICE_ARR_2 = '60000001-0000-4000-8000-000000000002'
    const DENSE_SETLIST_ID = '70000001-0000-4000-8000-0000000000e3'
    const BOOKLET_SETLIST_ID = '70000001-0000-4000-8000-0000000000e4'
    const SONG_1_SOURCE = [
      '{title: Song 1}',
      '{artist: Traditional}',
      '{copyright: Public Domain}',
      '{key: G}',
      '{tempo: 72}',
      '{time: 4/4}',
      '{duration: 4:15}',
      '{start_of_verse: Verse 1}',
      '[G]Amazing [C]grace, ¿cómo [D]suena?',
      '{end_of_verse}',
      '{start_of_chorus: Chorus}',
      '[C]Every [G]note [D]rises',
      '{end_of_chorus}',
    ].join('\n')
    const SONG_2_SOURCE = [
      '{title: Song 2}',
      '{key: E}',
      '{tempo: 84}',
      '{time: 4/4}',
      '{duration: 3:50}',
      '{start_of_verse: Verse 1}',
      '[E]Praise [A]rises [B]high',
      '{end_of_verse}',
    ].join('\n')

    // Enroll online, enrich local IndexedDB with realistic E3 fixtures, then switch offline.
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)

    // Switch Appearance to Dark Mode so we prove Dark-to-Light print ink override works end-to-end.
    await openSettings(session.page)
    await session.page.getByTestId('settings-appearance-dark').click()
    await expect(session.page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await session.page.evaluate(
      async ({
        dbName,
        libraryId,
        arr1Id,
        arr2Id,
        song1Source,
        song2Source,
        denseId,
        bookletId,
      }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(dbName)
          req.onsuccess = () => {
            resolve(req.result)
          }
          req.onerror = () => {
            reject(req.error ?? new Error('Failed to open library database'))
          }
        })
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['arrangements', 'setlists', 'setlistEntries'], 'readwrite')
          const arrStore = tx.objectStore('arrangements')
          const putUpdatedSource = (id: string, source: string) => {
            const getReq = arrStore.get(id)
            getReq.onsuccess = () => {
              const rec = getReq.result as Record<string, unknown> | undefined
              if (rec) arrStore.put({ ...rec, source })
            }
          }
          putUpdatedSource(arr1Id, song1Source)
          putUpdatedSource(arr2Id, song2Source)

          const slStore = tx.objectStore('setlists')
          slStore.put({
            id: denseId,
            libraryId,
            name: 'Dense Worship Set',
            date: '2026-12-20',
            notes: 'Soundcheck at 8:00 AM — acoustic pad transitions between songs.',
            isArchived: false,
            revision: 1,
            updatedAt: 1767225700000,
            deletedAt: null,
          })
          slStore.put({
            id: bookletId,
            libraryId,
            name: 'Sunday Booklet',
            date: '2026-12-20',
            notes: 'Keep transitions unhurried.',
            isArchived: false,
            revision: 1,
            updatedAt: 1767225700001,
            deletedAt: null,
          })

          // Dense setlist: 9 cued songs + notes = 1.5 + 9 * 1.45 = 14.55 weighted units (sm tier, <= 15).
          const entryStore = tx.objectStore('setlistEntries')
          for (let i = 0; i < 9; i += 1) {
            entryStore.put({
              id: `80000001-0000-4000-8000-000000000e3${i}`,
              libraryId,
              setlistId: denseId,
              position: i,
              arrangementId: i % 2 === 0 ? arr1Id : arr2Id,
              keyOverride: i === 0 ? 'A' : null,
              capoOverride: i === 0 ? 2 : null,
              notes: `Cue ${i + 1}: Acoustic build into chorus`,
              arrangementName: 'Original',
              songTitle: i % 2 === 0 ? 'Song 1' : 'Song 2',
              revision: 1,
              updatedAt: 1767225700100 + i,
              deletedAt: null,
            })
          }

          // Booklet setlist: entry #1 missing, entry #2 Song 1 (A / Capo 2), entry #3 Song 2 (E).
          entryStore.put({
            id: '80000001-0000-4000-8000-000000000e40',
            libraryId,
            setlistId: bookletId,
            position: 0,
            arrangementId: 'fffffff0-0000-4000-8000-000000000099',
            keyOverride: null,
            capoOverride: null,
            notes: null,
            arrangementName: 'Old Intro',
            songTitle: 'Missing Opener',
            revision: 1,
            updatedAt: 1767225700200,
            deletedAt: null,
          })
          entryStore.put({
            id: '80000001-0000-4000-8000-000000000e41',
            libraryId,
            setlistId: bookletId,
            position: 1,
            arrangementId: arr1Id,
            keyOverride: 'A',
            capoOverride: 2,
            notes: 'Lead softly on keys',
            arrangementName: 'Original',
            songTitle: 'Song 1',
            revision: 1,
            updatedAt: 1767225700201,
            deletedAt: null,
          })
          entryStore.put({
            id: '80000001-0000-4000-8000-000000000e42',
            libraryId,
            setlistId: bookletId,
            position: 2,
            arrangementId: arr2Id,
            keyOverride: null,
            capoOverride: null,
            notes: null,
            arrangementName: 'Original',
            songTitle: 'Song 2',
            revision: 1,
            updatedAt: 1767225700202,
            deletedAt: null,
          })

          tx.oncomplete = () => {
            resolve()
          }
          tx.onerror = () => {
            reject(tx.error ?? new Error('IndexedDB seed transaction failed'))
          }
        })
        db.close()
      },
      {
        dbName: `alabaster-library-${ALICE_LIBRARY}`,
        libraryId: ALICE_LIBRARY,
        arr1Id: ALICE_ARR_1,
        arr2Id: ALICE_ARR_2,
        song1Source: SONG_1_SOURCE,
        song2Source: SONG_2_SOURCE,
        denseId: DENSE_SETLIST_ID,
        bookletId: BOOKLET_SETLIST_ID,
      },
    )
    await session.close()

    // Reopen completely offline in Dark Mode
    session = await launch(profile, {
      offline: true,
      viewport: { width: 1280, height: 900 },
    })
    const { page } = session
    type PrintWindow = typeof window & { __e3PrintCalls: number; __e3Snapshot?: string }
    await page.addInitScript(() => {
      const printer = window as PrintWindow
      printer.__e3PrintCalls = 0
      window.print = () => {
        printer.__e3PrintCalls++
        window.dispatchEvent(new Event('beforeprint'))
        const snapshot = document.documentElement.cloneNode(true) as HTMLElement
        for (const script of snapshot.querySelectorAll('script')) script.remove()
        printer.__e3Snapshot = `<!doctype html>${snapshot.outerHTML}`
        window.dispatchEvent(new Event('afterprint'))
      }
    })

    // page.pdf() on the live app is an unverified menu print. Render the exact document
    // handed to window.print() instead, with its real styles and offline asset origin.
    const printPreview = async (calls = 1) => {
      await page.getByTestId('print-trigger').click()
      await expect
        .poll(() => page.evaluate(() => (window as PrintWindow).__e3PrintCalls))
        .toBe(calls)
      if (ENGINE !== 'chromium') return
      const html = await page.evaluate(() => (window as PrintWindow).__e3Snapshot)
      if (!html) throw new Error('No verified print snapshot')
      const preview = await page.context().newPage()
      try {
        await preview.goto(`${proxy.origin}/library`)
        await preview.setContent(html)
        await preview.emulateMedia({ media: 'print' })
        await expect(preview.getByTestId('print-paper')).toBeVisible()
        return await preview.pdf({ format: 'Letter', printBackground: true })
      } finally {
        await preview.close()
      }
    }

    // 1. Single Transposed Chart from Song View menu
    await page.goto(`${proxy.origin}/songs/${ALICE_SONG_1}`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByTestId('song-more').click()
    await page.getByTestId('song-print').click()
    await expect(page.getByTestId('print-sheet-single')).toBeVisible()
    // Options drawer starts collapsed so the chart preview leads immediately
    await expect(page.getByTestId('print-options-panel')).toHaveCount(0)

    // Open Options, transpose to A + Guitar Capo 2, verify computed font-size toggle overrides ChartView's text-base
    await page.getByTestId('print-options-toggle').click()
    await expect(page.getByTestId('print-options-panel')).toBeVisible()
    await page.getByTestId('print-key-select').selectOption('A')
    await page.getByTestId('print-capo-select').selectOption('2')
    await expect(page.getByTestId('print-chart-key')).toHaveText('A · Capo 2 (G)')
    await expect(page).toHaveTitle('Song 1 (A · Capo 2) · Alabaster Notes')

    await page.getByTestId('print-size-compact').click()
    const compactPx = await page
      .getByTestId('chart')
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
    await page.getByTestId('print-size-large').click()
    const largePx = await page
      .getByTestId('chart')
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
    expect(largePx).toBeGreaterThan(compactPx)

    // Enable 2 columns, check axe & zero horizontal overflow across 390 / 820 / 1280 px,
    // plus verify 2 columns render physically side-by-side via CSS Grid and Key stays on 1 row!
    await page.getByTestId('print-columns-2').click()
    expect(await seriousAxeViolations(page, 'e3-single-print-dark')).toEqual([])
    for (const width of [390, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      const metrics = await page.evaluate(() => {
        const spread = document.querySelector<HTMLElement>("[data-testid='print-chart-spread']")
        const leftCol = document.querySelector<HTMLElement>("[data-testid='print-chart-col-left']")
        const rightCol = document.querySelector<HTMLElement>(
          "[data-testid='print-chart-col-right']",
        )
        const down = document.querySelector<HTMLElement>("[data-testid='print-transpose-down']")
        const select = document.querySelector<HTMLElement>("[data-testid='print-key-select']")
        const up = document.querySelector<HTMLElement>("[data-testid='print-transpose-up']")
        const spreadStyle = spread ? getComputedStyle(spread) : null
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          spreadDisplay: spreadStyle?.display ?? null,
          leftRect: leftCol ? leftCol.getBoundingClientRect() : null,
          rightRect: rightCol ? rightCol.getBoundingClientRect() : null,
          downTop: down ? down.getBoundingClientRect().top : null,
          selectTop: select ? select.getBoundingClientRect().top : null,
          upTop: up ? up.getBoundingClientRect().top : null,
        }
      })
      expect(metrics.overflow).toBeLessThanOrEqual(0)
      expect(metrics.spreadDisplay).toBe('grid')
      expect(metrics.leftRect).not.toBeNull()
      expect(metrics.rightRect).not.toBeNull()
      expect(metrics.rightRect?.left ?? 0).toBeGreaterThan(metrics.leftRect?.right ?? 0)
      expect(metrics.downTop).not.toBeNull()
      expect(metrics.selectTop).not.toBeNull()
      expect(metrics.upTop).not.toBeNull()
      expect(Math.abs((metrics.downTop ?? 0) - (metrics.selectTop ?? 0))).toBeLessThanOrEqual(4)
      expect(Math.abs((metrics.upTop ?? 0) - (metrics.selectTop ?? 0))).toBeLessThanOrEqual(4)
    }

    // Collapse Options back on 390 px mobile -> header stays compact so preview leads above the fold
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByTestId('print-options-toggle').click()
    await expect(page.getByTestId('print-options-panel')).toHaveCount(0)
    const collapsedToolbarHeight = await page
      .getByTestId('print-toolbar')
      .evaluate((el) => el.getBoundingClientRect().height)
    expect(collapsedToolbarHeight).toBeLessThan(160)
    await page.setViewportSize({ width: 1280, height: 900 })

    const singlePdf = await printPreview()

    // Emulate @media print: verify chrome hidden, crisp white paper & dark ink despite Dark Mode,
    // and true side-by-side 2-column CSS Grid layout (no broken WebKit column-count)
    await page.emulateMedia({ media: 'print' })
    const singlePrintMetrics = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>("[data-testid='sidebar']")
      const toolbar = document.querySelector<HTMLElement>("[data-testid='print-toolbar']")
      const paper = document.querySelector<HTMLElement>("[data-testid='print-paper']")
      const singleSheet = document.querySelector<HTMLElement>("[data-testid='print-sheet-single']")
      const chartEl = document.querySelector<HTMLElement>("[data-testid='chart']")
      const spread = document.querySelector<HTMLElement>("[data-testid='print-chart-spread']")
      const leftCol = document.querySelector<HTMLElement>("[data-testid='print-chart-col-left']")
      const rightCol = document.querySelector<HTMLElement>("[data-testid='print-chart-col-right']")
      const bodyStyle = getComputedStyle(document.body)
      const paperStyle = paper ? getComputedStyle(paper) : null
      const sheetStyle = singleSheet ? getComputedStyle(singleSheet) : null
      const chartStyle = chartEl ? getComputedStyle(chartEl) : null
      const spreadStyle = spread ? getComputedStyle(spread) : null
      return {
        sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : 'missing',
        toolbarDisplay: toolbar ? getComputedStyle(toolbar).display : 'missing',
        bodyBg: bodyStyle.backgroundColor,
        paperBg: paperStyle?.backgroundColor ?? null,
        paperColor: paperStyle?.color ?? null,
        sheetDisplay: sheetStyle?.display ?? null,
        chartDisplay: chartStyle?.display ?? null,
        spreadDisplay: spreadStyle?.display ?? null,
        leftRightEdge: leftCol ? leftCol.getBoundingClientRect().right : null,
        rightLeftEdge: rightCol ? rightCol.getBoundingClientRect().left : null,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    const isPureWhite = (color: string | null): boolean =>
      color !== null &&
      /^(?:rgb\(255,\s*255,\s*255\)|oklch\(1(?:\.0+)?\s+0(?:\.0+)?\s+(?:0(?:\.0+)?|none)\)|color\(srgb\s+1(?:\.0+)?\s+1(?:\.0+)?\s+1(?:\.0+)?\))$/.test(
        color,
      )
    expect(singlePrintMetrics.sidebarDisplay).toBe('none')
    expect(singlePrintMetrics.toolbarDisplay).toBe('none')
    expect(isPureWhite(singlePrintMetrics.bodyBg)).toBe(true)
    expect(isPureWhite(singlePrintMetrics.paperBg)).toBe(true)
    expect(isPureWhite(singlePrintMetrics.paperColor)).toBe(false)
    expect(singlePrintMetrics.sheetDisplay).toBe('block')
    expect(singlePrintMetrics.chartDisplay).toBe('block')
    expect(singlePrintMetrics.spreadDisplay).toBe('grid')
    expect(singlePrintMetrics.leftRightEdge).not.toBeNull()
    expect(singlePrintMetrics.rightLeftEdge).not.toBeNull()
    expect(singlePrintMetrics.rightLeftEdge ?? 0).toBeGreaterThan(
      singlePrintMetrics.leftRightEdge ?? 0,
    )
    expect(singlePrintMetrics.overflow).toBeLessThanOrEqual(0)
    if (singlePdf) expect(countPdfPages(singlePdf)).toBe(1)
    await page.emulateMedia({ media: 'screen' })

    // Verify canonical Dexie arrangement source is untouched
    const afterPrintArr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterPrintArr?.record as { source?: string } | undefined)?.source).toBe(SONG_1_SOURCE)

    // 2. Dense Stage Floor Sheet (14.55 weighted units, sm tier -> strictly 1 physical Letter page!)
    await page.goto(`${proxy.origin}/setlists/${DENSE_SETLIST_ID}`)
    await page.getByTestId('setlist-more').click()
    await page.getByTestId('setlist-print-floor').click()
    await expect(page.getByTestId('stage-floor-sheet')).toBeVisible()
    await expect(page.getByTestId('floor-sheet-page')).toHaveCount(1)
    await expect(page.getByTestId('floor-sheet-page')).toHaveAttribute('data-floor-tier', 'sm')
    await expect(page.getByTestId('floor-sheet-row')).toHaveCount(9)
    expect(await seriousAxeViolations(page, 'e3-floor-dark')).toEqual([])

    await page.setViewportSize({ width: 390, height: 844 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1280, height: 900 })

    const floorPdf = await printPreview()
    await page.emulateMedia({ media: 'print' })
    const floorPrintMetrics = await page.evaluate(() => {
      const toolbar = document.querySelector<HTMLElement>("[data-testid='print-toolbar']")
      const floorPage = document.querySelector<HTMLElement>("[data-testid='floor-sheet-page']")
      return {
        toolbarDisplay: toolbar ? getComputedStyle(toolbar).display : 'missing',
        floorPageDisplay: floorPage ? getComputedStyle(floorPage).display : 'missing',
      }
    })
    expect(floorPrintMetrics.toolbarDisplay).toBe('none')
    expect(floorPrintMetrics.floorPageDisplay).toBe('block')
    if (floorPdf) expect(countPdfPages(floorPdf)).toBe(1)
    await page.emulateMedia({ media: 'screen' })

    // 3. Setlist Chart Booklet (TOC + 1 chart per page + missing entry #1 + zero blank pages)
    await page.goto(`${proxy.origin}/setlists/${BOOKLET_SETLIST_ID}`)
    await page.getByTestId('setlist-more').click()
    await page.getByTestId('setlist-print-booklet').click()
    await expect(page.getByTestId('setlist-booklet-sheet')).toBeVisible()
    await expect(page.getByTestId('booklet-toc')).toBeVisible()
    await expect(page.getByTestId('booklet-toc-row')).toHaveCount(3)
    await expect(page.getByTestId('booklet-runtime')).toHaveText('8:05 (2 of 3 songs timed)')
    await expect(page.getByTestId('booklet-chart-page')).toHaveCount(2)
    expect(await seriousAxeViolations(page, 'e3-booklet-dark')).toEqual([])

    await page.setViewportSize({ width: 390, height: 844 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1280, height: 900 })

    const bookletPdf = await printPreview()
    await page.emulateMedia({ media: 'print' })
    const tocDisplay = await page
      .getByTestId('booklet-toc')
      .evaluate((el) => getComputedStyle(el).display)
    expect(tocDisplay).toBe('block')
    const bookletBreakStyles = await page.getByTestId('booklet-chart-page').evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el)
        return {
          display: cs.display,
          breakBefore: cs.breakBefore,
          pageBreakBefore: cs.getPropertyValue('page-break-before'),
        }
      }),
    )
    expect(bookletBreakStyles).toHaveLength(2)
    for (const st of bookletBreakStyles) {
      expect(st.display).toBe('block')
      expect(
        st.breakBefore === 'page' || st.breakBefore === 'always' || st.pageBreakBefore === 'always',
      ).toBe(true)
    }
    if (bookletPdf) {
      // TOC (page 1) + Song #2 (page 2) + Song #3 (page 3) = 3 exact Letter pages, zero blank trailing page
      expect(countPdfPages(bookletPdf)).toBe(3)
      const unverified = await page.pdf({ format: 'Letter', printBackground: true })
      expect(countPdfPages(unverified)).toBe(1)
    }

    // Turn TOC OFF -> entry #1 is missing, so Song #2 must start on page 1 (2 exact Letter pages!)
    await page.emulateMedia({ media: 'screen' })
    await page.getByTestId('print-options-toggle').click()
    await page.getByTestId('print-booklet-toc-toggle').click()
    await expect(page.getByTestId('booklet-toc')).toHaveCount(0)
    const noTocPdf = await printPreview(2)
    if (noTocPdf) expect(countPdfPages(noTocPdf)).toBe(2)
    await page.emulateMedia({ media: 'screen' })

    expect(await session.violations()).toEqual([])
  })

  test('Slice E4: offline notation switcher (5 systems), {define} custom diagram popover, {chorus} recall, setup banner, and {soh}…{eoh} vocal cues', async () => {
    const E4_SOURCE = [
      '{title: Song 1}',
      '{key: G}',
      '{define: Cadd9 base-fret 1 frets x 3 2 0 3 3}',
      '{c: Acoustic pad intro}',
      '',
      '{soh: Opening Hum}',
      '[G]Ooh',
      '{eoh}',
      '{start_of_chorus: Chorus}',
      '[G]Grace [Cadd9]alone [D/F#]saves [Bm7]us',
      '{soh: BGVs}',
      '[C]Holy',
      '{eoh}',
      '{end_of_chorus}',
      '{chorus: Final Chorus}',
    ].join('\n')

    session = await launch(profile)
    const { page: setupPage } = session
    await enrollAlice(setupPage, proxy.origin)
    await setupPage.evaluate(
      async ({ dbName, arrId, source }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(dbName)
          req.onsuccess = () => {
            resolve(req.result)
          }
          req.onerror = () => {
            reject(req.error ?? new Error('open failed'))
          }
        })
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('arrangements', 'readwrite')
          const store = tx.objectStore('arrangements')
          const getReq = store.get(arrId)
          getReq.onsuccess = () => {
            const rec = getReq.result as Record<string, unknown> | undefined
            if (rec) store.put({ ...rec, source })
          }
          tx.oncomplete = () => {
            resolve()
          }
          tx.onerror = () => {
            reject(tx.error ?? new Error('tx failed'))
          }
        })
        db.close()
      },
      { dbName: `alabaster-library-${ALICE_LIBRARY}`, arrId: ALICE_ARR_1, source: E4_SOURCE },
    )
    await session.close()

    session = await launch(profile, { offline: true, viewport: { width: 1280, height: 900 } })
    const { page } = session

    await page.goto(`${proxy.origin}/songs/${ALICE_SONG_1}`)
    await expect(page.getByTestId('chart-setup-banner')).toContainText('Acoustic pad intro')
    await expect(
      page.locator('[data-section="harmony"][data-testid="chart-section-card"]'),
    ).toBeVisible()
    await expect(page.getByTestId('chart-vocal-cue')).toHaveCount(2)
    await expect(page.getByTestId('chart-vocal-cue').first()).toContainText('BGVs')
    await expect(page.locator('[data-recalled="true"]')).toContainText('Final Chorus')

    // Switch across all 5 notation systems from Song View's More menu
    const chords = () => page.getByTestId('chart-chord').allTextContents()
    const pickSongNotation = async (system: string): Promise<void> => {
      await page.getByTestId('song-more').click()
      await page.getByTestId(`song-notation-${system}`).click()
    }
    expect(await chords()).toContain('D/F#')

    await pickSongNotation('solfege')
    await expect(page.getByTestId('song-key-pill')).toHaveText('Sol')
    expect(await chords()).toContain('Re/Fa#')

    await pickSongNotation('german')
    expect(await chords()).toContain('Hm7')

    await pickSongNotation('nashville')
    expect(await chords()).toContain('5/7')

    await pickSongNotation('roman')
    expect(await chords()).toContain('V/7')

    // Tap custom-defined Cadd9 (`IVadd9`) -> opens Custom shape popover with sounding English subtitle
    await page
      .getByTestId('chart-chord')
      .filter({ hasText: /^IVadd9$/ })
      .first()
      .click()
    const popover = page.getByTestId('chord-diagram-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByTestId('chord-popover-title')).toHaveText('IVadd9')
    await expect(popover.getByTestId('chord-popover-subtitle')).toHaveText('Sounds Cadd9')
    await expect(popover.getByTestId('guitar-custom-shape')).toHaveText(
      t('diagram.guitar.customShape'),
    )
    await page.keyboard.press('Escape')

    // Open Performance Mode -> verify Display tab notation switch + untouched canonical Dexie source
    await page.getByTestId('perform-song').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    expect(await page.getByTestId('chart-chord').allTextContents()).toContain('V/7')
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-notation').selectOption('english')
    await page.getByTestId('perf-settings-done').click()
    expect(await page.getByTestId('chart-chord').allTextContents()).toContain('D/F#')

    const storedAfter = await page.evaluate(
      async ({ dbName, arrId }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(dbName)
          req.onsuccess = () => {
            resolve(req.result)
          }
          req.onerror = () => {
            reject(req.error ?? new Error('open failed'))
          }
        })
        const value = await new Promise<string | null>((resolve, reject) => {
          const tx = db.transaction('arrangements', 'readonly')
          const req = tx.objectStore('arrangements').get(arrId)
          req.onsuccess = () => {
            resolve((req.result as { source?: string } | undefined)?.source ?? null)
          }
          req.onerror = () => {
            reject(req.error ?? new Error('get failed'))
          }
        })
        db.close()
        return value
      },
      { dbName: `alabaster-library-${ALICE_LIBRARY}`, arrId: ALICE_ARR_1 },
    )
    expect(storedAfter).toBe(E4_SOURCE)
    expect(await session.violations()).toEqual([])
  })

  test('13. Slice E5: Ukulele & Bass preferences, capo gating & 4-instrument chord popover offline', async () => {
    session = await launch(profile)
    const { page: setupPage } = session
    await enrollAlice(setupPage, proxy.origin)
    await session.close()

    session = await launch(profile, { offline: true, viewport: { width: 1280, height: 900 } })
    const { page } = session

    // Create a setlist with a capo override on Song 1
    await page.goto(`${proxy.origin}/setlists`)
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('E5 Instrument Check')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('E5 Instrument Check')
    const setlistUrl = page.url()

    await page.getByTestId('add-song-to-setlist').click()
    await expect(page.getByTestId('song-picker-row').first()).toBeVisible()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await page.getByTestId('entry-expand').first().click()
    await page.getByTestId('entry-capo-fret-2').first().click()
    await expect(page.getByTestId('entry-capo-badge').first()).toContainText('Capo 2')

    // Switch Settings -> Instrument to Ukulele: persists in IndexedDB and keeps capo controls visible
    const readInstrument = async (): Promise<unknown> => {
      const rec = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
        store: 'preferences',
        key: 'instrument',
      })
      return (rec?.record as { value?: unknown } | undefined)?.value
    }

    await openSettings(page)
    await page.getByTestId('settings-instrument-ukulele').click()
    await expect(page.getByTestId('settings-instrument-ukulele')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect.poll(readInstrument).toBe('ukulele')
    await page.goto(setlistUrl)
    await expect(page.getByTestId('entry-capo-badge').first()).toContainText('Capo 2')

    // Switch Settings -> Instrument to Bass: capo badge hides, saved capoOverride stays preserved
    await openSettings(page)
    await page.getByTestId('settings-instrument-bass').click()
    await expect.poll(readInstrument).toBe('bass')
    await page.goto(setlistUrl)
    await expect(page.getByTestId('entry-capo-badge')).toHaveCount(0)

    // Switch back to Ukulele -> saved Capo 2 reappears intact
    await openSettings(page)
    await page.getByTestId('settings-instrument-ukulele').click()
    await expect.poll(readInstrument).toBe('ukulele')
    await page.goto(setlistUrl)
    await expect(page.getByTestId('entry-capo-badge').first()).toContainText('Capo 2')

    // Start Performance Mode with Ukulele + Capo 2 -> tap chord and verify all 4 diagram tabs
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await page.getByTestId('chart-chord').first().click()
    const popover = page.getByTestId('chord-diagram-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByTestId('ukulele-diagram')).toBeVisible()
    const ukeWidth = await popover.evaluate((el) => (el as HTMLElement).offsetWidth)
    const clippedButtons = await popover.evaluate((el) => {
      const bad: string[] = []
      for (const btn of el.querySelectorAll<HTMLElement>('button[data-slot="toggle-group-item"]')) {
        if (
          btn.scrollWidth > btn.clientWidth + 1 ||
          btn.offsetWidth < 44 ||
          btn.offsetHeight < 44
        ) {
          bad.push(`${btn.textContent.trim()}:${btn.scrollWidth}/${btn.clientWidth}`)
        }
      }
      return bad
    })
    expect(clippedButtons).toEqual([])

    await popover.getByTestId('chord-popover-bass').click()
    await expect(popover.getByTestId('bass-diagram')).toBeVisible()
    await expect(popover.getByTestId('chord-popover-subtitle')).toHaveCount(0)
    const bassWidth = await popover.evaluate((el) => (el as HTMLElement).offsetWidth)
    expect(bassWidth).toBe(ukeWidth)

    await popover.getByTestId('chord-popover-guitar').click()
    await expect(popover.getByTestId('guitar-diagram')).toBeVisible()

    await popover.getByTestId('chord-popover-piano').click()
    await expect(popover.getByTestId('piano-diagram')).toBeVisible()

    // Axe accessibility check with 4-instrument popover open
    expect(await seriousAxeViolations(page, 'e5-popover')).toEqual([])
    await page.keyboard.press('Escape')

    // Open Performance Settings -> Chart tab -> switch to Bass hides Capo field immediately
    await page.getByTestId('perf-open-settings').click()
    await expect(page.getByTestId('perf-capo-field')).toBeVisible()
    await page.getByTestId('perf-instrument-bass').click()
    await expect(page.getByTestId('perf-capo-field')).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(await session.violations()).toEqual([])
  })
})

test.describe('Slice C1: multi-tab Update Ready guard & SemVer About visibility', () => {
  let server: StaticServer
  let profile: string
  let session: AppSession | undefined

  test.beforeEach(async () => {
    server = await StaticServer.start(BUILD_A.dir)
    profile = await newProfile()
  })

  test.afterEach(async () => {
    await session?.close()
    session = undefined
    await server.stop()
    await removeProfile(profile)
  })

  test('3. Settings shows package SemVer (<sha>) + build ID, and Refresh refuses while another tab performs via in-app navigation', async () => {
    session = await launch(profile)
    const { page: tab1, context } = session

    const isPerformingLockHeld = () =>
      tab1.evaluate(async () => {
        const snapshot = await navigator.locks.query()
        return (snapshot.held ?? []).some((lock) => lock.name === 'alabaster-performing')
      })

    // Install Build A and verify Settings -> About semantic version & build ID
    const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version
    const versionPattern = new RegExp(`^v${appVersion.replaceAll('.', '\\.')} \\([0-9a-f]{7}\\)$`)
    await tab1.goto(`${server.origin}/settings`)
    await waitForShell(tab1, 'verified')
    await expect(tab1.getByRole('button', { name: t('action.signIn') })).toBeVisible()
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Open Tab 2 on /library and enter Performance via in-app client-side navigation (AM1)
    const tab2 = await context.newPage()
    await tab2.goto(`${server.origin}/library`)
    await waitForShell(tab2, 'verified')
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await tab2.evaluate((id) => {
      // Navigate through Vue Router via link click simulation on same-document history
      const a = document.createElement('a')
      a.href = `/perform/song/${id}`
      document.body.append(a)
      window.history.pushState({}, '', `/perform/song/${id}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
      a.remove()
    }, ALICE_SONG_1)
    await expect(tab2.getByTestId('performance-view')).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(true)

    // Stage Build B in background -> Update Ready shows on Tab 1, stays hidden on performing Tab 2
    server.setRoot(BUILD_B.dir)
    await checkForUpdate(tab1)
    await expect
      .poll(() => workerStates(tab1), { timeout: 20_000 })
      .toEqual({ active: 'activated', waiting: 'installed', installing: null })

    await expect(tab1.getByTestId('update-ready-banner')).toContainText(t('update.ready'))
    await expect(tab2.getByTestId('update-ready-banner')).toHaveCount(0)

    // Tab 1 clicks Refresh while Tab 2 is performing -> refused calmly, Build A stays active
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('update-blocked')).toHaveText(t('update.blocked.performing'))
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Tab 2 exits Performance Mode via in-app Back button -> wait for route exit, SongView LibraryGate mount & shared lock release
    await tab2.getByTestId('perf-exit').click()
    await expect(tab2.getByTestId('performance-view')).toHaveCount(0)
    await expect(tab2).not.toHaveURL(/\/perform\//)
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(false)

    // Tab 1 clicks Refresh again -> Build B activates and Tab 1 reloads cleanly onto Build B
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_B.id, { timeout: 20_000 })
    await waitForShell(tab1, 'verified')
    await openSettings(tab1)
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    expect(await session.violations()).toEqual([])
  })
})
