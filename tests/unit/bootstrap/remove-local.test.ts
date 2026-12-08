import { describe, expect, it } from 'vitest'

import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { createDeviceRegistry } from '@/db/device-db'
import { libraryDbName } from '@/db/names'
import { openLibraryLockName, type WebLockManager } from '@/db/library/open-lock'
import { createSong, updateSong } from '@/db/library/operations'
import { readActiveProfile, readEnrollmentPaused, readPendingLibraryDeletions } from '@/db/profiles'
import { keep, resetUnsaved } from '@/editor/unsaved'
import { PERFORMING_LOCK } from '@/pwa/protocol'

import { ALICE, BOB, fakeApi } from '../../support/fake-api'
import { databaseNames, type TestIndexedDb } from '../../support/idb'
import { enrolledLibrary } from '../../support/library-session'

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`missing ${label}`)
  return value
}

/** Real shared/exclusive Web Locks simulation across multiple tabs in one browser. */
function createBrowserLocks(): {
  readonly locks: { request<T>(name: string, callback: () => Promise<T>): Promise<T> }
  readonly openLocks: WebLockManager
  readonly activeSharedCount: (name: string) => number
} {
  interface State {
    shared: number
    exclusive: boolean
    queue: (() => void)[]
  }
  const map = new Map<string, State>()
  const stateOf = (name: string): State => {
    let s = map.get(name)
    if (s === undefined) {
      s = { shared: 0, exclusive: false, queue: [] }
      map.set(name, s)
    }
    return s
  }
  const drain = (name: string): void => {
    const s = stateOf(name)
    const next = [...s.queue]
    s.queue.length = 0
    for (const wake of next) wake()
  }

  const requestWithOptions: WebLockManager['request'] = async (name, options, callback) => {
    const mode = options.mode ?? 'exclusive'
    const ifAvailable = options.ifAvailable ?? false
    const s = stateOf(name)

    const canAcquire = () => (mode === 'shared' ? !s.exclusive : !s.exclusive && s.shared === 0)

    if (!canAcquire()) {
      if (ifAvailable) return callback(null)
      await new Promise<void>((resolve) => {
        const tryWake = () => {
          if (canAcquire()) resolve()
          else s.queue.push(tryWake)
        }
        s.queue.push(tryWake)
      })
    }

    if (mode === 'shared') s.shared += 1
    else s.exclusive = true

    try {
      return await callback({ name, mode })
    } finally {
      if (mode === 'shared') s.shared -= 1
      else s.exclusive = false
      drain(name)
    }
  }

  return {
    locks: {
      request: <T>(name: string, cb: () => Promise<T>) =>
        requestWithOptions(name, { mode: 'exclusive' }, () => cb()),
    },
    openLocks: { request: requestWithOptions },
    activeSharedCount: (name) => stateOf(name).shared,
  }
}

function emptyState(): AccountState {
  return {
    profile: null,
    session: 'unknown',
    bootstrap: 'idle',
    progress: null,
    mismatch: null,
    counts: null,
    outbox: 0,
    enrollmentPaused: false,
    pendingDeletion: false,
    library: 'unknown',
    libraryStorage: null,
  }
}

async function openTab(
  idb: TestIndexedDb,
  api: ReturnType<typeof fakeApi>,
  options: {
    online?: () => boolean
    locks?: ReturnType<typeof createBrowserLocks> | null
    indexedDb?: TestIndexedDb['deps']
  } = {},
) {
  const registry = createDeviceRegistry(idb.deps)
  expect(await registry.open()).toBe('open')
  const state = emptyState()
  const navigations: string[] = []
  const browserLocks = options.locks === undefined ? createBrowserLocks() : options.locks
  const runtime = new AccountRuntime({
    state,
    registry,
    indexedDb: options.indexedDb ?? idb.deps,
    http: api.http,
    label: 'Test browser',
    online: options.online ?? (() => true),
    navigate: (path) => {
      navigations.push(path)
    },
    deleteBlockedTimeoutMs: 25,
    ...(browserLocks === null
      ? {}
      : { locks: browserLocks.locks, openLocks: browserLocks.openLocks }),
  })
  await runtime.refresh()
  return {
    state,
    registry,
    runtime,
    navigations,
    close() {
      runtime.stop()
      registry.dispose()
    },
  }
}

