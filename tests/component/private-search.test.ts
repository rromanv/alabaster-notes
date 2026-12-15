import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { libraryTables } from '@/db/records'
import { createStandaloneWebHistory, getSongListOrigin } from '@/router'
import { createListSafeHistory } from '@/router/library-history'

import { ALICE, BOB } from '../support/fake-api'
import { libraryApp, song, songId, type LibraryApp } from './library-harness'

const boxes = [song(1, { title: 'Folder48', isFavorite: true }), song(2, { title: 'Envelope' })]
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

  it.each([createListSafeHistory, createStandaloneWebHistory])(
    'scrubs the initial URL and adjacent history before Vue can replay them (%s)',
    async (createHistory) => {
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
