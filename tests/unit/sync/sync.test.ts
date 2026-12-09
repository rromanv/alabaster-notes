import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'

import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { commitBootstrap } from '@/db/bootstrap-commit'
import { createDeviceRegistry } from '@/db/device-db'
import type { IndexedDbDeps } from '@/db/factory'
import { openExistingLibrary } from '@/db/library-schema'
import type { LibraryAccess, LibrarySession } from '@/db/library/access'
import { readFullBackupSnapshot, readSyncSummary } from '@/db/library/live'
import { createSong, deleteSong, saveChart } from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import {
  applyPullPage,
  applyPushReceipts,
  claimPushBatch,
  discardFailedOutbox,
  hasUnsettledAttemptedOutbox,
  readSyncMeta,
  reconcileFullSnapshot,
  releasePushBatch,
  resolveConflict,
  retryFailedOutbox,
  writeSyncMeta,
} from '@/db/library/sync-operations'
import type { WebLockManager } from '@/db/library/open-lock'
import { activateProfile, markDeviceRegistered } from '@/db/profiles'
import { libraryTables } from '@/db/records'
import { PerformingLock } from '@/performance/performing-lock'
import { PERFORMING_LOCK } from '@/pwa/protocol'
import { deriveSyncStatus, type SyncStatusInput } from '@/sync/state'

import type { ChangesResponse, PushResponse } from '../../../src/shared/api/sync'

const ALICE = '10000000-0000-4000-8000-000000000001'
const LIBRARY = '20000000-0000-4000-8000-000000000001'
const DEVICE = 'dddddddd-0000-4000-8000-000000000001'
const SONG_ID = '30000000-0000-4000-8000-000000000001'
const ARR_ID = '30000000-0000-4000-8000-000000000002'
const SETLIST_ID = '30000000-0000-4000-8000-000000000003'
const ENTRY_ID = '30000000-0000-4000-8000-000000000004'
const TAG_ID = '30000000-0000-4000-8000-000000000005'
const SONG_TAG_ID = '30000000-0000-4000-8000-000000000006'

function makeIndexedDb(): IndexedDbDeps {
  const idb = new IDBFactory()
  return { indexedDB: idb, IDBKeyRange }
}

