import 'fake-indexeddb/auto'

import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { emptyRecords } from '@/bootstrap/project'
import { format, setActiveLocale, t } from '@/copy'
import { commitBootstrap } from '@/db/bootstrap-commit'
import { BootstrapRecordSchema } from '@/db/library-status'
import * as live from '@/db/library/live'
import { libraryTables } from '@/db/records'
import { SongIndex } from '@/library/song-index'

import { BOB, totalsOf } from '../support/fake-api'
import { deferred, rawDelete, rawOpen } from '../support/idb'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp
afterEach(() => {
  app.close()
  vi.restoreAllMocks()
  vi.useRealTimers()
  setActiveLocale('en')
  document.body.innerHTML = ''
})

function holdBuild() {
  const read = live.forEachArrangementPage
  const gate = deferred<undefined>()
  vi.spyOn(live, 'forEachArrangementPage').mockImplementationOnce(async (...args) => {
    await gate.promise
    return read(...args)
  })
  return gate
}

function holdUpdate() {
  const read = live.readArrangements
  const gate = deferred<undefined>()
  vi.spyOn(live, 'readArrangements').mockImplementationOnce(async (...args) => {
    await gate.promise
    return read(...args)
  })
  return gate
}

function tables() {
  const db = app.library.access()?.library()?.db
  if (!db) throw new Error('Missing library')
  return libraryTables(db)
}

const get = (id: string) => app.wrapper.get(`[data-testid="${id}"]`)
async function searchFor(text: string): Promise<void> {
  await get('library-search').setValue(text)
  await vi.waitFor(() => {
    expect(get('song-results-status').text()).toContain(t('library.sort.relevance'))
  })
  expect(app.router.currentRoute.value.query).not.toHaveProperty('q')
}

const rows = () => app.wrapper.findAll('[data-song]').map((row) => row.attributes('data-song'))
const samples = [
  song(1, { title: 'Box', isFavorite: true }),
  song(2, { title: 'Zebra', alternateTitle: 'Box', isFavorite: true }),
  song(3, { title: 'Amber box number three', isFavorite: true }),
  song(4, { title: 'Box four' }),
  song(5, { title: 'Paper', isFavorite: true }),
]

async function selectFirst(): Promise<void> {
  const select = app.wrapper
    .findAll('button')
    .find((button) => button.text() === t('library.select'))
  if (!select) throw new Error('Missing selection control')
  await select.trigger('click')
  await app.wrapper.get('[data-song] [role="checkbox"]').trigger('click')
}

