import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountRuntime } from '@/bootstrap/runner'
import { isPageSuspended } from '@/editor/unsaved'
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
      expect(
        await account.switchAccount('u-bob', 2, 'u-alice', 'l-alice', stillAsShown, 'stamp'),
      ).toBe('ask-again')
      expect(switching).toHaveBeenCalledWith(
        'u-bob',
        2,
        'u-alice',
        'l-alice',
        stillAsShown,
        'stamp',
      )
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

  it('preserves pending pageshow download resume when visibilitychange supersedes pageshow ownership read (Sol R4)', async () => {
    const api = fakeApi()
    let hidden = false
    api.faults = [
      (path) => {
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

    // Fire visibilitychange in the same task that reopens the registry, so onVisible's ownership
    // read starts while onDatabase('open')'s is still in flight and supersedes it.
    const runtime = runtimes.at(-1)
    if (runtime === undefined) throw new Error('expected active readiness runtime')
    let fired = false
    const unsubscribe = runtime.registry.subscribe((state) => {
      if (state !== 'open' || fired) return
      fired = true
      document.dispatchEvent(new Event('visibilitychange'))
    })
    try {
      window.dispatchEvent(persisted('pageshow'))
      await eventually(
        () => fired,
        (value) => value,
      )
    } finally {
      unsubscribe()
    }

    await eventually(
      () => store.library,
      (library) => library === 'complete',
    )
    expect(store.resuming).toBe(false)
    expect(isPageSuspended()).toBe(false)
  })

  it('keeps resume gate active on failed ownership read after pageshow and clears on explicit recovery (Sol R3 #2, Opus R3 NB)', async () => {
    let failRegistryReads = false
    let failLibraryReads = false
    const idb = freshIndexedDb((raw) => ({
      open: (name, version) => {
        const request = raw.open(name, version)
        request.addEventListener('success', () => {
          const connection = request.result
          const transaction = connection.transaction.bind(connection)
          connection.transaction = ((names: string | string[], ...rest: []) => {
            const list = typeof names === 'string' ? [names] : [...names]
            if (failRegistryReads && name === 'alabaster-device' && list.length === 1) {
              throw new DOMException('registry read failed', 'UnknownError')
            }
            if (failLibraryReads && name.startsWith('alabaster-library-') && list.length === 1) {
              throw new DOMException('library read failed', 'UnknownError')
            }
            return transaction(names, ...rest)
          }) as IDBDatabase['transaction']
        })
        return request
      },
    }))
    const api = fakeApi()
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
      api.http.fetch(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        init ?? {},
      )
    const fresh = start(idb.deps.indexedDB)
    const { store } = fresh
    const account = useAccountStore(fresh.pinia)
    await eventually(
      () => store.library,
      (library) => library === 'complete',
    )
    expect(account.profile).not.toBeNull()
    expect(store.resuming).toBe(false)
    expect(isPageSuspended()).toBe(false)

    // 1. Sol R3 #2: registry opens on pageshow, but ownership read fails -> libraryStorage stays null
    // and old profile stays mounted, yet resuming MUST remain true until retryStorage verifies ownership.
    window.dispatchEvent(persisted('pagehide'))
    expect(store.resuming).toBe(true)
    expect(isPageSuspended()).toBe(true)
    await eventually(
      () => store.database,
      (state) => state === 'suspended',
    )
    failRegistryReads = true
    window.dispatchEvent(persisted('pageshow'))
    await eventually(
      () => store.database,
      (state) => state === 'unavailable',
    )
    expect(store.libraryStorage).toBeNull()
    expect(account.profile).not.toBeNull()
    expect(store.resuming).toBe(true)
    expect(isPageSuspended()).toBe(true)

    failRegistryReads = false
    await store.retryStorage()
    await eventually(
      () => store.resuming,
      (resuming) => !resuming,
    )
    expect(store.database).toBe('open')
    expect(store.library).toBe('complete')
    expect(isPageSuspended()).toBe(false)

    // 2. Opus R3 NB: if library read fails on pageshow and recovers later via visibilitychange,
    // onVisible re-verifies ownership and clears resuming so the UI does not stay permanently inert.
    window.dispatchEvent(persisted('pagehide'))
    await eventually(
      () => store.database,
      (state) => state === 'suspended',
    )
    failLibraryReads = true
    window.dispatchEvent(persisted('pageshow'))
    await eventually(
      () => store.libraryStorage,
      (reason) => reason === 'unavailable',
    )
    expect(store.resuming).toBe(true)
    expect(isPageSuspended()).toBe(true)

    failLibraryReads = false
    document.dispatchEvent(new Event('visibilitychange'))
    await eventually(
      () => store.resuming,
      (resuming) => !resuming,
    )
    expect(store.libraryStorage).toBeNull()
    expect(store.library).toBe('complete')
    expect(isPageSuspended()).toBe(false)

    // 3. Superseded pageshow: a newer pagehide during resume keeps the gate closed until the final pageshow verifies.
    window.dispatchEvent(persisted('pagehide'))
    window.dispatchEvent(persisted('pageshow'))
    window.dispatchEvent(persisted('pagehide'))
    await eventually(
      () => store.database,
      (state) => state === 'suspended',
    )
    expect(store.resuming).toBe(true)
    expect(isPageSuspended()).toBe(true)
    window.dispatchEvent(persisted('pageshow'))
    await eventually(
      () => store.resuming,
      (resuming) => !resuming,
    )
    expect(store.library).toBe('complete')
    expect(isPageSuspended()).toBe(false)
  })
})
