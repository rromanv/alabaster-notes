import { describe, expect, it, vi } from 'vitest'

import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { createDeviceRegistry } from '@/db/device-db'
import { ACCOUNT_LOCK } from '@/db/library/access'
import {
  readConsent,
  readFullBackupSnapshot,
  readOutboxCount,
  readOutput,
  readSongExport,
  readSyncSummary,
} from '@/db/library/live'
import { libraryDbName } from '@/db/names'
import { LibraryOpenLock, openLibraryLockName, type WebLockManager } from '@/db/library/open-lock'
import { createSong, updateSong } from '@/db/library/operations'
import { createSetlist } from '@/db/library/setlist-operations'
import {
  V2PushSchema,
  V2ReadSchema,
  type V2Version,
  type V2Receipt,
  type V2Push,
} from '../../../src/shared/api/sync-v2'
import { fingerprint } from '../../../src/shared/lossless-json'
import {
  activateProfile,
  commitRemovalIntent,
  readActiveProfile,
  readEnrollmentPaused,
  readPendingLibraryDeletions,
  readProfile,
  removePendingLibraryDeletion,
} from '@/db/profiles'
import { deviceTables, libraryTables } from '@/db/records'
import { readGeneration } from '@/db/write-generation'
import { keep, resetUnsaved } from '@/editor/unsaved'
import { PERFORMING_LOCK } from '@/pwa/protocol'

import { ALICE, BOB, fakeApi, sampleItems } from '../../support/fake-api'
import { incoming } from '../../support/replica'
import { databaseNames, freshIndexedDb, type TestIndexedDb } from '../../support/idb'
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

describe('Opening a pre-generation standard library', () => {
  it('initializes only the missing stamp once, retaining six songs, backup, print and consent offline', async () => {
    const saved = await enrolledLibrary(sampleItems(6))
    const { session, idb } = saved
    const old = must((await saved.connection()).handle.db)
    const { meta, songs } = libraryTables(old)
    const snapshot = await songs.toArray()
    await meta.delete('writeGeneration')
    saved.close()
    const api = fakeApi()
    const tab = await openTab(idb, api, { online: () => false })
    try {
      const db = must(tab.runtime.library?.db)
      const access = { registry: () => tab.registry.db, library: () => tab.runtime.library }
      const stamp = await readGeneration(db)
      expect(stamp).toMatchObject({ sequence: 0 })
      expect(db.verno).toBe(1)
      expect(await libraryTables(db).songs.toArray()).toEqual(snapshot)
      expect((await readFullBackupSnapshot(access, session)).songs.size).toBe(6)
      expect((await readSongExport(access, session)).arrangements).toHaveLength(6)
      expect(
        await (await readOutput(access, session, { songId: must(snapshot[0]).id }))?.verify(),
      ).toBe(true)
      expect(await readConsent(db, session)).not.toBeNull()
      await tab.runtime.refresh()
      expect(await readGeneration(db)).toEqual(stamp)
      expect(api.requests).toEqual([])
    } finally {
      tab.close()
    }
  })

  it.each(['foreign', 'malformed'] as const)('does not repair %s metadata', async (scenario) => {
    const saved = await enrolledLibrary(sampleItems(6))
    const db = must((await saved.connection()).handle.db)
    const { meta } = libraryTables(db)
    if (scenario === 'foreign') {
      await db.table('meta').update('bootstrap', { 'value.userId': BOB.id })
      await meta.delete('writeGeneration')
    } else await db.table('meta').update('writeGeneration', { 'value.sequence': -1 })
    const before = await meta.toArray()
    saved.close()
    const tab = await openTab(saved.idb, fakeApi(), { online: () => false })
    try {
      expect(await libraryTables(must(tab.runtime.library?.db)).meta.toArray()).toEqual(before)
    } finally {
      tab.close()
    }
  })
})

