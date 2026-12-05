import { Dexie } from 'dexie'
import { forceCloseDatabase, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createDeviceRegistry } from '@/db/device-db'
import { readActiveProfile } from '@/db/profiles'
import { createDexie, CreationForbidden, TEST_LIBRARY_CREATION } from '@/db/factory'
import { LIBRARY_SCHEMA } from '@/db/library-schema'
import { DEVICE_DB_NAME, libraryDbName } from '@/db/names'
import { classifyOpenFailure, ManagedDatabase, type DatabaseState } from '@/db/open'
import { DEVICE_SCHEMA } from '@/db/schema/device'

import {
  databaseNames,
  deferred,
  eventually,
  freshIndexedDb,
  manualTimers,
  nativeSnapshot,
  rawOpen,
  type TestIndexedDb,
} from '../../support/idb'

/**
 * PR Council Round 1 (Sol) reproductions for the opening protocol: lifecycle
 * transitions invalidate in-flight attempts, attempts serialize per factory and
 * name, and a same-version database is published only if its schema matches.
 */
let idb: TestIndexedDb
const managed: ManagedDatabase[] = []

function track(db: ManagedDatabase): { db: ManagedDatabase; states: DatabaseState[] } {
  managed.push(db)
  const states: DatabaseState[] = []
  db.subscribe((state) => states.push(state))
  return { db, states }
}

function tick(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  for (const db of managed.splice(0)) db.dispose()
  expect(idb.deleteCalls).toEqual([])
})

describe('lifecycle transitions invalidate in-flight attempts', () => {
  it('suspend during the probe: no native open, nothing created, and it stays suspended', async () => {
    const gate = deferred<IDBDatabaseInfo[]>()
    idb = freshIndexedDb(() => ({ databases: () => gate.promise }))
    const { db, states } = track(createDeviceRegistry(idb.deps))
    const opening = db.open()
    db.suspend()
    gate.resolve([])
    expect(await opening).toBe('suspended')
    await tick()
    expect(idb.openCalls).toEqual([])
    expect(await databaseNames(idb.raw)).toEqual([])
    expect(states).toEqual(['suspended'])
  })

  it('suspend during the probe: a rejected probe does not replace suspended', async () => {
    const gate = deferred<IDBDatabaseInfo[]>()
    idb = freshIndexedDb(() => ({ databases: () => gate.promise }))
    const { db } = track(createDeviceRegistry(idb.deps))
    const opening = db.open()
    db.suspend()
    gate.reject(new Error('unavailable'))
    expect(await opening).toBe('suspended')
    expect(db.state).toBe('suspended')
  })

  it('dispose during the probe: no native open and nothing created', async () => {
    const gate = deferred<IDBDatabaseInfo[]>()
    idb = freshIndexedDb(() => ({ databases: () => gate.promise }))
    const db = createDeviceRegistry(idb.deps)
    const opening = db.open()
    db.dispose()
    gate.resolve([])
    await opening
    await tick()
    expect(idb.openCalls).toEqual([])
    expect(await databaseNames(idb.raw)).toEqual([])
    // Nothing reopens a disposed database.
    expect(await db.open()).toBe(db.state)
    expect(idb.openCalls).toEqual([])
  })

  it('suspend while a native open is blocked: the late events never replace suspended', async () => {
    idb = freshIndexedDb()
    // An older connection at native 1 blocks the upgrade to native 10.
    const holder = await rawOpen(idb.raw, DEVICE_DB_NAME, 1, (database) => {
      database.createObjectStore('deviceState', { keyPath: 'key' })
    })
    const { db, states } = track(createDeviceRegistry(idb.deps))
    const opening = db.open()
    await eventually(
      () => db.state,
      (state) => state === 'blocked',
    )
    db.suspend()
    holder.close()
    expect(await opening).toBe('suspended')
    await tick(50)
    expect(states.at(-1)).toBe('suspended')
    expect(states.filter((state) => state === 'blocked')).toHaveLength(1)
    // The abandoned upgrade was rolled back: the database is still at native 1.
    const after = await rawOpen(idb.raw, DEVICE_DB_NAME)
    expect(after.version).toBe(1)
    after.close()
  })

  it('resume re-probes before opening', async () => {
    let probes = 0
    idb = freshIndexedDb((raw) => ({
      databases: () => {
        probes += 1
        return raw.databases()
      },
    }))
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('open')
    const before = probes
    db.suspend()
    db.resume()
    await eventually(
      () => db.state,
      (state) => state === 'open',
    )
    expect(probes).toBe(before + 1)
  })
})

