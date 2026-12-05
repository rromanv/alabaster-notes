import { describe, expect, expectTypeOf, it } from 'vitest'

import { createDeviceRegistry } from '@/db/device-db'
import { openExistingLibrary } from '@/db/library-schema'
import { readActiveProfile, type Profile } from '@/db/profiles'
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

// A3 replaces A1's readLibraryStatus with validated profile reads (A3 PLAN.md §4.2, §15 C7):
// invalid stored state still counts as absent and is still never rewritten.
describe('device state read-back', () => {
  const PROFILE: Profile = {
    userId: '10000000-0000-4000-8000-000000000001',
    libraryId: '20000000-0000-4000-8000-000000000001',
    email: 'alice@example.test',
    libraryName: 'Alice songbook',
    deviceId: 'dddddddd-0000-4000-8000-000000000001',
    enrolledAt: 1,
    deviceRegisteredAt: null,
    lastActiveAt: 1,
  }

  async function activeWith(pointer: unknown, profile?: unknown): Promise<Profile | null> {
    const idb = freshIndexedDb()
    const registry = createDeviceRegistry(idb.deps)
    expect(await registry.open()).toBe('open')
    const db = registry.db
    if (db === null) throw new Error('registry not open')
    if (pointer !== undefined) await db.table('deviceState').put(pointer)
    if (profile !== undefined) await db.table('profiles').put(profile)
    const active = await readActiveProfile(db)
    expect(await db.table('deviceState').get('activeUserId')).toEqual(pointer)
    if (profile !== undefined) {
      expect(await db.table('profiles').get((profile as { userId: string }).userId)).toEqual(
        profile,
      )
    }
    registry.dispose()
    expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
    return active
  }

  it('reads a missing pointer as no active profile', async () => {
    expect(await activeWith(undefined)).toBeNull()
  })

  it('reads a null active user as no active profile', async () => {
    expect(await activeWith({ key: 'activeUserId', userId: null })).toBeNull()
  })

  it.each([
    { key: 'activeUserId', userId: 42 },
    { key: 'activeUserId', userId: '' },
    { key: 'activeUserId' },
  ])('treats invalid state %j as absent', async (record) => {
    expect(await activeWith(record)).toBeNull()
  })

  it('a pointer with no profile record is absent', async () => {
    expect(await activeWith({ key: 'activeUserId', userId: PROFILE.userId })).toBeNull()
  })

  it.each([
    ['a non-UUID library', { ...PROFILE, libraryId: 'lib1' }],
    ['a missing device ID', { ...PROFILE, deviceId: undefined }],
    ['a negative time', { ...PROFILE, enrolledAt: -1 }],
  ])('treats a profile with %s as absent and never rewrites it', async (_name, profile) => {
    expect(await activeWith({ key: 'activeUserId', userId: PROFILE.userId }, profile)).toBeNull()
  })

  it('reads a valid pointer and profile', async () => {
    expect(await activeWith({ key: 'activeUserId', userId: PROFILE.userId }, PROFILE)).toEqual(
      PROFILE,
    )
  })
})
