import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { t } from '@/copy'
import { libraryTables } from '@/db/records'
import { currentSearch } from '@/library/private-search'
import { createStandaloneWebHistory, getSongListOrigin } from '@/router'
import { createListSafeHistory } from '@/router/library-history'

import { ALICE, BOB } from '../support/fake-api'
import { libraryApp, song, songId, type LibraryApp } from './library-harness'

const boxes = [song(1, { title: 'Folder48', isFavorite: true }), song(2, { title: 'Envelope' })]
const histories = [
  { mode: 'browser', createHistory: createListSafeHistory },
  { mode: 'standalone', createHistory: createStandaloneWebHistory },
]
let app: LibraryApp
const input = () => app.wrapper.get<HTMLInputElement>('#library-search')
const rows = () => app.wrapper.findAll('[data-song]').map((row) => row.attributes('data-song'))

afterEach(() => {
  app.router.options.history.destroy()
  app.close()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

async function search(): Promise<void> {
  await input().setValue('folder48')
  await vi.waitFor(() => {
    expect(rows()).toEqual([songId(1)])
  })
  expect(app.router.currentRoute.value.fullPath).toBe('/library')
  expect(JSON.stringify(getSongListOrigin())).not.toContain('folder48')
}

describe('private searches', () => {
  it.each(histories)(
    'scrubs legacy object links by destination even with an empty route name ($mode)',
    async ({ createHistory }) => {
      app = await libraryApp(boxes, '/library', { history: createHistory() })
      const push = vi.spyOn(window.history, 'pushState')
      const replace = vi.spyOn(window.history, 'replaceState')
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const query = { q: 'private48', fav: '1' }
      const relative = { name: '', query }
      expect.soft(app.router.resolve(relative).href).toBe('/library?fav=1')
      await app.router.push(relative)
      expect.soft(getSongListOrigin()?.fullPath).toBe('/library?fav=1')
      expect.soft(window.location.search).toBe('?fav=1')
      const catchAll = { name: 'not-found', params: { pathMatch: ['library'] }, query }
      expect.soft(app.router.resolve(catchAll).href).toBe('/library?fav=1')
      const mixed = { name: 'library', path: '/library?q=private48%ZZ', query }
      await app.router.replace(mixed)
      expect(app.router.resolve({ name: 'settings', query }).query).toEqual(query)
      expect.soft(JSON.stringify(warnings.mock.calls)).not.toContain('private48')
      expect.soft(JSON.stringify([push.mock.calls, replace.mock.calls])).not.toContain('private48')
      expect(JSON.stringify(window.history.state)).not.toContain('private48')
    },
  )

  it.each(histories)(
    'cleans double-slash root and mixed legacy targets before diagnostics or history ($mode)',
    async ({ createHistory }) => {
      const old = '//?%71=private48%ZZ&fav=1'
      window.history.replaceState(
        { current: old, position: 3, back: old, forward: null },
        '',
        window.location.origin + old,
      )
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const replace = vi.spyOn(window.history, 'replaceState')
      const push = vi.spyOn(window.history, 'pushState')
      const history = createHistory()
      app = await libraryApp(boxes, history.location, { history })
      expect.soft(app.router.currentRoute.value.fullPath).toBe('/library?fav=1')
      expect.soft(window.history.state.back).toBe('/?fav=1')
      expect(input().element.value).toBe('')

      await app.router.push('/settings')
      const relative = './library?q=private48%ZZ&browse=recent&fav=1#main'
      expect.soft(app.router.resolve(relative).href).toBe('/library?sort=recent&fav=1#main')
      await app.router.push(relative)
      expect.soft(getSongListOrigin()?.fullPath).toBe('/library?sort=recent&fav=1#main')
      for (const path of ['/settings/../library', '/%2e/library']) {
        const legacy = `${path}?q=private48%ZZ&fav=1`
        expect.soft(app.router.resolve(legacy).href).toBe('/library?fav=1')
        await app.router.push(legacy)
        expect.soft(app.router.currentRoute.value.fullPath).toBe('/library?fav=1')
      }
      for (const path of ['/library#main', '/library?q=private48%ZZ', '../library?tag=a']) {
        const target = { path, query: { q: 'private48', fav: '1' } }
        expect.soft(app.router.resolve(target).href).toBe('/library?fav=1')
        await app.router.replace(target)
        expect.soft(app.router.currentRoute.value.fullPath).toBe('/library?fav=1')
      }
      expect(app.router.resolve('/settings?q=public').href).toBe('/settings?q=public')
      expect.soft(JSON.stringify(warnings.mock.calls)).not.toContain('private48')
      expect.soft(JSON.stringify([replace.mock.calls, push.mock.calls])).not.toContain('private48')
      expect(JSON.stringify([window.history.state, getSongListOrigin()])).not.toContain('private48')
    },
  )

  it('keeps the private search when clearing filters normalizes an equivalent URL', async () => {
    app = await libraryApp(boxes, '/library?fav=%31')
    await input().setValue('folder48')
    const label = () => app.wrapper.get('[data-testid="song-sort-label"]').text()
    await vi.waitFor(() => {
      expect(label()).toBe(t('library.sort.relevance'))
    })
    await app.wrapper.get('[data-testid="filters-trigger"]').trigger('click')
    await app.settle()
    const control = document.querySelector<HTMLSelectElement>('#library-sort')
    if (!control) throw new Error('Missing sort control')
    control.value = 'title'
    control.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    expect(label()).toBe(t('library.sort.title'))
    document.querySelector<HTMLButtonElement>('[data-testid="clear-filters"]')?.click()
    await app.settle()
    expect(input().element.value).toBe('folder48')
    expect(label()).toBe(t('library.sort.relevance'))
    expect(app.router.currentRoute.value.query).toEqual({ fav: '1' })
    await app.router.push('/library?fav=1')
    expect(input().element.value).toBe('')
  })

  it('does not turn browser Back to an unrelated deep link into a result opening', async () => {
    app = await libraryApp(boxes, `/songs/${songId(2)}`, { history: createListSafeHistory() })
    await app.router.push('/library')
    await app.settle()
    await search()
    app.router.back()
    await app.settle()
    expect(app.wrapper.get('#song-heading').text()).toContain('Envelope')
    await app.wrapper.get('[data-testid="song-back"]').trigger('click')
    await app.settle()
    expect(input().element.value).toBe('')
    expect(rows()).toHaveLength(2)
  })

  async function chooseLeaveAction(action: 'action.keepEditing' | 'action.leave') {
    await app.settle()
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="confirm-dialog"] button',
    )
    const button = [...buttons].find((item) => item.textContent.trim() === t(action))
    if (!button) throw new Error('Missing leave action')
    button.click()
    await app.settle()
  }

  it.each(['clean', 'dirty'])(
    'does not restore a later search when jumping past the origin to the same ID (%s details)',
    async (details) => {
      const detail = `/songs/${songId(1)}`
      app = await libraryApp(boxes, detail, { history: createListSafeHistory(), shell: true })
      await app.router.push('/library')
      await app.settle()
      await search()
      await app.wrapper.get('[data-song] a').trigger('click')
      await vi.waitFor(() => {
        expect(app.router.currentRoute.value.fullPath).toBe(detail)
      })
      await app.router.replace(`${detail}/edit`)
      await app.settle()
      if (details === 'dirty') {
        await app.wrapper.get('#field-title').setValue('Changed folder')
        app.router.go(-2)
        await chooseLeaveAction('action.keepEditing')
        expect(app.router.currentRoute.value.fullPath).toBe(`${detail}/edit`)
        expect(currentSearch(app.library.session)?.text).toBe('folder48')
      }
      app.router.go(-2)
      if (details === 'dirty') await chooseLeaveAction('action.leave')
      await vi.waitFor(() => {
        expect(app.router.currentRoute.value.fullPath).toBe(detail)
        expect(app.wrapper.find('[data-testid="song-back"]').exists()).toBe(true)
      })
      expect(currentSearch(app.library.session)).toBeNull()
      await app.wrapper.get('[data-testid="song-back"]').trigger('click')
      await app.settle()
      expect(input().element.value).toBe('')
      expect(rows()).toHaveLength(2)
      expect(document.activeElement).toBe(app.wrapper.get('#library-heading').element)
      expect(app.wrapper.find('[data-return-highlight]').exists()).toBe(false)
    },
  )

  it.each(['/settings/catalog-audit', '/library?fav=1'])(
    'keeps the public origin but not a private search after Back and Forward from %s',
    async (origin) => {
      app = await libraryApp(boxes, origin, { history: createListSafeHistory() })
      const position = window.history.state.position as number
      if (origin.startsWith('/library')) {
        await input().setValue('folder48')
        await vi.waitFor(() => {
          expect(app.wrapper.get('[data-testid="song-sort-label"]').text()).toBe(
            t('library.sort.relevance'),
          )
        })
      }
      await app.router.push(`/songs/${songId(1)}`)
      await app.settle()
      app.router.back()
      await app.settle()
      expect(app.router.currentRoute.value.fullPath).toBe(origin)
      if (origin.startsWith('/library')) expect(input().element.value).toBe('folder48')
      app.router.forward()
      await app.settle()
      await app.wrapper.get('[data-testid="song-back"]').trigger('click')
      await app.settle()
      expect(app.router.currentRoute.value.fullPath).toBe(origin)
      expect(window.history.state.position).toBe(position)
      if (origin.startsWith('/library')) expect(input().element.value).toBe('')
    },
  )

  it('retains the search and order only for confirmed native Back from dirty details', async () => {
    app = await libraryApp(boxes, '/library', { history: createListSafeHistory() })
    await search()
    await app.wrapper.get('[data-testid="filters-trigger"]').trigger('click')
    await app.settle()
    const control = document.querySelector<HTMLSelectElement>('#library-sort')
    if (!control) throw new Error('Missing sort control')
    control.value = 'recent'
    control.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    await app.router.push(`/songs/${songId(1)}`)
    await app.router.replace(`/songs/${songId(1)}/edit`)
    await app.settle()
    await app.wrapper.get('#field-title').setValue('Changed folder')
    for (const action of ['action.keepEditing', 'action.leave'] as const) {
      app.router.back()
      await chooseLeaveAction(action)
      if (action === 'action.keepEditing') {
        expect(app.wrapper.get<HTMLInputElement>('#field-title').element.value).toBe(
          'Changed folder',
        )
        expect(window.location.pathname).toBe(`/songs/${songId(1)}/edit`)
      }
    }
    expect(app.router.currentRoute.value.fullPath).toBe('/library')
    expect(input().element.value).toBe('folder48')
    expect(app.wrapper.get('[data-testid="song-sort-label"]').text()).toBe(t('library.sort.recent'))
    expect(rows()).toEqual([songId(1)])
  })

  it.each(['edit', 'print'])('forgets a result deleted on the %s detour', async (detour) => {
    app = await libraryApp(boxes)
    await search()
    await app.router.push(`/songs/${songId(1)}`)
    await app.router.replace(`/songs/${songId(1)}/${detour}`)
    await app.settle()
    const db = app.library.access()?.library()?.db
    if (!db) throw new Error('Missing library')
    await libraryTables(db).songs.update(songId(1), { deletedAt: 9000 })
    const notice = detour === 'edit' ? 'deleted-elsewhere' : 'print-not-found'
    await vi.waitFor(() => {
      expect(app.wrapper.find(`[data-testid="${notice}"]`).exists()).toBe(true)
    })
    app.router.back()
    await app.settle()
    expect(input().element.value).toBe('')
    expect(rows()).toEqual([songId(2)])
  })

  it('forgets a result when a live detail read confirms deletion before Back', async () => {
    app = await libraryApp(boxes)
    await search()
    await app.wrapper.get('[data-song] a').trigger('click')
    await app.settle()
    expect(app.wrapper.get('#song-heading').text()).toContain('Folder48')
    const db = app.library.access()?.library()?.db
    if (!db) throw new Error('Missing library')
    await libraryTables(db).songs.update(songId(1), { deletedAt: 9000 })
    await vi.waitFor(() => {
      expect(app.wrapper.get('#song-heading').text()).toBe(t('song.notFound'))
    })
    app.router.back()
    await app.settle()
    expect(input().element.value).toBe('')
    expect(rows()).toEqual([songId(2)])
  })

  it('returns to the current audit after switching owners while it is open', async () => {
    app = await libraryApp(boxes, '/settings/catalog-audit', {
      shell: true,
      history: createStandaloneWebHistory(),
    })
    await app.switchTo(BOB, [song(3, { title: 'Card' })])
    expect(getSongListOrigin()).toBeNull()
    await app.router.push(`/songs/${songId(3)}`)
    await app.settle()
    await app.wrapper.get('[data-testid="song-back"]').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('catalog-audit')
  })

  it.each(histories)(
    'keeps same-owner results across repeated signed-out checks, but not a new sign-out ($mode)',
    async ({ createHistory }) => {
      app = await libraryApp(boxes, '/library', { history: createHistory() })
      app.account.session = 'signed-out'
      await nextTick()
      await search()
      app.account.session = 'checking'
      app.account.session = 'signed-out'
      expect.soft(input().element.value).toBe('folder48')
      await app.wrapper.get('[data-testid="filter-favorites"]').trigger('click')
      await app.settle()
      await app.wrapper.get('[data-song] a').trigger('click')
      await app.settle()
      app.account.session = 'offline'
      app.account.session = 'checking'
      app.account.session = 'signed-out'
      expect.soft(getSongListOrigin()?.fullPath).toBe('/library?fav=1')
      await app.wrapper.get('[data-testid="song-back"]').trigger('click')
      await app.settle()
      expect.soft(app.router.currentRoute.value.fullPath).toBe('/library?fav=1')
      expect(input().element.value).toBe('folder48')
      app.account.session = 'signed-in'
      app.account.session = 'checking'
      app.account.session = 'signed-out'
      expect(input().element.value).toBe('')
      expect(getSongListOrigin()).toBeNull()
    },
  )

  it('resets even on duplicate visits and stripped legacy links but preserves skip navigation', async () => {
    app = await libraryApp(boxes)
    const db = app.library.access()?.library()?.db
    if (!db) throw new Error('Missing library')
    const { preferences, outbox } = libraryTables(db)
    const before = await preferences.toArray()
    const actionArgs: unknown[] = []
    const unsubscribe = app.library.$onAction(({ args }) => {
      actionArgs.push(args)
    })
    await search()
    unsubscribe()
    expect(JSON.stringify(actionArgs)).not.toContain('folder48')
    expect(await preferences.toArray()).toEqual(before)
    expect(await outbox.count()).toBe(0)
    await app.router.push('/library#main')
    expect(input().element.value).toBe('folder48')
    app.router.back()
    await app.settle()
    expect(input().element.value).toBe('folder48')
    await app.router.push('/library')
    expect(input().element.value).toBe('')
    expect(rows()).toHaveLength(2)
    await input().setValue('pending48')
    await app.router.push('/library?%71=old48%ZZ&q=second')
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(input().element.value).toBe('')
    expect(rows()).toHaveLength(2)
    expect(app.router.resolve({ name: 'library', query: { q: 'old48', fav: '1' } }).href).toBe(
      '/library?fav=1',
    )
    await app.router.replace('/?q=old48&fav=1&sort=title&browse=recent&tag=a&tag=b')
    expect(app.router.currentRoute.value.query).toEqual({
      sort: 'recent',
      fav: '1',
      tag: ['a', 'b'],
    })
    expect(input().element.value).toBe('')
    await app.router.push('/drafts?q=old48')
    expect(getSongListOrigin()?.fullPath).toBe('/library?status=drafts')
  })

  it.each(['sign-out', 'session', 'user', 'library', 'removal'])(
    'invalidates applied and pending text immediately on %s',
    async (cause) => {
      app = await libraryApp(boxes)
      await search()
      const before = input().element
      await input().setValue('pending48')
      const profile = app.account.profile
      if (!profile) throw new Error('Missing profile')
      if (cause === 'sign-out') app.account.signOut()
      if (cause === 'session') app.account.session = 'signed-out'
      if (cause === 'user') app.account.profile = { ...profile, userId: BOB.id }
      if (cause === 'library') app.account.profile = { ...profile, libraryId: BOB.library }
      if (cause === 'removal') app.account.profile = null
      expect(before.value).toBe('')
      expect(getSongListOrigin()).toBeNull()
      app.account.profile = profile
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(input().element.value).toBe('')
      expect(rows()).toHaveLength(2)
    },
  )

  it('never restores a prior owner after switching away from a result and back', async () => {
    app = await libraryApp(boxes, '/library', { shell: true })
    await search()
    await app.router.push(`/songs/${songId(1)}`)
    await app.switchTo(BOB, [song(3, { title: 'Card' })])
    await app.switchBack()
    expect(app.account.profile?.userId).toBe(ALICE.id)
    expect(getSongListOrigin()).toBeNull()
    app.router.back()
    await app.settle()
    expect(input().element.value).toBe('')
    expect(rows()).toHaveLength(2)
  })

  it.each(histories)(
    'scrubs the initial URL and adjacent history before Vue can replay them ($mode)',
    async ({ createHistory }) => {
      const old = '/?%71=private48%ZZ&fav=1'
      window.history.replaceState(
        { position: 5, back: '/drafts?q=private48', current: old, forward: null, other: 7 },
        '',
        old,
      )
      const replace = vi.spyOn(window.history, 'replaceState')
      const history = createHistory()
      expect(history.location).toBe('/?fav=1')
      app = await libraryApp(boxes, history.location, { history })
      expect(rows()).toEqual([songId(1)])
      expect(input().element.value).toBe('')
      const stale = {
        position: 4,
        current: '/Library/?q=private48',
        back: '/library?q=private48',
        forward: '/?q=private48',
        other: 7,
      }
      window.history.pushState(stale, '', stale.current)
      window.dispatchEvent(new PopStateEvent('popstate', { state: stale }))
      await app.settle()
      await app.router.replace('/library?sort=recent')
      expect(window.history.state).toMatchObject({
        position: 4,
        back: '/library',
        forward: '/',
        other: 7,
      })
      expect(JSON.stringify(replace.mock.calls)).not.toContain('private48')
    },
  )

  it('does not lose search on a cancelled exit or restore it after another destination', async () => {
    app = await libraryApp(boxes)
    await search()
    const remove = app.router.beforeEach(() => false)
    await app.router.push('/settings')
    remove()
    await nextTick()
    expect(input().element.value).toBe('folder48')
    await app.router.push('/settings')
    app.router.back()
    await app.settle()
    expect(input().element.value).toBe('')
    expect(rows()).toHaveLength(2)
  })
})