describe('serialization', () => {
  it('two managers for one database on one factory never probe concurrently', async () => {
    const gate = deferred<IDBDatabaseInfo[]>()
    let probes = 0
    idb = freshIndexedDb((raw) => ({
      databases: () => {
        probes += 1
        return probes === 1 ? gate.promise.then(() => raw.databases()) : raw.databases()
      },
    }))
    const first = track(createDeviceRegistry(idb.deps)).db
    const second = track(createDeviceRegistry(idb.deps)).db
    const firstOpen = first.open()
    const secondOpen = second.open()
    expect(probes).toBe(1)
    gate.resolve([])
    expect(await Promise.all([firstOpen, secondOpen])).toEqual(['open', 'open'])
    expect(probes).toBe(2)
  })

  it('a subscriber that re-enters open() joins the attempt: one native open, no leak', async () => {
    let unavailable = true
    const connections: IDBDatabase[] = []
    idb = freshIndexedDb((raw) => ({
      databases: () => (unavailable ? Promise.reject(new Error('transient')) : raw.databases()),
      open: (name, version) => {
        const request = raw.open(name, version)
        request.addEventListener('success', () => {
          connections.push(request.result)
        })
        return request
      },
    }))
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    unavailable = false
    let reentrant: Promise<DatabaseState> | undefined
    db.subscribe((state) => {
      if (state === 'opening') reentrant = db.open()
    })
    expect(await db.open()).toBe('open')
    expect(await reentrant).toBe('open')
    expect(idb.openCalls).toEqual([[DEVICE_DB_NAME, 10]])
    db.dispose()
    const closed = connections.map((connection) => {
      try {
        connection.transaction('deviceState')
        return false
      } catch (error) {
        return error instanceof Error && error.name === 'InvalidStateError'
      }
    })
    expect(closed).toEqual([true])
  })
})

describe('publication requires the declared schema', () => {
  it('refuses an empty native v10 registry as unavailable, without patching it', async () => {
    idb = freshIndexedDb()
    const empty = await rawOpen(idb.raw, DEVICE_DB_NAME, 10)
    empty.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    expect(db.db).toBeNull()
    const after = await rawOpen(idb.raw, DEVICE_DB_NAME)
    expect([after.version, [...after.objectStoreNames]]).toEqual([10, []])
    after.close()
  })

  it('refuses a v10 registry whose unique index is not unique', async () => {
    idb = freshIndexedDb()
    const wrong = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, (database) => {
      const profiles = database.createObjectStore('profiles', { keyPath: 'userId' })
      profiles.createIndex('libraryId', 'libraryId', { unique: false })
      profiles.createIndex('lastActiveAt', 'lastActiveAt')
      database.createObjectStore('deviceState', { keyPath: 'key' })
    })
    wrong.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
  })

  it('a registry that cannot be read reports unavailable instead of hanging on checking', async () => {
    idb = freshIndexedDb()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('open')
    const handle = db.db
    expect(handle).not.toBeNull()
    if (handle !== null) {
      forceCloseDatabase(handle.backendDB() as unknown as Parameters<typeof forceCloseDatabase>[0])
      await expect(readActiveProfile(handle)).rejects.toBeDefined()
    }
    db.markUnavailable()
    expect(db.state).toBe('unavailable')
    expect(await db.open()).toBe('open')
  })
})

