import 'fake-indexeddb/auto'

import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { emptyRecords } from '@/bootstrap/project'
import { format, setActiveLocale, t } from '@/copy'
import { commitBootstrap } from '@/db/bootstrap-commit'
import { BootstrapRecordSchema } from '@/db/library-status'
import * as live from '@/db/library/live'
import { BootstrapRecordSchema } from '@/db/library-status'
import { libraryTables } from '@/db/records'
import { currentSearch } from '@/library/private-search'
import { SongIndex } from '@/library/song-index'
import { createStandaloneWebHistory } from '@/router'
import { createListSafeHistory } from '@/router/library-history'

import { BOB, totalsOf } from '../support/fake-api'
import { deferred, rawDelete, rawOpen } from '../support/idb'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp
afterEach(() => {
  app.router.options.history.destroy()
  app.close()
  vi.restoreAllMocks()
  vi.useRealTimers()
  setActiveLocale('en')
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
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

function holdListRead() {
  const read = live.readListSnapshot
  const release = deferred<undefined>()
  // Start the transaction in liveQuery's context, delaying delivery rather than subscription.
  const pending = vi
    .spyOn(live, 'readListSnapshot')
    .mockImplementationOnce((...args) =>
      read(...args).then((snapshot) => release.promise.then(() => snapshot)),
    )
  return { pending, release }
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

describe('Library result returns', () => {
  const link = (id: number) => app.wrapper.get<HTMLAnchorElement>(`[data-song="${songId(id)}"] a`)
  async function open(id: number) {
    await link(id).trigger('click')
    await vi.waitFor(() => {
      expect(app.router.currentRoute.value.params.songId).toBe(songId(id))
      expect(app.wrapper.find('[data-testid="song-back"]').exists()).toBe(true)
    })
  }
  async function back() {
    await get('song-back').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('library')
  }
  const highlight = () => app.wrapper.find('[data-return-highlight]').exists()

  async function returnWithPendingChange(
    change: { isFavorite: 0 } | { deletedAt: number } | { isFavorite: 1; touchedAt: number },
    id = 1,
  ) {
    await open(id)
    await back()
    await vi.waitFor(() => {
      expect(highlight()).toBe(true)
      expect(document.activeElement).toBe(link(id).element)
    })
    const { pending, release } = holdListRead()
    try {
      await tables().songs.update(songId(id), { ...change, touchRev: 1 })
      await vi.waitFor(() => {
        expect(pending).toHaveBeenCalledOnce()
        expect(app.library.listsCurrent).toBe(false)
        expect(app.library.listReadPending).toBe(true)
      })
      expect(highlight()).toBe(true)
      return release
    } catch (error) {
      release.resolve(undefined)
      throw error
    }
  }

  function trackRowMove(id: number) {
    const row = link(id).element.closest('[data-song]')
    if (!row?.parentElement) throw new Error('Missing result row')
    // A new index alone need not move this DOM node. Observe the actual reinsertion.
    const insert = vi.spyOn(row.parentElement, 'insertBefore')
    return () => insert.mock.calls.some(([child]) => child === row)
  }

  const star = (id: number) =>
    app.wrapper.get<HTMLButtonElement>(`[data-song="${songId(id)}"] button[aria-pressed]`).element

  it.each([
    ...['alternate title', 'equal title hits'].flatMap((order) =>
      ['title', 'favorite toggle', 'stationary toggle', 'input', 'deliberate blur'].map(
        (focus) => ({ order, focus }),
      ),
    ),
    ...['title', 'stationary title', 'input', 'deliberate blur'].map((focus) => ({
      order: 'recent',
      focus,
    })),
  ])(
    'keeps the chosen control when search clears after deletion ($order, $focus)',
    async ({ order, focus }) => {
      const recent = order === 'recent'
      const files = recent
        ? [1, 2, 3].map((id) => song(id, { title: `Folder ${id}` }))
        : [
            song(1, { title: 'Folder' }),
            song(2, { title: 'Zebra Folder' }),
            song(
              3,
              order === 'alternate title'
                ? { title: 'Alpha', alternateTitle: 'Folder' }
                : { title: 'Alpha Folder' },
            ),
          ]
      app = await libraryApp(files, '/library', { history: createListSafeHistory(), shell: true })
      expect(rows()).toEqual((recent ? [1, 2, 3] : [3, 1, 2]).map(songId))
      await searchFor('folder')
      if (recent) await sortSearchByRecent()
      const reverses = order !== 'alternate title'
      const searchOrder = recent ? [3, 2, 1] : reverses ? [1, 2, 3] : [1, 3, 2]
      expect(rows()).toEqual(searchOrder.map(songId))
      const release = await returnWithPendingChange({ deletedAt: 9000 }, recent ? 2 : 1)
      const movedId = recent ? 1 : 3
      const moved = trackRowMove(movedId)
      const input = app.wrapper.get<HTMLInputElement>('#library-search').element
      const controls: Record<string, HTMLElement> = {
        title: link(movedId).element,
        'favorite toggle': star(movedId),
        'stationary title': link(recent ? 3 : 2).element,
        'stationary toggle': star(recent ? 3 : 2),
        input,
        'deliberate blur': recent ? link(1).element : star(3),
      }
      const chosen = controls[focus]
      if (!chosen) throw new Error('Missing focus target')
      const blur = focus === 'deliberate blur'
      const scroll = vi.spyOn(window, 'scrollBy')
      try {
        expect(rows()).toEqual(searchOrder.map(songId))
        chosen.focus()
        if (blur) chosen.blur()
        await nextTick()
        expect(document.activeElement).toBe(blur ? document.body : chosen)
        expect(currentSearch(app.library.session)?.order).toBe(recent ? 'recent' : 'relevance')
        expect(highlight()).toBe(false)
      } finally {
        release.resolve(undefined)
      }
      const refocus = vi.spyOn(chosen, 'focus')
      await vi.waitFor(() => {
        expect(currentSearch(app.library.session)).toBeNull()
        expect(app.library.indexReady).toBe(true)
        expect(rows()).toEqual((recent ? [1, 3] : [3, 2]).map(songId))
      })
      await app.settle()
      expect(input.value).toBe('')
      expect(app.router.currentRoute.value.fullPath).toBe('/library')
      expect(moved()).toBe(reverses)
      expect(chosen.isConnected).toBe(true)
      expect(highlight()).toBe(false)
      expect(scroll).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(blur ? document.body : chosen)
      if (reverses && (focus === 'title' || focus === 'favorite toggle'))
        expect(refocus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
      else expect(refocus).not.toHaveBeenCalled()
    },
  )

  it.each([
    'ArrowDown',
    'wheel',
    'wheel then input',
    'other title',
    'search input',
    'no gesture',
    'blur only',
  ])('keeps focus through a recent browse reorder (%s)', async (intent) => {
    const files = [1, 2, 3].map((id) => song(id, { title: `Folder ${id}` }))
    const origin = '/library?sort=recent'
    app = await libraryApp(files, origin, { history: createListSafeHistory(), shell: true })
    expect(rows()).toEqual([3, 2, 1].map(songId))
    const release = await returnWithPendingChange({ isFavorite: 1, touchedAt: 9000 })
    const title = link(1).element
    const moved = trackRowMove(1)
    const input = app.wrapper.get<HTMLInputElement>('#library-search').element
    const chosen = intent.endsWith('input')
      ? input
      : intent === 'other title'
        ? link(2).element
        : title
    const scroll = vi.spyOn(window, 'scrollBy')
    try {
      if (intent.startsWith('wheel'))
        title.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 60 }))
      if (intent === 'ArrowDown') await link(1).trigger('keydown', { key: 'ArrowDown' })
      if (chosen !== title) chosen.focus()
      if (intent === 'blur only') title.blur()
      await nextTick()
      if (intent !== 'blur only') expect(highlight()).toBe(intent === 'no gesture')
      expect(document.activeElement).toBe(intent === 'blur only' ? document.body : chosen)
    } finally {
      release.resolve(undefined)
    }
    const refocus = vi.spyOn(title, 'focus')
    await vi.waitFor(() => {
      expect(rows()).toEqual([1, 3, 2].map(songId))
      expect(app.library.indexReady).toBe(true)
    })
    await app.settle()
    expect(currentSearch(app.library.session)).toBeNull()
    expect(app.router.currentRoute.value.fullPath).toBe(origin)
    expect(moved()).toBe(true)
    expect(link(1).element).toBe(title)
    expect(document.activeElement).toBe(intent === 'blur only' ? document.body : chosen)
    if (intent !== 'no gesture') {
      expect(highlight()).toBe(false)
      expect(scroll).not.toHaveBeenCalled()
      if (chosen === title && intent !== 'blur only')
        expect(refocus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
      else expect(refocus).not.toHaveBeenCalled()
    }
  })

  it('leaves focus inside an open confirmation during a pending reorder', async () => {
    const files = [1, 2, 3].map((id) => song(id, { title: `Folder ${id}` }))
    app = await libraryApp(files, '/library?sort=recent', {
      history: createListSafeHistory(),
      shell: true,
    })
    const release = await returnWithPendingChange({ isFavorite: 1, touchedAt: 9000 })
    const moved = trackRowMove(1)
    const summary = vi.spyOn(
      app.wrapper.get<HTMLElement>('[data-testid="song-count"]').element,
      'focus',
    )
    let dialogControl: Element | null
    try {
      await selectFirst()
      await get('bulk-delete').trigger('click')
      await app.settle()
      dialogControl = document.activeElement
      expect(dialogControl?.closest('[data-testid="confirm-dialog"]')).toBeTruthy()
      expect(highlight()).toBe(false)
    } finally {
      release.resolve(undefined)
    }
    await vi.waitFor(() => {
      expect(rows()).toEqual([1, 3, 2].map(songId))
      expect(app.library.indexReady).toBe(true)
    })
    await app.settle()
    expect(moved()).toBe(true)
    expect(document.activeElement).toBe(dialogControl)
    expect(summary).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'library-search', count: 1 },
    { name: 'library-search', count: 2 },
    { name: 'heading', count: 1 },
    { name: 'anchor', count: 1 },
    { name: 'clear-search-button', count: 2 },
    { name: 'song-count', count: 1 },
    { name: 'song-count', count: 2 },
    { name: 'select', count: 1 },
    { name: 'select', count: 2 },
    { name: 'show-more-songs', count: 101 },
    { name: 'show-more-songs', count: 102 },
  ])(
    'protects Library control focus on deletion ($name, $count songs)',
    async ({ name, count }) => {
      const files = Array.from({ length: count }, (_, index) =>
        song(index + 1, { title: `Folder ${String(index + 1).padStart(3, '0')}` }),
      )
      app = await libraryApp(files, '/library', { history: createListSafeHistory(), shell: true })
      if (name !== 'show-more-songs') await searchFor('folder')
      const release = await returnWithPendingChange({ deletedAt: 9000 })
      const heading = app.wrapper.get<HTMLElement>('#library-heading').element
      const summary = app.wrapper.get<HTMLElement>('[data-testid="song-count"]').element
      const fallback = count === 1 ? heading : summary
      const scroll = vi.spyOn(window, 'scrollBy')
      function target() {
        if (name === 'heading') return heading
        if (name === 'anchor') return link(1).element
        if (name === 'select')
          return app.wrapper
            .findAll('button')
            .find((button) => button.text() === t('library.select'))?.element
        return get(name).element
      }
      const chosen = target()
      try {
        if (!(chosen instanceof HTMLElement)) throw new Error('Missing Library control')
        chosen.focus()
        await nextTick()
        expect(document.activeElement).toBe(chosen)
        expect(app.library.listReadPending).toBe(true)
        expect(highlight()).toBe(name === 'anchor')
      } finally {
        release.resolve(undefined)
      }
      const focus = vi.spyOn(fallback, 'focus')
      await vi.waitFor(() => {
        expect(app.library.listsCurrent).toBe(true)
        expect(app.library.listSongs).toHaveLength(count - 1)
        expect(currentSearch(app.library.session)).toBeNull()
      })
      await app.settle()
      const remains =
        name === 'heading' || (count === 2 && name !== 'clear-search-button') || count === 102
      expect(chosen.isConnected).toBe(remains)
      expect(fallback.isConnected).toBe(true)
      expect(highlight()).toBe(false)
      expect(document.activeElement).toBe(remains ? chosen : fallback)
      if (remains) expect(focus).not.toHaveBeenCalled()
      else if (name !== 'anchor') {
        expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
        expect(scroll).not.toHaveBeenCalled()
      }
    },
  )

  it.each(['ArrowDown', 'no gesture', 'other favorite', 'search input', 'blur before refresh'])(
    'protects focus when a returned favorite leaves the browse list (%s)',
    async (intent) => {
      const origin = '/library?fav=1'
      const files = [1, 2].map((id) => song(id, { title: `Folder ${id}`, isFavorite: true }))
      app = await libraryApp(files, origin, { history: createListSafeHistory(), shell: true })
      expect(rows()).toEqual([songId(1), songId(2)])
      const release = await returnWithPendingChange({ isFavorite: 0 })
      const original = link(1).element
      const other = link(2).element
      const input = app.wrapper.get<HTMLInputElement>('#library-search').element
      const summary = app.wrapper.get<HTMLElement>('[data-testid="song-count"]').element
      const fallback = vi.spyOn(summary, 'focus')
      const scroll = vi.spyOn(window, 'scrollBy')
      const moved = intent === 'other favorite' ? other : intent === 'search input' ? input : null
      const blurred = intent === 'blur before refresh'
      try {
        if (intent === 'ArrowDown' || blurred)
          await link(1).trigger('keydown', { key: 'ArrowDown' })
        if (blurred) original.blur()
        moved?.focus()
        await nextTick()
        expect(highlight()).toBe(intent === 'no gesture')
        expect(document.activeElement).toBe(blurred ? document.body : (moved ?? original))
      } finally {
        release.resolve(undefined)
      }
      await vi.waitFor(() => {
        expect(app.library.songsById.get(songId(1))?.isFavorite).toBe(0)
        expect(app.library.listsCurrent).toBe(true)
        expect(app.library.indexReady).toBe(true)
      })
      await app.settle()
      expect(app.router.currentRoute.value.fullPath).toBe(origin)
      expect(currentSearch(app.library.session)).toBeNull()
      expect(rows()).toEqual([songId(2)])
      expect(original.isConnected).toBe(false)
      expect(highlight()).toBe(false)
      expect(document.activeElement).toBe(blurred ? document.body : (moved ?? summary))
      if (moved || blurred) expect(fallback).not.toHaveBeenCalled()
      if (intent === 'ArrowDown') {
        expect(fallback).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
        expect(scroll).not.toHaveBeenCalled()
      }
    },
  )

  it.each([
    { count: 100, focus: 'other result' },
    { count: 99, focus: 'other result' },
    { count: 100, focus: 'favorite toggle' },
    { count: 99, focus: 'favorite toggle' },
    { count: 100, focus: 'input' },
    { count: 100, focus: 'anchor' },
  ])(
    'clears a deleted search with $count earlier browse rows and focus on $focus',
    async ({ count, focus }) => {
      // Clearing the search puts Folder 2 at either the last rendered row or the first hidden one.
      const files = Array.from({ length: count }, (_, index) =>
        song(index + 3, { title: `Box ${index + 1}` }),
      )
      files.push(song(1, { title: 'Folder 1' }), song(2, { title: 'Folder 2' }))
      app = await libraryApp(files, '/library', { history: createListSafeHistory(), shell: true })
      await searchFor('folder')
      expect(rows().sort()).toEqual([songId(1), songId(2)])
      const release = await returnWithPendingChange({ deletedAt: 9000 })
      const original = link(1).element
      const other =
        focus === 'favorite toggle'
          ? app.wrapper.get<HTMLButtonElement>(`[data-song="${songId(2)}"] button[aria-pressed]`)
              .element
          : link(2).element
      const input = app.wrapper.get<HTMLInputElement>('#library-search').element
      const summary = app.wrapper.get<HTMLElement>('[data-testid="song-count"]').element
      const fallback = vi.spyOn(summary, 'focus')
      const scroll = vi.spyOn(window, 'scrollBy')
      const control = focus === 'input' ? input : focus === 'anchor' ? original : other
      try {
        control.focus()
        await nextTick()
        expect(highlight()).toBe(focus === 'anchor')
        expect(currentSearch(app.library.session)?.text).toBe('folder')
        expect(document.activeElement).toBe(control)
      } finally {
        release.resolve(undefined)
      }
      await vi.waitFor(() => {
        expect(app.library.listsCurrent).toBe(true)
        expect(app.library.indexReady).toBe(true)
        expect(app.library.songsById.has(songId(1))).toBe(false)
        expect(app.library.songsById.has(songId(2))).toBe(true)
        expect(currentSearch(app.library.session)).toBeNull()
      })
      await app.settle()
      expect(app.router.currentRoute.value.fullPath).toBe('/library')
      expect(input.value).toBe('')
      expect(app.library.listSongs).toHaveLength(count + 1)
      expect(rows()).toHaveLength(100)
      expect(rows().includes(songId(2))).toBe(count === 99)
      expect(other.isConnected).toBe(count === 99)
      expect(original.isConnected).toBe(false)
      expect(highlight()).toBe(false)
      if (focus === 'input' || count === 99) {
        expect(document.activeElement).toBe(control)
        expect(fallback).not.toHaveBeenCalled()
      } else {
        expect(document.activeElement).toBe(summary)
        if (focus !== 'anchor') {
          expect(fallback).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
          expect(scroll).not.toHaveBeenCalled()
        }
      }
    },
  )

  it('renders the new page of a moved item without restoring a selection', async () => {
    const files = Array.from({ length: 102 }, (_, index) =>
      song(index + 1, {
        title: `Folder ${String(index).padStart(3, '0')}`,
        isDraft: true,
        isFavorite: true,
      }),
    )
    const origin = '/library?status=drafts&fav=1&lang=en'
    app = await libraryApp(files, origin, { history: createStandaloneWebHistory() })
    await selectFirst()
    await open(1)
    await tables().songs.update(songId(1), { title: 'Zipper', touchRev: 1 })
    await back()
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(102)
      expect(document.activeElement).toBe(link(1).element)
    })
    expect(rows().at(-1)).toBe(songId(1))
    expect(app.router.currentRoute.value.fullPath).toBe(origin)
    expect(highlight()).toBe(true)
    expect(app.wrapper.find('[role="checkbox"]').exists()).toBe(false)
    expect(app.wrapper.find('[data-testid="bulk-action-bar"]').exists()).toBe(false)
    await get('filter-favorites').trigger('click')
    await app.settle()
    expect(rows()).toHaveLength(100)
    expect(highlight()).toBe(false)
  })

  it('waits for an in-flight browse snapshot before resolving a filtered-out row', async () => {
    app = await libraryApp(samples, '/library?fav=1', { history: createListSafeHistory() })
    await open(1)
    const release = deferred<undefined>()
    const read = live.readListSnapshot
    const pending = vi.spyOn(live, 'readListSnapshot').mockImplementationOnce(async (...args) => {
      await release.promise
      return read(...args)
    })
    await tables().songs.update(songId(1), { isFavorite: 0, touchRev: 1 })
    await vi.waitFor(() => {
      expect(pending).toHaveBeenCalledOnce()
    })
    app.router.back()
    await app.settle()
    expect(rows()).toContain(songId(1))
    expect(document.activeElement).not.toBe(link(1).element)
    expect(highlight()).toBe(false)
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(get('song-count').element)
    })
    expect(rows()).not.toContain(songId(1))
    expect(highlight()).toBe(false)
  })

  it.each(['complete', 'focus elsewhere', 'degraded'])(
    'waits for delayed non-title matches: %s',
    async (outcome) => {
      app = await libraryApp(
        [song(1, { title: 'Envelope', language: 'es' })],
        '/library?sort=recent',
      )
      await searchFor('spanish')
      await open(1)
      const build = holdBuild()
      // Re-enrolling the same library invalidates the old index but not the session.
      const meta = tables().meta
      const record = BootstrapRecordSchema.parse(await meta.get('bootstrap'))
      await meta.put({
        ...record,
        value: { ...record.value, completedAt: record.value.completedAt + 1 },
      })
      await vi.waitFor(() => {
        expect(app.library.indexState).toBe('building')
      })
      await back()
      expect(rows()).toEqual([])
      expect(get('song-count').text()).toBe(t('library.search.preparing'))
      if (outcome === 'focus elsewhere') (get('library-search').element as HTMLElement).focus()
      if (outcome === 'degraded')
        vi.spyOn(SongIndex.prototype, 'upsert').mockImplementationOnce(() => {
          throw new Error('unavailable')
        })
      build.resolve(undefined)
      if (outcome === 'degraded') {
        await vi.waitFor(() => {
          expect(document.activeElement).toBe(get('song-count').element)
        })
        expect(get('song-count').text()).toBe(t('library.search.titlesOnly'))
        expect(highlight()).toBe(false)
      } else {
        await vi.waitFor(() => {
          expect(rows()).toEqual([songId(1)])
        })
        await app.settle()
        expect(document.activeElement).toBe(
          outcome === 'complete' ? link(1).element : get('library-search').element,
        )
        expect(highlight()).toBe(outcome === 'complete')
      }
    },
  )

  it('keeps focus on the summary when a favorite disappears and indexing outlasts the highlight', async () => {
    app = await libraryApp(samples, '/library?fav=1', { history: createListSafeHistory() })
    await searchFor('box')
    await open(1)
    await back()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(link(1).element)
      expect(highlight()).toBe(true)
    })
    const update = holdUpdate()
    try {
      await tables().songs.update(songId(1), { isFavorite: 0, touchRev: 1 })
      await vi.waitFor(() => {
        expect(app.library.indexState).toBe('updating')
        expect(rows()).not.toContain(songId(1))
        expect(document.activeElement).toBe(get('song-count').element)
      })
      // Keep the read pending past the 1.4 s correction window.
      await new Promise((resolve) => setTimeout(resolve, 1550))
      expect(app.library.indexState).toBe('updating')
      expect(document.activeElement).toBe(get('song-count').element)
    } finally {
      update.resolve(undefined)
    }
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    await app.settle()
    expect(document.activeElement).toBe(get('song-count').element)
    expect(highlight()).toBe(false)
    expect(currentSearch(app.library.session)?.text).toBe('box')
  })

  async function sortSearchByRecent() {
    await get('filters-trigger').trigger('click')
    await app.settle()
    const sort = document.querySelector<HTMLSelectElement>('#library-sort')
    if (!sort) throw new Error('Missing sort control')
    sort.value = 'recent'
    sort.dispatchEvent(new Event('change', { bubbles: true }))
    await get('filters-trigger').trigger('click')
    await app.settle()
  }

  async function returnToLastVisible(count: number, extraTitle?: string) {
    const files = Array.from({ length: count }, (_, index) =>
      song(index + 1, { title: `Folder ${index + 1}` }),
    )
    if (extraTitle) files.push(song(count + 1, { title: extraTitle }))
    app = await libraryApp(files, '/library', { history: createListSafeHistory() })
    await searchFor('folder')
    await sortSearchByRecent()
    const visible = Math.min(100, count)
    expect(rows()).toEqual(Array.from({ length: visible }, (_, index) => songId(count - index)))
    const id = count - visible + 1
    await open(id)
    await back()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(link(id).element)
      expect(highlight()).toBe(true)
    })
    return link(id).element
  }

  it('keeps the returned title focused when a peer moves its keyed row during a slow update', async () => {
    const target = await returnToLastVisible(3)
    const update = holdUpdate()
    try {
      await tables().songs.update(songId(1), { isFavorite: 1, touchedAt: 9000, touchRev: 1 })
      await vi.waitFor(() => {
        expect(rows()).toEqual([1, 3, 2].map(songId))
        expect(app.library.indexState).toBe('updating')
        expect(link(1).element).toBe(target)
        expect(document.activeElement).toBe(target)
      })
      await vi.waitFor(
        () => {
          expect(highlight()).toBe(false)
        },
        { timeout: 2500 },
      )
      expect(app.library.indexState).toBe('updating')
      expect(document.activeElement).toBe(target)
    } finally {
      update.resolve(undefined)
    }
    await vi.waitFor(() => {
      expect(app.library.indexReady).toBe(true)
    })
    await app.settle()
    expect(document.activeElement).toBe(target)
  })

  it.each(['owned', 'wheel', 'focus elsewhere'])(
    'follows a returned title across the page boundary only while it owns focus (%s)',
    async (intent) => {
      // In recent order ID 2 is row 100; promoting ID 1 pushes it to row 101.
      const target = await returnToLastVisible(101)
      const search = app.wrapper.get<HTMLInputElement>('#library-search').element
      if (intent === 'wheel') window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }))
      if (intent === 'focus elsewhere') search.focus()
      const checkPosition = () => {
        if (intent === 'owned') {
          expect(rows()[100]).toBe(songId(2))
          expect(link(2).element).toBe(target)
          expect(document.activeElement).toBe(target)
        } else {
          expect(rows()).toHaveLength(100)
          expect(rows()).not.toContain(songId(2))
          expect(highlight()).toBe(false)
          if (intent === 'focus elsewhere') expect(document.activeElement).toBe(search)
        }
      }
      const update = holdUpdate()
      try {
        await tables().songs.update(songId(1), { isFavorite: 1, touchedAt: 9000, touchRev: 1 })
        await vi.waitFor(() => {
          expect(app.library.indexState).toBe('updating')
          expect(rows()[0]).toBe(songId(1))
        })
        checkPosition()
        if (intent === 'owned') {
          expect(highlight()).toBe(true)
          await vi.waitFor(
            () => {
              expect(highlight()).toBe(false)
            },
            { timeout: 2500 },
          )
          expect(app.library.indexState).toBe('updating')
          checkPosition()
        }
      } finally {
        update.resolve(undefined)
      }
      await vi.waitFor(() => {
        expect(app.library.indexReady).toBe(true)
      })
      await app.settle()
      checkPosition()
    },
  )

  async function waitForMarkExpiry(target: HTMLElement) {
    expect(highlight()).toBe(true)
    await vi.waitFor(
      () => {
        expect(highlight()).toBe(false)
      },
      { timeout: 2500 },
    )
    expect(app.library.listsCurrent).toBe(false)
    expect(document.activeElement).toBe(target)
  }

  it.each([
    'late list',
    'late list and held index',
    'early list',
    'only index late',
    'degraded index',
    'newer read',
    'focus elsewhere',
    'wheel',
    'still excluded',
  ])('resolves new search membership across row 100 (%s)', async (scenario) => {
    const target = await returnToLastVisible(100, 'Envelope')
    const search = app.wrapper.get<HTMLInputElement>('#library-search').element
    const title = scenario === 'still excluded' ? 'Parcel' : 'Folder 101'
    expect(rows()[99]).toBe(songId(1))
    expect(app.library.indexReady).toBe(true)
    expect(app.library.search('folder')).toHaveLength(100)
    expect(app.library.search('folder')).not.toContain(songId(101))
    const { pending, release } = holdListRead()
    const update = scenario === 'late list' ? null : holdUpdate()
    try {
      await tables().songs.update(songId(101), { title, touchedAt: 9000, touchRev: 1 })
      await vi.waitFor(() => {
        expect(pending).toHaveBeenCalledOnce()
        expect(app.library.listReadPending).toBe(true)
      })
      const early = scenario === 'early list' || scenario === 'only index late'
      if (!early) await waitForMarkExpiry(target)
      release.resolve(undefined)
      if (update) {
        // The live title is current, but membership still comes from the prior index.
        await vi.waitFor(() => {
          expect(app.library.listsCurrent).toBe(true)
          expect(app.library.indexState).toBe('updating')
          expect(app.library.songsById.get(songId(101))?.title).toBe(title)
          expect(app.library.search('folder')).not.toContain(songId(101))
          expect(rows()[99]).toBe(songId(1))
          expect(document.activeElement).toBe(target)
        })
        expect(highlight()).toBe(early)
        if (scenario === 'only index late') {
          await vi.waitFor(
            () => {
              expect(highlight()).toBe(false)
            },
            { timeout: 2500 },
          )
          expect(app.library.indexState).toBe('updating')
          expect(document.activeElement).toBe(target)
        }
        if (scenario === 'degraded index') {
          vi.spyOn(SongIndex.prototype, 'upsert').mockImplementationOnce(() => {
            throw new Error('unavailable')
          })
        }
        if (scenario === 'newer read') {
          await tables().songs.update(songId(100), { isFavorite: 1, touchRev: 1 })
          await vi.waitFor(() => {
            expect(app.library.songsById.get(songId(100))?.isFavorite).toBe(1)
          })
        }
        if (scenario === 'focus elsewhere') search.focus()
        if (scenario === 'wheel') window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }))
      }
    } finally {
      release.resolve(undefined)
      update?.resolve(undefined)
    }
    await vi.waitFor(
      () => {
        expect(app.library.songsById.get(songId(101))?.title).toBe(title)
        expect(app.library.listsCurrent).toBe(true)
        expect(app.library.indexState).toBe(scenario === 'degraded index' ? 'degraded' : 'ready')
        expect(highlight()).toBe(false)
      },
      { timeout: 3000 },
    )
    await app.settle()
    expect(pending).toHaveBeenCalledTimes(scenario === 'newer read' ? 2 : 1)
    expect(currentSearch(app.library.session)?.text).toBe('folder')
    const matches = app.library.search('folder')
    expect(matches).toContain(songId(1))
    expect(matches).toHaveLength(scenario === 'still excluded' ? 100 : 101)
    if (scenario === 'still excluded') {
      expect(rows()[99]).toBe(songId(1))
      expect(document.activeElement).toBe(target)
      return
    }
    expect(matches).toContain(songId(101))
    expect(rows()[0]).toBe(songId(101))
    if (scenario === 'focus elsewhere' || scenario === 'wheel' || scenario === 'newer read') {
      expect(rows()).toHaveLength(100)
      expect(rows()).not.toContain(songId(1))
      if (scenario === 'focus elsewhere') expect(document.activeElement).toBe(search)
      return
    }
    expect(rows()[100]).toBe(songId(1))
    expect(link(1).element).toBe(target)
    expect(document.activeElement).toBe(target)
  })

  it.each(['route', 'owner'])(
    'does not apply a late snapshot to a new %s after highlight expiry',
    async (boundary) => {
      const target = await returnToLastVisible(3)
      const { pending, release } = holdListRead()
      try {
        await tables().songs.update(songId(1), { deletedAt: 9000, touchRev: 1 })
        await vi.waitFor(() => {
          expect(pending).toHaveBeenCalledOnce()
        })
        await waitForMarkExpiry(target)
        if (boundary === 'route') {
          await app.router.push('/library?lang=en')
          await app.settle()
        } else {
          await app.switchTo(BOB, [song(1, { title: 'Folder B' })])
        }
        await searchFor('folder')
      } finally {
        release.resolve(undefined)
      }
      await vi.waitFor(() => {
        expect(app.library.listsCurrent).toBe(true)
        expect(app.library.indexReady).toBe(true)
        if (boundary === 'route') expect(rows()).not.toContain(songId(1))
        else expect(link(1).text()).toBe('Folder B')
      })
      await app.settle()
      expect(currentSearch(app.library.session)?.text).toBe('folder')
      expect(highlight()).toBe(false)
      expect(document.activeElement).not.toBe(get('song-count').element)
      expect(document.activeElement).not.toBe(target)
    },
  )

  it.each([
    'summary',
    'heading',
    'focus elsewhere',
    'new input',
    'early release',
    'wheel',
    'ArrowDown',
    'wheel and key empty',
    'late wheel',
    'superseding write',
    'wheel then focus',
  ])('handles a peer deletion after initial return focus: %s', async (scenario) => {
    const empty = scenario === 'heading' || scenario === 'wheel and key empty'
    const files = [song(1, { title: 'Folder', isFavorite: true })]
    if (!empty) files.push(song(2, { title: 'Envelope', isFavorite: true }))
    const origin = '/library?sort=recent&fav=1'
    app = await libraryApp(files, origin, { history: createListSafeHistory(), shell: true })
    await searchFor('folder')
    await open(1)
    await back()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(link(1).element)
      expect(highlight()).toBe(true)
    })
    const target = link(1).element
    const input = app.wrapper.get<HTMLInputElement>('#library-search')
    const fallback = empty
      ? app.wrapper.get<HTMLElement>('#library-heading')
      : app.wrapper.get<HTMLElement>('[data-testid="song-count"]')
    const focus = vi.spyOn(fallback.element, 'focus')
    const scroll = vi.spyOn(window, 'scrollBy')
    const moveFocus = ['focus elsewhere', 'new input', 'wheel then focus'].includes(scenario)
    const gesture = scenario.includes('wheel') || scenario === 'ArrowDown'
    const { pending, release } = holdListRead()
    try {
      await tables().songs.update(songId(1), { deletedAt: 9000, touchRev: 1 })
      await vi.waitFor(() => {
        expect(pending).toHaveBeenCalledOnce()
        expect(app.library.listsCurrent).toBe(false)
        expect(app.library.listReadPending).toBe(true)
      })
      expect(highlight()).toBe(true)
      if ((!gesture && scenario !== 'early release') || scenario === 'late wheel')
        await waitForMarkExpiry(target)
      expect(currentSearch(app.library.session)?.text).toBe('folder')
      expect(document.activeElement).toBe(target)
      if (scenario === 'superseding write') {
        // A second real read must deliver the deletion before the first is released.
        await tables().songs.update(songId(2), { title: 'Parcel', touchedAt: 9100, touchRev: 1 })
        await vi.waitFor(() => {
          expect(pending).toHaveBeenCalledTimes(2)
          expect(app.library.listsCurrent).toBe(true)
          expect(app.library.songsById.get(songId(2))?.title).toBe('Parcel')
        })
      }
      if (gesture) {
        if (scenario.includes('wheel'))
          target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 60 }))
        if (scenario === 'ArrowDown' || empty)
          target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
        await nextTick()
        expect(highlight()).toBe(false)
        expect(document.activeElement).toBe(target)
      }
      if (moveFocus) input.element.focus()
      if (scenario === 'new input') await input.setValue('envelope')
    } finally {
      release.resolve(undefined)
    }
    await vi.waitFor(() => {
      expect(app.library.listsCurrent).toBe(true)
      expect(app.library.indexReady).toBe(true)
      expect(app.library.songsById.has(songId(1))).toBe(false)
      if (scenario === 'new input')
        expect(currentSearch(app.library.session)?.text).toBe('envelope')
      else expect(currentSearch(app.library.session)).toBeNull()
    })
    await app.settle()
    expect(app.router.currentRoute.value.fullPath).toBe(origin)
    expect(target.isConnected).toBe(false)
    expect(highlight()).toBe(false)
    expect(rows()).toEqual(empty ? [] : [songId(2)])
    if (moveFocus) {
      expect(document.activeElement).toBe(input.element)
      expect(focus).not.toHaveBeenCalled()
    } else {
      expect(document.activeElement).toBe(fallback.element)
      if (gesture || scenario === 'superseding write') {
        expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
        expect(scroll).not.toHaveBeenCalled()
      }
    }
  })

  it.each(['owned', 'wheel', 'later update'])(
    'handles only the list read already pending at expiry across row 100 (%s)',
    async (intent) => {
      const target = await returnToLastVisible(101)
      const { pending, release } = holdListRead()
      // For the later-update control the first read leaves the order unchanged.
      const firstId = intent === 'later update' ? 101 : 1
      const promote = (id: number, touchedAt: number) =>
        tables().songs.update(songId(id), { isFavorite: 1, touchedAt, touchRev: 1 })
      try {
        await promote(firstId, 9000)
        await vi.waitFor(() => {
          expect(pending).toHaveBeenCalledOnce()
        })
        await waitForMarkExpiry(target)
        window.dispatchEvent(new Event('resize'))
        await app.settle()
        expect(highlight()).toBe(false)
        if (intent === 'wheel') window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }))
      } finally {
        release.resolve(undefined)
      }
      await vi.waitFor(() => {
        expect(app.library.indexReady).toBe(true)
        expect(app.library.songsById.get(songId(firstId))?.isFavorite).toBe(1)
      })
      await app.settle()
      expect(highlight()).toBe(false)
      if (intent === 'later update') {
        expect(rows()).toHaveLength(100)
        expect(document.activeElement).toBe(target)
        const refocus = vi.spyOn(target, 'focus')
        await promote(1, 9100)
        await vi.waitFor(() => {
          expect(rows()[0]).toBe(songId(1))
          expect(app.library.indexReady).toBe(true)
        })
        await app.settle()
        expect(refocus).not.toHaveBeenCalled()
      }
      expect(rows()[0]).toBe(songId(1))
      expect(app.library.search('folder')).toContain(songId(2))
      expect(highlight()).toBe(false)
      if (intent === 'owned') {
        expect(rows()[100]).toBe(songId(2))
        expect(link(2).element).toBe(target)
        expect(document.activeElement).toBe(target)
      } else {
        expect(rows()).toHaveLength(100)
        expect(rows()).not.toContain(songId(2))
      }
    },
  )

  it('returns to the same song from Print while its detail is pending', async () => {
    app = await libraryApp(samples, '/library?fav=1', { history: createStandaloneWebHistory() })
    await searchFor('box')
    await open(1)
    const detail = live.readSongDetail
    const release = deferred<undefined>()
    vi.spyOn(live, 'readSongDetail').mockImplementationOnce((id) => async (db) => {
      await release.promise
      return detail(id)(db)
    })
    try {
      await app.router.replace(`/songs/${songId(1)}/print`)
      await app.settle()
      expect(get('print-back').attributes('href')).toBe(`/songs/${songId(1)}`)
      await get('print-back').trigger('click')
      await vi.waitFor(() => {
        expect(app.router.currentRoute.value.name).toBe('song')
        expect(app.wrapper.find('[data-testid="song-back"]').exists()).toBe(true)
      })
    } finally {
      release.resolve(undefined)
    }
    await back()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(link(1).element)
    })
    expect(currentSearch(app.library.session)?.text).toBe('box')
  })

  it.each([
    { mode: 'browser', focus: 'print-back' },
    { mode: 'standalone', focus: 'print-back' },
    { mode: 'browser', focus: 'print-heading' },
  ])(
    'preserves the public Library and summary on Print Back after deletion ($mode) with focus on $focus',
    async ({ mode, focus }) => {
      const files = Array.from({ length: 103 }, (_, index) =>
        song(index + 1, {
          title: `Folder ${String(index + 1).padStart(3, '0')}`,
          isFavorite: true,
        }),
      )
      const inventory = chart(1, 103, 'Checklist: envelopes, labels and paper.', 'Inventory')
      const origin = '/library?sort=recent&fav=1&lang=en'
      app = await libraryApp([...files, inventory], origin, {
        history: mode === 'browser' ? createListSafeHistory() : createStandaloneWebHistory(),
      })
      await searchFor('folder')
      expect(rows()).toHaveLength(100)
      await get('show-more-songs').trigger('click')
      expect(rows().at(-1)).toBe(songId(103))
      await open(103)
      await app.router.replace({
        name: 'song-print',
        params: { songId: songId(103) },
        query: { arrangement: inventory.id },
      })
      await vi.waitFor(() => {
        expect(get('print-back').attributes('href')).toContain(`arrangement=${inventory.id}`)
        expect(currentSearch(app.library.session)?.text).toBe('folder')
      })
      const control = get(focus).element as HTMLElement
      control.focus()
      expect(document.activeElement).toBe(control)
      await tables().songs.update(songId(103), { deletedAt: 9000, touchRev: 1 })
      await vi.waitFor(() => {
        expect(app.wrapper.find('[data-testid="print-not-found"]').exists()).toBe(true)
      })
      expect(get('print-back').attributes('aria-label')).toBe(t('song.backToLibrary'))
      expect(document.activeElement).toBe(control)
      expect(currentSearch(app.library.session)).toBeNull()
      await get('print-back').trigger('click')
      await vi.waitFor(() => {
        expect(app.router.currentRoute.value.fullPath).toBe(origin)
        expect(rows()).toHaveLength(102)
        expect(document.activeElement).toBe(get('song-count').element)
      })
      expect(get('song-sort-label').text()).toBe(t('library.sort.recent'))
      expect(highlight()).toBe(false)
      expect(currentSearch(app.library.session)).toBeNull()
    },
  )

  function holdMissingDetail() {
    const detail = live.readSongDetail
    const release = deferred<undefined>()
    const missing = deferred<undefined>()
    vi.spyOn(live, 'readSongDetail').mockImplementation((id) => async (db) => {
      const row = await detail(id)(db)
      if (!row.song) {
        missing.resolve(undefined)
        await release.promise
      }
      return row
    })
    return { release, missing: missing.promise }
  }

  it.each([
    'before Back',
    'after Back',
    'after scrolling',
    'after focusing search',
    'after typing',
  ])(
    'clears only the returned search on peer deletion confirmed %s without waiting for detail',
    async (timing) => {
      const files = Array.from({ length: 102 }, (_, index) =>
        song(index + 1, { title: `Folder ${index}`, isFavorite: true }),
      )
      files.push(song(103, { title: 'Envelope', isFavorite: true }))
      const origin = '/library?sort=recent&fav=1'
      const detail = holdMissingDetail()
      app = await libraryApp(files, origin, { history: createListSafeHistory() })
      await searchFor('folder')
      await get('show-more-songs').trigger('click')
      await open(1)
      const lists = deferred<undefined>()
      const read = live.readListSnapshot
      vi.spyOn(live, 'readListSnapshot').mockImplementationOnce(async (...args) => {
        await lists.promise
        return read(...args)
      })
      try {
        await tables().songs.update(songId(1), { deletedAt: 9000, touchRev: 1 })
        await detail.missing
        await vi.waitFor(() => {
          expect(app.library.listsCurrent).toBe(false)
        })
        if (timing === 'before Back') {
          lists.resolve(undefined)
          await vi.waitFor(() => {
            expect(app.library.listsCurrent).toBe(true)
            expect(app.library.songsById.has(songId(1))).toBe(false)
          })
        }
        app.router.back()
        await vi.waitFor(() => {
          expect(app.router.currentRoute.value.fullPath).toBe(origin)
          expect(app.wrapper.find('#library-search').exists()).toBe(true)
        })
        const focusedSearch = timing === 'after focusing search'
        const scrolled = timing === 'after scrolling'
        const typed = timing === 'after typing'
        const input = app.wrapper.get<HTMLInputElement>('#library-search')
        if (scrolled || typed) window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }))
        if (focusedSearch || typed) input.element.focus()
        if (typed) await input.setValue('envelope')
        const active = document.activeElement
        if (timing !== 'before Back') {
          expect(currentSearch(app.library.session)?.text).toBe('folder')
          lists.resolve(undefined)
        }
        if (typed) {
          await vi.waitFor(() => {
            expect(app.library.listsCurrent).toBe(true)
            expect(currentSearch(app.library.session)?.text).toBe('envelope')
            expect(rows()).toEqual([songId(103)])
          })
          expect(document.activeElement).toBe(input.element)
          expect(highlight()).toBe(false)
          return
        }
        await vi.waitFor(() => {
          expect(currentSearch(app.library.session)).toBeNull()
          expect(document.activeElement).toBe(
            scrolled || focusedSearch ? active : get('song-count').element,
          )
        })
        if (scrolled || focusedSearch) {
          await app.settle()
          expect(document.activeElement).toBe(active)
        }
      } finally {
        lists.resolve(undefined)
        detail.release.resolve(undefined)
      }
      await app.settle()
      expect((get('library-search').element as HTMLInputElement).value).toBe('')
      expect(get('song-sort-label').text()).toBe(t('library.sort.recent'))
      expect(rows()).toHaveLength(102)
      expect(rows()).toContain(songId(103))
      expect(highlight()).toBe(false)
    },
  )

  it('clears private search before the deleted detail read can finish and focuses the empty Library', async () => {
    const { release } = holdMissingDetail()
    app = await libraryApp([song(1, { title: 'Envelope', isFavorite: true })], '/library?fav=1')
    await searchFor('envelope')
    await open(1)
    await get('song-more').trigger('click')
    await app.settle()
    const clickDelete = (selector: string) => {
      const button = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (item) => item.textContent.trim() === t('action.deleteSong'),
      )
      if (!button) throw new Error('Missing delete action')
      button.click()
    }
    clickDelete('[role="menuitem"]')
    await app.settle()
    clickDelete('[data-testid="confirm-dialog"] button')
    await vi.waitFor(() => {
      expect(app.router.currentRoute.value.fullPath).toBe('/library?fav=1')
      expect(app.library.listSongs).toHaveLength(0)
      expect(document.activeElement).toBe(app.wrapper.get('#library-heading').element)
    })
    release.resolve(undefined)
    expect(highlight()).toBe(false)
    expect(currentSearch(app.library.session)).toBeNull()
  })

  it('never hands a position to the same ID in a different account', async () => {
    app = await libraryApp(samples, '/library', {
      shell: true,
      history: createStandaloneWebHistory(),
    })
    await searchFor('box')
    await open(1)
    await app.switchTo(BOB, [song(1, { title: 'Packet' })])
    await back()
    expect(link(1).text()).toBe('Packet')
    expect(document.activeElement).toBe(app.wrapper.get('#library-heading').element)
    expect(highlight()).toBe(false)
    expect((get('library-search').element as HTMLInputElement).value).toBe('')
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
