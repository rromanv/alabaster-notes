import { afterEach, describe, expect, it } from 'vitest'

import { createDeviceRegistry } from '@/db/device-db'
import { openExistingLibrary } from '@/db/library-schema'
import { DEVICE_DB_NAME, libraryDbName } from '@/db/names'
import { ManagedDatabase, type DatabaseState } from '@/db/open'
import { DEVICE_SCHEMA } from '@/db/schema/device'
import type { SchemaVersion } from '@/db/schema/types'

import {
  databaseNames,
  eventually,
  freshIndexedDb,
  manualTimers,
  nativeSnapshot,
  rawDelete,
  rawOpen,
  type TestIndexedDb,
} from '../../support/idb'
import { createLibraryDbForTest, openWithSchemaForTest } from '../../support/library-db'

/** A test-only additive v2 of the device registry: one new index, one new store. */
const DEVICE_V2: readonly SchemaVersion[] = [
  ...DEVICE_SCHEMA,
  {
    version: 2,
    stores: {
      profiles: 'userId, &libraryId, lastActiveAt, displayName',
      deviceState: 'key',
      futureOnly: 'id',
    },
  },
]

const ITEMS_V1: readonly SchemaVersion[] = [{ version: 1, stores: { items: 'id' } }]
const ITEMS_V2: readonly SchemaVersion[] = [
  ...ITEMS_V1,
  { version: 2, stores: { items: 'id, name' } },
]

let idb: TestIndexedDb
const opened: ManagedDatabase[] = []

function track(db: ManagedDatabase): { db: ManagedDatabase; states: DatabaseState[] } {
  opened.push(db)
  const states: DatabaseState[] = []
  db.subscribe((state) => states.push(state))
  return { db, states }
}

function tick(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  for (const db of opened.splice(0)) db.dispose()
  // A spy confirms no scenario ever deletes a database (PLAN.md §5.3 step 7).
  expect(idb.deleteCalls).toEqual([])
})