describe('Slice C2: AUTH-06 Sign Out & guarded Remove Local Data', () => {
  it('Sign Out navigates to /cdn-cgi/access/logout online, is no-op offline, and leaves IndexedDB untouched', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    let isOnline = false
    const tab = await openTab(env.idb, api, { online: () => isOnline })
    try {
      tab.runtime.signOut()
      expect(tab.navigations).toEqual([])

      isOnline = true
      tab.runtime.signOut()
      expect(tab.navigations).toEqual(['/cdn-cgi/access/logout'])
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(ALICE.library))
      expect((await readActiveProfile(must(tab.registry.db, 'reg')))?.userId).toBe(ALICE.id)
    } finally {
      tab.close()
      env.close()
    }
  })

  it('permits confirmed removal when alone (even with own in-memory recovery), pauses auto-enrollment & storage-retry, and unpauses on Sign In', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()
    const tab = await openTab(env.idb, api, { locks: shared })
    try {
      keep({
        owner: { userId: ALICE.id, libraryId: ALICE.library },
        songId: '50000000-0000-4000-8000-000000000001',
        title: 'My Recovery',
        arrangementId: null,
        baseRev: null,
        baseText: null,
        text: '[G]Mine',
      })
      keep({
        owner: { userId: BOB.id, libraryId: BOB.library },
        songId: '50000000-0000-4000-8000-000000000002',
        title: 'Bob Recovery',
        arrangementId: null,
        baseRev: null,
        baseText: null,
        text: '[C]Bob',
      })
      await new Promise((r) => setTimeout(r, 10))
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)
      expect(shared.activeSharedCount(openLibraryLockName(BOB.library))).toBe(1)

      const tok = must(await tab.runtime.readCurrentOutboxToken(), 'tok')
      expect(tok).toEqual({ count: 0, token: '' })

      const outcome = await tab.runtime.removeLocalData(
        ALICE.id,
        ALICE.library,
        tok.token,
        tok.count,
      )
      expect(outcome).toBe('removed')

      const regDb = must(tab.registry.db, 'reg')
      expect(await databaseNames(env.idb.raw)).toEqual(['alabaster-device'])
      expect(await readActiveProfile(regDb)).toBeNull()
      expect(await readEnrollmentPaused(regDb)).toBe(true)
      expect(await readPendingLibraryDeletions(regDb)).toEqual([])
      expect(tab.state.profile).toBeNull()
      expect(tab.state.enrollmentPaused).toBe(true)
      expect(tab.state.pendingDeletion).toBe(false)
      // Bob's recovery hold was NEVER disturbed!
      expect(shared.activeSharedCount(openLibraryLockName(BOB.library))).toBe(1)
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(0)

      // Automatic launch & storage-retry MUST NOT re-enroll or hit /api/me while paused (AM6)!
      const requestsBefore = api.requests.length
      await tab.runtime.run('launch')
      await tab.runtime.run('storage-retry')
      expect(api.requests.length).toBe(requestsBefore)
      expect(tab.state.session).toBe('signed-out')
      expect(tab.state.enrollmentPaused).toBe(true)

      await tab.runtime.signIn()
      expect(await readEnrollmentPaused(regDb)).toBe(false)
      expect(tab.navigations).toEqual(['/api/me'])
    } finally {
      resetUnsaved()
      tab.close()
      env.close()
    }
  })

  it('refuses removal with other-tabs-open when a peer tab holds active session OR inactive recovery, restores initiator hold & mutates nothing', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()
    const tabA = await openTab(env.idb, api, { locks: shared })
    try {
      let releasePeer: () => void = () => undefined
      const peerHeld = new Promise<void>((resolve) => {
        void shared.openLocks.request(
          openLibraryLockName(ALICE.library),
          { mode: 'shared' },
          () =>
            new Promise<void>((res) => {
              releasePeer = res
              resolve()
            }),
        )
      })
      await peerHeld

      const tok = must(await tabA.runtime.readCurrentOutboxToken(), 'tok')
      const outcome = await tabA.runtime.removeLocalData(
        ALICE.id,
        ALICE.library,
        tok.token,
        tok.count,
      )
      expect(outcome).toBe('other-tabs-open')

      const regDb = must(tabA.registry.db, 'reg')
      expect((await readActiveProfile(regDb))?.userId).toBe(ALICE.id)
      expect(await readEnrollmentPaused(regDb)).toBe(false)
      expect(await readPendingLibraryDeletions(regDb)).toEqual([])
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(ALICE.library))

      releasePeer()
      await new Promise((r) => setTimeout(r, 10))
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)
    } finally {
      resetUnsaved()
      tabA.close()
      env.close()
    }
  })

  it('returns locks-unavailable without Web Locks, performing when PERFORMING_LOCK is held, and ask-again on coalesced outbox edit', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()

    const noLockTab = await openTab(env.idb, api, { locks: null })
    try {
      const tok = must(await noLockTab.runtime.readCurrentOutboxToken(), 'tok')
      expect(
        await noLockTab.runtime.removeLocalData(ALICE.id, ALICE.library, tok.token, tok.count),
      ).toBe('locks-unavailable')
      expect((await readActiveProfile(must(noLockTab.registry.db, 'reg')))?.userId).toBe(ALICE.id)
    } finally {
      noLockTab.close()
    }

    const shared = createBrowserLocks()
    const tab = await openTab(env.idb, api, { locks: shared })
    try {
      let releasePerf: () => void = () => undefined
      const perfHeld = new Promise<void>((resolve) => {
        void shared.openLocks.request(
          PERFORMING_LOCK,
          { mode: 'shared' },
          () =>
            new Promise<void>((res) => {
              releasePerf = res
              resolve()
            }),
        )
      })
      await perfHeld
      const tok0 = must(await tab.runtime.readCurrentOutboxToken(), 'tok0')
      expect(
        await tab.runtime.removeLocalData(ALICE.id, ALICE.library, tok0.token, tok0.count),
      ).toBe('performing')
      releasePerf()
      await new Promise((r) => setTimeout(r, 10))

      const { access } = await env.connection()
      const created = await createSong(
        { access, session: env.session },
        {
          fields: {
            title: 'First Title',
            alternateTitle: null,
            language: 'en',
            notes: null,
            sourceReference: null,
          },
          draft: false,
          tags: [],
          arrangementName: 'Original',
          source: '[G]v1',
        },
      )
      expect(created.kind).toBe('ok')
      if (created.kind !== 'ok') return

      const beforeCoalesce = must(await tab.runtime.readCurrentOutboxToken(), 'before')
      await updateSong(
        { access, session: env.session },
        {
          songId: created.value,
          songRev: 1,
          patch: { title: 'Second Title (Coalesced)' },
        },
      )
      const afterCoalesce = must(await tab.runtime.readCurrentOutboxToken(), 'after')
      expect(afterCoalesce.count).toBe(beforeCoalesce.count)
      expect(afterCoalesce.token).not.toBe(beforeCoalesce.token)

      const res = await tab.runtime.removeLocalData(
        ALICE.id,
        ALICE.library,
        beforeCoalesce.token,
        beforeCoalesce.count,
      )
      expect(res).toBe('ask-again')
      expect((await readActiveProfile(must(tab.registry.db, 'reg')))?.userId).toBe(ALICE.id)
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)
    } finally {
      tab.close()
      env.close()
    }
  })

  it('commits durable intent before blocked deleteDatabase, blocks signIn while pending, and drains offline once unblocked', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()

    let blockDelete = true
    const patchedIndexedDb: TestIndexedDb['deps'] = {
      ...env.idb.deps,
      indexedDB: new Proxy(env.idb.deps.indexedDB, {
        get(target, prop, receiver) {
          if (prop === 'deleteDatabase') {
            return (name: string) => {
              if (!blockDelete) return target.deleteDatabase(name)
              const req = new EventTarget() as IDBOpenDBRequest
              queueMicrotask(() => req.dispatchEvent(new Event('blocked')))
              return req
            }
          }
          const value = Reflect.get(target, prop, receiver) as unknown
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value
        },
      }),
    }

    let isOnline = false
    const tab = await openTab(env.idb, api, {
      online: () => isOnline,
      locks: shared,
      indexedDb: patchedIndexedDb,
    })
    try {
      const tok = must(await tab.runtime.readCurrentOutboxToken(), 'tok')
      const outcome = await tab.runtime.removeLocalData(
        ALICE.id,
        ALICE.library,
        tok.token,
        tok.count,
      )
      expect(outcome).toBe('blocked')

      const regDb = must(tab.registry.db, 'reg')
      expect(await readActiveProfile(regDb)).toBeNull()
      expect(await readEnrollmentPaused(regDb)).toBe(true)
      expect(await readPendingLibraryDeletions(regDb)).toEqual([ALICE.library])
      expect(tab.state.pendingDeletion).toBe(true)

      await tab.runtime.signIn()
      expect(tab.navigations).toEqual([])
      expect(tab.state.pendingDeletion).toBe(true)

      blockDelete = false
      await tab.runtime.retryPendingRemovals()
      expect(await readPendingLibraryDeletions(regDb)).toEqual([])
      expect(await databaseNames(env.idb.raw)).toEqual(['alabaster-device'])
      expect(tab.state.pendingDeletion).toBe(false)

      isOnline = true
      await tab.runtime.signIn()
      expect(tab.navigations).toEqual(['/api/me'])
    } finally {
      tab.close()
      env.close()
    }
  })

  it('drops clean open lock on pagehide and reacquires on pageshow, while dirty tab keeps open lock across pagehide', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()
    const tab = await openTab(env.idb, api, { locks: shared })
    try {
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)

      tab.runtime.suspend()
      await new Promise((r) => setTimeout(r, 10))
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(0)

      await tab.runtime.resumeAfterPageShow()
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)

      keep({
        owner: { userId: ALICE.id, libraryId: ALICE.library },
        songId: '50000000-0000-4000-8000-000000000005',
        title: 'Kept',
        arrangementId: null,
        baseRev: null,
        baseText: null,
        text: '[G]Unsaved',
      })
      await new Promise((r) => setTimeout(r, 10))
      tab.runtime.suspend()
      await new Promise((r) => setTimeout(r, 10))
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(1)
    } finally {
      resetUnsaved()
      tab.close()
      env.close()
    }
  })
})