/** Deterministic in-memory Web Lock manager supporting shared/exclusive + `ifAvailable`. */
function createLockPool(): {
  readonly openLocks: WebLockManager
  readonly locks: { request<T>(name: string, cb: () => Promise<T>): Promise<T> }
} {
  interface State {
    exclusive: boolean
    shared: number
    queue: Array<() => void>
  }
  const map = new Map<string, State>()
  const stateOf = (name: string): State => {
    let s = map.get(name)
    if (s === undefined) {
      s = { exclusive: false, shared: 0, queue: [] }
      map.set(name, s)
    }
    return s
  }
  const pump = (name: string): void => {
    const s = stateOf(name)
    while (s.queue.length > 0) {
      const next = s.queue[0]
      if (next === undefined) break
      next()
      break
    }
  }
  const request = <T>(
    name: string,
    options: { readonly mode?: 'exclusive' | 'shared'; readonly ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T> => {
    const mode = options.mode ?? 'exclusive'
    const ifAvailable = options.ifAvailable ?? false
    const s = stateOf(name)
    const canAcquire = () => (mode === 'exclusive' ? !s.exclusive && s.shared === 0 : !s.exclusive)

    if (ifAvailable && !canAcquire()) {
      return callback(null)
    }

    return new Promise<T>((resolve, reject) => {
      const run = () => {
        if (!canAcquire()) {
          s.queue.push(run)
          return
        }
        if (s.queue[0] === run) s.queue.shift()
        if (mode === 'exclusive') s.exclusive = true
        else s.shared += 1
        void callback({ name, mode }).then(
          (val) => {
            if (mode === 'exclusive') s.exclusive = false
            else s.shared -= 1
            pump(name)
            resolve(val)
          },
          (err: unknown) => {
            if (mode === 'exclusive') s.exclusive = false
            else s.shared -= 1
            pump(name)
            reject(err instanceof Error ? err : new Error(String(err)))
          },
        )
      }
      if (s.queue.length === 0 && canAcquire()) run()
      else s.queue.push(run)
    })
  }
  return {
    openLocks: { request },
    locks: { request: (name, cb) => request(name, { mode: 'exclusive' }, () => cb()) },
  }
}

async function seedLibrary(
  deps: IndexedDbDeps,
  cursor = '5',
  items: Parameters<typeof commitBootstrap>[0]['records'] = {
    songs: [],
    arrangements: [],
    setlists: [],
    setlistEntries: [],
    tags: [],
    songTags: [],
  },
) {
  const registry = createDeviceRegistry(deps)
  await registry.open()
  const regDb = registry.db
  if (regDb === null) throw new Error('registry open failed')
  await activateProfile(
    regDb,
    {
      userId: ALICE,
      email: 'alice@example.test',
      libraryId: LIBRARY,
      libraryName: 'Alice Songbook',
      deviceId: DEVICE,
      deviceRegisteredAt: 1000,
      enrolledAt: 1000,
      lastActiveAt: 1000,
    },
    null,
  )
  await markDeviceRegistered(regDb, ALICE, 1000)
  await commitBootstrap(
    {
      libraryId: LIBRARY,
      userId: ALICE,
      cursor,
      totals: {
        song: items.songs.length,
        arrangement: items.arrangements.length,
        setlist: items.setlists.length,
        setlistEntry: items.setlistEntries.length,
        tag: items.tags.length,
        songTag: items.songTags.length,
      },
      records: items,
    },
    deps,
    1000,
  )
  const library = openExistingLibrary(LIBRARY, deps)
  await library.open()
  const access: LibraryAccess = {
    library: () => library,
    registry: () => registry.db,
    registryHandle: () => registry,
  }
  const session: LibrarySession = { userId: ALICE, libraryId: LIBRARY }
  return { registry, library, access, session }
}

describe('Slice C3: OFF-05 state machine, Dexie sync-operations, PerformingLock & AccountRuntime', () => {
  it('deriveSyncStatus follows the exact 14-state OFF-05 precedence order', () => {
    const base: SyncStatusInput = {
      online: true,
      database: 'open',
      libraryStorage: null,
      performanceActive: false,
      session: 'signed-in',
      bootstrap: 'idle',
      mismatch: null,
      syncPhase: 'idle',
      syncError: null,
      pendingCount: 0,
      failedCount: 0,
      conflictCount: 0,
      lastSyncedAt: null,
      pullIncomplete: false,
      resyncRequired: false,
    }
    expect(deriveSyncStatus(base).kind).toBe('idle')
    expect(deriveSyncStatus({ ...base, lastSyncedAt: 100, session: 'checking' }).kind).toBe('idle')
    expect(deriveSyncStatus({ ...base, lastSyncedAt: 100 }).kind).toBe('up-to-date')
    expect(deriveSyncStatus({ ...base, lastSyncedAt: 100, pendingCount: 1 }).kind).toBe('pending')
    expect(deriveSyncStatus({ ...base, lastSyncedAt: 100, pullIncomplete: true }).kind).toBe(
      'pending',
    )
    expect(deriveSyncStatus({ ...base, pendingCount: 2, online: false }).kind).toBe('offline')
    expect(deriveSyncStatus({ ...base, online: false, failedCount: 1 }).kind).toBe('error')
    expect(deriveSyncStatus({ ...base, failedCount: 1, retryCoolingDown: true }).kind).toBe(
      'paused',
    )
    expect(deriveSyncStatus({ ...base, failedCount: 1, session: 'unreachable' }).kind).toBe(
      'paused',
    )
    expect(deriveSyncStatus({ ...base, failedCount: 1, performanceActive: true }).kind).toBe(
      'paused',
    )
    expect(deriveSyncStatus({ ...base, performanceActive: true, syncPhase: 'syncing' }).kind).toBe(
      'syncing',
    )
    expect(deriveSyncStatus({ ...base, syncPhase: 'syncing', conflictCount: 1 }).kind).toBe(
      'conflict',
    )
    expect(deriveSyncStatus({ ...base, conflictCount: 1, session: 'signed-out' }).kind).toBe(
      'auth-required',
    )
    expect(
      deriveSyncStatus({
        ...base,
        session: 'signed-out',
        mismatch: { email: 'b@x.test', userId: 'u2' },
      }).kind,
    ).toBe('mismatch')
    expect(
      deriveSyncStatus({
        ...base,
        mismatch: { email: 'b@x.test', userId: 'u2' },
        session: 'blocked',
      }).kind,
    ).toBe('blocked')
    expect(deriveSyncStatus({ ...base, session: 'denied', online: false }).kind).toBe('denied')
    expect(deriveSyncStatus({ ...base, session: 'denied', syncError: 'storage-full' }).kind).toBe(
      'storage-full',
    )
    expect(
      deriveSyncStatus({ ...base, syncError: 'storage-full', database: 'unavailable' }).kind,
    ).toBe('storage-error')
    expect(deriveSyncStatus({ ...base, database: 'blocked' }).kind).toBe('storage-error')
    expect(deriveSyncStatus({ ...base, database: 'newer-version' }).kind).toBe('storage-error')
    expect(deriveSyncStatus({ ...base, database: 'closed-by-newer-version' }).kind).toBe(
      'storage-error',
    )
  })

  it('enforces head-op-only push, AM13 parent/child staging, localRev preservation on ack, and unsettled pull barrier', async () => {
    const deps = makeIndexedDb()
    const env = await seedLibrary(deps)
    const db = env.library.db
    if (db === null) throw new Error('db missing')

    // Create a song + first arrangement locally -> creates parent song + child arrangement in outbox!
    const created = await createSong(
      { access: env.access, session: env.session },
      {
        fields: {
          title: 'Holy Holy Holy',
          alternateTitle: null,
          language: 'en',
          notes: null,
          sourceReference: null,
        },
        arrangementName: 'Default',
        source: '[D]Holy, holy, holy',
        draft: false,
        tags: [],
      },
    )
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') return
    const songId = created.value

    // Batch 1 (AM13 child-put barrier): MUST claim ONLY the parent song create while song is unsettled!
    const batch1 = await claimPushBatch(db, 2000)
    expect(batch1.map((c) => c.operation.entityType)).toEqual(['song'])
    expect(await hasUnsettledAttemptedOutbox(db)).toBe(true)

    // While batch1 is attempted & unsettled, applyPullPage MUST refuse with 'blocked-unsettled' (AM8)!
    const blockedPull = await applyPullPage(
      db,
      LIBRARY,
      { libraryId: LIBRARY, cursor: '6', head: '6', hasMore: false, items: [] },
      2010,
    )
    expect(blockedPull.kind).toBe('blocked-unsettled')

    // Simulate editing the song while batch1 is in flight -> creates an unsent follow-up (`attempts === 0`)!
    const tables = libraryTables(db)
    const songBeforeAck = await tables.songs.get(songId)
    const localRevBeforeAck = songBeforeAck !== undefined ? localRevOf(songBeforeAck) : 0
    await tables.outbox.add({
      opId: '90000000-0000-4000-8000-000000000001',
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'song',
      entityId: songId,
      baseRevision: null,
      mutation: {
        op: 'put',
        body: {
          title: 'Holy Holy Holy (Edited)',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
      },
      status: 'pending',
      attempts: 0,
      createdAt: 2020,
    })

    // Accept batch1 receipt -> MUST update song.revision = 1 WITHOUT bumping localRev, AND rebase the unsent follow-up to baseRevision = 1!
    const op0 = batch1[0]?.operation
    if (op0 === undefined) throw new Error('expected op0')
    await applyPushReceipts(
      db,
      LIBRARY,
      [
        {
          opId: op0.opId,
          status: 'accepted',
          entityType: 'song',
          entityId: songId,
          revision: 1,
          seq: '6',
          updatedAt: 2030,
          deletedAt: null,
        },
      ],
      2030,
    )
    const songAfterAck = await tables.songs.get(songId)
    expect(songAfterAck?.revision).toBe(1)
    expect(songAfterAck !== undefined ? localRevOf(songAfterAck) : -1).toBe(localRevBeforeAck)
    expect(await hasUnsettledAttemptedOutbox(db)).toBe(false)

    // Follow-up song update was rebased to baseRevision: 1 AND arrangement create is now unblocked!
    const batch2 = await claimPushBatch(db, 2040)
    expect(
      batch2.map((c) => `${c.operation.entityType}:${String(c.operation.baseRevision)}`),
    ).toEqual(['song:1', 'arrangement:null'])

    // Release batch2 (simulating dropped HTTP response) -> attempts stays >= 1 so pull stays blocked!
    await releasePushBatch(
      db,
      batch2.map((c) => c.seq),
    )
    expect(await hasUnsettledAttemptedOutbox(db)).toBe(true)

    // Re-claim batch2 and accept both via already-applied receipts, then delete song locally -> AM13 parent-delete barrier claims child delete FIRST!
    const batch2Retry = await claimPushBatch(db, 2045)
    expect(batch2Retry).toHaveLength(2)
    await applyPushReceipts(
      db,
      LIBRARY,
      batch2Retry.map((c, idx) => ({
        opId: c.operation.opId,
        status: 'already-applied' as const,
        entityType: c.operation.entityType,
        entityId: c.operation.entityId,
        revision: c.operation.entityType === 'song' ? 2 : 1,
        seq: String(7 + idx),
        deletedAt: null,
      })),
      2050,
      undefined,
      batch2Retry,
    )
    await deleteSong({ access: env.access, session: env.session }, songId)
    const delBatch1 = await claimPushBatch(db, 2060)
    expect(delBatch1.map((c) => c.operation.entityType)).toEqual(['arrangement'])
    env.library.dispose()
    env.registry.dispose()
  })

  it('resolves conflicts with live preconditions, keep-both, tombstone backup fidelity, discard reload, and 410 snapshot reconcile', async () => {
    const deps = makeIndexedDb()
    const env = await seedLibrary(deps, '10', {
      songs: [
        {
          id: SONG_ID,
          libraryId: LIBRARY,
          title: 'Come Thou Fount',
          titleSort: 'come thou fount',
          language: 'en',
          isFavorite: 0,
          isDraft: 0,
          isArchived: 0,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      arrangements: [
        {
          id: ARR_ID,
          libraryId: LIBRARY,
          songId: SONG_ID,
          name: 'Acoustic',
          source: '[D]Come Thou Fount',
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      setlists: [
        {
          id: SETLIST_ID,
          libraryId: LIBRARY,
          name: 'Evening Prayer',
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      setlistEntries: [
        {
          id: ENTRY_ID,
          libraryId: LIBRARY,
          setlistId: SETLIST_ID,
          arrangementId: ARR_ID,
          position: 0,
          keyOverride: null,
          capoOverride: null,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      tags: [
        {
          id: TAG_ID,
          libraryId: LIBRARY,
          label: 'Evening',
          normalizedLabel: 'evening',
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      songTags: [
        {
          id: SONG_TAG_ID,
          libraryId: LIBRARY,
          songId: SONG_ID,
          tagId: TAG_ID,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
    })
    const db = env.library.db
    if (db === null) throw new Error('db missing')

    // Local chart edit -> push gets conflict receipt -> opens ConflictRecord while keeping failed outbox row!
    const saved = await saveChart(
      { access: env.access, session: env.session },
      {
        songId: SONG_ID,
        target: { kind: 'arrangement', id: ARR_ID, rev: 0 },
        source: '[G]Local chart',
      },
    )
    expect(saved.kind).toBe('ok')
    const claimed = await claimPushBatch(db, 2000)
    expect(claimed).toHaveLength(1)
    const firstClaimed = claimed[0]
    if (firstClaimed === undefined) throw new Error('expected claimed op')
    await applyPushReceipts(
      db,
      LIBRARY,
      [
        {
          opId: firstClaimed.operation.opId,
          status: 'conflict',
          entityType: 'arrangement',
          entityId: ARR_ID,
          conflictReason: 'revision-mismatch',
          serverRevision: 2,
          serverUpdatedAt: 2010,
          serverDeletedAt: null,
          serverData: JSON.stringify({
            songId: SONG_ID,
            name: 'Acoustic',
            source: '[E]Remote chart',
          }),
        },
      ],
      2020,
    )

    const summary = await readSyncSummary(db, LIBRARY)
    expect(summary.openConflicts).toHaveLength(1)
    const conflict = summary.openConflicts[0]
    if (conflict === undefined) throw new Error('expected open conflict')

    // Editing local chart again refreshes ConflictRecord.local AND causes stale-precondition resolveConflict -> 'changed'!
    const saved2 = await saveChart(
      { access: env.access, session: env.session },
      {
        songId: SONG_ID,
        target: { kind: 'arrangement', id: ARR_ID, rev: 1 },
        source: '[G]Newer local edit',
      },
    )
    expect(saved2.kind).toBe('ok')
    const staleAttempt = await resolveConflict(
      { access: env.access, session: env.session },
      {
        conflictId: conflict.id,
        choice: 'save-as-new',
        expectedLocalRev: 1, // stale! Now localRev is 2!
        expectedLocalDeleted: false,
        expectedRemoteRevision: 2,
      },
    )
    expect(staleAttempt.kind).toBe('changed')

    // C2 Full Backup export cleanly exports open conflicts with live local body + parses back validly!
    const backupSnap = await readFullBackupSnapshot(env.access, env.session)
    const exported = await exportFullBackup(backupSnap, {
      fallbackName: 'alabaster-backup-test.zip',
      appVersion: '0.3.0',
      now: new Date(2030),
      unresolvedDrafts: [],
    })
    const parsedZip = await parseBackupBytes(new Uint8Array(await exported.file.blob.arrayBuffer()))
    expect(parsedZip.manifest.openConflicts).toHaveLength(1)
    const exportedConflict = parsedZip.manifest.openConflicts[0]
    expect((exportedConflict?.local as { source?: string } | undefined)?.source).toBe(
      '[G]Newer local edit',
    )

    // Resolve with live precondition (`save-as-new`) -> original ARR_ID gets remote, new arrangement gets local copy!
    const okResolve = await resolveConflict(
      { access: env.access, session: env.session },
      {
        conflictId: conflict.id,
        choice: 'save-as-new',
        expectedLocalRev: 2,
        expectedLocalDeleted: false,
        expectedRemoteRevision: 2,
      },
    )
    expect(okResolve.kind).toBe('ok')
    const allArrs = await libraryTables(db).arrangements.where('songId').equals(SONG_ID).toArray()
    expect(allArrs.filter((a) => a.deletedAt === null)).toHaveLength(2)
    expect(allArrs.find((a) => a.id === ARR_ID)?.source).toBe('[E]Remote chart')
    expect(allArrs.find((a) => a.id !== ARR_ID)?.source).toBe('[G]Newer local edit')

    // Retry + Discard failed outbox rows (both synced -> discardedKeys + resyncRequired, and local-only -> tombstone!)
    const tables = libraryTables(db)
    await tables.outbox.clear()
    await tables.outbox.add({
      opId: '70000000-0000-4000-8000-000000000001',
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: 1,
      mutation: { op: 'put', body: { title: 'Bad local edit' } },
      status: 'failed',
      attempts: 1,
      createdAt: 2100,
      lastErrorCode: 'VALIDATION_FAILED',
    })
    const retried = await retryFailedOutbox({ access: env.access, session: env.session }, [
      '70000000-0000-4000-8000-000000000001',
    ])
    expect(retried).toEqual({ kind: 'ok', value: 1 })
    const afterRetry = await tables.outbox.toArray()
    expect(afterRetry[0]?.opId).not.toBe('70000000-0000-4000-8000-000000000001')
    expect(afterRetry[0]?.status).toBe('pending')

    const retryRow = afterRetry[0]
    if (retryRow?.seq === undefined) throw new Error('expected retried outbox row')
    await tables.outbox.update(retryRow.seq, {
      status: 'failed',
      lastErrorCode: 'UNPROCESSABLE_ENTITY',
    })
    await discardFailedOutbox({ access: env.access, session: env.session }, [retryRow.opId])
    const metaAfterDiscard = await readSyncMeta(db)
    expect(metaAfterDiscard.resyncRequired).toBe(true)
    expect(metaAfterDiscard.discardedKeys).toContain(`song:${SONG_ID}`)

    // Reconcile full snapshot at equal revision (1): force-replaces discarded song, preserves unsynced local copy, tombstones deleted setlist!
    await tables.songs.update(SONG_ID, { title: 'Drifted Local Title' })
    const reconcile = await reconcileFullSnapshot(
      db,
      LIBRARY,
      [
        {
          type: 'song',
          id: SONG_ID,
          revision: 1,
          updatedAt: 1000,
          data: JSON.stringify({
            title: 'Come Thou Fount',
            language: 'en',
            isFavorite: false,
            isDraft: false,
            isArchived: false,
          }),
        },
      ],
      '20',
      2200,
    )
    expect(reconcile.kind).toBe('ok')
    expect((await tables.songs.get(SONG_ID))?.title).toBe('Come Thou Fount')
    expect((await tables.setlists.get(SETLIST_ID))?.deletedAt).not.toBeNull()
    expect((await readSyncMeta(db)).cursor).toBe('20')

    env.library.dispose()
    env.registry.dispose()
  })

  it('PerformingLock.release() settles strictly after Web Lock release (AM15a) and AccountRuntime honors nextRetryAt, Web Locks fail-closed, and #perfEndSeq wake-up', async () => {
    // 1. AM15a: Verify PerformingLock.release() waits for delayed underlying Web Lock settlement!
    let finishLockRequest!: () => void
    let lockSettled = false
    const delayedLocks = {
      request<T>(
        _name: string,
        _options: { mode?: 'exclusive' | 'shared' },
        cb: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        return cb({}).then(
          (val) =>
            new Promise<T>((resolve) => {
              finishLockRequest = () => {
                lockSettled = true
                resolve(val)
              }
            }),
        )
      },
    }
    const perfLock = new PerformingLock({ locks: delayedLocks, win: new EventTarget() })
    expect(await perfLock.acquire()).toBe(true)
    let releaseSettled = false
    const relPromise = perfLock.release().then(() => {
      releaseSettled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(lockSettled).toBe(false)
    expect(releaseSettled).toBe(false)
    finishLockRequest()
    await relPromise
    expect(lockSettled).toBe(true)
    expect(releaseSettled).toBe(true)

    // 2. AccountRuntime: nextRetryAt cooldown checked BEFORE #sessionCheck for Sync Now + Try Again,
    //    cross-tab PERFORMING_LOCK pause + performance-ended wake-up without another trigger!
    const deps = makeIndexedDb()
    const env = await seedLibrary(deps, '5')
    const pool = createLockPool()
    const requests: string[] = []
    let nowMs = 10_000

    const state: AccountState = {
      profile: null,
      session: 'unknown',
      bootstrap: 'idle',
      progress: null,
      mismatch: null,
      counts: null,
      outbox: 0,
      library: 'unknown',
      libraryStorage: null,
    }

    const listeners: Array<(e: MessageEvent) => void> = []
    const fakeChannel = () =>
      ({
        addEventListener: (_t: string, cb: (e: MessageEvent) => void) => listeners.push(cb),
        postMessage: (data: unknown) => {
          for (const cb of listeners) cb({ data } as MessageEvent)
        },
        close: () => undefined,
      }) as unknown as BroadcastChannel

    const runtime = new AccountRuntime({
      state,
      registry: env.registry,
      indexedDb: deps,
      http: {
        online: () => true,
        now: () => nowMs,
        fetch: (input) => {
          requests.push(input)
          if (input.startsWith('/api/me')) {
            return Promise.resolve(
              Response.json({
                user: { id: ALICE, email: 'alice@example.test' },
                libraries: [{ id: LIBRARY, name: 'Songbook' }],
              }),
            )
          }
          if (input.startsWith('/api/sync/changes')) {
            const resp: ChangesResponse = {
              libraryId: LIBRARY,
              cursor: '5',
              head: '5',
              hasMore: false,
              items: [],
            }
            return Promise.resolve(Response.json(resp))
          }
          const pushResp: PushResponse = {
            libraryId: LIBRARY,
            serverTime: nowMs,
            head: '5',
            receipts: [],
          }
          return Promise.resolve(Response.json(pushResp))
        },
      },
      label: 'Test Device',
      online: () => true,
      navigate: () => undefined,
      locks: pool.locks,
      openLocks: pool.openLocks,
      createChannel: fakeChannel,
      now: () => nowMs,
      sleep: () => Promise.resolve(),
      openLibrary: () => env.library,
    })

    // Seed future nextRetryAt -> BOTH syncNow() and try-again make ZERO HTTP requests!
    const libDb = env.library.db
    if (libDb === null) throw new Error('expected library db')
    await writeSyncMeta(libDb, LIBRARY, { nextRetryAt: nowMs + 120_000 })
    await runtime.syncNow()
    await runtime.run('try-again')
    expect(requests).toEqual([])
    expect(state.syncRetryAfterAt).toBe(nowMs + 120_000)

    // Advance past nextRetryAt, hold PERFORMING_LOCK from a "sibling performing tab", trigger sync -> pauses with ZERO network calls!
    nowMs += 130_000
    let releasePeerPerf!: () => void
    let peerLockPromise!: Promise<void>
    const peerHeld = new Promise<void>((resolve) => {
      peerLockPromise = pool.openLocks.request(PERFORMING_LOCK, { mode: 'shared' }, async () => {
        resolve()
        await new Promise<void>((r) => {
          releasePeerPerf = r
        })
      })
    })
    await peerHeld
    await runtime.run('online')
    expect(requests).toEqual([])
    expect(state.syncPhase).toBe('paused')

    // Release peer shared lock, wait for lock settlement (AM15a), then broadcast `performance-ended` -> sync completes automatically!
    releasePeerPerf()
    await peerLockPromise
    runtime.broadcastPerformanceEnded()
    await vi.waitFor(
      () => {
        expect(requests.some((r) => r.startsWith('/api/sync/changes'))).toBe(true)
        expect(state.lastSyncedAt).toBe(nowMs)
        expect(state.syncPhase).toBe('idle')
      },
      { timeout: 5_000 },
    )

    runtime.stop()
    env.registry.dispose()
  })

  it('recovers stale in-flight rows (Sol #1/Opus B1), protects unsynced children on remote parent delete (Sol #2), preserves post-discard edits (Sol #3), validates receipts (Sol #4), and persists terminal 400/422 (Sol #7)', async () => {
    const deps = makeIndexedDb()
    const env = await seedLibrary(deps, '10', {
      songs: [
        {
          id: SONG_ID,
          libraryId: LIBRARY,
          title: 'Parent Song',
          titleSort: 'parent song',
          language: 'en',
          isFavorite: 0,
          isDraft: 0,
          isArchived: 0,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      arrangements: [],
      setlists: [],
      setlistEntries: [],
      tags: [],
      songTags: [],
    })
    const db = env.library.db
    if (db === null) throw new Error('db missing')
    const tables = libraryTables(db)

    // 1. Stale `'in-flight'` row left by a closed tab recovers with the EXACT same opId (Sol #1, Opus B1)!
    const staleOpId = '99000000-0000-4000-8000-000000000001'
    await tables.outbox.add({
      opId: staleOpId,
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: 1,
      mutation: {
        op: 'put',
        body: {
          title: 'Recovered After Crash',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
      },
      status: 'in-flight',
      attempts: 1,
      createdAt: 1500,
    })
    const recovered = await claimPushBatch(db, 2000)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.operation.opId).toBe(staleOpId)

    // 2. Claimed-batch receipt validation rejects mismatched entity receipt without deleting row (Sol #4)!
    const badBatch = await applyPushReceipts(
      db,
      LIBRARY,
      [
        {
          opId: staleOpId,
          status: 'accepted',
          entityType: 'arrangement', // mismatch!
          entityId: ARR_ID,
          revision: 2,
          seq: '11',
          updatedAt: 2010,
          deletedAt: null,
        },
      ],
      2010,
      undefined,
      recovered,
    )
    expect(badBatch.invalidBatch).toBe(true)
    expect(await tables.outbox.count()).toBe(1)

    // Post-pruning identical-content fallback on conflict receipt converges cleanly (Sol #4, Opus NB #3)!
    const converged = await applyPushReceipts(
      db,
      LIBRARY,
      [
        {
          opId: staleOpId,
          status: 'conflict',
          entityType: 'song',
          entityId: SONG_ID,
          conflictReason: 'revision-mismatch',
          serverRevision: 2,
          serverUpdatedAt: 2020,
          serverDeletedAt: null,
          serverData: JSON.stringify({
            title: 'Recovered After Crash',
            language: 'en',
            isFavorite: false,
            isDraft: false,
            isArchived: false,
          }),
        },
      ],
      2020,
      undefined,
      recovered,
    )
    expect(converged.acceptedCount).toBe(1)
    expect(await hasUnsettledAttemptedOutbox(db)).toBe(false)

    // 3. Remote parent delete via pull when child has unsynced live record keeps parent live & opens parent conflict (Sol #2)!
    await tables.arrangements.put({
      id: ARR_ID,
      libraryId: LIBRARY,
      songId: SONG_ID,
      name: 'Local Child',
      source: '[C]Unsynced child',
      revision: null,
      updatedAt: 2050,
      deletedAt: null,
      localRev: 1,
    })
    const pullDel = await applyPullPage(
      db,
      LIBRARY,
      {
        libraryId: LIBRARY,
        cursor: '12',
        head: '12',
        hasMore: false,
        items: [
          {
            type: 'song',
            id: SONG_ID,
            revision: 3,
            seq: '12',
            updatedAt: 2060,
            deletedAt: 2060,
            changeType: 'delete',
            data: JSON.stringify({
              title: 'Parent Song',
              language: 'en',
              isFavorite: false,
              isDraft: false,
              isArchived: false,
            }),
            lastOpId: null,
          },
        ],
      },
      2070,
    )
    expect(pullDel.conflictCount).toBe(1)
    expect((await tables.songs.get(SONG_ID))?.deletedAt).toBeNull()

    // 4. Edit-after-Discard: reconcileFullSnapshot keeps newer post-discard local edit & rebases baseRevision (Sol #3)!
    await tables.conflicts.clear()
    await tables.arrangements.clear()
    await writeSyncMeta(db, LIBRARY, { discardedKeys: [`song:${SONG_ID}`], resyncRequired: true })
    await tables.songs.update(SONG_ID, { title: 'Edited After Discard', revision: 1 })
    await tables.outbox.add({
      opId: '99000000-0000-4000-8000-000000000002',
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: 1,
      mutation: {
        op: 'put',
        body: {
          title: 'Edited After Discard',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
      },
      status: 'pending',
      attempts: 0,
      createdAt: 2100,
    })
    await reconcileFullSnapshot(
      db,
      LIBRARY,
      [
        {
          type: 'song',
          id: SONG_ID,
          revision: 5,
          updatedAt: 2090,
          data: JSON.stringify({
            title: 'Server Old Title',
            language: 'en',
            isFavorite: false,
            isDraft: false,
            isArchived: false,
          }),
        },
      ],
      '15',
      2110,
    )
    expect((await tables.songs.get(SONG_ID))?.title).toBe('Edited After Discard')
    expect((await tables.songs.get(SONG_ID))?.revision).toBe(5)
    expect((await tables.outbox.toArray())[0]?.baseRevision).toBe(5)

    // 5. Terminal validation failure persists `'failed'` so a second claim does NOT resend (Sol #7)!
    const claimForVal = await claimPushBatch(db, 2200)
    expect(claimForVal).toHaveLength(1)
    await releasePushBatch(
      db,
      claimForVal.map((c) => c.seq),
      'failed',
      'VALIDATION_FAILED',
    )
    expect(await claimPushBatch(db, 2210)).toEqual([])
    expect((await tables.outbox.toArray())[0]?.status).toBe('failed')

    env.library.dispose()
    env.registry.dispose()
  })

  it('persists Retry-After immediately before mid-sleep abort (Sol #6), probes PERFORMING_LOCK before retries (Sol #5), and wakes on mid-probe performance-ended race (AM14/Sol NB)', async () => {
    const deps = makeIndexedDb()
    const env = await seedLibrary(deps, '5')
    const pool = createLockPool()
    const requests: string[] = []
    let nowMs = 50_000
    let meCalls = 0
    let releaseSleep!: () => void
    const enteredSleep = new Promise<void>((resolve) => {
      releaseSleep = resolve
    })

    const state: AccountState = {
      profile: null,
      session: 'unknown',
      bootstrap: 'idle',
      progress: null,
      mismatch: null,
      counts: null,
      outbox: 0,
      library: 'unknown',
      libraryStorage: null,
    }

    const listeners: Array<(e: MessageEvent) => void> = []
    const fakeChannel = () =>
      ({
        addEventListener: (_t: string, cb: (e: MessageEvent) => void) => listeners.push(cb),
        postMessage: (data: unknown) => {
          for (const cb of listeners) cb({ data } as MessageEvent)
        },
        close: () => undefined,
      }) as unknown as BroadcastChannel

    // 1. Mid-sleep abort after Retry-After: 30 persists `nextRetryAt` before sleeping!
    const runtime1 = new AccountRuntime({
      state,
      registry: env.registry,
      indexedDb: deps,
      http: {
        online: () => true,
        now: () => nowMs,
        fetch: (input) => {
          requests.push(input)
          if (input.startsWith('/api/me')) {
            meCalls += 1
            if (meCalls === 1) {
              return Promise.resolve(
                new Response(
                  JSON.stringify({
                    error: { code: 'SERVICE_UNAVAILABLE', message: 'busy' },
                  }),
                  {
                    status: 503,
                    headers: {
                      'Content-Type': 'application/json',
                      'Retry-After': '30',
                    },
                  },
                ),
              )
            }
            return Promise.resolve(
              Response.json({
                user: { id: ALICE, email: 'alice@example.test' },
                libraries: [{ id: LIBRARY, name: 'Songbook' }],
              }),
            )
          }
          return Promise.resolve(
            Response.json({
              libraryId: LIBRARY,
              cursor: '5',
              head: '5',
              hasMore: false,
              items: [],
            } satisfies ChangesResponse),
          )
        },
      },
      label: 'Test Device',
      online: () => true,
      navigate: () => undefined,
      locks: pool.locks,
      openLocks: pool.openLocks,
      createChannel: fakeChannel,
      now: () => nowMs,
      sleep: (_ms, signal) =>
        new Promise<void>((resolve) => {
          releaseSleep()
          signal.addEventListener(
            'abort',
            () => {
              resolve()
            },
            { once: true },
          )
        }),
      openLibrary: () => env.library,
    })

    const run1 = runtime1.run('online')
    await enteredSleep
    // Enter Performance Mode mid-sleep -> aborts sleep; `nextRetryAt` MUST ALREADY be persisted!
    runtime1.setPerformanceActive(true)
    await run1
    const libDb = env.library.db
    if (libDb === null) throw new Error('expected library db')
    expect((await readSyncMeta(libDb)).nextRetryAt).toBe(nowMs + 30_000)
    // Exit Performance Mode before deadline -> ZERO extra /api/me requests!
    runtime1.setPerformanceActive(false)
    await runtime1.syncNow()
    expect(meCalls).toBe(1)

    // 2. Advance past deadline, hold PERFORMING_LOCK during attempt 1 retry -> retry blocked by per-attempt probe;
    //    when performance-ended fires mid-probe, deferred sync replays via #perfEndSeq without another trigger!
    nowMs += 35_000
    let peerBlockedAttempts = 0
    let releasePeer!: () => void
    const peerHeld = new Promise<void>((resolve) => {
      void pool.openLocks.request(PERFORMING_LOCK, { mode: 'shared' }, async () => {
        resolve()
        await new Promise<void>((r) => {
          releasePeer = r
        })
      })
    })
    await peerHeld

    const wrappedOpenLocks: WebLockManager = {
      request(name, options, callback) {
        if (name === PERFORMING_LOCK && options.mode === 'exclusive' && peerBlockedAttempts === 0) {
          peerBlockedAttempts += 1
          return pool.openLocks.request(name, options, async (lock) => {
            // Simulate peer finishing Performance Mode & broadcasting BEFORE this busy probe resolves!
            releasePeer()
            await Promise.resolve()
            runtime1.broadcastPerformanceEnded()
            return callback(lock)
          })
        }
        return pool.openLocks.request(name, options, callback)
      },
    }
    runtime1.stop()
    const freshLibrary = openExistingLibrary(LIBRARY, deps)
    await freshLibrary.open()

    const runtime2 = new AccountRuntime({
      state,
      registry: env.registry,
      indexedDb: deps,
      http: {
        online: () => true,
        now: () => nowMs,
        fetch: (input) => {
          requests.push(input)
          if (input.startsWith('/api/me')) {
            return Promise.resolve(
              Response.json({
                user: { id: ALICE, email: 'alice@example.test' },
                libraries: [{ id: LIBRARY, name: 'Songbook' }],
              }),
            )
          }
          return Promise.resolve(
            Response.json({
              libraryId: LIBRARY,
              cursor: '5',
              head: '5',
              hasMore: false,
              items: [],
            } satisfies ChangesResponse),
          )
        },
      },
      label: 'Test Device',
      online: () => true,
      navigate: () => undefined,
      locks: pool.locks,
      openLocks: wrappedOpenLocks,
      createChannel: fakeChannel,
      now: () => nowMs,
      sleep: () => Promise.resolve(),
      openLibrary: () => freshLibrary,
    })

    await runtime2.syncNow()
    await new Promise((r) => setTimeout(r, 50))
    expect(requests.some((r) => r.startsWith('/api/sync/changes'))).toBe(true)
    expect(state.lastSyncedAt).toBe(nowMs)
    runtime2.stop()
    env.registry.dispose()
  })

  it('closes Sol R2 #1–#4 & incomplete-receipt batch validation cleanly', async () => {
    const deps = makeIndexedDb()
    const SETLIST_ID = '10000000-0000-4000-8000-000000000201'
    const ENTRY_ID = '10000000-0000-4000-8000-000000000202'
    const env = await seedLibrary(deps, '10', {
      songs: [
        {
          id: SONG_ID,
          libraryId: LIBRARY,
          title: 'Local Delete Song',
          titleSort: 'local delete song',
          language: 'en',
          isFavorite: 0,
          isDraft: 0,
          isArchived: 0,
          revision: 1,
          updatedAt: 1000,
          deletedAt: 1500,
          localRev: 2,
        },
      ],
      arrangements: [
        {
          id: ARR_ID,
          libraryId: LIBRARY,
          songId: SONG_ID,
          name: 'Acoustic',
          source: '[G]Old',
          revision: 1,
          updatedAt: 1000,
          deletedAt: 1500,
          localRev: 2,
        },
      ],
      setlists: [
        {
          id: SETLIST_ID,
          libraryId: LIBRARY,
          name: 'Sunday Set',
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
          localRev: 1,
        },
      ],
      setlistEntries: [
        {
          id: ENTRY_ID,
          libraryId: LIBRARY,
          setlistId: SETLIST_ID,
          arrangementId: ARR_ID,
          position: 0,
          keyOverride: null,
          capoOverride: null,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
          localRev: 1,
        },
      ],
      tags: [],
      songTags: [],
    })
    const db = env.library.db
    if (db === null) throw new Error('db missing')
    const tables = libraryTables(db)

    // Sol R2 #1: Local song + arrangement delete conflicted with cloud edits on BOTH ->
    // Keep Deleted on Song re-enqueues child delete at authoritative remoteRevision 2!
    const songConflictId = '80000000-0000-4000-8000-000000000001'
    const arrConflictId = '80000000-0000-4000-8000-000000000002'
    await tables.conflicts.bulkPut([
      {
        id: songConflictId,
        libraryId: LIBRARY,
        entityType: 'song',
        entityId: SONG_ID,
        baseRevision: 1,
        local: {
          title: 'Local Delete Song',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
        remote: {
          title: 'Cloud Edited Song',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
        localDeleted: true,
        remoteDeleted: false,
        remoteRevision: 2,
        conflictReason: 'revision-mismatch',
        status: 'open',
        createdAt: 1600,
      },
      {
        id: arrConflictId,
        libraryId: LIBRARY,
        entityType: 'arrangement',
        entityId: ARR_ID,
        baseRevision: 1,
        local: { songId: SONG_ID, name: 'Acoustic', source: '[G]Old' },
        remote: { songId: SONG_ID, name: 'Acoustic', source: '[G]Cloud Edit' },
        localDeleted: true,
        remoteDeleted: false,
        remoteRevision: 2,
        conflictReason: 'revision-mismatch',
        status: 'open',
        createdAt: 1601,
      },
    ])
    const snapBeforeDel = (await readSyncSummary(db, LIBRARY)).openConflictSnapshots.get(
      songConflictId,
    )
    const keepDelRes = await resolveConflict(
      { access: env.access, session: env.session, now: () => 2000 },
      {
        conflictId: songConflictId,
        choice: 'keep-deleted',
        expectedLocalRev: snapBeforeDel?.localRev ?? null,
        expectedLocalDeleted: snapBeforeDel?.localDeleted ?? true,
        expectedRemoteRevision: 2,
        expectedDependentToken: snapBeforeDel?.dependentToken,
      },
    )
    expect(keepDelRes.kind).toBe('ok')
    const queuedDeletes = await tables.outbox.orderBy('seq').toArray()
    expect(
      queuedDeletes.map((r) => {
        const op = (r.mutation as { op: string }).op
        return `${r.entityType}:${String(r.baseRevision)}:${op}`
      }),
    ).toEqual(['arrangement:2:delete', 'song:2:delete'])
    expect((await tables.conflicts.get(arrConflictId))?.status).toBe('resolved')

    // Sol R2 #2: Parent conflict kept live -> sibling tab edits child entry (setlist localRev unchanged) ->
    // Keep Deleted with stale dependentToken MUST reject with `changed` and preserve the child edit!
    await tables.outbox.clear()
    await tables.conflicts.clear()
    const setlistConflictId = '80000000-0000-4000-8000-000000000003'
    await tables.conflicts.put({
      id: setlistConflictId,
      libraryId: LIBRARY,
      entityType: 'setlist',
      entityId: SETLIST_ID,
      baseRevision: 1,
      local: { name: 'Sunday Set' },
      remote: { name: 'Sunday Set' },
      localDeleted: false,
      remoteDeleted: true,
      remoteRevision: 2,
      conflictReason: 'deleted',
      status: 'open',
      createdAt: 2100,
    })
    const setlistSnap = (await readSyncSummary(db, LIBRARY)).openConflictSnapshots.get(
      setlistConflictId,
    )
    // Sibling tab edits the setlist entry WITHOUT changing the setlist record's localRev!
    await tables.setlistEntries.update(ENTRY_ID, { localRev: 2, notes: 'Fresh sibling edit' })
    const staleParentRes = await resolveConflict(
      { access: env.access, session: env.session, now: () => 2200 },
      {
        conflictId: setlistConflictId,
        choice: 'use-server',
        expectedLocalRev: setlistSnap?.localRev ?? null,
        expectedLocalDeleted: setlistSnap?.localDeleted ?? false,
        expectedRemoteRevision: 2,
        expectedDependentToken: setlistSnap?.dependentToken,
      },
    )
    expect(staleParentRes.kind).toBe('changed')
    expect((await tables.setlistEntries.get(ENTRY_ID))?.deletedAt).toBeNull()

    // Incomplete receipt batch (1 receipt for 2 claimed ops) rejects atomically with invalidBatch=true!
    await tables.conflicts.clear()
    await tables.outbox.bulkAdd([
      {
        opId: '99000000-0000-4000-8000-000000000011',
        userId: ALICE,
        libraryId: LIBRARY,
        entityType: 'setlist',
        entityId: SETLIST_ID,
        baseRevision: 1,
        mutation: { op: 'put', body: { name: 'Sunday Set A' } },
        status: 'pending',
        attempts: 0,
        createdAt: 2300,
      },
      {
        opId: '99000000-0000-4000-8000-000000000012',
        userId: ALICE,
        libraryId: LIBRARY,
        entityType: 'song',
        entityId: SONG_ID,
        baseRevision: 1,
        mutation: { op: 'delete' },
        status: 'pending',
        attempts: 0,
        createdAt: 2301,
      },
    ])
    const twoClaimed = await claimPushBatch(db, 2310)
    expect(twoClaimed).toHaveLength(2)
    const firstClaim = twoClaimed[0]
    if (firstClaim === undefined) throw new Error('expected first claimed op')
    const partialRes = await applyPushReceipts(
      db,
      LIBRARY,
      [
        {
          opId: firstClaim.operation.opId,
          status: 'accepted',
          entityType: firstClaim.operation.entityType,
          entityId: firstClaim.operation.entityId,
          revision: 2,
          seq: '20',
          updatedAt: 2315,
          deletedAt: null,
        },
      ],
      2320,
      undefined,
      twoClaimed,
    )
    expect(partialRes.invalidBatch).toBe(true)
    expect(await tables.outbox.count()).toBe(2)

    // Sol R2 #3 + #4: Discard & Reload with post-discard edit pushes automatically via continuation,
    // AND armed retry timer preserved across Performance Mode & modal pauses wakes sync cleanly!
    await tables.outbox.clear()
    await tables.songs.update(SONG_ID, { deletedAt: null, title: 'Post-Discard Edit', revision: 1 })
    await writeSyncMeta(db, LIBRARY, { discardedKeys: [`song:${SONG_ID}`], resyncRequired: true })
    await tables.outbox.add({
      opId: '99000000-0000-4000-8000-000000000021',
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: 1,
      mutation: {
        op: 'put',
        body: {
          title: 'Post-Discard Edit',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
        },
      },
      status: 'pending',
      attempts: 0,
      createdAt: 2400,
    })

    const pool = createLockPool()
    const pushedOpIds: string[] = []
    let nowMs = 80_000
    let failMe = true
    const state: AccountState = {
      profile: null,
      session: 'unknown',
      bootstrap: 'idle',
      progress: null,
      mismatch: null,
      counts: null,
      outbox: 0,
      library: 'unknown',
      libraryStorage: null,
    }
    const runtime = new AccountRuntime({
      state,
      registry: env.registry,
      indexedDb: deps,
      http: {
        online: () => true,
        now: () => nowMs,
        fetch: (input, init) => {
          if (input.startsWith('/api/me')) {
            if (failMe) {
              return Promise.resolve(
                new Response(
                  JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'busy' } }),
                  {
                    status: 503,
                    headers: { 'Content-Type': 'application/json', 'Retry-After': '2' },
                  },
                ),
              )
            }
            return Promise.resolve(
              Response.json({
                user: { id: ALICE, email: 'alice@example.test' },
                libraries: [{ id: LIBRARY, name: 'Songbook' }],
              }),
            )
          }
          if (input.startsWith('/api/sync/snapshot')) {
            return Promise.resolve(
              Response.json({
                libraryId: LIBRARY,
                cursor: '25',
                totals: {
                  song: 1,
                  arrangement: 0,
                  setlist: 0,
                  setlistEntry: 0,
                  tag: 0,
                  songTag: 0,
                },
                items: [
                  {
                    type: 'song',
                    id: SONG_ID,
                    revision: 4,
                    updatedAt: 2350,
                    data: JSON.stringify({
                      title: 'Old Cloud Title',
                      language: 'en',
                      isFavorite: false,
                      isDraft: false,
                      isArchived: false,
                    }),
                  },
                ],
                next: null,
              }),
            )
          }
          if (input.startsWith('/api/sync/push')) {
            const parsed = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
              operations: Array<{ opId: string; entityType: string; entityId: string }>
            }
            for (const op of parsed.operations) pushedOpIds.push(op.opId)
            return Promise.resolve(
              Response.json({
                libraryId: LIBRARY,
                serverTime: nowMs,
                head: '26',
                receipts: parsed.operations.map((op) => ({
                  opId: op.opId,
                  status: 'accepted',
                  entityType: op.entityType,
                  entityId: op.entityId,
                  revision: 5,
                  seq: '26',
                  updatedAt: nowMs,
                  deletedAt: null,
                })),
              }),
            )
          }
          return Promise.resolve(
            Response.json({
              libraryId: LIBRARY,
              cursor: '26',
              head: '26',
              hasMore: false,
              items: [],
            } satisfies ChangesResponse),
          )
        },
      },
      label: 'Test Device',
      online: () => true,
      navigate: () => undefined,
      locks: pool.locks,
      openLocks: pool.openLocks,
      now: () => nowMs,
      sleep: () => Promise.resolve(),
      openLibrary: () => env.library,
    })

    // First run exhausts 503 Retry-After: 2s (arms `#retryTimer`) -> enter Performance Mode (preserves
    // `'retry-timer'` before clearing timer) -> advance past deadline & open modal -> exit Performance Mode ->
    // close modal -> Sol R2 #4 replays `'retry-timer'`, AND Sol R2 #3 reconciles + pushes the post-discard edit!
    await runtime.run('online')
    failMe = false
    runtime.setPerformanceActive(true)
    nowMs += 3_000
    const releaseModal = runtime.pauseAutoSync()
    runtime.setPerformanceActive(false)
    // Modal still open -> held cleanly until modal closes!
    expect(pushedOpIds).toEqual([])
    releaseModal()
    await new Promise((r) => setTimeout(r, 120))
    expect(pushedOpIds).toEqual(['99000000-0000-4000-8000-000000000021'])
    expect(await tables.outbox.count()).toBe(0)

    // Sol R3/R4 regression test: local setlistEntry delete conflicted with a cloud edit -> then cloud
    // deleted BOTH setlistEntry & parent setlist -> full snapshot & incremental pull MUST mark the
    // stale `localDeleted` conflict `remoteDeleted: true` WITHOUT auto-deleting outbox rows (AGENTS.md:66);
    // explicit user Keep Deleted (`use-server`) then resolves the conflict & clears the outbox!
    await tables.setlists.update(SETLIST_ID, { deletedAt: null, revision: 1 })
    await tables.setlistEntries.update(ENTRY_ID, { deletedAt: 2500, revision: 1 })
    await tables.outbox.add({
      opId: '99000000-0000-4000-8000-000000000031',
      userId: ALICE,
      libraryId: LIBRARY,
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      baseRevision: 1,
      mutation: { op: 'delete' },
      status: 'failed',
      attempts: 1,
      lastErrorCode: 'CONFLICT',
      createdAt: 2500,
    })
    const staleEntryConflictId = '80000000-0000-4000-8000-000000000099'
    await tables.conflicts.put({
      id: staleEntryConflictId,
      libraryId: LIBRARY,
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      baseRevision: 1,
      local: {
        setlistId: SETLIST_ID,
        arrangementId: ARR_ID,
        position: 0,
        keyOverride: null,
        capoOverride: null,
      },
      remote: {
        setlistId: SETLIST_ID,
        arrangementId: ARR_ID,
        position: 0,
        keyOverride: 'G',
        capoOverride: null,
      },
      localDeleted: true,
      remoteDeleted: false,
      remoteRevision: 2,
      conflictReason: 'revision-mismatch',
      status: 'open',
      createdAt: 2510,
    })

    // 1. Incremental pull remote delete preserves outbox & marks conflict `remoteDeleted: true`.
    await applyPullPage(
      db,
      LIBRARY,
      {
        libraryId: LIBRARY,
        cursor: '29',
        head: '29',
        hasMore: false,
        items: [
          {
            type: 'setlistEntry',
            id: ENTRY_ID,
            revision: 3,
            seq: '29',
            updatedAt: 2550,
            deletedAt: 2550,
            changeType: 'delete',
            data: JSON.stringify({
              setlistId: SETLIST_ID,
              arrangementId: ARR_ID,
              position: 0,
              keyOverride: 'G',
              capoOverride: null,
            }),
            lastOpId: null,
          },
        ],
      },
      2560,
    )
    const afterPullConflict = await tables.conflicts.get(staleEntryConflictId)
    expect(afterPullConflict?.status).toBe('open')
    expect(afterPullConflict?.remoteDeleted).toBe(true)
    expect(await tables.outbox.count()).toBe(1)

    // 2. Full snapshot omitting both parent & child tombstones parent and marks conflict `remoteDeleted: true` without deleting outbox.
    await tables.conflicts.update(staleEntryConflictId, {
      remoteDeleted: false,
      remoteRevision: 2,
      conflictReason: 'revision-mismatch',
    })
    await reconcileFullSnapshot(db, LIBRARY, [], '30', 2600)
    expect((await tables.setlists.get(SETLIST_ID))?.deletedAt).not.toBeNull()
    const afterSnapConflict = await tables.conflicts.get(staleEntryConflictId)
    expect(afterSnapConflict?.status).toBe('open')
    expect(afterSnapConflict?.remoteDeleted).toBe(true)
    expect(afterSnapConflict?.conflictReason).toBe('deleted')
    expect(await tables.outbox.count()).toBe(1)

    // 3. Explicit Keep Deleted (`use-server` on `remoteDeleted: true`) clears outbox & resolves cleanly!
    const entryRecBeforeClear = await tables.setlistEntries.get(ENTRY_ID)
    const explicitClear = await resolveConflict(
      { access: env.access, session: env.session, now: () => 2610 },
      {
        conflictId: staleEntryConflictId,
        choice: 'use-server',
        expectedLocalRev:
          entryRecBeforeClear !== undefined ? localRevOf(entryRecBeforeClear) : null,
        expectedLocalDeleted: true,
        expectedRemoteRevision: null,
      },
    )
    expect(explicitClear.kind).toBe('ok')
    expect((await tables.conflicts.get(staleEntryConflictId))?.status).toBe('resolved')
    expect(await tables.outbox.count()).toBe(0)

    // 4. Defense-in-depth: even if an open live-remote child conflict existed under a tombstoned parent,
    //    `use-server` refuses to resurrect an orphan (`invalid`).
    await tables.conflicts.put({
      id: staleEntryConflictId,
      libraryId: LIBRARY,
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      baseRevision: 1,
      local: {
        setlistId: SETLIST_ID,
        arrangementId: ARR_ID,
        position: 0,
        keyOverride: null,
        capoOverride: null,
      },
      remote: {
        setlistId: SETLIST_ID,
        arrangementId: ARR_ID,
        position: 0,
        keyOverride: 'G',
        capoOverride: null,
      },
      localDeleted: true,
      remoteDeleted: false,
      remoteRevision: 2,
      conflictReason: 'revision-mismatch',
      status: 'open',
      createdAt: 2615,
    })
    const entryRec = await tables.setlistEntries.get(ENTRY_ID)
    const orphanRes = await resolveConflict(
      { access: env.access, session: env.session, now: () => 2620 },
      {
        conflictId: staleEntryConflictId,
        choice: 'use-server',
        expectedLocalRev: entryRec !== undefined ? localRevOf(entryRec) : null,
        expectedLocalDeleted: true,
        expectedRemoteRevision: 2,
      },
    )
    expect(orphanRes.kind).toBe('invalid')

    runtime.stop()
    env.registry.dispose()
  })
})
