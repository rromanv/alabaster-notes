import { describe, expect, it, vi } from 'vitest'

import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { createDeviceRegistry } from '@/db/device-db'
import { libraryDbName } from '@/db/names'
import { LibraryOpenLock, openLibraryLockName, type WebLockManager } from '@/db/library/open-lock'
import { createSong, updateSong } from '@/db/library/operations'
import {
  activateProfile,
  readActiveProfile,
  readEnrollmentPaused,
  readPendingLibraryDeletions,
  readProfile,
} from '@/db/profiles'
import { deviceTables, libraryTables } from '@/db/records'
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
  it('renews removal consent on indirect isolation drift without changing the physical queue', async () => {
    const env = await enrolledLibrary()
    const tab = await openTab(env.idb, fakeApi())
    try {
      const db = must(tab.runtime.library?.db)
      const { arrangements, outbox, meta } = libraryTables(db)
      const arrangementId = crypto.randomUUID()
      await arrangements.add({
        id: arrangementId,
        libraryId: ALICE.library,
        songId: crypto.randomUUID(),
        name: 'Reference',
        source: '',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
      })
      await outbox.add({
        ...env.session,
        entityType: 'setlistEntry',
        entityId: crypto.randomUUID(),
        opId: crypto.randomUUID(),
        baseRevision: null,
        mutation: {
          op: 'put',
          body: {
            setlistId: crypto.randomUUID(),
            arrangementId,
            position: 0,
            keyOverride: null,
            capoOverride: null,
          },
        },
        status: 'pending',
        attempts: 0,
        createdAt: 1,
      })
      const rows = await outbox.toArray()
      const original = must(await tab.runtime.readCurrentOutboxToken())
      await arrangements.update(arrangementId, { libraryId: BOB.library })
      expect(
        await tab.runtime.removeLocalData(ALICE.id, ALICE.library, original.token, original.count),
      ).toBe('ask-again')
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(ALICE.library))
      expect((await readActiveProfile(must(tab.registry.db)))?.userId).toBe(ALICE.id)
      expect(await outbox.toArray()).toEqual(rows)
      const isolated = must(await tab.runtime.readCurrentOutboxToken())
      expect(isolated.count).toBe(1)
      expect(isolated.partialBackup).toBe(true)
      expect(original.partialBackup).toBeUndefined()
      expect(isolated.token).not.toBe(original.token)
      expect(isolated.token).toMatch(/^[a-f0-9]{64}$/)
      await meta.delete('bootstrap')
      await meta.put({ key: 'sync', libraryId: BOB.library, value: {} })
      expect(await tab.runtime.readCurrentOutboxToken()).toEqual(isolated)
      await arrangements.update(arrangementId, { libraryId: ALICE.library })
      expect(await tab.runtime.readCurrentOutboxToken()).toEqual(original)
      expect(await outbox.toArray()).toEqual(rows)
    } finally {
      tab.close()
      env.close()
    }
  })

  it.each(['registry', 'library'])(
    'attributes a failed removal preflight only to the %s that rejected',
    async (source) => {
      const env = await enrolledLibrary()
      const tab = await openTab(env.idb, fakeApi())
      try {
        const library = must(tab.runtime.library)
        const registryDb = must(tab.registry.db)
        const db = must(library.db)
        const error = new DOMException('read failed', 'UnknownError')
        const fault =
          source === 'registry'
            ? vi.spyOn(deviceTables(registryDb).profiles, 'get').mockRejectedValueOnce(error)
            : vi.spyOn(libraryTables(db).outbox, 'orderBy').mockImplementationOnce(() => {
                throw error
              })
        expect(await tab.runtime.readCurrentOutboxToken()).toBeNull()
        expect(fault).toHaveBeenCalledTimes(1)
        fault.mockRestore()
        expect(library.state).toBe(source === 'registry' ? 'open' : 'unavailable')
        expect(tab.registry.state).toBe(source === 'registry' ? 'unavailable' : 'open')
        if (source === 'registry') expect(library.db).toBe(db)
        else expect(tab.registry.db).toBe(registryDb)
        await tab.registry.open()
        await tab.runtime.retryLibrary()
        expect(await tab.runtime.readCurrentOutboxToken()).toEqual({ count: 0, token: '' })
      } finally {
        tab.close()
        env.close()
      }
    },
  )

  it('keeps removal consent sensitive to all stored work without exposing another owner', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const tab = await openTab(env.idb, fakeApi())
    try {
      const tables = libraryTables(must(tab.runtime.library?.db))
      await tables.meta.put({ key: 'sync', libraryId: BOB.library, value: { lastSyncedAt: 1 } })
      const isolatedId = crypto.randomUUID()
      const seq = await tables.outbox.add({
        opId: isolatedId,
        userId: BOB.id,
        libraryId: ALICE.library,
        entityType: 'tag',
        entityId: crypto.randomUUID(),
        baseRevision: null,
        mutation: { op: 'delete' },
        status: 'pending',
        attempts: 0,
        createdAt: 3,
      })
      await tab.runtime.refresh()
      expect(tab.state.library).toBe('complete')
      expect(tab.state.outbox).toBe(0)
      const before = must(await tab.runtime.readCurrentOutboxToken())
      expect(before.count).toBe(1)
      expect(before.token).toMatch(/^[0-9a-f]{64}$/)
      expect(before.token).not.toContain(isolatedId)
      expect(before.token).not.toContain(BOB.id)
      await tables.outbox.update(seq, { opId: crypto.randomUUID() })
      expect(
        await tab.runtime.removeLocalData(ALICE.id, ALICE.library, before.token, before.count),
      ).toBe('ask-again')
      expect(tab.state.outbox).toBe(0)
      const after = must(await tab.runtime.readCurrentOutboxToken())
      expect(after.token).not.toBe(before.token)
      expect(
        await tab.runtime.removeLocalData(ALICE.id, ALICE.library, after.token, after.count),
      ).toBe('removed')
      expect(await databaseNames(env.idb.raw)).not.toContain(libraryDbName(ALICE.library))
    } finally {
      tab.close()
      env.close()
    }
  })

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

  it('commits durable intent before real native blocked deleteDatabase, blocks signIn while pending, and drains offline once unblocked', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()

    let isOnline = false
    const tab = await openTab(env.idb, api, {
      online: () => isOnline,
      locks: shared,
    })
    // Hold a real native IDBDatabase connection open to block the native deleteDatabase request!
    const blockingConn = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = env.idb.raw.open(libraryDbName(ALICE.library))
      req.addEventListener('success', () => {
        resolve(req.result)
      })
      req.addEventListener('error', () => {
        reject(req.error ?? new Error('open failed'))
      })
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

      // Release native connection while STILL OFFLINE -> queued delete completes & retryPendingRemovals drains cleanly!
      blockingConn.close()
      await tab.runtime.retryPendingRemovals()
      expect(await readPendingLibraryDeletions(regDb)).toEqual([])
      expect(await databaseNames(env.idb.raw)).toEqual(['alabaster-device'])
      expect(tab.state.pendingDeletion).toBe(false)

      isOnline = true
      await tab.runtime.signIn()
      expect(tab.navigations).toEqual(['/api/me'])
    } finally {
      blockingConn.close()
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

      // A skipped/page-suspended hold must NEVER claim acquisition (Sol R2 #1).
      const directLock = new LibraryOpenLock(shared.openLocks)
      directLock.suspendForPageHide(() => false)
      expect(await directLock.setActive(ALICE.library)).toBe(false)
      expect(directLock.hasHold(ALICE.library)).toBe(false)
      expect(await directLock.resumeAfterPageShow()).toBe(true)
      expect(directLock.hasHold(ALICE.library)).toBe(true)
      directLock.dispose()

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

  it('late-arriving peer without BroadcastChannel re-reads ownership after shared lock and never reopens removed library (Sol R1 #1)', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    const api = fakeApi()
    const shared = createBrowserLocks()

    // Custom openLocks that pauses the peer's shared lock request while removal commits intent!
    let releaseGate: () => void = () => undefined
    const gateWait = new Promise<void>((res) => {
      releaseGate = res
    })
    let peerWaitingResolve: () => void = () => undefined
    const peerWaiting = new Promise<void>((res) => {
      peerWaitingResolve = res
    })
    const gatedPeerLocks: WebLockManager = {
      request: async (name, options, callback) => {
        if (name === openLibraryLockName(ALICE.library) && options.mode === 'shared') {
          peerWaitingResolve()
          await gateWait
        }
        return shared.openLocks.request(name, options, callback)
      },
    }

    const tab1 = await openTab(env.idb, api, { locks: shared })
    const peerRegistry = createDeviceRegistry(env.idb.deps)
    expect(await peerRegistry.open()).toBe('open')
    const peerState = emptyState()
    const peerRuntime = new AccountRuntime({
      state: peerState,
      registry: peerRegistry,
      indexedDb: env.idb.deps,
      http: api.http,
      label: 'Peer',
      online: () => true,
      navigate: () => undefined,
      locks: shared.locks,
      openLocks: gatedPeerLocks,
      // Explicitly NO BroadcastChannel!
    })
    try {
      // Peer starts refresh(): reads Alice's profile BEFORE waiting on shared lock.
      const peerRefresh = peerRuntime.refresh()
      await peerWaiting

      // While peer is blocked waiting for shared lock, Tab 1 commits removal!
      const tok = must(await tab1.runtime.readCurrentOutboxToken(), 'tok')
      expect(
        await tab1.runtime.removeLocalData(ALICE.id, ALICE.library, tok.token, tok.count),
      ).toBe('removed')

      // Now peer acquires shared lock -> MUST re-read registry, see cleared profile, and NEVER reopen!
      releaseGate()
      expect(await peerRefresh).toBe(true)
      expect(peerState.profile).toBeNull()
      expect(peerState.library).toBe('absent')
      expect(peerRuntime.library).toBeNull()
      expect(shared.activeSharedCount(openLibraryLockName(ALICE.library))).toBe(0)

      // Rejected shared-lock request must NOT count as acquisition.
      const rejectingLocks: WebLockManager = {
        request: () => Promise.reject(new Error('lock failed')),
      }
      const env2 = await enrolledLibrary()
      const badReg = createDeviceRegistry(env2.idb.deps)
      await badReg.open()
      const badState = emptyState()
      const badTab = new AccountRuntime({
        state: badState,
        registry: badReg,
        indexedDb: env2.idb.deps,
        http: api.http,
        label: 'BadLock',
        online: () => true,
        navigate: () => undefined,
        openLocks: rejectingLocks,
      })
      try {
        expect(await badTab.refresh()).toBe(false)
        expect(badState.library).toBe('unknown')
        expect(badState.libraryStorage).toBe('unavailable')
        expect(badTab.library).toBeNull()
      } finally {
        badTab.stop()
        badReg.dispose()
        env2.close()
      }
    } finally {
      peerRuntime.stop()
      peerRegistry.dispose()
      tab1.close()
      env.close()
    }
  })

  it('drainPendingDeletions skips inactive persisted profile libraries, preserves Bob on Alice removal, and handles native blocked IDB deletion (Sol R1 #6)', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    // Also enroll Bob into the SAME IndexedDB instance so Bob's profile & library DB exist alongside Alice!
    const envBob = await enrolledLibrary([], BOB, env.idb)
    // Switch active profile back to Alice so Bob is an INACTIVE persisted profile.
    const regDb = must(env.registry.db, 'regDb')
    const aliceProfile = must(await readProfile(regDb, ALICE.id), 'aliceProfile')
    await activateProfile(regDb, aliceProfile)

    const api = fakeApi()
    const shared = createBrowserLocks()
    const tab = await openTab(env.idb, api, { locks: shared })
    try {
      // Queue Bob's libraryId in pendingLibraryDeletions -> drain MUST skip it because Bob has a persisted profile!
      await deviceTables(regDb).deviceState.put({
        key: 'pendingLibraryDeletions',
        libraryIds: [BOB.library],
      })
      await tab.runtime.drainPendingDeletions()
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(BOB.library))

      // Clear the synthetic Bob pending entry, then remove Alice -> Bob's profile & DB survive completely intact!
      await deviceTables(regDb).deviceState.put({
        key: 'pendingLibraryDeletions',
        libraryIds: [],
      })
      const tok = must(await tab.runtime.readCurrentOutboxToken(), 'tok')
      expect(await tab.runtime.removeLocalData(ALICE.id, ALICE.library, tok.token, tok.count)).toBe(
        'removed',
      )
      expect(await readProfile(regDb, BOB.id)).not.toBeNull()
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(BOB.library))
      expect(await databaseNames(env.idb.raw)).not.toContain(libraryDbName(ALICE.library))

      // Real native blocked deleteDatabase + retryPendingRemovals() non-stalling guard (Sol R2 #2):
      // hold a raw native IDBDatabase open on Bob's library, queue Bob in pendingLibraryDeletions
      // (after removing Bob's profile), call retryPendingRemovals() TWICE -> returns promptly without
      // stalling ACCOUNT_LOCK, then finishes cleanly once rawDb closes!
      await deviceTables(regDb).profiles.delete(BOB.id)
      await deviceTables(regDb).deviceState.put({
        key: 'pendingLibraryDeletions',
        libraryIds: [BOB.library],
      })
      const rawDb = await new Promise<IDBDatabase>((resolve, reject) => {
        const openReq = env.idb.raw.open(libraryDbName(BOB.library))
        openReq.addEventListener('success', () => {
          resolve(openReq.result)
        })
        openReq.addEventListener('error', () => {
          reject(openReq.error ?? new Error('open failed'))
        })
      })
      // First retry queues the native delete and returns promptly on timeout; second retry coalesces
      // behind it without stalling ACCOUNT_LOCK!
      await tab.runtime.retryPendingRemovals()
      expect(await readPendingLibraryDeletions(regDb)).toEqual([BOB.library])
      await tab.runtime.retryPendingRemovals()
      expect(await readPendingLibraryDeletions(regDb)).toEqual([BOB.library])

      // Closing the native connection unblocks the queued native delete and clears pendingLibraryDeletions!
      rawDb.close()
      await vi.waitFor(async () => {
        expect(await readPendingLibraryDeletions(regDb)).toEqual([])
      })
      expect(await databaseNames(env.idb.raw)).not.toContain(libraryDbName(BOB.library))
    } finally {
      tab.close()
      envBob.close()
      env.close()
    }
  })
})
