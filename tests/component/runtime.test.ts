import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountRuntime } from '@/bootstrap/runner'
import { startReadiness, type ReadinessRuntime } from '@/readiness/runtime'

import { fakeApi } from '../support/fake-api'
import { freshIndexedDb, eventually } from '../support/idb'
import { useAccountStore } from '@/stores/account'

import { freshStore } from './mount'

/**
 * startReadiness wiring (PR Council Round 2): storage failures reach the store as a
 * storage error with Try Again, never an exception at startup or an endless check.
 */
const runtimes: ReadinessRuntime[] = []
const originalFetch = window.fetch.bind(window)
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  window.fetch = originalFetch
})

function persisted(type: 'pagehide' | 'pageshow'): Event {
  const event = new Event(type)
  Object.defineProperty(event, 'persisted', { value: true })
  return event
}

function start(indexedDB: IDBFactory): ReturnType<typeof freshStore> {
  const fresh = freshStore()
  runtimes.push(
    startReadiness(
      fresh.store,
      {
        window,
        deps: { indexedDB, IDBKeyRange },
        serviceWorkerEnabled: false,
        buildId: '20260101000000-aaaaaaaa',
      },
      useAccountStore(fresh.pinia),
    ),
  )
  return fresh
}

describe('startReadiness', () => {
  it('hands a confirmed switch’s recheck of the open charts on to the runner (B3 Opus R8)', async () => {
    const switching = vi
      .spyOn(AccountRuntime.prototype, 'switchAccount')
      .mockResolvedValue('ask-again')
    try {
      const fresh = start(freshIndexedDb().deps.indexedDB)
      const stillAsShown = () => Promise.resolve(false)
      const account = useAccountStore(fresh.pinia)
      expect(await account.switchAccount('u-bob', 2, 'u-alice', 'l-alice', stillAsShown)).toBe(
        'ask-again',
      )
      expect(switching).toHaveBeenCalledWith('u-bob', 2, 'u-alice', 'l-alice', stillAsShown)
    } finally {
      switching.mockRestore()
    }
  })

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

  it('Back to a page that was downloading: once the registry reopens, the download resumes', async () => {
    const api = fakeApi()
    let hidden = false
    api.faults = [
      (path) => {
        // Leave the page (bfcache) while the snapshot is coming down.
        if (!hidden && path.includes('after=')) {
          hidden = true
          window.dispatchEvent(persisted('pagehide'))
        }
        return null
      },
    ]
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
      api.http.fetch(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        init ?? {},
      )
    const { store } = start(freshIndexedDb().deps.indexedDB)
    await eventually(
      () => hidden,
      (value) => value,
    )
    await eventually(
      () => store.database,
      (state) => state === 'suspended',
    )
    window.dispatchEvent(persisted('pageshow'))
    await eventually(
      () => store.library,
      (library) => library === 'complete',
    )
  })
})
