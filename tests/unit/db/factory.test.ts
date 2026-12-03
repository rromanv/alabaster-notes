import { afterEach, describe, expect, it } from 'vitest'

import {
  createGuardedFactory,
  DeletionForbidden,
  StaleOpenRejected,
  UnpermittedOpen,
} from '@/db/factory'

import { databaseNames, freshIndexedDb, rawOpen, type TestIndexedDb } from '../../support/idb'

function settle(request: IDBOpenDBRequest): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error('open failed'))
    }
  })
}

let idb: TestIndexedDb

afterEach(() => {
  expect(idb.deleteCalls).toEqual([])
})

describe('guarded IDBFactory', () => {
  it('throws on an open without a permit', () => {
    idb = freshIndexedDb()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    expect(() => guard.factory.open('a', 10)).toThrow(UnpermittedOpen)
    expect(idb.openCalls).toEqual([])
  })

  it('lets one open through per permit', async () => {
    idb = freshIndexedDb()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    guard.grant()
    const db = await settle(guard.factory.open('a', 10))
    db.close()
    expect(() => guard.factory.open('a', 10)).toThrow(UnpermittedOpen)
    expect(guard.nativeOpenCount).toBe(1)
  })

  it('checks the version before the permit, so a wrong version never consumes it', async () => {
    idb = freshIndexedDb()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    guard.grant()
    expect(() => guard.factory.open('a')).toThrow(StaleOpenRejected)
    expect(() => guard.factory.open('a', 11)).toThrow(StaleOpenRejected)
    expect(() => guard.factory.open('a', 20)).toThrow(StaleOpenRejected)
    expect(idb.openCalls).toEqual([])
    const db = await settle(guard.factory.open('a', 10))
    db.close()
    expect(guard.nativeOpenCount).toBe(1)
  })

  it('revokes permits explicitly and when a newer permit is granted', () => {
    idb = freshIndexedDb()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    const first = guard.grant()
    first.revoke()
    expect(() => guard.factory.open('a', 10)).toThrow(UnpermittedOpen)
    guard.grant()
    const second = guard.grant()
    second.revoke()
    second.revoke()
    expect(() => guard.factory.open('a', 10)).toThrow(UnpermittedOpen)
  })

  it('always refuses deleteDatabase', () => {
    idb = freshIndexedDb()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    guard.grant()
    expect(() => guard.factory.deleteDatabase('a')).toThrow(DeletionForbidden)
  })

  it('passes databases() and cmp() through', async () => {
    idb = freshIndexedDb()
    const raw = await rawOpen(idb.raw, 'existing', 30)
    raw.close()
    const guard = createGuardedFactory(idb.deps.indexedDB, 10)
    expect((await guard.factory.databases()).map((info) => [info.name, info.version])).toEqual([
      ['existing', 30],
    ])
    expect(guard.factory.cmp(1, 2)).toBe(-1)
    expect(await databaseNames(idb.raw)).toEqual(['existing'])
  })
})
