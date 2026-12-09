import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { libraryTables } from '@/db/records'
import { LibraryReadError } from '@/stores/library'

import { ALICE, BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | null = null

afterEach(() => {
  app?.close()
  app = null
  vi.restoreAllMocks()
})

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

async function expectReadError(promise: Promise<unknown>, message: string): Promise<void> {
  let caught: unknown
  try {
    await promise
  } catch (error: unknown) {
    caught = error
  }
  expect(caught).toBeInstanceOf(LibraryReadError)
  expect((caught as Error).message).toBe(message)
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

  it('re-emits lists from liveQuery on songs-only, tags-only, and songTags-only mutations', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' })])
    const db = must(app.library.access()?.library()?.db)
    const tables = libraryTables(db)
    const tagId = '70000000-0000-4000-8000-000000000001'
    const linkId = '80000000-0000-4000-8000-000000000001'

    expect(app.library.lists?.tags).toEqual([])
    expect(app.library.lists?.songTags).toEqual([])

    // Tag-only mutation triggers liveQuery.
    await tables.tags.put({
      id: tagId,
      libraryId: ALICE.library,
      label: 'Acoustic',
      normalizedLabel: 'acoustic',
      revision: 1,
      updatedAt: 1000,
      deletedAt: null,
    })
    await vi.waitFor(() => {
      expect(app?.library.lists?.tags.map((tag) => tag.label)).toEqual(['Acoustic'])
    })

    // SongTag-only mutation triggers liveQuery.
    await tables.songTags.put({
      id: linkId,
      libraryId: ALICE.library,
      songId: songId(1),
      tagId,
      revision: 1,
      updatedAt: 1000,
      deletedAt: null,
    })
    await vi.waitFor(() => {
      expect(app?.library.lists?.songTags.map((link) => link.id)).toEqual([linkId])
    })

    // Song-only mutation triggers liveQuery.
    const existing = must(await tables.songs.get(songId(1)))
    await tables.songs.put({ ...existing, title: 'Alpha Updated', titleSort: 'alpha updated' })
    await vi.waitFor(() => {
      expect(app?.library.lists?.songs.map((entry) => entry.title)).toEqual(['Alpha Updated'])
    })
  })

  it('isolates libraries across account switch, mismatched handle, and in-flight stop', async () => {
    app = await libraryApp([song(1, { title: 'Alice Song' })])
    expect((await app.library.songsNow()).map((entry) => entry.title)).toEqual(['Alice Song'])

    await app.switchTo(BOB, [song(2, { title: 'Bob Song' }), chart(2, 2, '[G]Bob chart')])
    expect((await app.library.songsNow()).map((entry) => entry.title)).toEqual(['Bob Song'])

    // Mismatched session vs open database handle refuses to read another library.
    const bobHandle = must(app.library.access()?.library())
    const previousSession = must(app.library.session)
    app.library.session = { userId: ALICE.id, libraryId: ALICE.library }
    await expectReadError(app.library.songsNow(), 'The songbook isn’t open.')
    app.library.session = previousSession
    expect(bobHandle.state).toBe('open')

    // In-flight songsNow that resolves after stop rejects via the generation guard.
    const bobDb = must(bobHandle.db)
    const bobSongsCore = libraryTables(bobDb).songs.core
    const realQuery = bobSongsCore.query.bind(bobSongsCore)
    let markQueried = () => {}
    const queried = new Promise<void>((resolve) => {
      markQueried = resolve
    })
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const querySpy = vi.spyOn(bobSongsCore, 'query').mockImplementationOnce(async (req) => {
      const result = await realQuery(req)
      expect(result.result).toHaveLength(1)
      markQueried()
      await held
      return result
    })
    const pending = app.library.songsNow()
    await queried
    expect(querySpy).toHaveBeenCalledTimes(1)
    app.library.stop()
    release()
    await expectReadError(pending, 'The songbook isn’t open.')
    expect(bobHandle.state).toBe('open')

    // Stopped session refuses reads even while handle stays open.
    await expectReadError(app.library.songsNow(), 'The songbook isn’t open.')
  })

  it('rejects an in-flight arrangementsOf read that resolves after stop without marking unavailable', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' }), chart(1, 1, '[G]Alpha')])
    const handle = must(app.library.access()?.library())
    const db = must(handle.db)
    const arrangementsTable = libraryTables(db).arrangements
    const originalWhere = arrangementsTable.where.bind(arrangementsTable)
    let markQueried = () => {}
    const queried = new Promise<void>((resolve) => {
      markQueried = resolve
    })
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(arrangementsTable, 'where').mockImplementationOnce(((index: string) => {
      const clause = originalWhere(index)
      const originalAnyOf = clause.anyOf.bind(clause)
      clause.anyOf = ((...args: Parameters<typeof originalAnyOf>) => {
        const collection = originalAnyOf(...args)
        const originalToArray = collection.toArray.bind(collection)
        collection.toArray = (async () => {
          const rows = await originalToArray()
          expect(rows).toHaveLength(1)
          markQueried()
          await held
          return rows
        }) as typeof collection.toArray
        return collection
      }) as typeof clause.anyOf
      return clause
    }) as typeof arrangementsTable.where)

    const pending = app.library.arrangementsOf([songId(1)])
    await queried
    app.library.stop()
    release()
    await expectReadError(pending, 'The songbook isn’t open.')
    expect(handle.state).toBe('open')
  })

  it('marks the open handle unavailable on a read failure, unless the session moved on', async () => {
    app = await libraryApp([song(1, { title: 'Alpha' })])
    const handle = must(app.library.access()?.library())
    const db = must(handle.db)
    vi.spyOn(libraryTables(db).songs.core, 'query').mockRejectedValueOnce(
      new DOMException('read failed', 'UnknownError'),
    )

    await expectReadError(app.library.songsNow(), 'A songbook read failed.')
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
    await expectReadError(pending, 'A songbook read failed.')
    expect(handle.state).toBe('open')
  })
})