describe.each(['en', 'es'] as const)('Library ordering and announcements (%s)', (locale) => {
  it('keeps filter membership, shows the active order, and restores recent browsing', async () => {
    setActiveLocale(locale)
    app = await libraryApp(samples, '/library?sort=recent')
    const status = get('song-results-status')
    expect(status.attributes('role')).toBe('status')
    expect(status.attributes('aria-atomic')).toBe('true')
    expect(status.text()).toBe(format('library.count.other', { count: 5 }))
    await get('filter-favorites').trigger('click')
    await app.settle()
    expect(status.text()).toBe(format('library.count.other', { count: 4 }))
    const input = get('library-search')
    await searchFor('box ')
    expect(app.router.currentRoute.value.query).toEqual({ sort: 'recent', fav: '1' })
    expect((input.element as HTMLInputElement).value).toBe('box ')
    await get('filters-trigger').trigger('click')
    await app.settle()
    const control = document.querySelector<HTMLSelectElement>('#library-sort')
    if (!control) throw new Error('Missing sort control')
    function checkOrder(order: 'title' | 'recent' | 'relevance', expected: number[]) {
      const label = t(`library.sort.${order}`)
      expect(control?.value).toBe(order)
      expect(get('song-sort-label').text()).toBe(label)
      expect(status.text()).toContain(label)
      expect(rows()).toEqual(expected.map(songId))
    }
    checkOrder('relevance', [1, 2, 3])
    for (const order of ['recent', 'title'] as const) {
      control.value = order
      control.dispatchEvent(new Event('change', { bubbles: true }))
      await app.settle()
      checkOrder(order, order === 'recent' ? [3, 2, 1] : [3, 1, 2])
    }
    await input.setValue('box number')
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(3)])
    })
    checkOrder('title', [3])
    document.querySelector<HTMLButtonElement>('[data-testid="clear-filters"]')?.click()
    await app.settle()
    checkOrder('relevance', [3])
    await input.setValue('   ')
    await vi.waitFor(() => {
      expect(rows()).toEqual([5, 3, 2, 1].map(songId))
    })
    expect(control.value).toBe('recent')
    expect(control.querySelector('option[value="relevance"]')).toBeNull()
    expect(get('song-results-status').element).toBe(status.element)
    expect(status.text()).toBe(format('library.count.other', { count: 4 }))
  })

  it('never announces a filtered miss or zero before a delayed language match', async () => {
    setActiveLocale(locale)
    const gate = holdBuild()
    app = await libraryApp(
      [song(1, { title: 'Envelope', language: 'es', isFavorite: true })],
      '/library?fav=1',
    )
    await searchFor('spanish')
    const status = get('song-results-status')
    expect(rows()).toEqual([])
    expect(get('song-count').attributes('aria-live')).toBeUndefined()
    expect(get('song-count').text()).toBe(t('library.search.preparing'))
    expect(status.text()).toContain(t('library.search.preparing'))
    expect(app.wrapper.text()).not.toContain(format('library.count.other', { count: 0 }))
    expect(app.wrapper.text()).not.toContain(format('empty.search.headline', { query: 'spanish' }))
    expect(app.wrapper.text()).not.toContain(t('library.empty.filtered'))
    gate.resolve(undefined)
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(1)])
    })
    expect(get('song-results-status').element).toBe(status.element)
    expect(status.text()).toContain(t('library.count.one'))
    expect(status.text()).toContain(t('library.sort.relevance'))
    await get('library-search').setValue('paper')
    await vi.waitFor(() => {
      expect(app.wrapper.text()).toContain(format('empty.search.headline', { query: 'paper' }))
    })
  })

  it('recovers after an indexing failure without losing title matches or keyboard focus', async () => {
    setActiveLocale(locale)
    vi.spyOn(SongIndex.prototype, 'upsert').mockImplementationOnce(() => {
      throw new Error('index unavailable')
    })
    app = await libraryApp(samples, '/library?sort=recent&fav=1')
    await searchFor('box')
    await get('filters-trigger').trigger('click')
    await app.settle()
    const order = document.querySelector<HTMLSelectElement>('#library-sort')
    if (!order) throw new Error('Missing sort control')
    order.value = 'title'
    order.dispatchEvent(new Event('change', { bubbles: true }))
    await get('filters-trigger').trigger('click')
    await app.settle()
    expect(rows()).toEqual([3, 1, 2].map(songId))
    const status = get('song-results-status')
    expect(status.text()).toContain(t('library.search.titlesOnly'))
    expect(get('song-count').text()).toBe(t('library.search.titlesOnly'))
    await get('clear-search-button').trigger('click')
    await searchFor('english')
    expect(rows()).toEqual([])
    expect(status.text()).not.toContain(t('library.search.preparing'))
    expect(app.wrapper.text()).not.toContain(format('empty.search.headline', { query: 'english' }))
    expect(app.wrapper.text()).not.toContain(t('library.empty.filtered'))
    app.readiness.libraryStorage = 'blocked'
    await nextTick()
    expect(app.wrapper.find('[data-testid="retry-search"]').exists()).toBe(false)
    app.readiness.libraryStorage = null
    await nextTick()
    const retry = get('retry-search')
    ;(retry.element as HTMLElement).focus()
    await retry.trigger('click')
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(document.activeElement).toBe(get('library-search').element)
    expect(rows()).toHaveLength(4)
    expect(status.text()).toContain(format('library.count.other', { count: 4 }))
    await get('clear-search-button').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.query).toEqual({ sort: 'recent', fav: '1' })
  })
})

