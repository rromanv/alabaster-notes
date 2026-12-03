import { describe, expect, expectTypeOf, it } from 'vitest'

import { createDeviceRegistry, readLibraryStatus } from '@/db/device-db'
import { openExistingLibrary } from '@/db/library-schema'
import { InvalidLibraryId, libraryDbName } from '@/db/names'
import {
  libraryTables,
  type ArrangementRecord,
  type ConflictRecord,
  type MetaRecord,
  type OutboxEntry,
  type PreferenceRecord,
  type SetlistEntryRecord,
  type SetlistRecord,
  type SongRecord,
  type SongTagRecord,
  type TagRecord,
} from '@/db/records'

import { databaseNames, freshIndexedDb } from '../../support/idb'
import { createLibraryDbForTest } from '../../support/library-db'

function song(id: string): SongRecord {
  return {
    id,
    libraryId: 'lib1',
    title: 'Be Thou My Vision',
    titleSort: 'be thou my vision',
    language: 'en',
    isFavorite: 0,
    isDraft: 0,
    isArchived: 0,
    revision: null,
    updatedAt: 1,
    deletedAt: null,
  }
}

function outbox(opId: string, entityId: string): OutboxEntry {
  return {
    opId,
    userId: 'u1',
    libraryId: 'lib1',
    entityType: 'song',
    entityId,
    baseRevision: null,
    mutation: { kind: 'upsert' },
    status: 'pending',
    attempts: 0,
    createdAt: 1,
  }
}

describe('entities and outbox share one database', () => {
  it('rolls back the entity when the outbox insert fails', async () => {
    const idb = freshIndexedDb()
    const db = await createLibraryDbForTest('lib1', idb.deps)
    const tables = libraryTables(db)
    await tables.outbox.add(outbox('op-1', 'song-0'))

    await expect(
      db.transaction('rw', tables.songs, tables.outbox, async () => {
        await tables.songs.put(song('song-1'))
        // A duplicate opId violates the unique index, aborting the whole transaction.
        await tables.outbox.add(outbox('op-1', 'song-1'))
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })

    expect(await tables.songs.get('song-1')).toBeUndefined()
    expect(await tables.outbox.count()).toBe(1)
    db.close()
  })

  it('commits both together when the outbox insert succeeds', async () => {
    const idb = freshIndexedDb()
    const db = await createLibraryDbForTest('lib1', idb.deps)
    const tables = libraryTables(db)
    await db.transaction('rw', tables.songs, tables.outbox, async () => {
      await tables.songs.put(song('song-1'))
      await tables.outbox.add(outbox('op-2', 'song-1'))
    })
    expect(await tables.songs.get('song-1')).toBeDefined()
    expect(
      (await tables.outbox.where('[entityType+entityId]').equals(['song', 'song-1']).first())?.seq,
    ).toBe(1)
    db.close()
  })
})

describe('library records', () => {
  it('carry libraryId on every record type', () => {
    expectTypeOf<SongRecord>().toHaveProperty('libraryId')
    expectTypeOf<ArrangementRecord>().toHaveProperty('libraryId')
    expectTypeOf<SetlistRecord>().toHaveProperty('libraryId')
    expectTypeOf<SetlistEntryRecord>().toHaveProperty('libraryId')
    expectTypeOf<TagRecord>().toHaveProperty('libraryId')
    expectTypeOf<SongTagRecord>().toHaveProperty('libraryId')
    expectTypeOf<PreferenceRecord>().toHaveProperty('libraryId')
    expectTypeOf<OutboxEntry>().toHaveProperty('libraryId')
    expectTypeOf<ConflictRecord>().toHaveProperty('libraryId')
    expectTypeOf<MetaRecord>().toHaveProperty('libraryId')
  })

  it('give every synced entity, including song–tag links, its own id', () => {
    expectTypeOf<SongTagRecord['id']>().toEqualTypeOf<string>()
    expectTypeOf<SetlistEntryRecord['id']>().toEqualTypeOf<string>()
    expectTypeOf<SongRecord['deletedAt']>().toEqualTypeOf<number | null>()
  })
})

describe('library IDs', () => {
  it.each(['', '../x', 'a b', '-lead', 'x'.repeat(65), 'café'])('rejects %j before use', (id) => {
    expect(() => libraryDbName(id)).toThrow(InvalidLibraryId)
    expect(() => openExistingLibrary(id, freshIndexedDb().deps)).toThrow(InvalidLibraryId)
  })

  it.each(['a', 'Lib_01', 'x'.repeat(64)])('accepts %j', (id) => {
    expect(libraryDbName(id)).toBe(`alabaster-library-${id}`)
  })
})

describe('device state read-back', () => {
  async function statusWith(record: unknown): Promise<'absent' | 'incomplete'> {
    const idb = freshIndexedDb()
    const registry = createDeviceRegistry(idb.deps)
    expect(await registry.open()).toBe('open')
    const db = registry.db
    if (db === null) throw new Error('registry not open')
    if (record !== undefined) await db.table('deviceState').put(record)
    const status = await readLibraryStatus(db)
    // Invalid state is never rewritten.
    expect(await db.table('deviceState').get('activeUserId')).toEqual(record)
    registry.dispose()
    expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
    return status
  }

  it('reads a missing record as absent', async () => {
    expect(await statusWith(undefined)).toBe('absent')
  })

  it('reads a null active user as absent', async () => {
    expect(await statusWith({ key: 'activeUserId', userId: null })).toBe('absent')
  })

  it.each([
    { key: 'activeUserId', userId: 42 },
    { key: 'activeUserId', userId: '' },
    { key: 'activeUserId' },
  ])('treats invalid state %j as absent', async (record) => {
    expect(await statusWith(record)).toBe('absent')
  })

  it('reads a recorded active user as incomplete (A1 cannot verify a library)', async () => {
    expect(await statusWith({ key: 'activeUserId', userId: 'u1' })).toBe('incomplete')
  })
})