describe('permits and error mapping (A4)', () => {
  it('revokes an unused permit when Dexie fails before any native open', async () => {
    idb = freshIndexedDb()
    // Dexie rejects before it reaches the guarded factory, so the permit is never consumed.
    const early = vi
      .spyOn(Dexie.prototype, 'open')
      .mockRejectedValueOnce(new Error('failed before the native open'))
    try {
      const { db } = track(createDeviceRegistry(idb.deps))
      expect(await db.open()).toBe('unavailable')
      expect(idb.openCalls).toEqual([])
      expect(db.activePermitCount).toBe(0)
    } finally {
      early.mockRestore()
    }
  })

  it('every forced close→recover cycle starts with an immediate re-run and ends open', async () => {
    idb = freshIndexedDb()
    const timers = manualTimers()
    const { db } = track(createDeviceRegistry(idb.deps, { timers }))
    expect(await db.open()).toBe('open')
    for (let cycle = 1; cycle <= 4; cycle++) {
      const handle = db.db
      expect(handle).not.toBeNull()
      if (handle === null) return
      forceCloseDatabase(handle.backendDB() as unknown as Parameters<typeof forceCloseDatabase>[0])
      await eventually(
        () => db.state,
        (state) => state === 'reconnecting',
      )
      // A successful re-run restores the full budget, so each cycle starts at 0 ms.
      expect(timers.pending.map((timer) => timer.ms)).toEqual([0])
      timers.runNext()
      await eventually(
        () => db.state,
        (state) => state === 'open',
      )
      expect(db.nativeOpenCount).toBe(cycle + 1)
      expect(db.activePermitCount).toBe(0)
    }
  })
  it('leaves no live permit when the native open throws (the guard consumes it first)', async () => {
    idb = freshIndexedDb(() => ({
      open: () => {
        throw new DOMException('no', 'UnknownError')
      },
    }))
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    expect(db.activePermitCount).toBe(0)
  })

  it('leaves no live permit after a successful open (the guard consumes it first)', async () => {
    idb = freshIndexedDb()
    const timers = manualTimers()
    const { db } = track(createDeviceRegistry(idb.deps, { timers }))
    expect(await db.open()).toBe('open')
    expect(db.activePermitCount).toBe(0)
  })

  it.each<[string, DatabaseState]>([
    ['UnpermittedOpen', 'unavailable'],
    ['StaleOpenRejected', 'unavailable'],
    ['SchemaMismatch', 'unavailable'],
    ['QuotaExceededError', 'unavailable'],
  ])('maps %s at this build’s version to %s', (name, state) => {
    expect(
      classifyOpenFailure(
        new Set([name]),
        { kind: 'present', nativeVersion: 10 },
        10,
        'create-or-open',
      ),
    ).toBe(state)
  })

  it('maps any failure to newer-version once the database is above this build', () => {
    expect(
      classifyOpenFailure(
        new Set(['UnpermittedOpen']),
        { kind: 'present', nativeVersion: 20 },
        10,
        'create-or-open',
      ),
    ).toBe('newer-version')
  })

  it('maps a refused creation in open-existing mode to absent', () => {
    expect(
      classifyOpenFailure(
        new Set(['AbsentOnOpen']),
        { kind: 'present', nativeVersion: 10 },
        10,
        'open-existing',
      ),
    ).toBe('absent')
    expect(classifyOpenFailure(new Set(), { kind: 'missing' }, 10, 'open-existing')).toBe('absent')
  })
})

describe('library creation is test-only (A5)', () => {
  it('refuses create mode for a library database at runtime', () => {
    idb = freshIndexedDb()
    const name = libraryDbName('lib1')
    expect(() => createDexie(name, LIBRARY_SCHEMA, 'create-or-open', idb.deps)).toThrow(
      CreationForbidden,
    )
    expect(
      () =>
        new ManagedDatabase({
          name,
          schema: LIBRARY_SCHEMA,
          mode: 'create-or-open',
          deps: idb.deps,
        }),
    ).toThrow(CreationForbidden)
  })

  it('allows it only with the test capability, and never for the device registry check', () => {
    idb = freshIndexedDb()
    expect(() =>
      createDexie(
        libraryDbName('lib1'),
        LIBRARY_SCHEMA,
        'create-or-open',
        idb.deps,
        TEST_LIBRARY_CREATION,
      ),
    ).not.toThrow()
    expect(() =>
      createDexie(DEVICE_DB_NAME, DEVICE_SCHEMA, 'create-or-open', idb.deps),
    ).not.toThrow()
  })
})