describe('Fresh-only runtime', () => {
  it.each(['initial', 'registration', 'page', 'replaced', 'rollback'] as const)(
    'binds interrupted enrollment accounting to its original registration: %s',
    async (phase) => {
      const idb = freshIndexedDb(),
        registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const db = must(registry.db),
        api = fakeApi(),
        locks = createBrowserLocks()
      let clock = 100,
        active = true
      const epoch = crypto.randomUUID(),
        state = emptyState()
      const start = () =>
        new AccountRuntime({
          state,
          registry,
          indexedDb: idb.deps,
          freshReplica: true,
          label: 'Synthetic',
          online: () => true,
          navigate: () => undefined,
          now: () => clock,
          ...locks,
          http: {
            ...api.http,
            fetch: async (path, init) => {
              if (
                active &&
                path ===
                  (phase === 'initial'
                    ? '/api/me'
                    : phase === 'page'
                      ? '/api/sync/v2/page'
                      : '/api/devices')
              ) {
                if (phase === 'replaced')
                  await deviceTables(db).profiles.update(ALICE.id, { enrolledAt: 250 })
                else if (phase !== 'rollback') runtime.setPerformanceActive(true)
                return new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
              }
              if (path === '/api/sync/v2/page' && typeof init.body === 'string')
                return Response.json({
                  ...V2ReadSchema.parse(JSON.parse(init.body)),
                  epoch,
                  high: 0,
                  total: 0,
                  items: [],
                  next: null,
                })
              return api.http.fetch(path, init)
            },
          },
        })
      let runtime = start()
      const cooldown = () =>
        db
          .table('deviceState')
          .get(
            `enroll-retry:${phase === 'initial' ? 'initial' : ALICE.library}`,
          ) as Promise<unknown>
      try {
        await runtime.run('launch')
        const saved = await cooldown()
        if (phase === 'replaced') {
          expect(saved).toBeUndefined()
          expect((await readActiveProfile(db))?.enrolledAt).toBe(250)
          expect(state.library).not.toBe('complete')
          return
        }
        expect(saved).toMatchObject({
          until: 30100,
          failures: 1,
          principal:
            phase === 'initial'
              ? null
              : { enrolledAt: 100, deviceRegisteredAt: phase === 'page' ? 5 : null },
        })
        runtime.stop()
        active = false
        const before = api.requests.slice()
        clock = 30099
        runtime = start()
        await runtime.run('launch')
        expect(api.requests).toEqual(before)
        expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
        clock = 30101
        if (phase === 'rollback')
          db.table('profiles').hook('updating', () => {
            throw new DOMException('Capacity', 'QuotaExceededError')
          })
        await runtime.run('try-again')
        if (phase === 'rollback') {
          expect(await cooldown()).toEqual(saved)
          expect((await readActiveProfile(db))?.deviceRegisteredAt).toBeNull()
          expect(state.library).not.toBe('complete')
        } else {
          await vi.waitFor(() => {
            expect(state.library).toBe('complete')
          })
          expect(await cooldown()).toBeUndefined()
        }
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each(['membership', 'page', 'push'] as const)(
    'keeps a %s retry floor delivered as performance interrupts sync across restart',
    async (route) => {
      const idb = freshIndexedDb(),
        registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const api = fakeApi(),
        epoch = crypto.randomUUID(),
        locks = createBrowserLocks()
      let active = false,
        clock = 10
      const start = (state: AccountState) =>
        new AccountRuntime({
          state,
          registry,
          indexedDb: idb.deps,
          freshReplica: true,
          label: 'Synthetic',
          online: () => true,
          navigate: () => undefined,
          now: () => clock,
          ...locks,
          http: api.http,
        })
      const first = emptyState()
      let runtime = start(first)
      api.faults.push((path, init) => {
        if (active && path === (route === 'membership' ? '/api/me' : `/api/sync/v2/${route}`)) {
          runtime.setPerformanceActive(true)
          return new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
        }
        if (path !== '/api/sync/v2/page' || typeof init.body !== 'string') return null
        return Response.json({
          ...V2ReadSchema.parse(JSON.parse(init.body)),
          epoch,
          high: 0,
          total: 0,
          items: [],
          next: null,
        })
      })
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(first.lastSyncedAt).toBe(10)
        })
        const db = must(runtime.library?.db)
        if (route === 'push') {
          const access = { library: () => runtime.library, registry: () => registry.db }
          expect(
            (await createSetlist({ access, session: must(first.profile) }, { name: 'Pending' }))
              .kind,
          ).toBe('ok')
        }
        clock = 100
        active = true
        await runtime.syncNow()
        expect((await libraryTables(db).meta.get('sync'))?.value).toMatchObject({
          lastSyncedAt: 10,
          nextRetryAt: 30100,
          consecutiveFailures: 1,
        })
        const before = api.requests.slice()
        active = false
        runtime.setPerformanceActive(false)
        await runtime.syncNow()
        expect(api.requests).toEqual(before)
        runtime.stop()
        const second = emptyState()
        runtime = start(second)
        clock = 30099
        await runtime.run('launch')
        await runtime.syncNow()
        expect(api.requests).toEqual(before)
        expect(second.syncRetryAfterAt).toBe(30100)
        expect(await libraryTables(must(runtime.library?.db)).outbox.count()).toBe(
          route === 'push' ? 1 : 0,
        )
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each(['destination appeared', 'destination changed', 'outgoing changed', 'unlisted'] as const)(
    'does not activate a substituted profile after confirmation: %s',
    async (fault) => {
      const idb = freshIndexedDb(),
        registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const db = must(registry.db)
      const api = fakeApi(),
        state = emptyState(),
        epoch = crypto.randomUUID()
      const runtime = new AccountRuntime({
        state,
        registry,
        indexedDb: idb.deps,
        freshReplica: true,
        label: 'Synthetic',
        online: () => true,
        navigate: () => undefined,
        now: () => 20,
        ...createBrowserLocks(),
        http: api.http,
      })
      api.faults.push((path, init) => {
        if (path !== '/api/sync/v2/page' || typeof init.body !== 'string') return null
        return Response.json({
          ...V2ReadSchema.parse(JSON.parse(init.body)),
          epoch,
          high: 0,
          total: 0,
          items: [],
          next: null,
        })
      })
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(state.lastSyncedAt).toBe(20)
        })
        const outgoing = must(await readActiveProfile(db))
        const destination = {
          ...outgoing,
          userId: BOB.id,
          email: BOB.email,
          libraryId: BOB.library,
          deviceId: crypto.randomUUID(),
        }
        const replacement = { ...destination, deviceId: crypto.randomUUID(), enrolledAt: 22 }
        const profiles = deviceTables(db).profiles
        if (fault !== 'destination appeared') await profiles.add(destination)
        if (fault === 'unlisted')
          api.libraries.set(BOB.id, { id: crypto.randomUUID(), name: 'Replacement', items: [] })
        api.signedIn = BOB
        const consent = must(await runtime.readCurrentOutboxToken())
        const lastCheck = vi.fn(async () => {
          if (fault === 'outgoing changed')
            await profiles.update(ALICE.id, { deviceRegisteredAt: 999 })
          if (fault === 'destination changed' || fault === 'destination appeared')
            await profiles.put(replacement)
          return true
        })
        expect(
          await runtime.switchAccount(
            BOB.id,
            consent.count,
            ALICE.id,
            ALICE.library,
            lastCheck,
            consent.token,
          ),
        ).not.toBe('switched')
        if (fault !== 'unlisted') expect(lastCheck).toHaveBeenCalledExactlyOnceWith()
        expect((await readActiveProfile(db))?.userId).toBe(ALICE.id)
        expect(await readProfile(db, BOB.id)).toEqual(
          fault.startsWith('destination') ? replacement : destination,
        )
        expect(idb.deleteCalls).toEqual([])
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each([
    'continue',
    'registration drift',
    'edited stage',
    'corrupt restart',
    'cooldown',
    'deadline',
  ] as const)(
    'resumes a pinned enrollment only from verified durable pages: %s',
    async (scenario) => {
      const idb = freshIndexedDb()
      const registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const db = must(registry.db)
      const api = fakeApi(),
        locks = createBrowserLocks(),
        epoch = crypto.randomUUID()
      let clock = 1
      const first = incoming(1, 'First'),
        second = incoming(2, 'Second')
      const pages: number[] = []
      let checks = 0
      let beforeFinal = true
      const start = (state: AccountState) =>
        new AccountRuntime({
          registry,
          state,
          indexedDb: idb.deps,
          label: 'Synthetic',
          online: () => true,
          navigate: () => undefined,
          now: () => clock,
          maxPullPagesPerRun: 1,
          freshReplica: true,
          ...locks,
          http: {
            ...api.http,
            fetch: async (path, init) => {
              if (path === '/api/me') {
                checks++
                if (scenario === 'deadline' && checks === 2) clock += 21000
                if (scenario === 'edited stage' && pages.length === 2 && beforeFinal) {
                  beforeFinal = false
                  await db
                    .table('enrollmentPages')
                    .update(`${ALICE.library}:0`, { 'page.items.0.body.label': 'Altered' })
                }
              }
              if (path !== '/api/sync/v2/page' || typeof init.body !== 'string')
                return api.http.fetch(path, init)
              const request = V2ReadSchema.parse(JSON.parse(init.body))
              if (request.mode === 'changes')
                return Response.json({
                  ...request,
                  epoch,
                  high: 2,
                  total: 0,
                  items: [],
                  next: null,
                })
              pages.push(request.after)
              if (scenario === 'cooldown' && pages.length === 1)
                return new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
              if (
                request.after === 1 &&
                (request.high !== 2 || request.total !== 2 || request.epoch !== epoch)
              )
                throw new Error('Changed pin')
              return Response.json({
                ...request,
                epoch,
                high: 2,
                total: 2,
                items: [request.after === 0 ? first : second],
                next: request.after === 0 ? 1 : null,
              })
            },
          },
        })
      const initial = emptyState()
      let runtime = start(initial)
      try {
        runtime.pauseAutoSync()
        await runtime.run('try-again')
        expect(pages).toEqual(scenario === 'deadline' ? [] : [0])
        expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
        if (scenario === 'deadline') return
        const staged = db.table('enrollmentPages')
        expect(await staged.count()).toBe(scenario === 'cooldown' ? 0 : 1)
        runtime.stop()
        const next = emptyState()
        runtime = start(next)
        if (scenario === 'cooldown') {
          const before = checks
          await runtime.run('launch')
          await runtime.run('try-again')
          expect(checks).toBe(before)
          expect(pages).toEqual([0])
          clock += 31000
        }
        if (scenario === 'registration drift')
          await deviceTables(db).profiles.update(ALICE.id, { deviceRegisteredAt: 999 })
        if (scenario === 'corrupt restart')
          await staged.update(`${ALICE.library}:0`, { 'page.items.0.body.label': 'Altered' })
        await runtime.run('try-again')
        if (
          scenario === 'registration drift' ||
          scenario === 'edited stage' ||
          scenario === 'corrupt restart'
        ) {
          expect(pages).toEqual(scenario === 'edited stage' ? [0, 1] : [0])
          expect(next.library).not.toBe('complete')
          expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
          expect(await staged.count()).toBe(pages.length)
        } else {
          await vi.waitFor(() => {
            expect(next.lastSyncedAt).toBe(clock)
          })
          expect(pages).toEqual(scenario === 'cooldown' ? [0, 0, 1] : [0, 1])
          expect(await staged.count()).toBe(0)
          expect(await libraryTables(must(runtime.library?.db)).tags.count()).toBe(2)
        }
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each(['cleared', 'registration', 'enrollment', 'device', 'incarnation'] as const)(
    'holds a populated fresh database on %s replacement across restart',
    async (fault) => {
      const idb = freshIndexedDb(),
        registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const api = fakeApi(),
        epoch = crypto.randomUUID(),
        locks = createBrowserLocks()
      api.faults.push((path, init) => {
        if (path !== '/api/sync/v2/page' || typeof init.body !== 'string') return null
        const request = V2ReadSchema.parse(JSON.parse(init.body))
        return Response.json({ ...request, epoch, high: 0, total: 0, items: [], next: null })
      })
      const start = (state: AccountState) =>
        new AccountRuntime({
          state,
          registry,
          indexedDb: idb.deps,
          freshReplica: true,
          label: 'Synthetic',
          online: () => true,
          navigate: () => undefined,
          now: () => 17,
          ...locks,
          http: api.http,
        })
      const first = emptyState()
      let runtime = start(first)
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(first.lastSyncedAt).toBe(17)
        })
        const db = must(runtime.library?.db)
        const access = { registry: () => registry.db, library: () => runtime.library }
        expect(
          (await createSetlist({ access, session: must(first.profile) }, { name: 'Preserved' }))
            .kind,
        ).toBe('ok')
        const rows = await libraryTables(db).outbox.toArray()
        const { profiles } = deviceTables(must(registry.db))
        if (fault === 'cleared') await profiles.update(ALICE.id, { deviceRegisteredAt: null })
        if (fault === 'registration') await profiles.update(ALICE.id, { deviceRegisteredAt: 777 })
        if (fault === 'enrollment') await profiles.update(ALICE.id, { enrolledAt: 888 })
        if (fault === 'device') await profiles.update(ALICE.id, { deviceId: crypto.randomUUID() })
        if (fault === 'incarnation')
          await db
            .table('meta')
            .update('writeGeneration', { 'value.incarnation': crypto.randomUUID() })
        runtime.stop()
        const before = api.requests.slice(),
          profile = await profiles.get(ALICE.id)
        const reopened = emptyState()
        runtime = start(reopened)
        await runtime.run('launch')
        await runtime.run('online')
        await runtime.syncNow()
        expect(api.requests).toEqual(before)
        expect(reopened.bootstrap).toBe('occupied-unverified')
        expect(reopened.library).not.toBe('complete')
        expect(reopened.counts).toBeNull()
        expect(reopened.outbox).toBe(0)
        expect(await profiles.get(ALICE.id)).toEqual(profile)
        expect(await libraryTables(must(runtime.library?.db)).outbox.toArray()).toEqual(rows)
        expect(idb.deleteCalls).toEqual([])
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )

  it.each(['backlog', 'deadline', 'conflict', 'registration', 'cooldown'] as const)(
    'keeps fresh turns bounded and fair: %s',
    async (scenario) => {
      const idb = freshIndexedDb()
      const registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const api = fakeApi(),
        state = emptyState(),
        epoch = crypto.randomUUID()
      const traffic: string[] = []
      const items: V2Version[] = []
      let clock = 1,
        active = false
      const locks = createBrowserLocks()
      const runtime = new AccountRuntime({
        state,
        registry,
        freshReplica: true,
        indexedDb: idb.deps,
        label: 'Synthetic',
        online: () => true,
        navigate: () => undefined,
        now: () => clock,
        maxPushBatchesPerRun: 1,
        ...locks,
        http: {
          ...api.http,
          fetch: async (path, init) => {
            if (active) traffic.push(path)
            if (active && path === '/api/me') {
              if (scenario === 'cooldown')
                return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
              if (scenario === 'deadline') clock += 21000
              if (scenario === 'registration')
                await deviceTables(must(registry.db)).profiles.update(ALICE.id, {
                  deviceRegisteredAt: null,
                })
            }
            if (typeof init.body !== 'string' || !path.startsWith('/api/sync/'))
              return api.http.fetch(path, init)
            if (path.endsWith('/page')) {
              const request = V2ReadSchema.parse(JSON.parse(init.body))
              return Response.json({
                ...request,
                epoch,
                high: items.length,
                total: items.length - request.after,
                items: items.slice(request.after),
                next: null,
              })
            }
            const { libraryId, deviceId, commands } = V2PushSchema.parse(JSON.parse(init.body))
            const receipts = []
            for (const command of commands) {
              const member = must(command.members[0])
              if (member.op !== 'put') throw new Error('Expected put')
              const digest = await fingerprint({ libraryId, deviceId, epoch, command }, (text) =>
                crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
              )
              const seq = items.length + 1
              const fact = {
                id: member.id,
                type: member.type,
                state: 'live' as const,
                revision: 1,
                seq,
                editSeq: seq,
                updatedAt: 5,
                deletedAt: null,
              }
              const conflict = scenario === 'conflict'
              items.push({
                opId: conflict ? crypto.randomUUID() : command.opId,
                ordinal: 0,
                size: 1,
                firstSeq: seq,
                fact,
                body: conflict ? { name: 'Peer' } : member.body,
              })
              receipts.push({
                opId: command.opId,
                digest,
                status: conflict ? 'conflict' : 'accepted',
                reason: conflict ? 'REVISION' : null,
                members: [fact],
                guards: [],
              })
            }
            return Response.json({ libraryId, deviceId, epoch, receipts })
          },
        },
      })
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(state.lastSyncedAt).toBe(1)
        })
        const db = must(runtime.library?.db)
        const access = { library: () => runtime.library, registry: () => registry.db }
        for (let index = 0; index < (scenario === 'backlog' ? 5 : 1); index++) {
          expect(
            (
              await createSetlist(
                { access, session: must(state.profile) },
                { name: `Container ${index}` },
              )
            ).kind,
          ).toBe('ok')
        }
        clock = 2
        active = true
        const release = runtime.pauseAutoSync()
        await runtime.syncNow()
        const requests = () => traffic.filter((path) => path.startsWith('/api/sync/'))
        expect(state.syncPhase).not.toBe('syncing')
        expect(state.lastSyncedAt).toBe(1)
        if (scenario === 'deadline' || scenario === 'registration' || scenario === 'cooldown') {
          expect(requests()).toEqual([])
          expect(await libraryTables(db).outbox.toArray()).toMatchObject([
            { attempts: 0, status: 'pending' },
          ])
        } else {
          expect(requests()).toEqual(['/api/sync/v2/push', '/api/sync/v2/page'])
          expect((await libraryTables(db).meta.get('sync'))?.value).toMatchObject({
            cursor: String(items.length),
            pullIncomplete: true,
          })
          expect(await libraryTables(db).outbox.count()).toBe(scenario === 'backlog' ? 3 : 1)
        }
        release()
        if (scenario === 'cooldown') {
          expect(traffic).toEqual(['/api/me'])
          for (let attempt = 1; attempt < 3; attempt++) {
            const until = must(state.syncRetryAfterAt)
            expect(until - clock).toBeGreaterThanOrEqual(1000 * 2 ** (attempt - 1))
            await runtime.syncNow()
            expect(traffic).toHaveLength(attempt)
            clock = until + 1
            await runtime.run('retry-timer')
            expect(traffic).toHaveLength(attempt + 1)
          }
          clock = must(state.syncRetryAfterAt) + 1
          await runtime.run('retry-timer')
          await runtime.run('online')
          expect(traffic).toHaveLength(3)
          expect(state.syncPhase).not.toBe('syncing')
          await runtime.syncNow()
          expect(traffic).toHaveLength(4)
        }
        if (scenario === 'backlog') {
          await vi.waitFor(() => {
            expect(state.lastSyncedAt).toBe(2)
          })
          expect(items).toHaveLength(5)
          expect(requests()).toEqual(
            Array.from({ length: 3 }, () => ['/api/sync/v2/push', '/api/sync/v2/page']).flat(),
          )
        } else if (scenario === 'conflict') {
          const attempts = traffic.slice()
          await runtime.run('online')
          await runtime.run('sync-continuation')
          expect(traffic).toEqual(attempts)
          expect(state.syncPhase).toBe('error')
        }
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each(['no locks', 'wrong device', 'performing'] as const)(
    'does not enroll or publish through %s',
    async (reason) => {
      const idb = freshIndexedDb()
      const registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const api = fakeApi()
      const state = emptyState()
      const shared = createBrowserLocks()
      if (reason === 'wrong device')
        api.faults.push((path) =>
          path === '/api/devices'
            ? Response.json({
                device: { id: crypto.randomUUID(), label: 'Synthetic', registeredAt: 3 },
              })
            : null,
        )
      const runtime = new AccountRuntime({
        state,
        registry,
        freshReplica: true,
        indexedDb: idb.deps,
        label: 'Synthetic',
        online: () => true,
        navigate: () => undefined,
        ...(reason === 'no locks' ? {} : shared),
        http: api.http,
      })
      try {
        if (reason === 'performing')
          await shared.openLocks.request(PERFORMING_LOCK, { mode: 'shared' }, () =>
            runtime.run('launch'),
          )
        else await runtime.run('launch')
        if (reason !== 'wrong device') expect(api.requests).toEqual([])
        expect(api.requests.some((path) => path.includes('/sync/'))).toBe(false)
        const profile = await readActiveProfile(must(registry.db))
        expect(profile?.deviceRegisteredAt ?? null).toBeNull()
        expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )
  it.each([
    'invalid range',
    'invalid schema during performance',
    'invalid range during performance',
    'invalid membership',
    'unclaimable',
  ] as const)(
    'rediscovers invalid-response stops before launch traffic and only clears on an explicit verified pull: %s',
    async (scenario) => {
      const idb = freshIndexedDb()
      const registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const api = fakeApi()
      const epoch = crypto.randomUUID()
      let invalid = false
      let now = 11
      api.faults.push((path, init) => {
        if (invalid && path === '/api/me' && scenario === 'invalid membership')
          return Response.json({ invalid: true })
        if (path !== '/api/sync/v2/page' || typeof init.body !== 'string') return null
        const request = V2ReadSchema.parse(JSON.parse(init.body))
        if (invalid && scenario.endsWith('during performance')) runtime.setPerformanceActive(true)
        if (invalid && scenario === 'invalid schema during performance')
          return Response.json({ invalid: true })
        return Response.json({
          ...request,
          epoch,
          high: invalid && scenario !== 'unclaimable' ? 1 : 0,
          total: 0,
          items: [],
          next: null,
        })
      })
      const locks = createBrowserLocks()
      const start = (state: AccountState) =>
        new AccountRuntime({
          state,
          registry,
          freshReplica: true,
          indexedDb: idb.deps,
          label: 'Synthetic',
          online: () => true,
          navigate: () => undefined,
          now: () => now,
          ...locks,
          http: api.http,
        })
      const first = emptyState()
      let runtime = start(first)
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(first.lastSyncedAt).toBe(11)
        })
        now = 12
        invalid = true
        const db = must(runtime.library?.db)
        if (scenario === 'unclaimable')
          await libraryTables(db).outbox.add({
            userId: ALICE.id,
            libraryId: ALICE.library,
            entityType: 'setlist',
            entityId: crypto.randomUUID(),
            opId: crypto.randomUUID(),
            baseRevision: null,
            status: 'pending',
            attempts: 0,
            createdAt: 12,
            mutation: { op: 'put', body: { name: 'Local only' } },
          })
        await runtime.syncNow()
        if (scenario.endsWith('during performance')) {
          const previous = api.requests.slice()
          runtime.setPerformanceActive(false)
          await runtime.run('online')
          expect(api.requests).toEqual(previous)
        }
        expect(first.syncPhase).toBe('error')
        expect(first.lastSyncedAt).toBe(11)
        if (scenario === 'unclaimable') {
          expect(await libraryTables(db).outbox.count()).toBe(1)
          // Simulate an explicit local correction, not an automatic repair.
          await libraryTables(db).outbox.clear()
        }
        runtime.stop()
        const reopened = emptyState()
        runtime = start(reopened)
        const previous = api.requests.slice()
        invalid = false
        await runtime.run('launch')
        await runtime.run('online')
        expect(api.requests).toEqual(previous)
        expect(reopened.library).toBe('complete')
        expect(reopened.syncPhase).toBe('error')
        expect(reopened.lastSyncedAt).toBe(11)
        await runtime.syncNow()
        expect(reopened.lastSyncedAt).toBe(12)
        expect(reopened.syncPhase).toBe('idle')
        expect(reopened.syncError).toBeNull()
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )

  it.each(['prefix', 'suffix', 'conflict', 'changed registration', 'malformed'] as const)(
    'replays only the verified status miss in a single bounded turn: %s',
    async (mode) => {
      const idb = freshIndexedDb(),
        api = fakeApi(),
        state = emptyState(),
        epoch = crypto.randomUUID()
      const registry = createDeviceRegistry(idb.deps, {}, true)
      await registry.open()
      const items: V2Version[] = [],
        sent: V2Push[] = [],
        traffic: string[] = []
      const known = mode === 'suffix' ? 1 : 0
      let clock = 100,
        saved: V2Receipt | undefined,
        checked = false
      const runtime = new AccountRuntime({
        state,
        registry,
        indexedDb: idb.deps,
        freshReplica: true,
        label: 'Synthetic',
        now: () => clock,
        maxPushBatchesPerRun: 1,
        online: () => true,
        navigate: () => undefined,
        ...createBrowserLocks(),
        http: {
          ...api.http,
          fetch: async (path, init) => {
            traffic.push(path)
            if (path === '/api/me' && checked && mode === 'changed registration')
              await deviceTables(must(registry.db)).profiles.update(ALICE.id, {
                deviceRegisteredAt: null,
              })
            if (!path.startsWith('/api/sync/')) return api.http.fetch(path, init)
            if (typeof init.body !== 'string') throw new Error('Missing body')
            const data: unknown = JSON.parse(init.body)
            if (path.endsWith('/page')) {
              const request = V2ReadSchema.parse(data)
              return Response.json({
                ...request,
                epoch,
                high: items.length,
                total: items.length - request.after,
                items: items.slice(request.after),
                next: null,
              })
            }
            const push = V2PushSchema.parse(data)
            const { libraryId, deviceId, commands } = push
            sent.push(push)
            if (path.endsWith('/status')) {
              checked = true
              const outcome = mode === 'malformed' ? { ...saved, digest: '0'.repeat(64) } : saved
              return Response.json({
                libraryId,
                deviceId,
                epoch,
                outcomes: known === 0 ? [outcome, null] : [null, outcome],
              })
            }
            const command = must(commands[saved ? 0 : known])
            const member = must(command.members[0])
            if (member.op !== 'put') throw new Error('Expected creation')
            const seq = items.length + 1
            const digest = await fingerprint({ libraryId, deviceId, epoch, command }, (text) =>
              crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
            )
            const conflict = mode === 'conflict' && !saved
            const fact = {
              id: member.id,
              type: member.type,
              state: 'live' as const,
              revision: 1,
              seq,
              editSeq: seq,
              updatedAt: 5,
              deletedAt: null,
            }
            items.push({
              fact,
              opId: conflict ? crypto.randomUUID() : command.opId,
              firstSeq: seq,
              ordinal: 0,
              size: 1,
              body: conflict ? { name: 'Other' } : member.body,
            })
            const reply: V2Receipt = {
              opId: command.opId,
              digest,
              members: [fact],
              guards: [],
              status: conflict ? 'conflict' : 'accepted',
              reason: conflict ? 'REVISION' : null,
            }
            if (!saved) {
              saved = reply
              return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
            }
            return Response.json({ libraryId, deviceId, epoch, receipts: [reply] })
          },
        },
      })
      try {
        await runtime.run('launch')
        await vi.waitFor(() => {
          expect(state.lastSyncedAt).toBe(100)
        })
        const db = must(runtime.library?.db),
          access = { library: () => runtime.library, registry: () => registry.db }
        for (const name of ['Left', 'Right'])
          expect(
            (await createSetlist({ access, session: must(state.profile) }, { name })).kind,
          ).toBe('ok')
        const release = runtime.pauseAutoSync()
        await runtime.syncNow()
        expect(sent[0]?.commands).toHaveLength(2)
        const original = await libraryTables(db).outbox.toArray()
        expect(original).toHaveLength(2)
        clock = must(state.syncRetryAfterAt) + 1
        await runtime.syncNow()
        expect(sent[1]).toEqual(sent[0])
        const paths = traffic.filter((path) => path.endsWith('/push') || path.endsWith('/status'))
        for (const [index, path] of traffic.entries())
          if (paths.includes(path)) expect(traffic[index - 1]).toBe('/api/me')
        const remaining = await libraryTables(db).outbox.toArray()
        if (mode === 'malformed' || mode === 'changed registration') {
          expect(sent).toHaveLength(2)
          expect(remaining).toEqual(mode === 'malformed' ? original : original.slice(1))
          expect(state.lastSyncedAt).toBe(100)
        } else {
          expect(paths).toEqual(['/api/sync/v2/push', '/api/sync/v2/status', '/api/sync/v2/push'])
          expect(sent[2]).toEqual({ ...sent[0], commands: [sent[0]?.commands[1 - known]] })
          expect(remaining).toEqual(mode === 'conflict' ? original.slice(0, 1) : [])
          expect(state.lastSyncedAt).toBe(mode === 'conflict' ? 100 : clock)
        }
        release()
        const attempts = traffic.slice()
        if (mode === 'conflict' || mode === 'malformed') {
          await runtime.run('online')
          await runtime.run('sync-continuation')
          expect(traffic).toEqual(attempts)
        }
      } finally {
        runtime.stop()
        registry.dispose()
      }
    },
  )

  it('enrolls from an empty cut and checks an uncertain command before retrying it', async () => {
    const idb = freshIndexedDb()
    const registry = createDeviceRegistry(idb.deps, {}, true)
    await registry.open()
    const api = fakeApi()
    const epoch = crypto.randomUUID()
    const state = emptyState()
    const paths: string[] = []
    const sends: string[] = []
    const items: V2Version[] = []
    let clock = 100
    const runtime = new AccountRuntime({
      state,
      registry,
      freshReplica: true,
      indexedDb: idb.deps,
      label: 'Synthetic',
      online: () => true,
      navigate: () => undefined,
      now: () => clock,
      ...createBrowserLocks(),
      http: {
        ...api.http,
        fetch: async (path, init) => {
          paths.push(path)
          if (!path.startsWith('/api/sync/')) return api.http.fetch(path, init)
          if (typeof init.body !== 'string') throw new Error('Expected serialized command')
          const raw = init.body
          if (path === '/api/sync/v2/page') {
            const request = V2ReadSchema.parse(JSON.parse(raw))
            return Response.json({
              ...request,
              epoch,
              high: items.length,
              total: items.length - request.after,
              items: items.slice(request.after),
              next: null,
            })
          }
          const { libraryId, deviceId, commands } = V2PushSchema.parse(JSON.parse(raw))
          const command = must(commands[0])
          if (path === '/api/sync/v2/status')
            return Response.json({ libraryId, deviceId, epoch, outcomes: [null] })
          if (path !== '/api/sync/v2/push') throw new Error('Unexpected legacy request')
          sends.push(raw)
          if (sends.length === 1)
            return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
          const digest = await fingerprint({ libraryId, deviceId, epoch, command }, (text) =>
            crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
          )
          const member = must(command.members[0])
          if (member.op !== 'put') throw new Error('Expected a put')
          const fact = {
            id: member.id,
            type: member.type,
            state: 'live' as const,
            revision: 1,
            seq: 1,
            editSeq: 1,
            updatedAt: 3,
            deletedAt: null,
          }
          items.push({
            fact,
            opId: command.opId,
            ordinal: 0,
            size: 1,
            firstSeq: 1,
            body: member.body,
          })
          return Response.json({
            libraryId,
            deviceId,
            epoch,
            receipts: [
              {
                opId: command.opId,
                digest,
                status: 'accepted',
                reason: null,
                members: [fact],
                guards: [],
              },
            ],
          })
        },
      },
    })
    try {
      await runtime.run('launch')
      await vi.waitFor(() => {
        expect(state.lastSyncedAt).toBe(clock)
      })
      expect(state.library).toBe('complete')
      const db = must(runtime.library?.db)
      const access = { library: () => runtime.library, registry: () => registry.db }
      expect(
        (await createSetlist({ access, session: must(state.profile) }, { name: 'Box' })).kind,
      ).toBe('ok')
      await runtime.syncNow()
      expect(sends).toHaveLength(1)
      expect(await libraryTables(db).outbox.count()).toBe(1)
      clock += 2000
      await runtime.syncNow()
      expect(sends).toHaveLength(2)
      expect(sends[1]).toBe(sends[0])
      expect(paths.filter((path) => path.startsWith('/api/sync/'))).toEqual([
        '/api/sync/v2/page',
        '/api/sync/v2/page',
        '/api/sync/v2/push',
        '/api/sync/v2/status',
        '/api/sync/v2/push',
        '/api/sync/v2/page',
      ])
      for (const [index, path] of paths.entries())
        if (path.endsWith('push') || path.endsWith('status'))
          expect(paths[index - 1]).toBe('/api/me')
      expect(await libraryTables(db).outbox.count()).toBe(0)
      expect(state.lastSyncedAt).toBe(clock)
    } finally {
      runtime.stop()
      registry.dispose()
    }
  })
})

describe('Slice C2: AUTH-06 Sign Out & guarded Remove Local Data', () => {
  it('does not drain a changed generation or clear a replacement intent from a stale completion', async () => {
    const env = await enrolledLibrary()
    const registry = must(env.registry.db)
    const { handle } = await env.connection()
    const db = must(handle.db)
    const profile = must(await readActiveProfile(registry))
    const generation = must(await readGeneration(db))
    const intent = must(await commitRemovalIntent(registry, profile, generation, () => true))
    await libraryTables(db).preferences.put({
      key: 'app.theme',
      value: 'light',
      libraryId: ALICE.library,
      updatedAt: 3,
    })
    handle.dispose()
    const tab = await openTab(env.idb, fakeApi())
    try {
      await tab.runtime.retryPendingRemovals()
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(ALICE.library))
      const replacement = { ...intent, id: crypto.randomUUID() }
      await deviceTables(registry).deviceState.put(replacement)
      expect(await removePendingLibraryDeletion(registry, intent)).toBe(false)
      expect(await readPendingLibraryDeletions(registry)).toEqual([ALICE.library])
      expect(await activateProfile(registry, profile)).toBe(false)
    } finally {
      tab.close()
      env.close()
    }
  })
  it('will not turn a bare library name into permission to delete an occupied database', async () => {
    const env = await enrolledLibrary()
    const tab = await openTab(env.idb, fakeApi())
    try {
      const registry = must(tab.registry.db)
      const { deviceState, profiles } = deviceTables(registry)
      await profiles.delete(ALICE.id)
      await deviceState.put({ key: 'activeUserId', userId: null })
      await deviceState.put({ key: 'pendingLibraryDeletions', libraryIds: [ALICE.library] })
      await tab.runtime.refresh()
      await tab.runtime.retryPendingRemovals()
      expect(await databaseNames(env.idb.raw)).toContain(libraryDbName(ALICE.library))
      expect(await readPendingLibraryDeletions(registry)).toEqual([ALICE.library])
    } finally {
      tab.close()
      env.close()
    }
  })

  it('does not retain performing or account exclusion while native removal waits for an open connection', async () => {
    const env = await enrolledLibrary()
    const shared = createBrowserLocks()
    const tab = await openTab(env.idb, fakeApi(), { locks: shared })
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = env.idb.raw.open(libraryDbName(ALICE.library))
      req.onsuccess = () => {
        resolve(req.result)
      }
      req.onerror = () => {
        reject(req.error ?? new Error('Open failed'))
      }
    })
    const check = (name: string) =>
      shared.openLocks.request(name, { mode: 'shared', ifAvailable: true }, (lock) =>
        Promise.resolve(lock !== null),
      )
    const released = new Promise<boolean[]>((resolve) => {
      raw.onversionchange = () => {
        resolve(Promise.all([check(PERFORMING_LOCK), check(ACCOUNT_LOCK)]))
      }
    })
    try {
      const tok = must(await tab.runtime.readCurrentOutboxToken())
      const removal = tab.runtime.removeLocalData(ALICE.id, ALICE.library, tok.token, tok.count)
      expect(await released).toEqual([true, true])
      expect(await removal).toBe('blocked')
    } finally {
      raw.close()
      tab.close()
      env.close()
    }
  })
  it.each(['switch', 'remove', 'paired'] as const)(
    'binds %s consent to comparison-only work and equal-count changes (I8-3)',
    async (action) => {
      const env = await enrolledLibrary()
      const api = fakeApi()
      const tab = await openTab(env.idb, api)
      try {
        const db = must(tab.runtime.library?.db)
        const { conflicts, outbox } = libraryTables(db)
        const entityId = crypto.randomUUID()
        const id = await conflicts.add({
          id: crypto.randomUUID(),
          entityId,
          entityType: 'tag',
          libraryId: ALICE.library,
          status: 'open',
          baseRevision: 1,
          local: { label: 'Storage' },
          remote: { label: 'Box' },
          remoteRevision: 2,
          createdAt: 3,
        })
        expect(await outbox.count()).toBe(0)
        const before = must(await tab.runtime.readCurrentOutboxToken())
        expect(before.count).toBe(1)
        expect(before.token).toMatch(/^[0-9a-f]{64}$/)
        expect(await readOutboxCount(db, env.session)).toBe(1)
        expect((await readSyncSummary(db, env.session)).unsyncedCount).toBe(1)
        if (action === 'paired') {
          await outbox.add({
            ...env.session,
            opId: crypto.randomUUID(),
            entityType: 'tag',
            entityId,
            baseRevision: 1,
            mutation: { op: 'put', body: { label: 'Storage' } },
            status: 'failed',
            lastErrorCode: 'CONFLICT',
            attempts: 1,
            createdAt: 2,
          })
        }
        await conflicts.update(id, { remote: { label: 'Crate' } })
        const after = must(await tab.runtime.readCurrentOutboxToken())
        expect(after.count).toBe(1)
        expect(after.token).not.toBe(before.token)
        expect(await readOutboxCount(db, env.session)).toBe(1)
        if (action === 'switch') {
          api.signedIn = BOB
          const switchUsing = (token: string) =>
            tab.runtime.switchAccount(
              BOB.id,
              1,
              ALICE.id,
              ALICE.library,
              () => Promise.resolve(true),
              token,
            )
          expect(await switchUsing(before.token)).toBe('ask-again')
          expect(tab.state.profile?.userId).toBe(ALICE.id)
          expect(await switchUsing(after.token)).toBe('switched')
          return
        }
        expect(await tab.runtime.removeLocalData(ALICE.id, ALICE.library, before.token, 1)).toBe(
          'ask-again',
        )
        expect((await conflicts.get(id))?.remote).toEqual({ label: 'Crate' })
        expect(await readActiveProfile(must(tab.registry.db))).toMatchObject(env.session)
        expect(await tab.runtime.removeLocalData(ALICE.id, ALICE.library, after.token, 1)).toBe(
          'removed',
        )
      } finally {
        tab.close()
        env.close()
      }
    },
  )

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
      expect(await tab.runtime.readCurrentOutboxToken()).toBeNull()
      expect(await tab.runtime.removeLocalData(ALICE.id, ALICE.library, isolated.token, 1)).toBe(
        'unreadable',
      )
      await arrangements.update(arrangementId, { libraryId: ALICE.library })
      expect(await tab.runtime.readCurrentOutboxToken()).toBeNull()
      expect((await readActiveProfile(must(tab.registry.db)))?.userId).toBe(ALICE.id)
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
        expect(await tab.runtime.readCurrentOutboxToken()).toEqual({
          count: 0,
          token: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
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
      expect(tok).toEqual({ count: 0, token: expect.stringMatching(/^[0-9a-f]{64}$/) })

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
      // Use a real committed intent: a library name alone is no longer authority.
      const bob = must(await readProfile(regDb, BOB.id))
      expect(await activateProfile(regDb, bob)).toBe(true)
      const { handle } = await envBob.connection()
      const stamp = must(await readGeneration(must(handle.db)))
      handle.dispose()
      expect(await commitRemovalIntent(regDb, bob, stamp, () => true)).not.toBeNull()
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
