import type { Dexie } from 'dexie'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readLists, readLiveSongs } from '@/db/library/live'
import { createSong } from '@/db/library/operations'
import { libraryTables } from '@/db/records'

import { ALICE, BOB, sampleItems } from '../../support/fake-api'
import { freshIndexedDb } from '../../support/idb'
import { enrolledLibrary, type EnrolledLibrary } from '../../support/library-session'

const openLibraries: EnrolledLibrary[] = []

afterEach(() => {
  for (const library of openLibraries.splice(0)) library.close()
  vi.restoreAllMocks()
})

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

function recordTransactionStores(db: Dexie): string[][] {
  const seen: string[][] = []
  const original = db.core.transaction.bind(db.core)
  vi.spyOn(db.core, 'transaction').mockImplementation((stores, mode, options) => {
    seen.push([...stores])
    return original(stores, mode, options)
  })
  return seen
}

describe('readLiveSongs', () => {
  it('returns live songs matching readLists order and excludes tombstones', async () => {
    const library = await enrolledLibrary(sampleItems(3), ALICE)
    openLibraries.push(library)
    const { handle } = await library.connection()
    const db = must(handle.db)
    const tables = libraryTables(db)

    const second = must(await tables.songs.get('50000000-0000-4000-8000-000000000002'))
    await tables.songs.put({ ...second, deletedAt: 9000 })

    const liveSongs = await readLiveSongs(db, ALICE.library)
    const lists = await readLists(db, ALICE.library)

    expect(liveSongs).toEqual(lists.songs)
    expect(liveSongs.map((song) => song.id)).toEqual([
      '50000000-0000-4000-8000-000000000001',
      '50000000-0000-4000-8000-000000000003',
    ])
    expect(liveSongs.every((song) => song.deletedAt === null)).toBe(true)
  })

  it('queries only the songs table and never reads tags or songTags', async () => {
    const library = await enrolledLibrary(sampleItems(2), ALICE)
    openLibraries.push(library)
    const { access, handle } = await library.connection()
    const db = must(handle.db)

    let idCounter = 0
    const created = await createSong(
      {
        access,
        session: library.session,
        now: () => 5000,
        newId: () => `90000000-0000-4000-8000-${(++idCounter).toString(16).padStart(12, '0')}`,
      },
      {
        fields: {
          title: 'Tagged Song',
          alternateTitle: null,
          language: 'en',
          notes: null,
          sourceReference: null,
        },
        draft: false,
        tags: ['Worship', 'Sunday'],
        arrangementName: 'Original',
        source: '{title: Tagged Song}\n[G]Sing',
      },
    )
    expect(created.kind).toBe('ok')

    const tables = libraryTables(db)
    expect(await tables.tags.count()).toBe(2)
    expect(await tables.songTags.count()).toBe(2)

    const songsSpy = vi.spyOn(tables.songs, 'toArray')
    const tagsSpy = vi.spyOn(tables.tags, 'toArray')
    const songTagsSpy = vi.spyOn(tables.songTags, 'toArray')
    const txStores = recordTransactionStores(db)

    const songs = await readLiveSongs(db, ALICE.library)

    expect(songs).toHaveLength(3)
    expect(songsSpy).toHaveBeenCalledTimes(1)
    expect(tagsSpy).not.toHaveBeenCalled()
    expect(songTagsSpy).not.toHaveBeenCalled()
    expect(txStores.length).toBeGreaterThan(0)
    expect(txStores.every((stores) => stores.length === 1 && stores[0] === 'songs')).toBe(true)

    // Control: readLists does query tags and songTags on the same database.
    songsSpy.mockClear()
    tagsSpy.mockClear()
    songTagsSpy.mockClear()
    txStores.length = 0

    const lists = await readLists(db, ALICE.library)
    expect(lists.tags).toHaveLength(2)
    expect(lists.songTags).toHaveLength(2)
    expect(tagsSpy).toHaveBeenCalledTimes(1)
    expect(songTagsSpy).toHaveBeenCalledTimes(1)
    expect(new Set(txStores.flat())).toEqual(new Set(['songs', 'tags', 'songTags']))
  })

  it('enforces database and row-level library isolation', async () => {
    const idb = freshIndexedDb()
    const alice = await enrolledLibrary(sampleItems(2), ALICE, idb)
    const bob = await enrolledLibrary(sampleItems(1), BOB, idb)
    openLibraries.push(alice, bob)

    const aliceDb = must((await alice.connection()).handle.db)
    const bobDb = must((await bob.connection()).handle.db)

    expect((await readLiveSongs(aliceDb, ALICE.library)).map((s) => s.libraryId)).toEqual([
      ALICE.library,
      ALICE.library,
    ])
    expect((await readLiveSongs(bobDb, BOB.library)).map((s) => s.libraryId)).toEqual([BOB.library])
    expect(await readLiveSongs(bobDb, ALICE.library)).toEqual([])

    // Inject foreign-library rows into Alice's tables to verify row-level isolation.
    const aliceTables = libraryTables(aliceDb)
    const aliceSong = must(await aliceTables.songs.get('50000000-0000-4000-8000-000000000001'))
    await aliceTables.songs.put({
      ...aliceSong,
      id: '50000000-0000-4000-8000-000000000099',
      libraryId: BOB.library,
      title: 'Foreign Song',
    })
    await aliceTables.tags.bulkPut([
      {
        id: '70000000-0000-4000-8000-000000000001',
        libraryId: ALICE.library,
        label: 'Alice Tag',
        normalizedLabel: 'alice tag',
        revision: 1,
        updatedAt: 1000,
        deletedAt: null,
      },
      {
        id: '70000000-0000-4000-8000-000000000099',
        libraryId: BOB.library,
        label: 'Foreign Tag',
        normalizedLabel: 'foreign tag',
        revision: 1,
        updatedAt: 1000,
        deletedAt: null,
      },
    ])
    await aliceTables.songTags.bulkPut([
      {
        id: '80000000-0000-4000-8000-000000000001',
        libraryId: ALICE.library,
        songId: aliceSong.id,
        tagId: '70000000-0000-4000-8000-000000000001',
        revision: 1,
        updatedAt: 1000,
        deletedAt: null,
      },
      {
        id: '80000000-0000-4000-8000-000000000099',
        libraryId: BOB.library,
        songId: aliceSong.id,
        tagId: '70000000-0000-4000-8000-000000000099',
        revision: 1,
        updatedAt: 1000,
        deletedAt: null,
      },
    ])

    const aliceLive = await readLiveSongs(aliceDb, ALICE.library)
    const aliceLists = await readLists(aliceDb, ALICE.library)
    expect(aliceLive).toEqual(aliceLists.songs)
    expect(aliceLive.some((song) => song.id === '50000000-0000-4000-8000-000000000099')).toBe(false)
    expect(aliceLists.tags.map((tag) => tag.id)).toEqual(['70000000-0000-4000-8000-000000000001'])
    expect(aliceLists.songTags.map((link) => link.id)).toEqual([
      '80000000-0000-4000-8000-000000000001',
    ])
  })
})
