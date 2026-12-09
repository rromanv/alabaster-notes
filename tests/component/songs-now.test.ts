import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { libraryTables } from '@/db/records'
import { LibraryReadError } from '@/stores/library'

import { BOB } from '../support/fake-api'
import { enrolledLibrary, type EnrolledLibrary } from '../support/library-session'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | null = null
const extras: EnrolledLibrary[] = []

afterEach(() => {
  app?.close()
  app = null
  for (const extra of extras.splice(0)) extra.close()
  vi.restoreAllMocks()
})

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

describe('library store songsNow', () => {
  it('reads only songs without querying tags or songTags and sees fresh writes and tombstones', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' }), chart(1, 1, '[G]Alpha')])
    const db = must(app.library.access()?.library()?.db)
    const tables = libraryTables(db)

    await tables.tags.put({
      id: '70000000-0000-4000-8000-000000000001',
      libraryId: app.enrolled.session.libraryId,
      label: 'Worship',
      normalizedLabel: 'worship',
      revision: 1,
      updatedAt: 1000,
      deletedAt: null,
    })
    await tables.songTags.put({
      id: '80000000-0000-4000-8000-000000000001',
      libraryId: app.enrolled.session.libraryId,
      songId: songId(1),
      tagId: '70000000-0000-4000-8000-000000000001',
      revision: 1,
      updatedAt: 1000,
      deletedAt: null,
    })
    await app.settle()

    const tagsSpy = vi.spyOn(tables.tags, 'toArray')
    const songTagsSpy = vi.spyOn(tables.songTags, 'toArray')
    const seenStores: string[][] = []
    const originalTx = db.core.transaction.bind(db.core)
    vi.spyOn(db.core, 'transaction').mockImplementation((stores, mode, options) => {
      seenStores.push([...stores])
      return originalTx(stores, mode, options)
    })

    const initial = await app.library.songsNow()
    expect(initial.map((entry) => entry.title)).toEqual(['Alpha'])
    expect(tagsSpy).not.toHaveBeenCalled()
    expect(songTagsSpy).not.toHaveBeenCalled()
    expect(seenStores.length).toBeGreaterThan(0)
    expect(seenStores.every((stores) => stores.length === 1 && stores[0] === 'songs')).toBe(true)

    // Fresh array: mutating the result never alters cached store state.
    initial.pop()
    expect(app.library.lists?.songs).toHaveLength(1)

    // Immediately reflects direct writes and tombstones without waiting for liveQuery.
    const existing = must(await tables.songs.get(songId(1)))
    await tables.songs.put({
      ...existing,
      id: songId(2),
      title: 'Beta',
      titleSort: 'beta',
    })
    await tables.songs.put({ ...existing, deletedAt: 9000 })

    const fresh = await app.library.songsNow()
    expect(fresh.map((entry) => entry.title)).toEqual(['Beta'])
  })

  it('isolates libraries across account switch, mismatched handle, and in-flight stop', async () => {
    app = await libraryApp([song(1, { title: 'Alice Song' })])
    expect((await app.library.songsNow()).map((entry) => entry.title)).toEqual(['Alice Song'])

    await app.switchTo(BOB, [song(2, { title: 'Bob Song' })])
    expect((await app.library.songsNow()).map((entry) => entry.title)).toEqual(['Bob Song'])

    // Mismatched session vs open database handle refuses to read another library.
    const aliceExtra = await enrolledLibrary([song(3, { title: 'Other Alice' })])
    extras.push(aliceExtra)
    const { access: aliceAccess } = await aliceExtra.connection()
    const previousSession = must(app.library.session)
    app.library.session = {
      userId: previousSession.userId,
      libraryId: aliceExtra.session.libraryId,
    }
    await expect(app.library.songsNow()).rejects.toThrow(LibraryReadError)
    app.library.session = previousSession
    expect(aliceAccess.library()?.state).toBe('open')

    // In-flight read that finishes after stop/switch rejects without marking the handle unavailable.
    const bobHandle = must(app.library.access()?.library())
    const bobDb = must(bobHandle.db)
    const bobSongsCore = libraryTables(bobDb).songs.core
    const realQuery = bobSongsCore.query.bind(bobSongsCore)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(bobSongsCore, 'query').mockImplementationOnce(async (req) => {
      await held
      return realQuery(req)
    })
    const pending = app.library.songsNow()
    app.library.stop()
    release()
    await expect(pending).rejects.toThrow(LibraryReadError)
    expect(bobHandle.state).toBe('open')

    // Stopped session refuses reads even while handle stays open.
    await expect(app.library.songsNow()).rejects.toThrow(LibraryReadError)
  })

  it('marks the open handle unavailable on a read failure, unless the session moved on', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' })])
    const handle = must(app.library.access()?.library())
    const db = must(handle.db)
    vi.spyOn(libraryTables(db).songs.core, 'query').mockRejectedValueOnce(
      new DOMException('read failed', 'UnknownError'),
    )

    await expect(app.library.songsNow()).rejects.toThrow(LibraryReadError)
    expect(handle.state).toBe('unavailable')
  })

  it('ignores a late read rejection after stop without marking the handle unavailable', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' })])
    const handle = must(app.library.access()?.library())
    const db = must(handle.db)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(libraryTables(db).songs.core, 'query').mockImplementationOnce(async () => {
      await held
      throw new DOMException('late read failed', 'UnknownError')
    })

    const pending = app.library.songsNow()
    app.library.stop()
    release()
    await expect(pending).rejects.toThrow(LibraryReadError)
    expect(handle.state).toBe('open')
  })
})
