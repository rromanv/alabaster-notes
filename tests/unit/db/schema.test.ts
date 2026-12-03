import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { DEVICE_SCHEMA } from '@/db/schema/device'
import { LIBRARY_SCHEMA } from '@/db/schema/library'
import { assertAdditiveHistory, SchemaHistoryError, type SchemaVersion } from '@/db/schema/types'
import { libraryTables, type SongRecord } from '@/db/records'

import { freshIndexedDb, nativeSnapshot } from '../../support/idb'
import { createLibraryDbForTest } from '../../support/library-db'

const FIXTURES = fileURLToPath(new URL('../../fixtures/db/', import.meta.url))

const DECLARATIONS: Readonly<Record<string, readonly SchemaVersion[]>> = {
  device: DEVICE_SCHEMA,
  library: LIBRARY_SCHEMA,
}

function fixture(db: string, version: number): unknown {
  return JSON.parse(readFileSync(`${FIXTURES}${db}-v${version}.stores.json`, 'utf8'))
}

describe('frozen schema fixtures', () => {
  it.each(Object.entries(DECLARATIONS))(
    '%s: every declaration equals its fixture',
    (db, schema) => {
      for (const entry of schema) {
        expect(fixture(db, entry.version)).toEqual({ version: entry.version, stores: entry.stores })
      }
    },
  )

  it('has no fixture without a declaration (a past version was never removed)', () => {
    for (const file of readdirSync(FIXTURES)) {
      const match = /^(\w+)-v(\d+)\.stores\.json$/.exec(file)
      expect(match, file).not.toBeNull()
      const [, db = '', version = '0'] = match ?? []
      const declared = DECLARATIONS[db]?.some((entry) => entry.version === Number(version))
      expect(declared, `${file} has no declaration`).toBe(true)
    }
  })

  it.each(Object.entries(DECLARATIONS))('%s: history is strictly additive', (_db, schema) => {
    expect(() => {
      assertAdditiveHistory(schema)
    }).not.toThrow()
  })
})

describe('additive-history rule', () => {
  const v1: SchemaVersion = { version: 1, stores: { songs: 'id, title', tags: 'id' } }

  it.each<[string, SchemaVersion[]]>([
    ['a skipped version', [v1, { version: 3, stores: v1.stores }]],
    ['a version that does not start at 1', [{ version: 2, stores: v1.stores }]],
    ['a dropped store', [v1, { version: 2, stores: { songs: 'id, title' } }]],
    ['a dropped index', [v1, { version: 2, stores: { songs: 'id', tags: 'id' } }]],
    ['a changed primary key', [v1, { version: 2, stores: { songs: '++id, title', tags: 'id' } }]],
    [
      'a store retired with null',
      [v1, { version: 2, stores: { ...v1.stores, tags: null as unknown as string } }],
    ],
  ])('rejects %s', (_label, history) => {
    expect(() => {
      assertAdditiveHistory(history)
    }).toThrow(SchemaHistoryError)
  })

  it('accepts a new store and a new index', () => {
    expect(() => {
      assertAdditiveHistory([
        v1,
        { version: 2, stores: { songs: 'id, title, author', tags: 'id', notes: 'id' } },
      ])
    }).not.toThrow()
  })
})

describe('migration harness', () => {
  /** A test-only additive v2 of the library schema, reused for every future version. */
  const LIBRARY_V2: readonly SchemaVersion[] = [
    ...LIBRARY_SCHEMA,
    {
      version: 2,
      stores: {
        ...(LIBRARY_SCHEMA[0]?.stores ?? {}),
        songs: 'id, updatedAt, titleSort, isFavorite, isDraft, isArchived, language, author',
        attachments: 'id, songId',
      },
      upgrade: async (tx) => {
        await tx
          .table('songs')
          .toCollection()
          .modify((song: { author?: string }) => {
            song.author ??= ''
          })
      },
    },
  ]

  it('upgrades v1 to an additive v2 and keeps every record', async () => {
    const idb = freshIndexedDb()
    const v1 = await createLibraryDbForTest('lib1', idb.deps)
    const tables = libraryTables(v1)
    const song: SongRecord = {
      id: 'song-1',
      libraryId: 'lib1',
      title: 'Amazing Grace',
      titleSort: 'amazing grace',
      language: 'en',
      isFavorite: 1,
      isDraft: 0,
      isArchived: 0,
      revision: null,
      updatedAt: 1,
      deletedAt: null,
    }
    await tables.songs.put(song)
    await tables.tags.put({
      id: 'tag-1',
      libraryId: 'lib1',
      label: 'Hymn',
      normalizedLabel: 'hymn',
      revision: null,
      updatedAt: 1,
      deletedAt: null,
    })
    await tables.outbox.add({
      opId: 'op-1',
      userId: 'u1',
      libraryId: 'lib1',
      entityType: 'song',
      entityId: 'song-1',
      baseRevision: null,
      mutation: { kind: 'create' },
      status: 'pending',
      attempts: 0,
      createdAt: 1,
    })
    v1.close()

    const v2 = await createLibraryDbForTest('lib1', idb.deps, LIBRARY_V2)
    expect(await v2.table('songs').get('song-1')).toEqual({ ...song, author: '' })
    expect(await v2.table('songs').where('author').equals('').count()).toBe(1)
    expect(await v2.table('tags').count()).toBe(1)
    expect(await v2.table('outbox').where('opId').equals('op-1').count()).toBe(1)
    v2.close()
    const snapshot = await nativeSnapshot(idb.raw, 'alabaster-library-lib1')
    expect(snapshot.version).toBe(20)
    expect(snapshot.stores.attachments).toBeDefined()
    expect(idb.deleteCalls).toEqual([])
  })
})