/** The registry exactly as DEVICE_SCHEMA declares it, at native 10. */
function declaredRegistry(database: IDBDatabase): void {
  const profiles = database.createObjectStore('profiles', { keyPath: 'userId' })
  profiles.createIndex('libraryId', 'libraryId', { unique: true })
  profiles.createIndex('lastActiveAt', 'lastActiveAt')
  database.createObjectStore('deviceState', { keyPath: 'key' })
}

describe('PR Council Round 2: the opening protocol', () => {
  it('a resumed attempt waits for the abandoned blocked open, says blocked, and opens once it finishes', async () => {
    idb = freshIndexedDb()
    const holder = await rawOpen(idb.raw, DEVICE_DB_NAME, 1, (database) => {
      database.createObjectStore('deviceState', { keyPath: 'key' })
    })
    const { db, states } = track(createDeviceRegistry(idb.deps))
    void db.open()
    await eventually(
      () => db.state,
      (state) => state === 'blocked',
    )
    db.suspend()
    db.resume()
    await tick(50)
    // The first native request is still queued in the browser: no second one yet,
    // and the window explains what it is waiting for.
    expect(idb.openCalls).toHaveLength(1)
    expect(db.state).toBe('blocked')
    expect(states.slice(-2)).toEqual(['suspended', 'blocked'])

    holder.close()
    await eventually(
      () => db.state,
      (state) => state === 'open',
    )
    expect(idb.openCalls).toHaveLength(2)
  })

  it('open() while suspended does nothing until resume', async () => {
    idb = freshIndexedDb()
    const { db } = track(createDeviceRegistry(idb.deps))
    db.suspend()
    expect(await db.open()).toBe('suspended')
    await tick()
    expect(idb.openCalls).toEqual([])
    expect(await databaseNames(idb.raw)).toEqual([])
    db.resume()
    await eventually(
      () => db.state,
      (state) => state === 'open',
    )
  })

  it('a browser without IndexedDB reports unavailable instead of throwing', async () => {
    const deps = { indexedDB: undefined as unknown as IDBFactory, IDBKeyRange }
    const db = createDeviceRegistry(deps)
    managed.push(db)
    idb = freshIndexedDb() // for the afterEach deleteCalls check
    expect(await db.open()).toBe('unavailable')
  })

  it('refuses a v10 registry with an undeclared unique index, without patching it', async () => {
    idb = freshIndexedDb()
    const extra = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, (database, tx) => {
      declaredRegistry(database)
      tx.objectStore('deviceState').createIndex('userId', 'userId', { unique: true })
    })
    extra.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
    const after = await nativeSnapshot(idb.raw, DEVICE_DB_NAME)
    expect(after.stores.deviceState?.indexes).toEqual(['userId'])
  })

  it('refuses a v10 registry with an undeclared store', async () => {
    idb = freshIndexedDb()
    const extra = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, (database) => {
      declaredRegistry(database)
      database.createObjectStore('stray', { keyPath: 'id' })
    })
    extra.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
  })

  it('refuses a v10 registry whose index has another name, though its key path matches (PR Council R3)', async () => {
    idb = freshIndexedDb()
    const renamed = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, (database) => {
      const profiles = database.createObjectStore('profiles', { keyPath: 'userId' })
      profiles.createIndex('byLibrary', 'libraryId', { unique: true })
      profiles.createIndex('lastActiveAt', 'lastActiveAt')
      database.createObjectStore('deviceState', { keyPath: 'key' })
    })
    renamed.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('unavailable')
  })

  it('still opens a v10 registry that matches the declaration exactly', async () => {
    idb = freshIndexedDb()
    const exact = await rawOpen(idb.raw, DEVICE_DB_NAME, 10, declaredRegistry)
    exact.close()
    const { db } = track(createDeviceRegistry(idb.deps))
    expect(await db.open()).toBe('open')
  })
})