describe('opening protocol', () => {
  it('creates the device registry on a fresh profile', async () => {
    idb = freshIndexedDb()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('open')
    expect(db.nativeOpenCount).toBe(1)
    const snapshot = await nativeSnapshot(idb.raw, DEVICE_DB_NAME)
    expect(snapshot.version).toBe(10)
    expect(Object.keys(snapshot.stores).sort()).toEqual(['deviceState', 'profiles'])
  })

  it('never opens a database installed by a newer schema', async () => {
    idb = freshIndexedDb()
    const v2 = await openWithSchemaForTest(DEVICE_DB_NAME, DEVICE_V2, idb.deps)
    await v2.table('deviceState').put({ key: 'activeUserId', userId: 'u1' })
    v2.close()
    const before = await nativeSnapshot(idb.raw, DEVICE_DB_NAME)

    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('newer-version')
    expect(db.nativeOpenCount).toBe(0)
    expect(await nativeSnapshot(idb.raw, DEVICE_DB_NAME)).toEqual(before)
    const reread = await openWithSchemaForTest(DEVICE_DB_NAME, DEVICE_V2, idb.deps)
    expect(await reread.table('deviceState').get('activeUserId')).toEqual({
      key: 'activeUserId',
      userId: 'u1',
    })
    reread.close()
  })

  it('rejects an open interleaved with a newer upgrade, leaving it untouched', async () => {
    let upgraded = false
    idb = freshIndexedDb((raw) => ({
      // The probe reads v1, then a v2 connection upgrades to native 20 before the open.
      async databases() {
        const list = await raw.databases()
        if (!upgraded) {
          upgraded = true
          const v2 = await openWithSchemaForTest(DEVICE_DB_NAME, DEVICE_V2, {
            indexedDB: raw,
            IDBKeyRange: idb.deps.IDBKeyRange,
          })
          await v2.table('profiles').put({ userId: 'u1', libraryId: 'lib1', lastActiveAt: 1 })
          v2.close()
        }
        return list
      },
    }))
    const v1 = await openWithSchemaForTest(DEVICE_DB_NAME, DEVICE_SCHEMA, {
      indexedDB: idb.raw,
      IDBKeyRange: idb.deps.IDBKeyRange,
    })
    v1.close()

    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('newer-version')
    const snapshot = await nativeSnapshot(idb.raw, DEVICE_DB_NAME)
    expect(snapshot.version).toBe(20)
    expect(snapshot.stores.profiles?.indexes).toContain('displayName')
    expect(snapshot.stores.futureOnly).toBeDefined()

    // A failure that already has a state triggers no further guarded opens.
    const opensAfterSettling = idb.openCalls.length
    await tick(50)
    expect(idb.openCalls.length).toBe(opensAfterSettling)
  })

  it('treats a same-version schema mismatch as unavailable, never patching it', async () => {
    idb = freshIndexedDb()
    // Native 10 with a profiles store that lacks Dexie's declared indexes.
    const raw = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, (database) => {
      database.createObjectStore('profiles', { keyPath: 'userId' })
      database.createObjectStore('deviceState', { keyPath: 'key' })
    })
    raw.close()
    const before = await nativeSnapshot(idb.raw, DEVICE_DB_NAME)

    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    expect(await nativeSnapshot(idb.raw, DEVICE_DB_NAME)).toEqual(before)
  })

  it('reports blocked, then opens once the other connection closes', async () => {
    idb = freshIndexedDb()
    const holder = await rawOpen(idb.raw, 'items', 10, (database) => {
      database.createObjectStore('items', { keyPath: 'id' })
    })
    const { db, states } = track(
      new ManagedDatabase({
        name: 'items',
        schema: ITEMS_V2,
        mode: 'create-or-open',
        deps: idb.deps,
      }),
    )
    const result = db.open()
    await eventually(
      () => db.state,
      (state) => state === 'blocked',
    )
    holder.close()
    expect(await result).toBe('open')
    expect(states).toEqual(['blocked', 'open'])
  })

  it('closes on versionchange and never reopens on its own', async () => {
    idb = freshIndexedDb()
    const { db } = track(
      new ManagedDatabase({
        name: 'items',
        schema: ITEMS_V1,
        mode: 'create-or-open',
        deps: idb.deps,
      }),
    )
    expect(await db.open()).toBe('open')
    const handle = db.db
    expect(handle).not.toBeNull()

    const newer = await rawOpen(idb.raw, 'items', 20)
    newer.close()
    expect(db.state).toBe('closed-by-newer-version')
    await expect(handle?.table('items').toArray()).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    })
    await tick(50)
    expect(db.nativeOpenCount).toBe(1)
    expect(db.state).toBe('closed-by-newer-version')
  })

  it('re-runs once when the database is deleted elsewhere (newVersion null)', async () => {
    idb = freshIndexedDb()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('open')
    await rawDelete(idb.raw, DEVICE_DB_NAME)
    await eventually(
      () => db.state,
      (state) => state === 'open' && db.nativeOpenCount === 2,
    )
    expect(await databaseNames(idb.raw)).toEqual([DEVICE_DB_NAME])
  })

  describe("Dexie's InvalidStateError retry", () => {
    it('is rejected for lack of a permit; the protocol then reconnects', async () => {
      idb = freshIndexedDb()
      const timers = manualTimers()
      const { db, states } = track(createDeviceRegistry(idb.deps, { timers }))
      expect(await db.open()).toBe('open')
      const handle = db.db
      handle?.backendDB().close()

      await expect(handle?.table('deviceState').get('activeUserId')).rejects.toMatchObject({
        name: 'UnpermittedOpen',
      })
      expect(db.state).toBe('reconnecting')
      expect(db.nativeOpenCount).toBe(1)
      expect(timers.pending.map((entry) => entry.ms)).toEqual([0])

      timers.runNext()
      await eventually(
        () => db.state,
        (state) => state === 'open',
      )
      // The re-run reports `reconnecting` until it settles; it never flips to `opening`.
      expect(states).toEqual(['open', 'reconnecting', 'open'])
      expect(db.nativeOpenCount).toBe(2)
    })

    it('recreates a deleted device registry only through the protocol', async () => {
      idb = freshIndexedDb()
      const timers = manualTimers()
      const { db } = track(createDeviceRegistry(idb.deps, { timers }))
      expect(await db.open()).toBe('open')
      const handle = db.db
      handle?.backendDB().close()
      await rawDelete(idb.raw, DEVICE_DB_NAME)

      await expect(handle?.table('deviceState').get('activeUserId')).rejects.toBeDefined()
      // The retry was refused, so nothing recreated the database behind our back.
      expect(await databaseNames(idb.raw)).toEqual([])

      timers.runNext()
      await eventually(
        () => db.state,
        (state) => state === 'open',
      )
      expect(await databaseNames(idb.raw)).toEqual([DEVICE_DB_NAME])
    })

    it('reads a deleted open-existing library as absent and creates nothing', async () => {
      idb = freshIndexedDb()
      const timers = manualTimers()
      const fixture = await createLibraryDbForTest('lib1', idb.deps)
      fixture.close()
      const { db } = track(openExistingLibrary('lib1', idb.deps, { timers }))
      expect(await db.open()).toBe('open')
      const handle = db.db
      handle?.backendDB().close()
      await rawDelete(idb.raw, libraryDbName('lib1'))

      await expect(handle?.table('songs').toArray()).rejects.toBeDefined()
      timers.runNext()
      await eventually(
        () => db.state,
        (state) => state === 'absent',
      )
      expect(await databaseNames(idb.raw)).toEqual([])
    })
  })

  it('never leaks a permit to a later Dexie retry (leaked-permit scenario)', async () => {
    idb = freshIndexedDb()
    const timers = manualTimers()
    const { db } = track(createDeviceRegistry(idb.deps, { timers }))
    expect(await db.open()).toBe('open')
    // An explicit open on an already-open database grants nothing.
    expect(await db.open()).toBe('open')
    const handle = db.db
    handle?.backendDB().close()
    await rawDelete(idb.raw, DEVICE_DB_NAME)
    await expect(handle?.table('deviceState').get('activeUserId')).rejects.toMatchObject({
      name: 'UnpermittedOpen',
    })
    expect(await databaseNames(idb.raw)).toEqual([])
    expect(db.nativeOpenCount).toBe(1)
  })

  it('serializes overlapping attempts into one native open', async () => {
    idb = freshIndexedDb()
    const { db } = track(createDeviceRegistry(idb.deps))
    const [first, second] = await Promise.all([db.open(), db.open()])
    expect([first, second]).toEqual(['open', 'open'])
    expect(db.nativeOpenCount).toBe(1)
    expect(idb.openCalls).toEqual([[DEVICE_DB_NAME, 10]])
  })

  it('creates nothing when opening a missing library in open-existing mode', async () => {
    idb = freshIndexedDb()
    const { db } = track(openExistingLibrary('missing', idb.deps))
    expect(await db.open()).toBe('absent')
    expect(db.nativeOpenCount).toBe(0)
    expect(await databaseNames(idb.raw)).toEqual([])
  })

  it('aborts creation when a library vanishes between probe and open', async () => {
    let probes = 0
    idb = freshIndexedDb((raw) => ({
      // The first probe is stale and claims the library exists; the open would create it.
      databases() {
        probes += 1
        return probes === 1
          ? Promise.resolve([{ name: libraryDbName('gone'), version: 10 }])
          : raw.databases()
      },
    }))
    const { db } = track(openExistingLibrary('gone', idb.deps))
    expect(await db.open()).toBe('absent')
    expect(db.nativeOpenCount).toBe(1)
    expect(await databaseNames(idb.raw)).toEqual([])
  })

  it('stops the bounded automatic re-run after three failures', async () => {
    let failProbe = false
    idb = freshIndexedDb((raw) => ({
      databases: () => (failProbe ? Promise.reject(new Error('storage is gone')) : raw.databases()),
    }))
    const timers = manualTimers()
    const { db } = track(createDeviceRegistry(idb.deps, { timers }))
    expect(await db.open()).toBe('open')
    db.db?.backendDB().close()
    await expect(db.db?.table('deviceState').toArray()).rejects.toBeDefined()
    expect(db.state).toBe('reconnecting')

    failProbe = true
    const delays: number[] = []
    while (timers.pending.length > 0) {
      delays.push(timers.runNext())
      await tick()
    }
    expect(delays).toEqual([0, 10_000, 10_000])
    expect(db.state).toBe('unavailable')

    // Try again resets the budget and recovers once storage is back.
    failProbe = false
    expect(await db.open()).toBe('open')
  })

  it('leaves a database at v1 with its data when a v2 upgrade throws', async () => {
    idb = freshIndexedDb()
    const v1 = await openWithSchemaForTest('items', ITEMS_V1, idb.deps)
    await v1.table('items').put({ id: 'a', name: 'kept' })
    v1.close()
    const failing: readonly SchemaVersion[] = [
      ...ITEMS_V1,
      {
        version: 2,
        stores: { items: 'id, name' },
        upgrade: () => {
          throw new Error('transform failed')
        },
      },
    ]
    const { db } = track(
      new ManagedDatabase({
        name: 'items',
        schema: failing,
        mode: 'create-or-open',
        deps: idb.deps,
      }),
    )
    expect(await db.open()).toBe('unavailable')
    expect((await nativeSnapshot(idb.raw, 'items')).version).toBe(10)
    const reread = await openWithSchemaForTest('items', ITEMS_V1, idb.deps)
    expect(await reread.table('items').get('a')).toEqual({ id: 'a', name: 'kept' })
    reread.close()
  })

  it.each([['QuotaExceededError'], ['UnknownError']])(
    'maps %s on open to unavailable without further native opens',
    async (errorName) => {
      idb = freshIndexedDb(() => ({
        open: () => {
          throw new DOMException('simulated', errorName)
        },
      }))
      const { db } = track(createDeviceRegistry(idb.deps))
      expect(await db.open()).toBe('unavailable')
      expect(idb.openCalls).toHaveLength(1)
    },
  )

  it('is unavailable when indexedDB.databases() is missing', async () => {
    idb = freshIndexedDb(() => ({ withoutDatabases: true }))
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    expect(db.nativeOpenCount).toBe(0)
  })
})