describe('index refreshes', () => {
  it('scopes the initial and incremental indexes and follows sync isolation across a replacement handle', async () => {
    const build = holdBuild()
    const item = song(1, { title: 'Desk' })
    const record = chart(1, 1, '{artist: Restrictedmarker}')
    app = await libraryApp([item, record, chart(2, 1, '{artist: Verifiedmarker}')])
    const { arrangements, outbox } = tables()
    const original = await arrangements.get(record.id)
    if (!original) throw new Error('Missing synthetic record')
    await arrangements.update(record.id, { libraryId: BOB.library })
    build.resolve(undefined)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(app.library.search('restrictedmarker')).toEqual([])
    expect(app.library.search('verifiedmarker')).toEqual([item.id])
    expect(app.library.summaryOf(item.id)?.arrangements).toBe(1)

    const replacement = await app.enrolled.connection()
    app.library.connect(replacement.access)
    const current = tables()
    const restricted = { ...original, userId: BOB.id }
    await current.arrangements.put(restricted)
    const retryFloor = Date.now() + 60_000
    app.account.syncRetryAfterAt = retryFloor
    const seq = await current.outbox.add({
      ...app.enrolled.session,
      userId: BOB.id,
      opId: crypto.randomUUID(),
      entityType: 'arrangement',
      entityId: record.id,
      baseRevision: 1,
      status: 'pending',
      attempts: 0,
      createdAt: 1,
      mutation: { op: 'delete' },
    })
    await current.songs.update(item.id, { touchRev: 1, language: 'es' })
    await vi.waitFor(() => {
      expect(app.library.search('spanish')).toEqual([item.id])
      expect(app.account.isolatedWork).toBe(true)
    })
    expect(app.account.outbox).toBe(0)
    expect(app.account.syncRetryAfterAt).toBe(retryFloor)
    expect(app.library.search('restrictedmarker')).toEqual([])
    expect(app.library.search('verifiedmarker')).toEqual([item.id])
    expect(await app.library.arrangementsOf([item.id])).toHaveLength(1)
    expect(await outbox.get(seq)).toMatchObject({ userId: BOB.id, attempts: 0 })
    await current.arrangements.put(original)
    await current.outbox.update(seq, { userId: app.enrolled.session.userId })
    await current.songs.update(item.id, { touchRev: 2 })
    await vi.waitFor(() => {
      expect(app.library.search('restrictedmarker')).toEqual([item.id])
      expect(app.account.isolatedWork).toBe(false)
      expect(app.account.outbox).toBe(1)
    })
    expect(replacement.handle.state).toBe('open')
  })

  it('withdraws lists on a mismatched enrollment without closing storage or losing pending work', async () => {
    app = await libraryApp([song(1, { title: 'Desk' })])
    const handle = app.library.access()?.library()
    const db = handle?.db
    if (!db) throw new Error('Missing library')
    const { meta, outbox } = tables()
    const bootstrap = BootstrapRecordSchema.parse(await meta.get('bootstrap'))
    await app.wrapper.get('[data-song] [aria-pressed]').trigger('click')
    await vi.waitFor(() => {
      expect(app.account.outbox).toBe(1)
    })
    const before = await outbox.toArray()
    expect(before).toHaveLength(1)
    const mismatch = await live.readListSnapshot(db, { ...app.enrolled.session, userId: BOB.id })
    expect(mismatch.record).toBeNull()
    expect(mismatch.lists).toEqual({ songs: [], tags: [], songTags: [] })
    await meta.update('bootstrap', { value: { ...bootstrap.value, userId: BOB.id } })
    await vi.waitFor(() => {
      expect(app.library.index()).toBeNull()
      expect(app.library.lists).toBeNull()
      expect(app.account.isolatedWork).toBe(true)
    })
    expect(handle.db).toBe(db)
    expect(app.account.outbox).toBe(0)
    expect(app.library.search('Desk')).toEqual([])
    expect(rows()).toEqual([])
    expect(app.wrapper.text()).toContain(t('perform.notReady'))
    expect(await outbox.toArray()).toEqual(before)
    await meta.put(bootstrap)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
      expect(app.library.search('Desk')).toEqual([songId(1)])
      expect(app.account.isolatedWork).toBe(false)
      expect(app.account.outbox).toBe(1)
    })
    expect(await outbox.toArray()).toEqual(before)
    expect(app.wrapper.text()).not.toContain(t('perform.notReady'))
  })

  it('keeps the live region silent when the whole library is empty', async () => {
    app = await libraryApp([], '/library?q=envelope')
    expect(app.wrapper.text()).toContain(t('empty.library.headline'))
    expect(get('song-results-status').text()).toBe('')
  })

  it('bounds an oversized paste without dropping the previous browse order', async () => {
    app = await libraryApp(samples, '/library?sort=recent')
    const input = get('library-search')
    const prefix = 'a'.repeat(199)
    await input.setValue(`${prefix}\u{10400}b`)
    await vi.waitFor(() => {
      expect(app.wrapper.text()).toContain(format('empty.search.headline', { query: prefix }))
    })
    expect(app.router.currentRoute.value.query).toEqual({ sort: 'recent' })
    expect((input.element as HTMLInputElement).value).toBe(prefix)
    await get('clear-search-button').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.query).toEqual({ sort: 'recent' })
  })

  it('keeps focus when completion moves a provisional title hit', async () => {
    const gate = holdBuild()
    app = await libraryApp([
      song(1, { title: 'Box plus several extra words' }),
      song(2, { title: 'Small box' }),
    ])
    await searchFor('box')
    expect(rows()).toEqual([1, 2].map(songId))
    const link = app.wrapper.get(`[data-song="${songId(2)}"] a`).element as HTMLElement
    link.focus()
    gate.resolve(undefined)
    await vi.waitFor(() => {
      expect(rows()).toEqual([2, 1].map(songId))
    })
    expect(document.activeElement).toBe(link)
    expect(get('song-results-status').text()).toContain(format('library.count.other', { count: 2 }))
  })

  it('returns focus to the heading when a live deletion empties the library', async () => {
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('box')
    const link = app.wrapper.get('[data-song] a').element as HTMLElement
    link.focus()
    expect(document.activeElement).toBe(link)
    await tables().songs.update(songId(1), { deletedAt: 9000 })
    await vi.waitFor(() => {
      expect(app.wrapper.text()).toContain(t('empty.library.headline'))
    })
    expect(document.activeElement).toBe(app.wrapper.get('#library-heading').element)
  })

  it('keeps a language-only result, star focus and selection through incremental refreshes', async () => {
    app = await libraryApp([song(1, { title: 'Desk' })])
    await searchFor('english')
    const held = holdUpdate()
    const star = app.wrapper.get('[data-song] [aria-pressed]')
    ;(star.element as HTMLElement).focus()
    await star.trigger('click')
    await vi.waitFor(() => {
      expect(app.library.indexState).toBe('updating')
    })
    expect(rows()).toEqual([songId(1)])
    expect(document.activeElement).toBe(star.element)
    await vi.waitFor(() => {
      expect(get('song-count').text()).toBe(t('library.search.updating'))
    })
    held.resolve(undefined)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(document.activeElement).toBe(star.element)
    await selectFirst()
    const again = holdUpdate()
    await get('bulk-favorite').trigger('click')
    await vi.waitFor(() => {
      expect(app.library.indexState).toBe('updating')
    })
    expect(app.wrapper.get('[role="checkbox"]').attributes('aria-checked')).toBe('true')
    again.resolve(undefined)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(app.wrapper.get('[role="checkbox"]').attributes('aria-checked')).toBe('true')
  })

  it('keeps a settled positive count through both parts of a quick favorite update', async () => {
    app = await libraryApp([song(1, { title: 'Desk' })])
    await searchFor('english')
    const status = get('song-results-status')
    const announcements = vi.fn()
    const observer = new MutationObserver(announcements)
    observer.observe(status.element, { childList: true, characterData: true, subtree: true })
    try {
      await app.wrapper.get('[data-song] [aria-pressed]').trigger('click')
      await vi.waitFor(() => {
        expect(app.library.songsById.get(songId(1))?.isFavorite).toBe(1)
        expect(app.library.indexReady).toBe(true)
      })
      expect(status.text()).toContain(t('library.count.one'))
      expect(announcements).not.toHaveBeenCalled()
    } finally {
      observer.disconnect()
    }
  })

  it.each(['delete', 'archive', 'add-tag', 'add-to-setlist'])(
    'blocks a stale bulk %s snapshot',
    async (action) => {
      app = await libraryApp([song(1, { title: 'Folder' })])
      await searchFor('english')
      await selectFirst()
      await get(`bulk-${action}`).trigger('click')
      await app.settle()
      const held = holdUpdate()
      const songs = tables().songs
      await songs.update(songId(1), { language: 'es', touchRev: 1 })
      await vi.waitFor(() => {
        expect(app.library.indexState).toBe('updating')
      })
      expect(rows()).toEqual([songId(1)])
      held.resolve(undefined)
      await vi.waitFor(() => {
        expect(rows()).toEqual([])
      })
      await app.settle()
      if (action === 'archive' || action === 'delete') {
        expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
        expect(document.activeElement).toBe(get('song-count').element)
        expect(get('song-list-status').text()).toBe(t('library.search.changed'))
        expect(get('song-list-status').classes()).not.toContain('sr-only')
        await get('clear-search-button').trigger('click')
        await app.settle()
        expect(get('song-list-status').text()).toBe('')
      } else {
        const submit = action === 'add-tag' ? 'bulk-tag-submit' : 'bulk-setlist-submit'
        const button = document.querySelector<HTMLButtonElement>(`[data-testid="${submit}"]`)
        const form = button?.form
        const input = form?.querySelector('input')
        const dialog = form?.closest<HTMLElement>('[role="dialog"]')
        if (!button || !form || !input || !dialog) throw new Error('Missing dialog controls')
        expect(button.disabled).toBe(true)
        input.value = 'Inventory'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await nextTick()
        // Keep the real dialog mounted through its exit, as the browser stylesheet does.
        dialog.style.animationName = 'dialog-exit'
        form.querySelector<HTMLButtonElement>('button[type="button"]:not([data-testid])')?.click()
        await app.settle()
        expect(dialog.dataset.state).toBe('closed')
        expect(form.isConnected).toBe(true)
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await app.settle()
        expect(button.disabled).toBe(true)
        expect(await tables().tags.count()).toBe(0)
        expect(await tables().setlists.count()).toBe(0)
      }
      expect((await songs.get(songId(1)))?.deletedAt).toBeNull()
      expect(await tables().outbox.count()).toBe(0)
    },
  )

  it('builds on a reopened handle without waiting for the obsolete read', async () => {
    const old = holdBuild()
    app = await libraryApp([song(1, { title: 'Card' })])
    await searchFor('english')
    const handle = app.library.access()?.library()
    if (!handle) throw new Error('Missing handle')
    handle.suspend()
    handle.resume()
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    old.reject(new Error('stale read'))
    await app.settle()
    expect(handle.state).toBe('open')
    expect(rows()).toEqual([songId(1)])
    expect(app.library.indexState).toBe('ready')
  })

  it('renews the foreground deadline as a long build makes progress and catches up with edits', async () => {
    const start = deferred<undefined>()
    const read = live.forEachArrangementPage
    const pages = vi
      .spyOn(live, 'forEachArrangementPage')
      .mockImplementationOnce(async (db, size, visit) => {
        await start.promise
        await read(db, size, visit)
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        document.dispatchEvent(new Event('visibilitychange'))
        for (let page = 0; page < 3; page++) {
          vi.advanceTimersByTime(20_000)
          expect(app.library.indexState).toBe('building')
          app.library.retryIndex()
          const yielded = visit([])
          await vi.advanceTimersByTimeAsync(1)
          await yielded
        }
        vi.useRealTimers()
      })
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('spanish')
    await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
    await app.settle()
    start.resolve(undefined)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(pages).toHaveBeenCalledOnce()
    expect(rows()).toEqual([songId(1)])
  })

  it.each(['Error', 'AbortError', 'DatabaseClosedError', 'other reader', 'suspend'])(
    'withdraws a definitive zero until fresh lists reconcile after storage loss (%s)',
    async (cause) => {
      app = await libraryApp([song(1, { title: 'Envelope' })])
      await searchFor('spanish')
      const miss = format('empty.search.headline', { query: 'spanish' })
      expect(app.wrapper.text()).toContain(miss)
      const index = app.library.index()
      const handle = app.library.access()?.library()
      if (!handle) throw new Error('Missing handle')
      const read = live.readListSnapshot
      const lists = vi.spyOn(live, 'readListSnapshot')
      const change = { language: 'es', touchRev: 1 }
      if (cause === 'other reader' || cause === 'suspend') {
        const peer = await app.enrolled.connection()
        if (!peer.handle.db) throw new Error('Missing second connection')
        if (cause === 'suspend') handle.suspend()
        else handle.markUnavailable()
        await libraryTables(peer.handle.db).songs.update(songId(1), change)
      } else {
        const error =
          cause === 'Error'
            ? new Error('list unavailable')
            : new DOMException('read interrupted', cause)
        lists.mockRejectedValueOnce(error)
        await tables().songs.update(songId(1), change)
        await vi.waitFor(() => {
          expect(handle.state).toBe('unavailable')
        })
      }
      expect(app.library.indexReady).toBe(false)
      expect(app.library.canRetryIndex).toBe(false)
      expect(app.wrapper.text()).not.toContain(miss)
      expect(get('song-results-status').text()).toContain(t('library.search.limited'))
      expect(get('song-results-status').text()).not.toContain('0')
      expect(app.library.search('english')).toEqual([songId(1)])
      const resume = deferred<undefined>()
      lists.mockClear()
      lists.mockImplementationOnce(async (...args) => {
        await resume.promise
        return read(...args)
      })
      if (cause === 'suspend') handle.resume()
      expect(await handle.open()).toBe('open')
      app.library.retryIndex()
      await vi.waitFor(() => {
        expect(lists).toHaveBeenCalledOnce()
      })
      expect(app.library.indexReady).toBe(false)
      expect(app.wrapper.text()).not.toContain(miss)
      expect(get('song-results-status').text()).toContain(t('library.search.limited'))
      resume.resolve(undefined)
      await vi.waitFor(() => {
        expect(rows()).toEqual([songId(1)])
      })
      expect(app.library.indexState).toBe('ready')
      expect(app.library.index()).toBe(index)
    },
  )

  it('reads fresh rows and tags on resume after a missed peer broadcast', async () => {
    const item = song(1, { title: 'Envelope' })
    app = await libraryApp([item])
    await searchFor('spanish')
    const handle = app.library.access()?.library()
    const original = await tables().songs.get(item.id)
    if (!handle || !original) throw new Error('Missing initial snapshot')
    const miss = format('empty.search.headline', { query: 'spanish' })
    expect(app.wrapper.text()).toContain(miss)
    const index = app.library.index()
    handle.suspend()

    // A native peer writes without notifying this realm's Dexie query cache.
    const peer = await rawOpen(app.enrolled.idb.raw, handle.name)
    const tagId = '70000000-0000-4000-8000-000000000001'
    const base = { libraryId: original.libraryId, revision: 1, updatedAt: 2000, deletedAt: null }
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = peer.transaction(['songs', 'tags', 'songTags'], 'readwrite')
        tx.oncomplete = () => {
          resolve()
        }
        tx.onabort = () => {
          reject(tx.error ?? new Error('Peer write failed'))
        }
        tx.objectStore('songs').put({ ...original, language: 'es', touchRev: 1 })
        tx.objectStore('tags').put({ ...base, id: tagId, label: 'Paper', normalizedLabel: 'paper' })
        tx.objectStore('songTags').put({
          ...base,
          id: '80000000-0000-4000-8000-000000000001',
          songId: item.id,
          tagId,
        })
      })
    } finally {
      peer.close()
    }

    handle.resume()
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    expect(app.library.index()).toBe(index)
    expect(rows()).toEqual([item.id])
    expect(app.library.search('english')).toEqual([])
    expect(app.library.search('paper')).toEqual([item.id])
    expect(app.library.labelsOf(item.id)).toEqual(['Paper'])
    expect(app.wrapper.text()).not.toContain(miss)
    expect(get('song-results-status').text()).toContain(t('library.count.one'))

    await tables().songs.update(item.id, { language: 'en', touchRev: 2 })
    await vi.waitFor(() => {
      expect(app.wrapper.text()).toContain(miss)
    })
  })

  it('follows a replacement manager for the same library and detaches the old one', async () => {
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('spanish')
    const old = app.library.access()?.library()
    if (!old) throw new Error('Missing handle')
    const replacement = await app.enrolled.connection()
    app.library.connect(replacement.access)
    expect(app.library.indexReady).toBe(false)
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    old.markUnavailable()
    expect(app.library.indexReady).toBe(true)
    await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(1)])
    })
    replacement.handle.markUnavailable()
    expect(app.library.indexReady).toBe(false)
  })

  it.each([
    { cursor: '2', completedAt: 1 },
    { cursor: '1', completedAt: 2 },
  ])(
    'rebuilds equal-token hits after re-enrollment ($cursor, $completedAt)',
    async ({ cursor, completedAt }) => {
      const item = song(1, { title: 'Envelope' })
      app = await libraryApp([item])
      await searchFor('spanish')
      const handle = app.library.access()?.library()
      const original = await tables().songs.get(item.id)
      if (!handle || !original) throw new Error('Missing initial snapshot')
      expect(original.touchRev).toBeUndefined()
      expect(app.library.search('english')).toEqual([item.id])
      const index = app.library.index()
      // Recreate only this test's fake database while the clean tab is suspended.
      handle.suspend()
      await rawDelete(app.enrolled.idb.raw, handle.name)
      const records = emptyRecords()
      records.songs.push({ ...original, language: 'es', revision: 2 })
      const result = await commitBootstrap(
        { ...app.enrolled.session, cursor, totals: totalsOf([item]), records },
        app.enrolled.idb.deps,
        completedAt,
      )
      expect(result.kind).toBe('committed')
      const build = holdBuild()
      handle.resume()
      await vi.waitFor(() => {
        expect(app.library.songsById.get(item.id)?.language).toBe('es')
      })
      expect(app.library.indexReady).toBe(false)
      expect(app.library.search('english')).toEqual([])
      expect(app.wrapper.text()).not.toContain(
        format('empty.search.headline', { query: 'spanish' }),
      )
      build.resolve(undefined)
      await vi.waitFor(() => {
        expect(rows()).toEqual([item.id])
      })
      expect(app.library.indexReady).toBe(true)
      expect(app.library.index()).not.toBe(index)
      expect(app.library.search('english')).toEqual([])
    },
  )

  it.each(['initial', 'refresh', 'reopen'])(
    'recovers a stalled %s list read after foreground inactivity and ignores its late result',
    async (stage) => {
      const stalled = deferred<live.LibraryListSnapshot>()
      const read = vi.spyOn(live, 'readListSnapshot')
      if (stage === 'initial') read.mockImplementationOnce(() => stalled.promise)
      const language = stage === 'refresh' ? 'en' : 'es'
      app = await libraryApp([song(1, { title: 'Box', language })])
      if (stage !== 'initial') await searchFor('spanish')
      const handle = app.library.access()?.library()
      if (!handle) throw new Error('Missing handle')
      const miss = format('empty.search.headline', { query: 'spanish' })
      if (stage !== 'initial') {
        read.mockClear().mockImplementationOnce(() => stalled.promise)
        if (stage === 'refresh') {
          expect(app.wrapper.text()).toContain(miss)
          await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
        } else {
          handle.suspend()
          handle.resume()
        }
      }
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledOnce()
      })
      const visibility = vi.spyOn(document, 'visibilityState', 'get')
      visibility.mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.advanceTimersByTime(60_000)
      expect(handle.state).toBe('open')
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(29_999)
      expect(handle.state).toBe('open')
      expect(app.wrapper.text()).not.toContain(miss)
      vi.advanceTimersByTime(1)
      await nextTick()
      expect(handle.state).toBe('unavailable')
      expect(app.library.indexState).toBe('degraded')
      expect(app.library.canRetryIndex).toBe(false)
      expect(get('song-results-status').text()).not.toContain('0')
      vi.useRealTimers()
      expect(await handle.open()).toBe('open')
      await vi.waitFor(() => {
        expect(rows()).toEqual([songId(1)])
      })
      if (stage === 'initial') await searchFor('spanish')
      stalled.resolve({ lists: { songs: [], tags: [], songTags: [] }, record: null })
      await app.settle()
      expect(app.library.indexReady).toBe(true)
      expect(rows()).toEqual([songId(1)])
    },
  )

  it('does not announce a completed build while a newer list read is pending', async () => {
    const build = holdBuild()
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('spanish')
    const read = live.readListSnapshot
    const release = deferred<undefined>()
    const lists = vi.spyOn(live, 'readListSnapshot').mockImplementationOnce(async (...args) => {
      await release.promise
      return read(...args)
    })
    await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
    await vi.waitFor(() => {
      expect(lists).toHaveBeenCalledOnce()
    })
    build.resolve(undefined)
    await vi.waitFor(() => {
      expect(app.library.index()).not.toBeNull()
    })
    expect(app.library.indexState).toBe('updating')
    expect(get('song-results-status').text()).toContain(t('library.search.updating'))
    expect(app.wrapper.text()).not.toContain(format('empty.search.headline', { query: 'spanish' }))
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(1)])
    })
    expect(app.library.indexReady).toBe(true)
  })

  it('never serves old results if a complete library loses its enrollment record', async () => {
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('english')
    const handle = app.library.access()?.library()
    if (!handle) throw new Error('Missing handle')
    expect(rows()).toEqual([songId(1)])
    await tables().meta.delete('bootstrap')
    await vi.waitFor(() => {
      expect(app.library.index()).toBeNull()
    })
    expect(handle.state).toBe('unavailable')
    expect(app.library.indexReady).toBe(false)
    expect(app.library.search('english')).toEqual([])
    expect(rows()).toEqual([])
  })

  it('ignores a list read aborted after the connection has been replaced', async () => {
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('spanish')
    const handle = app.library.access()?.library()
    if (!handle) throw new Error('Missing handle')
    const stale = deferred<live.LibraryListSnapshot>()
    const read = vi.spyOn(live, 'readListSnapshot').mockImplementationOnce(() => stale.promise)
    await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledOnce()
    })
    handle.suspend()
    handle.resume()
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(1)])
    })
    stale.reject(new DOMException('detached', 'AbortError'))
    await app.settle()
    expect(handle.state).toBe('open')
    expect(app.library.indexReady).toBe(true)
    expect(rows()).toEqual([songId(1)])
  })

  it('keeps incremental read failures limited until storage recovers', async () => {
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('spanish')
    vi.spyOn(live, 'readArrangements').mockRejectedValueOnce(new Error('read failed'))
    await tables().songs.update(songId(1), { language: 'es', touchRev: 1 })
    await vi.waitFor(() => {
      expect(app.library.indexState).toBe('degraded')
    })
    const handle = app.library.access()?.library()
    if (!handle) throw new Error('Missing handle')
    expect(handle.state).toBe('unavailable')
    expect(get('song-count').text()).not.toContain('0')
    expect(app.wrapper.text()).not.toContain(format('empty.search.headline', { query: 'spanish' }))
    await handle.open()
    await vi.waitFor(() => {
      expect(rows()).toEqual([songId(1)])
    })
    expect(app.library.indexState).toBe('ready')
  })

  it('allows a stalled build to recover and ignores late failures after retry', async () => {
    const gate = holdBuild()
    app = await libraryApp([song(1, { title: 'Box' })])
    await searchFor('english')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(60_000)
    expect(app.library.indexState).toBe('building')
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(30_000)
    await nextTick()
    expect(app.library.indexState).toBe('degraded')
    expect(get('song-count').text()).toBe(t('library.search.titlesOnly'))
    vi.useRealTimers()
    await get('retry-search').trigger('click')
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    gate.reject(new Error('late rejection'))
    await app.settle()
    expect(app.library.indexState).toBe('ready')
    expect(app.library.access()?.library()?.state).toBe('open')
  })
})
