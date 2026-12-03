import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it } from 'vitest'

import { startReadiness, type ReadinessRuntime } from '@/readiness/runtime'

import { freshIndexedDb, eventually } from '../support/idb'
import { freshStore } from './mount'

/**
 * startReadiness wiring (PR Council Round 2): storage failures reach the store as a
 * storage error with Try Again, never an exception at startup or an endless check.
 */
const runtimes: ReadinessRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

function start(indexedDB: IDBFactory): ReturnType<typeof freshStore> {
  const fresh = freshStore()
  runtimes.push(
    startReadiness(fresh.store, {
      window,
      deps: { indexedDB, IDBKeyRange },
      serviceWorkerEnabled: false,
      buildId: '20260101000000-aaaaaaaa',
    }),
  )
  return fresh
}

describe('startReadiness', () => {
  it('starts without IndexedDB and reports a storage error with Try Again', async () => {
    let store: ReturnType<typeof freshStore>['store'] | undefined
    expect(() => {
      store = start(undefined as unknown as IDBFactory).store
    }).not.toThrow()
    if (store === undefined) return
    const started = store
    await eventually(
      () => started.database,
      (state) => state === 'unavailable',
    )
    expect(started.readiness).toEqual({ state: 'storage-error', reason: 'unavailable' })
  })

  it('a registry that opens but cannot be read becomes a storage error, not "checking"', async () => {
    let failReads = true
    const idb = freshIndexedDb((raw) => ({
      open: (name, version) => {
        const request = raw.open(name, version)
        request.addEventListener('success', () => {
          const connection = request.result
          const transaction = connection.transaction.bind(connection)
          // The schema check reads every store at once; the app's reads use one store.
          connection.transaction = ((names: string | string[], ...rest: []) => {
            const list = typeof names === 'string' ? [names] : [...names]
            if (failReads && list.length === 1) {
              throw new DOMException('read failed', 'UnknownError')
            }
            return transaction(names, ...rest)
          }) as IDBDatabase['transaction']
        })
        return request
      },
    }))
    const { store } = start(idb.deps.indexedDB)
    await eventually(
      () => store.database,
      (state) => state === 'unavailable',
    )
    expect(store.readiness).toEqual({ state: 'storage-error', reason: 'unavailable' })

    // Try Again recovers once reads work again.
    failReads = false
    await store.retryStorage()
    await eventually(
      () => store.library,
      (library) => library === 'absent',
    )
    expect(store.database).toBe('open')
  })
})
