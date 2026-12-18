import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { buildBackupRestorePlan } from '@/backup/plan'
import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { commitBootstrap } from '@/db/bootstrap-commit'
import { createDeviceRegistry } from '@/db/device-db'
import type { IndexedDbDeps } from '@/db/factory'
import { openExistingLibrary } from '@/db/library-schema'
import { BootstrapRecordSchema } from '@/db/library-status'
import type { LibraryAccess, LibrarySession } from '@/db/library/access'
import { restoreBackup } from '@/db/library/backup-operations'
import {
  readArrangement,
  readArrangements,
  readBackupRestoreSnapshot,
  readFullBackupSnapshot,
  readLocalImportSnapshot,
  readOutboxCount,
  readOutboxToken,
  readSetlistDetail,
  readSongDetail,
  readSyncSummary,
} from '@/db/library/live'
import {
  addSetlistEntry,
  addSongsToSetlist,
  createSetlist,
  deleteSetlist,
  duplicateSetlist,
  entryNotesVersion,
  importSetlistBundle,
  removeSetlistEntry,
  reviewRemoval,
  saveEntryNotes,
  updateSetlist,
} from '@/db/library/setlist-operations'
import {
  addArrangement,
  addArrangementFrom,
  createSong,
  deleteSong,
  deleteSongs,
  duplicateSong,
  saveChart,
  setSongsFlag,
} from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import { runWrite } from '@/db/library/writes'
import {
  applyPullPage,
  applyPushReceipts,
  checkPushReplay,
  claimPushBatch,
  discardFailedOutbox,
  readPullBarrier,
  readSyncMeta,
  reconcileFullSnapshot,
  releasePushBatch,
  resolveConflict,
  retryFailedOutbox,
  writeSyncMeta,
} from '@/db/library/sync-operations'
import type { WebLockManager } from '@/db/library/open-lock'
import { activateProfile, markDeviceRegistered } from '@/db/profiles'
import { deviceTables, libraryTables, type OutboxEntry } from '@/db/records'
import { PerformingLock } from '@/performance/performing-lock'
import { PERFORMING_LOCK } from '@/pwa/protocol'
import { deriveSyncStatus, type SyncStatusInput } from '@/sync/state'
import {
  buildSetlistImportPlan,
  exportSetlistBundle,
  parseSetlistBundleBytes,
} from '@/setlists/bundle'

import {
  PUSH_MAX_OPERATIONS,
  PushRequestSchema,
  type ChangesResponse,
  type PushOperation,
  type PushResponse,
} from '../../../src/shared/api/sync'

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
    const batch1 = await claimPushBatch(db, env.session, 2000)
    expect(batch1.map((c) => c.operation.entityType)).toEqual(['song'])
    expect(await readPullBarrier(db, env.session)).toBe('blocked-unsettled')

    // While batch1 is attempted & unsettled, applyPullPage MUST refuse with 'blocked-unsettled' (AM8)!
    const blockedPull = await applyPullPage(
      db,
      env.session,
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
      env.session,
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
      batch1,
    )
    const songAfterAck = await tables.songs.get(songId)
    expect(songAfterAck?.revision).toBe(1)
    expect(songAfterAck !== undefined ? localRevOf(songAfterAck) : -1).toBe(localRevBeforeAck)
    expect(await readPullBarrier(db, env.session)).toBeNull()

    // Follow-up song update was rebased to baseRevision: 1 AND arrangement create is now unblocked!
    const batch2 = await claimPushBatch(db, env.session, 2040)
    expect(
      batch2.map((c) => `${c.operation.entityType}:${String(c.operation.baseRevision)}`),
    ).toEqual(['song:1', 'arrangement:null'])

    // Release batch2 (simulating dropped HTTP response) -> attempts stays >= 1 so pull stays blocked!
    await releasePushBatch(db, env.session, batch2)
    expect(await readPullBarrier(db, env.session)).toBe('blocked-unsettled')

    // Re-claim batch2 and accept both via already-applied receipts, then delete song locally -> AM13 parent-delete barrier claims child delete FIRST!
    const batch2Retry = await claimPushBatch(db, env.session, 2045)
    expect(batch2Retry).toHaveLength(2)
    await applyPushReceipts(
      db,
      env.session,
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
      batch2Retry,
    )
    await deleteSong({ access: env.access, session: env.session }, songId)
    const delBatch1 = await claimPushBatch(db, env.session, 2060)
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
    const claimed = await claimPushBatch(db, env.session, 2000)
    expect(claimed).toHaveLength(1)
    const firstClaimed = claimed[0]
    if (firstClaimed === undefined) throw new Error('expected claimed op')
    await applyPushReceipts(
      db,
      env.session,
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
      claimed,
    )

    const summary = await readSyncSummary(db, env.session)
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
    const reviewed = (await readSyncSummary(db, env.session)).discardFingerprints
    expect(reviewed.has(retryRow.opId)).toBe(true)
    await discardFailedOutbox({ access: env.access, session: env.session }, reviewed)
    const metaAfterDiscard = await readSyncMeta(db, env.session)
    if (metaAfterDiscard === null) throw new Error('expected owned sync metadata')
    expect(metaAfterDiscard.resyncRequired).toBe(true)
    expect(metaAfterDiscard.discardedKeys).toContain(`song:${SONG_ID}`)

    // Reconcile full snapshot at equal revision (1): force-replaces discarded song, preserves unsynced local copy, tombstones deleted setlist!
    await tables.songs.update(SONG_ID, { title: 'Drifted Local Title' })
    const reconcile = await reconcileFullSnapshot(
      db,
      env.session,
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
    expect((await readSyncMeta(db, env.session))?.cursor).toBe('20')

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
    await writeSyncMeta(libDb, env.session, { nextRetryAt: nowMs + 120_000 })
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
    const recovered = await claimPushBatch(db, env.session, 2000)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.operation.opId).toBe(staleOpId)

    // 2. Claimed-batch receipt validation rejects mismatched entity receipt without deleting row (Sol #4)!
    const badBatch = await applyPushReceipts(
      db,
      env.session,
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
      recovered,
    )
    expect(badBatch.invalidBatch).toBe(true)
    expect(await tables.outbox.count()).toBe(1)

    // Post-pruning identical-content fallback on conflict receipt converges cleanly (Sol #4, Opus NB #3)!
    const converged = await applyPushReceipts(
      db,
      env.session,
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
      recovered,
    )
    expect(converged.acceptedCount).toBe(1)
    expect(await readPullBarrier(db, env.session)).toBeNull()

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
      env.session,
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
    await writeSyncMeta(db, env.session, {
      discardedKeys: [`song:${SONG_ID}`],
      resyncRequired: true,
    })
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
      env.session,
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
    const claimForVal = await claimPushBatch(db, env.session, 2200)
    expect(claimForVal).toHaveLength(1)
    await releasePushBatch(db, env.session, claimForVal, 'failed')
    expect(await claimPushBatch(db, env.session, 2210)).toEqual([])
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
    expect((await readSyncMeta(libDb, env.session))?.nextRetryAt).toBe(nowMs + 30_000)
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
    const snapBeforeDel = (await readSyncSummary(db, env.session)).openConflictSnapshots.get(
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
    const setlistSnap = (await readSyncSummary(db, env.session)).openConflictSnapshots.get(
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
    const twoClaimed = await claimPushBatch(db, env.session, 2310)
    expect(twoClaimed).toHaveLength(2)
    const firstClaim = twoClaimed[0]
    if (firstClaim === undefined) throw new Error('expected first claimed op')
    const partialRes = await applyPushReceipts(
      db,
      env.session,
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
      twoClaimed,
    )
    expect(partialRes.invalidBatch).toBe(true)
    expect(await tables.outbox.count()).toBe(2)

    // Sol R2 #3 + #4: Discard & Reload with post-discard edit pushes automatically via continuation,
    // AND armed retry timer preserved across Performance Mode & modal pauses wakes sync cleanly!
    await tables.outbox.clear()
    await tables.songs.update(SONG_ID, { deletedAt: null, title: 'Post-Discard Edit', revision: 1 })
    await writeSyncMeta(db, env.session, {
      discardedKeys: [`song:${SONG_ID}`],
      resyncRequired: true,
    })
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
      env.session,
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
    await reconcileFullSnapshot(db, env.session, [], '30', 2600)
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

const OTHER_USER = '10000000-0000-4000-8000-000000000022'
const OTHER_LIBRARY = '20000000-0000-4000-8000-000000000022'

function queued(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    userId: ALICE,
    libraryId: LIBRARY,
    opId: crypto.randomUUID(),
    entityId: crypto.randomUUID(),
    entityType: 'tag',
    mutation: { op: 'put', body: { label: 'Private marker' } },
    baseRevision: null,
    attempts: 0,
    status: 'pending',
    createdAt: 100,
    ...overrides,
  }
}

function accepted(operation: PushOperation, revision = 1) {
  return {
    opId: operation.opId,
    entityId: operation.entityId,
    entityType: operation.entityType,
    status: 'accepted' as const,
    revision,
    seq: String(revision),
    updatedAt: 500,
    deletedAt: null,
  }
}

const emptyTotals = { song: 0, arrangement: 0, setlist: 0, setlistEntry: 0, tag: 0, songTag: 0 }

async function ownershipFixture() {
  const deps = makeIndexedDb()
  const env = await seedLibrary(deps)
  const db = env.library.db
  const registry = env.registry.db
  if (db === null || registry === null) throw new Error('expected open fixture')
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
  const calls: string[] = []
  const bodies: string[] = []
  const pushes: PushOperation[][] = []
  const hooks = {
    now: 500,
    connected: true,
    beforeReply: () => Promise.resolve(),
    beforeFailure: () => Promise.resolve(),
    snapshot: (path: string) =>
      Response.json({
        libraryId: LIBRARY,
        cursor: '6',
        totals: path.includes('after=') ? null : emptyTotals,
        items: [],
        next: null,
      }),
    changes: () =>
      Response.json({ libraryId: LIBRARY, head: '6', cursor: '6', hasMore: false, items: [] }),
    me: () =>
      Promise.resolve(
        Response.json({
          user: { id: ALICE, email: 'account@example.test' },
          libraries: [{ id: LIBRARY, name: 'Test' }],
        }),
      ),
    push: (operations: PushOperation[]) =>
      Response.json({
        libraryId: LIBRARY,
        head: '6',
        serverTime: 500,
        receipts: operations.map((op) => accepted(op)),
      }),
    sleep: () => Promise.resolve(),
  }
  const { locks, openLocks } = createLockPool()
  const runtime = new AccountRuntime({
    state,
    registry: env.registry,
    indexedDb: deps,
    label: 'Fixture',
    online: () => hooks.connected,
    navigate: () => undefined,
    locks,
    openLocks: {
      async request(name, options, callback) {
        try {
          return await openLocks.request(name, options, callback)
        } catch (error) {
          // Deliver a real transaction rejection after its locks are released, not inside Dexie.
          if (name === PERFORMING_LOCK) await hooks.beforeFailure()
          throw error
        }
      },
    },
    openLibrary: (id) => (id === LIBRARY ? env.library : openExistingLibrary(id, deps)),
    now: () => hooks.now,
    sleep: () => hooks.sleep(),
    http: {
      online: () => hooks.connected,
      now: () => hooks.now,
      fetch: async (path, init) => {
        calls.push(path)
        if (typeof init.body === 'string') bodies.push(init.body)
        if (path === '/api/me') return hooks.me()
        if (path === '/api/sync/push') {
          if (typeof init.body !== 'string') throw new Error('expected a serialized batch')
          const { operations } = PushRequestSchema.parse(JSON.parse(init.body))
          pushes.push(operations)
          await hooks.beforeReply()
          return hooks.push(operations)
        }
        if (path.startsWith('/api/sync/changes?')) return hooks.changes()
        if (path.startsWith('/api/sync/snapshot?')) return hooks.snapshot(path)
        return new Response(null, { status: 500 })
      },
    },
  })
  onTestFinished(() => {
    runtime.stop()
    env.library.dispose()
    env.registry.dispose()
  })
  return {
    ...env,
    deps,
    db,
    registryDb: registry,
    tables: libraryTables(db),
    runtime,
    state,
    hooks,
    calls,
    bodies,
    pushes,
  }
}

async function collectionFixture() {
  const env = await ownershipFixture()
  const { tables } = env
  const base = { libraryId: LIBRARY, revision: 1, updatedAt: 1, deletedAt: null }
  await tables.songs.add({
    ...base,
    id: SONG_ID,
    title: 'Local',
    titleSort: 'local',
    language: null,
    isFavorite: 0,
    isDraft: 0,
    isArchived: 0,
  })
  const arrangement = { songId: SONG_ID, name: 'Restricted version', source: '' }
  await tables.arrangements.add({ ...base, ...arrangement, id: ARR_ID })
  await tables.setlists.add({ ...base, id: SETLIST_ID, name: 'Local list' })
  const body = {
    setlistId: SETLIST_ID,
    position: 0,
    arrangementId: ARR_ID,
    keyOverride: null,
    capoOverride: null,
    notes: 'Restricted notes',
  }
  const entry = { ...body, ...base, id: ENTRY_ID }
  await tables.setlistEntries.bulkAdd([
    entry,
    { ...entry, id: crypto.randomUUID(), position: 1, notes: 'Visible' },
  ])
  return { ...env, write: { access: env.access, session: env.session }, entry, body, arrangement }
}

describe('sync ownership', () => {
  it('does not mistake a never-attempted tail for the only parent creation', async () => {
    const { tables, write } = await collectionFixture()
    const parent = await createSetlist(write, { name: 'Box' })
    if (parent.kind !== 'ok') throw new Error('Missing parent')
    const first = await tables.outbox.orderBy('seq').first()
    if (!first?.seq) throw new Error('Missing create')
    await tables.outbox.update(first.seq, { attempts: 1, lastAttemptAt: 2, status: 'in-flight' })
    const original = await tables.outbox.get(first.seq)
    const child = await addSetlistEntry(write, { setlistId: parent.value, arrangementId: ARR_ID })
    if (child.kind !== 'ok') throw new Error('Missing child')
    const childRow = await tables.outbox
      .where('[entityType+entityId]')
      .equals(['setlistEntry', child.value])
      .first()
    if (!childRow?.seq) throw new Error('Missing link')
    await tables.outbox.update(childRow.seq, { attempts: 1, lastAttemptAt: 3, status: 'in-flight' })
    const attempted = await tables.outbox.get(childRow.seq)
    expect(
      (await updateSetlist(write, { setlistId: parent.value, rev: 1, patch: { name: 'Crate' } }))
        .kind,
    ).toBe('ok')
    expect((await deleteSetlist(write, parent.value)).kind).toBe('ok')
    expect(await tables.outbox.get(first.seq)).toEqual(original)
    expect(await tables.outbox.get(childRow.seq)).toEqual(attempted)
    expect(
      (await tables.outbox.toArray())
        .filter((row) => row.attempts === 0)
        .map((row) => row.mutation),
    ).toEqual([{ op: 'delete' }, { op: 'delete' }])
  })
  it('preserves an offline parent prerequisite when deleting with a disputed child', async () => {
    const { tables, write, db, session, hooks, runtime, pushes } = await collectionFixture()
    const parent = await createSetlist(write, { name: 'Pending list' })
    if (parent.kind !== 'ok') throw new Error('Missing parent')
    const child = await addSetlistEntry(write, { setlistId: parent.value, arrangementId: ARR_ID })
    if (child.kind !== 'ok') throw new Error('Missing entry')
    const [create, entry] = await tables.outbox.orderBy('seq').toArray()
    if (!create || !entry?.seq) throw new Error('Missing offline creations')
    await tables.outbox.update(entry.seq, { userId: OTHER_USER })
    const before = await tables.outbox.toArray()
    const result = await deleteSetlist(write, parent.value)
    expect(await tables.outbox.toArray()).toEqual(before)
    expect(result.kind).not.toBe('ok')
    expect((await tables.setlists.get(parent.value))?.deletedAt).toBeNull()
    expect((await tables.setlistEntries.get(child.value))?.deletedAt).toBeNull()
    await tables.outbox.update(entry.seq, { userId: ALICE })
    let parentPresent = false
    hooks.push = (operations) => {
      const receipts = operations.map((op) => {
        if (op.entityId === child.value && !parentPresent)
          return {
            opId: op.opId,
            entityId: op.entityId,
            entityType: op.entityType,
            status: 'rejected',
            code: 'NOT_FOUND',
          }
        if (op.entityId === parent.value) parentPresent = op.mutation.op === 'put'
        return accepted(op, op.baseRevision === null ? 1 : 2)
      })
      return Response.json({ libraryId: LIBRARY, head: '6', serverTime: 500, receipts })
    }
    await runtime.syncNow()
    expect(pushes.map((batch) => batch.map((op) => op.opId))).toEqual([[create.opId], [entry.opId]])
    expect((await deleteSetlist(write, parent.value)).kind).toBe('ok')
    await runtime.syncNow()
    expect(pushes.slice(2).map((batch) => batch.map((op) => op.entityId))).toEqual([
      [child.value],
      [parent.value],
    ])
    expect(await tables.outbox.count()).toBe(0)
    expect(await readPullBarrier(db, session)).toBeNull()
  })

  it.each(['single', 'bulk', 'replace'])(
    'rolls back a %s deletion that would strand an offline child, without blocking unrelated work',
    async (mode) => {
      const { write, tables, access, session, db } = await collectionFixture()
      const backup = await exportFullBackup(await readFullBackupSnapshot(access, session), {
        appVersion: '1.0.0',
        fallbackName: 'List',
      })
      const parsed = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
      const create = async (title: string) => {
        const result = await createSong(write, {
          fields: {
            title,
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Default',
          source: '',
          draft: false,
          tags: ['Group'],
        })
        if (result.kind !== 'ok') throw new Error('Missing offline record')
        return result.value
      }
      const id = await create('Pending')
      const other = await create('Unrelated')
      const childType = mode === 'bulk' ? 'songTag' : 'arrangement'
      const child = (await tables.outbox.toArray()).find((row) => row.entityType === childType)
      if (!child?.seq) throw new Error('Missing child operation')
      await tables.outbox.update(child.seq, { userId: OTHER_USER })
      const before = async () =>
        Promise.all([
          tables.outbox.toArray(),
          tables.songs.toArray(),
          tables.arrangements.toArray(),
          tables.tags.toArray(),
          tables.songTags.toArray(),
          tables.setlistEntries.toArray(),
        ])
      const original = await before()
      const remove = async () => {
        if (mode === 'single') return deleteSong(write, id)
        if (mode === 'bulk') return deleteSongs(write, [other, id])
        const plan = buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, session), {
          mode: 'replace',
          conflictStrategy: 'keep-both',
          restorePreferences: false,
          includeUnresolvedEdits: false,
          copySuffix: '(copy)',
          draftSuffix: '(draft)',
        })
        expect(plan.deletes.songs.map((row) => row.id)).toContain(id)
        return restoreBackup(write, plan)
      }
      expect((await remove()).kind).toBe('changed')
      expect(await before()).toEqual(original)
      expect((await deleteSong(write, other)).kind).toBe('ok')
      expect(await tables.outbox.get(child.seq)).toEqual({ ...child, userId: OTHER_USER })
      await tables.outbox.update(child.seq, { userId: session.userId })
      expect((await remove()).kind).toBe('ok')
      expect((await tables.songs.get(id))?.deletedAt).not.toBeNull()
      expect((await tables.outbox.get(child.seq))?.mutation).toEqual({ op: 'delete' })
    },
  )

  it('protects the earlier child put even after a separate removal and ownership correction', async () => {
    const { write, tables, session, db } = await collectionFixture()
    const parent = await createSetlist(write, { name: 'Pending' })
    if (parent.kind !== 'ok') throw new Error('Missing parent')
    const child = await addSetlistEntry(write, { setlistId: parent.value, arrangementId: ARR_ID })
    if (child.kind !== 'ok') throw new Error('Missing entry')
    const row = (await tables.outbox.toArray()).find((entry) => entry.entityId === child.value)
    if (!row?.seq) throw new Error('Missing child operation')
    const { entries } = await readSetlistDetail(parent.value, session)(db)
    const first = entries[0]
    if (!first || first.entry.id !== child.value) throw new Error('Missing removal target')
    const reviewed = reviewRemoval(first, entries)
    await tables.outbox.update(row.seq, { userId: OTHER_USER })
    expect((await removeSetlistEntry(write, reviewed)).kind).toBe('changed')
    expect((await tables.setlistEntries.get(child.value))?.deletedAt).toBeNull()
    // Already persisted removal from an older client: its tombstone cannot retire the earlier put.
    await tables.setlistEntries.update(child.value, { deletedAt: 500 })
    await tables.outbox.add({
      ...queued({ entityType: 'setlistEntry', entityId: child.value, mutation: { op: 'delete' } }),
      opId: crypto.randomUUID(),
    })
    await tables.outbox.update(row.seq, { userId: session.userId })
    const before = await tables.outbox.toArray()
    expect(before).toHaveLength(3)
    expect((await deleteSetlist(write, parent.value)).kind).toBe('changed')
    expect(await tables.outbox.toArray()).toEqual(before)
    expect((await tables.setlists.get(parent.value))?.deletedAt).toBeNull()
  })

  it('blocks clean completion for a persisted conflict without a recoverable comparison', async () => {
    const { tables, db, session, runtime, state, calls, pushes, access } = await ownershipFixture()
    const row = queued({
      status: 'failed',
      lastErrorCode: 'CONFLICT',
      attempts: 1,
      entityId: TAG_ID,
    })
    const seq = await tables.outbox.add(row)
    await runtime.syncNow()
    expect(state.lastSyncedAt).toBeNull()
    expect(state.syncPhase).toBe('error')
    const summary = await readSyncSummary(db, session)
    expect(summary.ownershipBlocked).toBe(true)
    expect(state.outbox).toBe(1)
    expect(await readOutboxCount(db, session)).toBe(state.outbox)
    expect(summary.partialBackup).toBe(true)
    expect((await readFullBackupSnapshot(access, session)).partial).toBe(true)
    expect((await readBackupRestoreSnapshot(db, session)).partialBackup).toBe(true)
    const consent = await readOutboxToken(db, session)
    expect(consent?.partialBackup).toBe(true)
    expect(summary.openConflicts).toEqual([])
    expect(summary.failedEntries).toEqual([])
    expect(JSON.stringify(summary)).not.toContain(row.opId)
    expect(await tables.outbox.get(seq)).toEqual({ ...row, seq })
    expect(pushes).toEqual([])
    expect(calls.some((path) => path.startsWith('/api/sync/changes'))).toBe(false)
    expect((await readSyncMeta(db, session))?.cursor).toBe('5')
    expect(await writeSyncMeta(db, session, { lastSyncedAt: 600 })).toBeNull()
    const comparisonId = await tables.conflicts.add({
      id: crypto.randomUUID(),
      entityType: 'tag',
      entityId: TAG_ID,
      libraryId: LIBRARY,
      status: 'open',
      baseRevision: null,
      local: { label: 'Local' },
      remote: {},
      createdAt: 10,
    })
    expect(await readPullBarrier(db, session)).toBe('blocked-conflict')
    expect((await readSyncSummary(db, session)).openConflicts).toEqual([])
    const requests = calls.length
    await runtime.run('online')
    expect(calls).toHaveLength(requests)
    await tables.conflicts.update(comparisonId, { remote: { label: 'Remote' } })
    const repaired = await readSyncSummary(db, session)
    expect(repaired.ownershipBlocked).toBe(false)
    expect(repaired.partialBackup).toBe(false)
    expect((await readOutboxToken(db, session))?.token).not.toBe(consent?.token)
    expect(repaired.openConflicts).toHaveLength(1)
    expect(await readPullBarrier(db, session)).toBeNull()
    await runtime.syncNow()
    expect(state.outbox).toBe(1)
    expect(state.conflictCount).toBe(1)
    expect(await tables.outbox.get(seq)).toEqual({ ...row, seq })
  })

  it('stops automatic retries for an invalid resync snapshot and accepts a corrected one', async () => {
    const { db, library, tables, session, state, hooks, runtime, calls } = await ownershipFixture()
    const before = await writeSyncMeta(db, session, { resyncRequired: true })
    const valid = hooks.snapshot
    hooks.snapshot = () =>
      Response.json({
        libraryId: LIBRARY,
        cursor: '6',
        totals: { ...emptyTotals, tag: 1 },
        next: null,
        items: [{ type: 'tag', id: TAG_ID, revision: 1, updatedAt: 4, data: '{}' }],
      })
    await runtime.syncNow()
    expect(state).toMatchObject({
      syncPhase: 'error',
      syncError: 'server-error',
      syncRetryAfterAt: null,
      ownershipStopped: false,
    })
    expect(library.db).toBe(db)
    expect(await readSyncMeta(db, session)).toEqual(before)
    expect(await tables.tags.count()).toBe(0)
    const requests = calls.length
    hooks.now += 600_000
    await runtime.run('retry-timer')
    await runtime.run('online')
    expect(calls).toHaveLength(requests)
    hooks.snapshot = valid
    await runtime.syncNow()
    expect(await readSyncMeta(db, session)).toMatchObject({ cursor: '6', resyncRequired: false })
    expect(state.syncPhase).toBe('idle')
  })

  it.each(['{}', 'not-json'])(
    'contains a malformed pull body (%s) without closing storage or advancing a cursor',
    async (invalid) => {
      const { db, library, tables, session, state, hooks, runtime, calls } =
        await ownershipFixture()
      const before = await readSyncMeta(db, session)
      const page = (data: string) => ({
        libraryId: LIBRARY,
        head: '7',
        cursor: '7',
        hasMore: false,
        items: [ENTRY_ID, TAG_ID].map((id, index) => ({
          type: 'tag' as const,
          id,
          revision: 1,
          seq: String(6 + index),
          updatedAt: 5,
          deletedAt: null,
          lastOpId: null,
          changeType: 'upsert' as const,
          data: index === 0 ? JSON.stringify({ label: 'First' }) : data,
        })),
      })
      hooks.changes = () => Response.json(page(invalid))
      await runtime.syncNow()
      expect(library.state).toBe('open')
      expect(library.db).toBe(db)
      expect(state.syncPhase).toBe('error')
      expect(state.syncError).toBe('server-error')
      expect(await readSyncMeta(db, session)).toEqual(before)
      const requests = calls.length
      await runtime.run('retry-timer')
      await runtime.run('online')
      expect(calls).toHaveLength(requests)
      expect(await tables.tags.count()).toBe(0)
      expect((await applyPullPage(db, session, page(invalid), 12)).kind).toBe('invalid-remote')
      expect((await reconcileFullSnapshot(db, session, page(invalid).items, '7', 12)).kind).toBe(
        'invalid-remote',
      )
      expect(await readSyncMeta(db, session)).toEqual(before)
      hooks.changes = () => Response.json(page(JSON.stringify({ label: 'Second' })))
      await runtime.syncNow()
      expect(await tables.tags.count()).toBe(2)
      expect((await readSyncMeta(db, session))?.cursor).toBe('7')
      expect(state.syncPhase).toBe('idle')
    },
  )

  it.each(['setlist', 'song'])(
    'blocks disputed children before duplicating a %s under fresh IDs',
    async (kind) => {
      const { tables, write, body, arrangement, runtime, bodies } = await collectionFixture()
      const isList = kind === 'setlist'
      const row = queued({
        userId: OTHER_USER,
        entityType: isList ? 'setlistEntry' : 'arrangement',
        entityId: isList ? ENTRY_ID : ARR_ID,
        baseRevision: 1,
        mutation: { op: 'put', body: isList ? body : arrangement },
      })
      const seq = await tables.outbox.add(row)
      const duplicate = () =>
        isList ? duplicateSetlist(write, SETLIST_ID, 'Copy') : duplicateSong(write, SONG_ID, 'Copy')
      const result = await duplicate()
      await runtime.syncNow()
      expect(bodies.join('')).not.toContain('Restricted')
      expect(result.kind).not.toBe('ok')
      expect(await tables.outbox.toArray()).toEqual([{ ...row, seq }])
      expect(await tables.setlists.count()).toBe(1)
      expect(await tables.songs.count()).toBe(1)
      await tables.outbox.update(seq, { userId: ALICE })
      const valid = await duplicate()
      expect(valid.kind).toBe('ok')
      await runtime.syncNow()
      expect(bodies.join('')).toContain('Copy')
      expect(await tables.outbox.count()).toBe(0)
    },
  )

  it('rejects isolated parent references for copies, notes and a previously previewed bundle', async () => {
    const { tables, db, session, entry, write, runtime, bodies } = await collectionFixture()
    const bundle = await exportSetlistBundle(
      await readSetlistDetail(SETLIST_ID, session)(db),
      'List',
    )
    const parsed = await parseSetlistBundleBytes(
      new Uint8Array(await bundle.file.blob.arrayBuffer()),
    )
    const snapshot = await readLocalImportSnapshot(db, session)
    const plan = buildSetlistImportPlan(parsed, snapshot, new Map(), '(copy)')
    const seq = await tables.outbox.add(
      queued({
        entityType: 'song',
        entityId: SONG_ID,
        userId: OTHER_USER,
        mutation: { op: 'delete' },
        baseRevision: 1,
      }),
    )
    const before = await tables.outbox.toArray()
    await expect(readLocalImportSnapshot(db, session)).rejects.toThrow(
      'Import ownership unavailable',
    )
    expect((await importSetlistBundle(write, plan)).kind).toBe('changed')
    expect((await duplicateSetlist(write, SETLIST_ID, 'Copy')).kind).toBe('changed')
    const backup = await exportFullBackup(await readFullBackupSnapshot(write.access, session), {
      appVersion: '1.0.0',
      fallbackName: 'List',
      unresolvedDrafts: [
        {
          kind: 'recovery',
          songId: SONG_ID,
          arrangementId: ARR_ID,
          songTitle: 'Restricted reference',
          text: '',
        },
      ],
    })
    const exported = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
    expect(exported.manifest.unresolvedEdits).toHaveLength(0)
    expect(JSON.stringify(exported.manifest)).not.toContain(ARR_ID)
    expect((await addArrangement(write, ARR_ID, 'Copy')).kind).toBe('changed')
    expect(
      (
        await addArrangementFrom(write, {
          songId: SONG_ID,
          sourceId: ARR_ID,
          name: 'Copy',
          source: '',
        })
      ).kind,
    ).toBe('changed')
    expect(
      (
        await saveEntryNotes(write, {
          setlistId: SETLIST_ID,
          entryId: ENTRY_ID,
          base: entryNotesVersion(entry),
          text: 'New',
        })
      ).kind,
    ).toBe('changed')
    expect(await tables.outbox.toArray()).toEqual(before)
    expect(await tables.setlists.count()).toBe(1)
    expect(await tables.setlistEntries.get(ENTRY_ID)).toEqual(entry)
    await runtime.syncNow()
    expect(bodies).toEqual([])
    await tables.outbox.update(seq, { userId: ALICE })
    expect((await importSetlistBundle(write, plan)).kind).toBe('ok')
  })

  it('reads freshly saved notes but refuses an isolated notes write or comparison', async () => {
    const { tables, write, entry, body, db, session } = await collectionFixture()
    const read = () => readSetlistDetail(SETLIST_ID, session)(db)
    const input = {
      setlistId: SETLIST_ID,
      entryId: ENTRY_ID,
      base: entryNotesVersion(entry),
      text: 'Revised',
    }
    expect((await saveEntryNotes(write, input)).kind).toBe('ok')
    const detail = await read()
    expect(detail.entries).toHaveLength(2)
    expect(detail.entries[0]?.entry.notes).toBe('Revised')
    const seq = await tables.outbox.add(
      queued({
        userId: OTHER_USER,
        entityType: 'setlistEntry',
        entityId: ENTRY_ID,
        mutation: { op: 'put', body },
      }),
    )
    const before = await tables.outbox.toArray()
    expect(await read()).toMatchObject({
      incomplete: true,
      entries: [{ entry: { notes: 'Visible' } }],
    })
    expect((await saveEntryNotes(write, input)).kind).not.toBe('ok')
    expect(await tables.outbox.toArray()).toEqual(before)
    await tables.outbox.update(seq, { userId: ALICE })
    expect((await read()).entries).toHaveLength(2)
  })

  it('flags partial backup coverage when a disputed key also has a newer acknowledged local edit', async () => {
    const { tables, write, session, access } = await collectionFixture()
    const list = await tables.setlists.get(SETLIST_ID)
    if (!list) throw new Error('Expected list')
    const seq = await tables.outbox.add(
      queued({
        userId: OTHER_USER,
        entityType: 'setlist',
        entityId: SETLIST_ID,
        mutation: { op: 'put', body: { name: list.name } },
      }),
    )
    expect(
      (
        await updateSetlist(write, {
          setlistId: SETLIST_ID,
          rev: localRevOf(list),
          patch: { notes: 'Saved edit' },
        })
      ).kind,
    ).toBe('ok')
    const snapshot = await readFullBackupSnapshot(access, session)
    expect(snapshot.setlists.has(SETLIST_ID)).toBe(false)
    expect(snapshot).toMatchObject({ partial: true })
    expect(await tables.outbox.count()).toBe(2)
    await tables.outbox.update(seq, { userId: ALICE })
    const recovered = await readFullBackupSnapshot(access, session)
    expect(recovered).toMatchObject({ partial: false })
    expect(recovered.setlists.get(SETLIST_ID)?.notes).toBe('Saved edit')
  })

  it.each(['library', 'account'])(
    'rolls back all restore writes on preference %s drift after preview',
    async (stamp) => {
      const { tables, db, access, session } = await ownershipFixture()
      const list = {
        id: SETLIST_ID,
        libraryId: LIBRARY,
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
        name: 'Archive',
      }
      const pref = { key: 'app.theme', value: 'dark', libraryId: LIBRARY, updatedAt: 1 }
      await tables.preferences.put(pref)
      await tables.setlists.add(list)
      const archive = await exportFullBackup(await readFullBackupSnapshot(access, session), {
        fallbackName: 'Test',
        appVersion: '1.0.0',
      })
      const parsed = await parseBackupBytes(new Uint8Array(await archive.file.blob.arrayBuffer()))
      const current = { ...list, name: 'Current' }
      await tables.setlists.put(current)
      const local = { ...pref, value: 'light' }
      await tables.preferences.put(local)
      const plan = buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, session), {
        mode: 'merge',
        conflictStrategy: 'replace-existing',
        restorePreferences: true,
        includeUnresolvedEdits: false,
        copySuffix: '(copy)',
        draftSuffix: '(draft)',
      })
      expect(plan.preferences).toMatchObject({ 'app.theme': 'dark' })
      const drift = {
        ...local,
        ...(stamp === 'library' ? { libraryId: OTHER_LIBRARY } : { userId: OTHER_USER }),
      }
      await tables.preferences.put(drift)
      expect((await restoreBackup({ access, session }, plan)).kind).not.toBe('ok')
      expect(await tables.preferences.get(pref.key)).toEqual(drift)
      expect(await tables.setlists.get(list.id)).toEqual(current)
      expect(await tables.outbox.count()).toBe(0)
      await tables.preferences.put(local)
      expect((await restoreBackup({ access, session }, plan)).kind).toBe('ok')
      expect((await tables.preferences.get(pref.key))?.value).toBe('dark')
    },
  )

  it('requires renewed replacement review if backup coverage changes without a revision change', async () => {
    const { db, session, access, tables } = await ownershipFixture()
    const list = {
      id: SETLIST_ID,
      libraryId: LIBRARY,
      name: 'Earlier',
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
    }
    await tables.setlists.add(list)
    const backup = await exportFullBackup(await readFullBackupSnapshot(access, session), {
      appVersion: '1.0.0',
      fallbackName: 'List',
    })
    const parsed = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
    await tables.setlists.update(list.id, { name: 'Current' })
    const plan = buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, session), {
      mode: 'replace',
      conflictStrategy: 'keep-both',
      restorePreferences: false,
      includeUnresolvedEdits: false,
      copySuffix: '(copy)',
      draftSuffix: '(draft)',
    })
    const original = queued({
      entityType: 'setlist',
      entityId: list.id,
      userId: OTHER_USER,
      mutation: { op: 'put', body: { name: 'Restricted' } },
    })
    const seq = await tables.outbox.add(original)
    expect((await restoreBackup({ access, session }, plan)).kind).toBe('changed')
    expect((await tables.setlists.get(list.id))?.name).toBe('Current')
    expect(await tables.outbox.toArray()).toEqual([{ ...original, seq }])
  })

  it('refuses a malformed conflict without settling earlier receipts or hiding work after an empty pull', async () => {
    const { tables, hooks, runtime, calls, pushes, state } = await ownershipFixture()
    const rows = [queued(), queued()]
    const ids = rows.map((row) => row.opId)
    await tables.outbox.bulkAdd(rows)
    const healthy = hooks.push
    hooks.push = (operations) =>
      Response.json({
        libraryId: LIBRARY,
        head: '6',
        serverTime: 500,
        receipts: operations.map((op, index) =>
          index === 0
            ? accepted(op)
            : {
                opId: op.opId,
                entityType: op.entityType,
                entityId: op.entityId,
                status: 'conflict',
                conflictReason: 'revision-mismatch',
                serverData: '{}',
                serverRevision: 2,
                serverUpdatedAt: 3,
                serverDeletedAt: null,
              },
        ),
      })
    await runtime.syncNow()
    expect((await tables.outbox.toArray()).map((row) => row.opId)).toEqual(ids)
    expect(await tables.conflicts.count()).toBe(0)
    expect(state.syncPhase).toBe('error')
    expect(calls.some((path) => path.startsWith('/api/sync/changes'))).toBe(false)
    hooks.push = healthy
    await runtime.syncNow()
    expect(pushes.map((ops) => ops.map((op) => op.opId))).toEqual([ids, ids])
    expect(calls.some((path) => path.startsWith('/api/sync/changes'))).toBe(true)
    expect(await tables.outbox.count()).toBe(0)
  })

  it.each(['outbox', 'conflict'])(
    'omits isolated missing references from both serialized exports with %s evidence',
    async (evidence) => {
      const { db, session, access, tables } = await ownershipFixture()
      const base = { libraryId: LIBRARY, revision: 1, updatedAt: 5, deletedAt: null }
      await tables.setlists.add({ ...base, id: SETLIST_ID, name: 'Local list' })
      const missing = crypto.randomUUID()
      const safe = {
        ...base,
        id: crypto.randomUUID(),
        setlistId: SETLIST_ID,
        position: 1,
        arrangementId: missing,
        keyOverride: null,
        capoOverride: null,
        arrangementName: 'Known missing',
      }
      const unsafe = {
        ...safe,
        id: ENTRY_ID,
        position: 0,
        arrangementId: ARR_ID,
        arrangementName: 'Private reference',
        songTitle: 'Private title',
      }
      await tables.setlistEntries.bulkAdd([unsafe, safe])
      if (evidence === 'outbox') {
        await tables.outbox.add(
          queued({
            entityType: 'arrangement',
            entityId: ARR_ID,
            userId: OTHER_USER,
            mutation: { op: 'delete' },
          }),
        )
      } else {
        await tables.conflicts.add({
          id: crypto.randomUUID(),
          entityType: 'arrangement',
          entityId: ARR_ID,
          libraryId: OTHER_LIBRARY,
          status: 'open',
          baseRevision: 1,
          local: null,
          remote: null,
          createdAt: 1,
        })
      }
      const before = await tables.outbox.toArray()
      const conflicts = await tables.conflicts.toArray()
      const backup = await exportFullBackup(await readFullBackupSnapshot(access, session), {
        fallbackName: 'List',
        appVersion: '1.0.0',
      })
      const bundle = await exportSetlistBundle(
        await readSetlistDetail(SETLIST_ID, session)(db),
        'List',
      )
      const full = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
      const portable = await parseSetlistBundleBytes(
        new Uint8Array(await bundle.file.blob.arrayBuffer()),
      )
      for (const manifest of [full.manifest, portable.manifest]) {
        const text = JSON.stringify(manifest)
        for (const marker of [
          ARR_ID,
          ENTRY_ID,
          unsafe.arrangementName,
          unsafe.songTitle,
          OTHER_USER,
          OTHER_LIBRARY,
        ])
          expect.soft(text).not.toContain(marker)
        expect(text).toContain(missing)
        expect(text).toContain(safe.arrangementName)
      }
      expect(full.manifest.setlistEntries).toMatchObject([
        { id: safe.id, missing: true, position: 0 },
      ])
      expect(portable.manifest.entries).toMatchObject([{ id: safe.id, missing: true, position: 0 }])
      expect(await tables.setlistEntries.get(ENTRY_ID)).toEqual(unsafe)
      expect(await tables.outbox.toArray()).toEqual(before)
      expect(await tables.conflicts.toArray()).toEqual(conflicts)
    },
  )

  it('keeps foreign arrangements out of editor copies, direct rereads and switch exports', async () => {
    const { db, session, access, tables, runtime, bodies } = await ownershipFixture()
    const base = { libraryId: LIBRARY, revision: 1, updatedAt: 1, deletedAt: null }
    await tables.songs.add({
      ...base,
      id: SONG_ID,
      title: 'Local',
      titleSort: 'local',
      language: null,
      isFavorite: 0,
      isDraft: 0,
      isArchived: 0,
    })
    const local = { ...base, id: ARR_ID, songId: SONG_ID, name: 'Local version', source: '' }
    const foreign = [
      {
        ...local,
        id: crypto.randomUUID(),
        libraryId: OTHER_LIBRARY,
        name: 'Private library marker',
      },
      { ...local, id: crypto.randomUUID(), userId: OTHER_USER, name: 'Private account marker' },
    ]
    await tables.arrangements.bulkAdd([...foreign, local])
    const detail = await readSongDetail(SONG_ID, session)(db)
    expect(detail.arrangements).toEqual([local])
    expect(await readArrangements(db, [SONG_ID], session.libraryId)).toEqual([local])
    for (const row of foreign) expect(await readArrangement(db, row.id, session)).toBeNull()
    await tables.setlists.add({ ...base, id: SETLIST_ID, name: 'Local list' })
    await tables.setlistEntries.bulkAdd(
      [...foreign, local].map((row, position) => ({
        ...base,
        id: crypto.randomUUID(),
        position,
        setlistId: SETLIST_ID,
        arrangementId: row.id,
        arrangementName: row.name,
        keyOverride: null,
        capoOverride: null,
      })),
    )
    const list = await readSetlistDetail(SETLIST_ID, session)(db)
    expect(list.entries).toMatchObject([{ arrangement: local, siblings: [local] }])
    expect(JSON.stringify(list)).not.toContain('Private')
    const chosen =
      detail.arrangements.find((row) => row.id === foreign[0]?.id) ?? detail.arrangements[0]
    if (chosen === undefined) throw new Error('Missing local record')
    expect(
      (
        await addArrangementFrom(
          { access, session },
          { songId: SONG_ID, name: chosen.name, source: chosen.source },
        )
      ).kind,
    ).toBe('ok')
    await runtime.syncNow()
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain(local.name)
    for (const row of foreign) {
      expect(bodies[0]).not.toContain(row.name)
      expect(bodies[0]).not.toContain(row.id)
      expect(await tables.arrangements.get(row.id)).toEqual(row)
    }
  })

  it('preserves an indirectly isolated operation when removing a sibling renumbers its entry', async () => {
    const { db, session, access, tables, runtime, pushes, bodies } = await ownershipFixture()
    const base = { libraryId: LIBRARY, revision: 1, updatedAt: 1, deletedAt: null }
    await tables.setlists.add({ ...base, id: SETLIST_ID, name: 'List' })
    await tables.arrangements.add({
      ...base,
      id: ARR_ID,
      libraryId: OTHER_LIBRARY,
      songId: SONG_ID,
      name: 'Private marker',
      source: '',
    })
    const body = {
      setlistId: SETLIST_ID,
      arrangementId: ARR_ID,
      position: 1,
      keyOverride: null,
      capoOverride: null,
      arrangementName: 'Private marker',
    }
    const firstId = crypto.randomUUID()
    await tables.setlistEntries.bulkAdd([
      {
        ...base,
        ...body,
        position: 0,
        id: firstId,
        arrangementId: crypto.randomUUID(),
        arrangementName: 'Active',
      },
      { ...base, ...body, id: ENTRY_ID },
    ])
    await tables.arrangements.update(ARR_ID, { libraryId: LIBRARY })
    const visible = await readSetlistDetail(SETLIST_ID, session)(db)
    const first = visible.entries[0]
    if (!first || first.entry.id !== firstId) throw new Error('Missing first entry')
    const reviewed = reviewRemoval(first, visible.entries)
    await tables.arrangements.update(ARR_ID, { libraryId: OTHER_LIBRARY })
    const original = queued({
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      baseRevision: 1,
      mutation: { op: 'put', body },
    })
    const seq = await tables.outbox.add(original)
    expect(await readOutboxCount(db, session)).toBe(0)
    expect((await removeSetlistEntry({ access, session }, reviewed)).kind).toBe('changed')
    expect(await tables.outbox.toArray()).toEqual([{ ...original, seq }])
    expect((await tables.setlistEntries.get(firstId))?.deletedAt).toBeNull()
    expect((await tables.setlistEntries.get(ENTRY_ID))?.position).toBe(1)
    await runtime.syncNow()
    expect(pushes.flat()).toEqual([])
    expect(JSON.stringify(bodies)).not.toContain('Private marker')
    // An older client could already have committed this offline successor before isolation.
    await tables.setlistEntries.update(firstId, { deletedAt: 20 })
    await tables.setlistEntries.update(ENTRY_ID, { position: 0 })
    await tables.outbox.bulkAdd([
      queued({
        opId: crypto.randomUUID(),
        entityType: 'setlistEntry',
        entityId: firstId,
        baseRevision: 1,
        mutation: { op: 'delete' },
      }),
      queued({
        opId: crypto.randomUUID(),
        entityType: 'setlistEntry',
        entityId: ENTRY_ID,
        baseRevision: 1,
        mutation: { op: 'put', body: { ...body, position: 0 } },
      }),
    ])
    const rows = await tables.outbox
      .where('[entityType+entityId]')
      .equals(['setlistEntry', ENTRY_ID])
      .toArray()
    expect(rows[0]).toEqual({ ...original, seq })
    expect(rows).toHaveLength(2)
    expect(rows[1]?.opId).not.toBe(original.opId)
    expect(rows[1]?.mutation).toMatchObject({ op: 'put', body: { position: 0 } })
    expect(await readOutboxCount(db, session)).toBe(1)
    await runtime.syncNow()
    expect(pushes.flat().map((op) => op.entityId)).toEqual([firstId])
    expect(JSON.stringify(bodies)).not.toContain('Private marker')
    expect(await tables.outbox.get(seq)).toEqual({ ...original, seq })
    await tables.arrangements.update(ARR_ID, { libraryId: LIBRARY })
    expect((await claimPushBatch(db, session, 610))[0]?.operation.opId).toBe(original.opId)
  })

  it('does not merge a restore into a tail isolated by an earlier same-key operation', async () => {
    const { db, session, access, tables } = await ownershipFixture()
    const list = {
      id: SETLIST_ID,
      libraryId: LIBRARY,
      name: 'Earlier',
      revision: 1,
      updatedAt: 5,
      deletedAt: null,
    }
    await tables.setlists.add(list)
    const backup = await exportFullBackup(await readFullBackupSnapshot(access, session), {
      fallbackName: 'List',
      appVersion: '1.0.0',
    })
    const parsed = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
    await tables.setlists.update(SETLIST_ID, { name: 'Later' })
    const head = queued({
      entityId: SETLIST_ID,
      entityType: 'setlist',
      baseRevision: 1,
      userId: OTHER_USER,
      mutation: { op: 'put', body: { name: 'Private marker' } },
    })
    await tables.outbox.bulkAdd([
      head,
      {
        ...head,
        userId: ALICE,
        opId: crypto.randomUUID(),
        mutation: { op: 'put', body: { name: 'Later' } },
      },
    ])
    const before = await tables.outbox.toArray()
    const plan = buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, session), {
      mode: 'merge',
      conflictStrategy: 'replace-existing',
      restorePreferences: false,
      includeUnresolvedEdits: false,
      copySuffix: '(copy)',
      draftSuffix: '(draft)',
    })
    expect((await restoreBackup({ access, session }, plan)).kind).toBe('ok')
    const after = await tables.outbox.toArray()
    expect(after.slice(0, 2)).toEqual(before)
    expect(after[2]?.mutation).toMatchObject({ op: 'put', body: { name: 'Earlier' } })
    expect(await claimPushBatch(db, session, 100)).toEqual([])
  })

  it.each(['changes', 'snapshot', 'snapshot with reserved key'])(
    'refuses stamped incoming %s bodies before any item, cursor or completion effects',
    async (mode) => {
      const { db, session, tables, state, library, runtime, hooks, calls } =
        await ownershipFixture()
      const existing = {
        id: TAG_ID,
        libraryId: LIBRARY,
        label: 'Local',
        normalizedLabel: 'local',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
      }
      await tables.tags.add(existing)
      const before = await writeSyncMeta(db, session, { resyncRequired: mode !== 'changes' })
      const stamp =
        mode === 'snapshot with reserved key'
          ? { libraryId: OTHER_LIBRARY }
          : { userId: OTHER_USER }
      const items = [ENTRY_ID, TAG_ID].map((id, index) => ({
        type: 'tag' as const,
        id,
        revision: 2,
        updatedAt: 10,
        data: JSON.stringify(
          index === 0 ? { label: 'New', extra: 42 } : { label: 'Private marker', ...stamp },
        ),
      }))
      const page = () => ({
        libraryId: LIBRARY,
        cursor: '7',
        head: '7',
        hasMore: false,
        items: items.map((item, index) => ({
          ...item,
          changeType: 'upsert' as const,
          seq: String(6 + index),
          lastOpId: null,
          deletedAt: null,
        })),
      })
      hooks.changes = () => Response.json(page())
      hooks.snapshot = () =>
        Response.json({
          libraryId: LIBRARY,
          cursor: '7',
          items,
          totals: { ...emptyTotals, tag: 2 },
          next: null,
        })
      const result =
        mode === 'changes'
          ? await applyPullPage(db, session, page(), 100)
          : await reconcileFullSnapshot(db, session, items, '7', 100)
      expect(result).toMatchObject({ kind: 'blocked-owner', appliedCount: 0 })
      await runtime.syncNow()
      expect(library.state).toBe('open')
      expect(state).toMatchObject({
        ownershipStopped: true,
        lastSyncedAt: null,
        syncRetryAfterAt: null,
      })
      expect(await readSyncMeta(db, session)).toEqual(before)
      expect(await tables.tags.toArray()).toEqual([existing])
      expect(await tables.conflicts.count()).toBe(0)
      expect(JSON.stringify(state)).not.toContain(OTHER_USER)
      expect(JSON.stringify(state)).not.toContain(OTHER_LIBRARY)
      expect(JSON.stringify(state)).not.toContain('Private marker')
      const count = calls.length
      await runtime.run('online')
      expect(calls).toHaveLength(count)
      const later = items[1]
      if (!later) throw new Error('Missing second item')
      later.data = JSON.stringify({ label: 'Corrected' })
      await runtime.syncNow()
      expect(await tables.tags.get(ENTRY_ID)).toMatchObject({ label: 'New', extra: 42 })
      expect(await tables.tags.get(TAG_ID)).toMatchObject({ label: 'Corrected' })
      expect(await readSyncMeta(db, session)).toMatchObject({
        cursor: '7',
        lastSyncedAt: hooks.now,
      })
      expect(state.ownershipStopped).toBe(false)
    },
  )

  it('rejects a stamped conflict receipt before settling an earlier accepted operation', async () => {
    const { db, session, tables } = await ownershipFixture()
    await tables.outbox.bulkAdd([queued(), queued()])
    const batch = await claimPushBatch(db, session, 100)
    const first = batch[0]?.operation
    const second = batch[1]?.operation
    if (!first || !second) throw new Error('Expected two claims')
    const before = await tables.outbox.toArray()
    const result = await applyPushReceipts(
      db,
      session,
      [
        accepted(first),
        {
          opId: second.opId,
          entityId: second.entityId,
          entityType: second.entityType,
          status: 'conflict',
          conflictReason: 'revision-mismatch',
          serverData: JSON.stringify({ label: 'Private marker', userId: OTHER_USER }),
          serverRevision: 2,
          serverUpdatedAt: 3,
          serverDeletedAt: null,
        },
      ],
      500,
      batch,
    )
    expect(result.invalidBatch).toBe(true)
    expect(await tables.outbox.toArray()).toEqual(before)
    expect(await tables.conflicts.count()).toBe(0)
  })

  it('isolates every foreign status and embedded owner without exposing identifiers or retrying', async () => {
    const { db, session, access, tables, runtime, state, bodies, pushes, calls } =
      await ownershipFixture()
    const foreign = [
      queued({ userId: OTHER_USER }),
      queued({ libraryId: OTHER_LIBRARY, status: 'in-flight', attempts: 2 }),
      queued({
        userId: OTHER_USER,
        status: 'failed',
        attempts: 1,
        lastErrorCode: 'VALIDATION_FAILED',
      }),
      queued({ libraryId: OTHER_LIBRARY, attempts: 1 }),
      queued({ mutation: { op: 'put', body: { userId: OTHER_USER, label: 'Private marker' } } }),
      queued({
        mutation: { op: 'put', body: { libraryId: OTHER_LIBRARY, label: 'Private marker' } },
      }),
      queued({ userId: '' }),
    ]
    await tables.outbox.bulkAdd(foreign)
    const before = await tables.outbox.toArray()
    const active = queued({
      status: 'in-flight',
      attempts: 1,
      mutation: { op: 'put', body: { label: 'Active', extra: 42 } },
    })
    await tables.outbox.add(active)
    expect(await readOutboxCount(db, session)).toBe(1)
    const summary = await readSyncSummary(db, session)
    expect(summary).toMatchObject({
      pendingCount: 1,
      failedCount: 0,
      failedEntries: [],
      ownershipBlocked: true,
    })
    expect(await retryFailedOutbox({ access, session })).toEqual({ kind: 'ok', value: 0 })
    expect(await discardFailedOutbox({ access, session }, summary.discardFingerprints)).toEqual({
      kind: 'ok',
      value: 0,
    })
    await runtime.run('local-edit')
    expect(pushes).toEqual([
      [
        {
          opId: active.opId,
          entityType: 'tag',
          entityId: active.entityId,
          baseRevision: null,
          mutation: active.mutation,
        },
      ],
    ])
    expect(bodies).toHaveLength(1)
    const exposed = JSON.stringify([summary, state, calls, bodies])
    for (const marker of [
      OTHER_USER,
      OTHER_LIBRARY,
      'Private marker',
      ...foreign.flatMap((row) => [row.opId, row.entityId]),
    ]) {
      expect(exposed).not.toContain(marker)
    }
    expect(state).toMatchObject({
      pendingCount: 0,
      failedCount: 0,
      syncPhase: 'error',
      ownershipStopped: true,
      lastSyncedAt: null,
    })
    expect(calls.some((path) => path.startsWith('/api/sync/changes'))).toBe(false)
    const attempted = calls.length
    await runtime.run('online')
    await runtime.run('sync-continuation')
    expect(calls).toHaveLength(attempted)
    expect(await readPullBarrier(db, session)).toBe('blocked-owner')
    expect((await reconcileFullSnapshot(db, session, [], '8', 600)).kind).toBe('blocked-owner')
    expect(
      (
        await applyPullPage(
          db,
          session,
          { libraryId: LIBRARY, head: '8', cursor: '8', hasMore: false, items: [] },
          600,
        )
      ).kind,
    ).toBe('blocked-owner')
    expect(await tables.outbox.toArray()).toEqual(before)
  })

  it('keeps isolated keys as dependency barriers on claim and replay, not as operations', async () => {
    const { db, session, tables } = await ownershipFixture()
    const entry = queued({
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      mutation: {
        op: 'put',
        body: {
          setlistId: SETLIST_ID,
          arrangementId: ARR_ID,
          position: 0,
          keyOverride: null,
          capoOverride: null,
        },
      },
    })
    await tables.outbox.add(entry)
    const first = await claimPushBatch(db, session, 100)
    expect(first).toHaveLength(1)
    await tables.outbox.bulkAdd([
      queued({
        userId: OTHER_USER,
        entityType: 'arrangement',
        entityId: ARR_ID,
        mutation: { op: 'delete' },
      }),
      queued({ userId: OTHER_USER, entityType: 'tag', entityId: TAG_ID }),
      queued({
        entityType: 'songTag',
        entityId: SONG_TAG_ID,
        mutation: { op: 'put', body: { songId: SONG_ID, tagId: TAG_ID } },
      }),
      queued({ entityId: TAG_ID }),
      queued({
        entityType: 'song',
        entityId: SONG_ID,
        mutation: { op: 'delete' },
        baseRevision: 2,
      }),
    ])
    expect(await checkPushReplay(db, session, first)).toBe('blocked-owner')
    await releasePushBatch(db, session, first)
    const before = await tables.outbox.toArray()
    expect(await claimPushBatch(db, session, 200)).toEqual([])
    expect(await tables.outbox.toArray()).toEqual(before)
  })

  it.each(['outbox', 'record', 'user stamp'])(
    'follows an unqueued arrangement to an isolated song %s on claim and retry',
    async (source) => {
      const { tables, runtime, state, hooks, pushes, bodies, db, session, access } =
        await ownershipFixture()
      await tables.arrangements.add({
        id: ARR_ID,
        libraryId: LIBRARY,
        songId: SONG_ID,
        name: 'Reference',
        source: '',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
      })
      const entry = queued({
        entityType: 'setlistEntry',
        entityId: ENTRY_ID,
        mutation: {
          op: 'put',
          body: {
            setlistId: SETLIST_ID,
            arrangementId: ARR_ID,
            position: 0,
            keyOverride: null,
            capoOverride: null,
            songTitle: 'Private marker',
          },
        },
      })
      const seq = await tables.outbox.add(entry)
      const isolate = async () => {
        if (source !== 'outbox') {
          await tables.songs.put({
            id: SONG_ID,
            libraryId: source === 'record' ? OTHER_LIBRARY : LIBRARY,
            ...(source === 'user stamp' ? { userId: OTHER_USER } : {}),
            title: 'Private marker',
            titleSort: 'private marker',
            language: null,
            isArchived: 0,
            isFavorite: 0,
            isDraft: 0,
            revision: 1,
            updatedAt: 1,
            deletedAt: null,
          })
        } else {
          await tables.outbox.add(
            queued({
              userId: OTHER_USER,
              entityType: 'song',
              entityId: SONG_ID,
              mutation: { op: 'delete' },
            }),
          )
        }
      }
      await isolate()
      await runtime.syncNow()
      expect(bodies).toEqual([])
      expect(await readOutboxCount(db, session)).toBe(0)
      expect(await tables.outbox.get(seq)).toEqual({ ...entry, seq })
      expect(state.ownershipStopped).toBe(true)
      if (source !== 'outbox') {
        await tables.setlists.add({
          id: SETLIST_ID,
          libraryId: LIBRARY,
          name: 'List',
          revision: 1,
          updatedAt: 1,
          deletedAt: null,
        })
        expect(
          (
            await addSetlistEntry(
              { access, session },
              { setlistId: SETLIST_ID, arrangementId: ARR_ID },
            )
          ).kind,
        ).not.toBe('ok')
        expect(
          await addSongsToSetlist(
            { access, session },
            {
              target: { kind: 'existing', setlistId: SETLIST_ID },
              items: [{ songId: SONG_ID, arrangementId: ARR_ID }],
            },
          ),
        ).toEqual({ kind: 'ok', value: { kind: 'empty', skippedCount: 1 } })
        expect(await setSongsFlag({ access, session }, [SONG_ID], 'isFavorite', true)).toEqual({
          kind: 'ok',
          value: { updatedCount: 0, skippedCount: 1 },
        })
        expect(await tables.outbox.toArray()).toEqual([{ ...entry, seq }])
        await tables.setlistEntries.add({
          id: ENTRY_ID,
          libraryId: LIBRARY,
          setlistId: SETLIST_ID,
          arrangementId: ARR_ID,
          position: 0,
          keyOverride: null,
          capoOverride: null,
          songTitle: 'Private marker',
          revision: null,
          updatedAt: 1,
          deletedAt: null,
        })
        const snapshot = await readFullBackupSnapshot(access, session)
        expect(snapshot.songs.has(SONG_ID)).toBe(false)
        expect(snapshot.arrangements.has(ARR_ID)).toBe(false)
        expect(snapshot.setlistEntries.has(ENTRY_ID)).toBe(false)
        const parent = await tables.songs.get(SONG_ID)
        if (parent === undefined) throw new Error('Missing reference')
        Reflect.deleteProperty(parent, 'userId')
        await tables.songs.put({ ...parent, libraryId: LIBRARY })
      } else await tables.outbox.where('[entityType+entityId]').equals(['song', SONG_ID]).delete()
      hooks.push = () => new Response(null, { status: 503 })
      hooks.sleep = isolate
      await runtime.syncNow()
      expect(pushes).toHaveLength(1)
      expect(pushes[0]?.[0]?.opId).toBe(entry.opId)
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).not.toContain(OTHER_USER)
      expect(state.ownershipStopped).toBe(true)
      expect(await tables.outbox.get(seq)).toMatchObject({ attempts: 1, opId: entry.opId })
    },
  )

  it('blocks child deletes under isolated parents on claim and replay without blocking other edits', async () => {
    const { db, session, tables, runtime, pushes, bodies } = await ownershipFixture()
    await tables.setlistEntries.add({
      id: ENTRY_ID,
      libraryId: LIBRARY,
      setlistId: SETLIST_ID,
      arrangementId: ARR_ID,
      revision: 1,
      updatedAt: 40,
      deletedAt: 40,
      position: 0,
      keyOverride: null,
      capoOverride: null,
    })
    const child = queued({
      entityType: 'setlistEntry',
      entityId: ENTRY_ID,
      mutation: { op: 'delete' },
      baseRevision: 1,
    })
    const seq = await tables.outbox.add(child)
    const first = await claimPushBatch(db, session, 100)
    expect(first.map(({ operation }) => operation.opId)).toEqual([child.opId])
    await tables.outbox.add(
      queued({ userId: OTHER_USER, entityType: 'setlist', entityId: SETLIST_ID }),
    )
    expect(await checkPushReplay(db, session, first)).toBe('blocked-owner')
    const before = await tables.outbox.get(seq)
    const fresh = queued({
      entityType: 'setlistEntry',
      mutation: { op: 'delete' },
      baseRevision: 3,
    })
    const unrelated = queued({ mutation: { op: 'put', body: { label: 'Active' } } })
    await tables.outbox.bulkAdd([fresh, unrelated])
    await runtime.syncNow()
    expect(pushes.flat().map((op) => op.opId)).toEqual([unrelated.opId])
    for (const marker of [ENTRY_ID, SETLIST_ID, child.opId, fresh.entityId])
      expect(bodies.join('')).not.toContain(marker)
    expect(await tables.outbox.get(seq)).toEqual(before)
    expect(await tables.outbox.where('opId').equals(fresh.opId).first()).toMatchObject({
      attempts: 0,
    })
  })

  it('keeps contradictory entity stamps out of counts, recovery and transport until corrected', async () => {
    const { db, tables, access, session, runtime, bodies, state, pushes } = await ownershipFixture()
    const row = queued({ entityId: TAG_ID })
    const seq = await tables.outbox.add(row)
    await tables.tags.add({
      id: TAG_ID,
      libraryId: OTHER_LIBRARY,
      revision: null,
      updatedAt: 1,
      deletedAt: null,
      label: 'Private marker',
      normalizedLabel: 'private marker',
    })
    expect(await readOutboxCount(db, session)).toBe(0)
    expect(await readSyncSummary(db, session)).toMatchObject({
      pendingCount: 0,
      ownershipBlocked: true,
    })
    await runtime.syncNow()
    expect(bodies).toEqual([])
    expect(state).toMatchObject({ ownershipStopped: true, lastSyncedAt: null })
    expect(await readPullBarrier(db, session)).toBe('blocked-owner')
    expect(await tables.outbox.get(seq)).toEqual({ ...row, seq })
    await tables.outbox.update(seq, { status: 'failed', lastErrorCode: 'VALIDATION_FAILED' })
    expect((await readSyncSummary(db, session)).failedEntries).toEqual([])
    expect(await retryFailedOutbox({ access, session })).toEqual({ kind: 'ok', value: 0 })
    expect(
      await discardFailedOutbox(
        { access, session },
        (await readSyncSummary(db, session)).discardFingerprints,
      ),
    ).toEqual({ kind: 'ok', value: 0 })
    await tables.outbox.update(seq, { status: 'pending', lastErrorCode: undefined })
    await tables.tags.update(TAG_ID, { libraryId: LIBRARY })
    await runtime.syncNow()
    expect(pushes.flat().map((op) => op.opId)).toEqual([row.opId])
    expect(await tables.outbox.count()).toBe(0)
  })

  it.each([0, 1])(
    'refuses merge replacement before it can reattribute an isolated head with %i attempts',
    async (attempts) => {
      const { tables, db, session, access, runtime, bodies } = await ownershipFixture()
      const list = {
        id: SETLIST_ID,
        libraryId: LIBRARY,
        revision: 1,
        localRev: 3,
        updatedAt: 1,
        deletedAt: null,
        name: 'Earlier',
      }
      await tables.setlists.add(list)
      const archive = await exportFullBackup(await readFullBackupSnapshot(access, session), {
        fallbackName: 'Test',
        appVersion: '1.0.0',
      })
      const parsed = await parseBackupBytes(new Uint8Array(await archive.file.blob.arrayBuffer()))
      const foreign = { ...list, name: 'Private marker', libraryId: OTHER_LIBRARY }
      await tables.setlists.put({ ...list, name: 'Changed before preview' })
      const row = queued({
        entityId: SETLIST_ID,
        entityType: 'setlist',
        attempts,
        baseRevision: 1,
        mutation: { op: 'put', body: { name: foreign.name } },
      })
      const seq = await tables.outbox.add(row)
      const prepare = async () =>
        buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, session), {
          mode: 'merge',
          conflictStrategy: 'replace-existing',
          restorePreferences: false,
          includeUnresolvedEdits: false,
          copySuffix: '(copy)',
          draftSuffix: '(draft)',
        })
      const plan = await prepare()
      expect(plan.setlists).toMatchObject([{ id: SETLIST_ID, kind: 'update' }])
      // A valid preview cannot authorize a record whose ownership changed before confirmation.
      await tables.setlists.put(foreign)
      await expect(readBackupRestoreSnapshot(db, session)).rejects.toThrow(
        'Restore ownership unavailable',
      )
      expect(await claimPushBatch(db, session, 50)).toEqual([])
      expect(await restoreBackup({ access, session }, plan)).toEqual({ kind: 'failed' })
      expect(await tables.setlists.get(SETLIST_ID)).toEqual(foreign)
      expect(await tables.outbox.toArray()).toEqual([{ ...row, seq }])
      await runtime.syncNow()
      expect(bodies).toEqual([])
      const stamped = { ...list, name: foreign.name, userId: OTHER_USER }
      await tables.setlists.put(stamped)
      await expect(readBackupRestoreSnapshot(db, session)).rejects.toThrow(
        'Restore ownership unavailable',
      )
      expect(await restoreBackup({ access, session }, plan)).toEqual({ kind: 'failed' })
      expect(await tables.setlists.get(SETLIST_ID)).toEqual(stamped)
      expect(await tables.outbox.toArray()).toEqual([{ ...row, seq }])
      await tables.setlists.put({ ...list, name: foreign.name })
      // Restoring the owner does not restore the reviewed content, even at the same localRev.
      expect((await restoreBackup({ access, session }, plan)).kind).toBe('changed')
      expect((await tables.setlists.get(SETLIST_ID))?.name).toBe(foreign.name)
      expect(await tables.outbox.toArray()).toEqual([{ ...row, seq }])
      expect((await restoreBackup({ access, session }, await prepare())).kind).toBe('ok')
      expect((await tables.setlists.get(SETLIST_ID))?.name).toBe(list.name)
      expect(await tables.outbox.count()).toBe(attempts + 1)
      if (attempts > 0) expect(await tables.outbox.get(seq)).toEqual({ ...row, seq })
    },
  )

  it('checks enrollment and entity stamps for backup separately from sync metadata', async () => {
    const { tables, access, session, runtime } = await ownershipFixture()
    const tag = {
      id: TAG_ID,
      libraryId: LIBRARY,
      revision: 1,
      updatedAt: 5,
      deletedAt: null,
      label: 'Active',
      normalizedLabel: 'active',
    }
    const foreign = {
      ...tag,
      id: crypto.randomUUID(),
      libraryId: OTHER_LIBRARY,
      label: 'Private marker',
    }
    await tables.tags.bulkAdd([tag, foreign])
    await tables.meta.put({ key: 'sync', libraryId: OTHER_LIBRARY, value: {} })
    await tables.outbox.add(queued({ userId: OTHER_USER }))
    await runtime.refresh()
    const backup = await exportFullBackup(await readFullBackupSnapshot(access, session), {
      fallbackName: 'Test',
      appVersion: '1.0.0',
    })
    const parsed = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
    expect(parsed.manifest.tags).toEqual([{ id: TAG_ID, label: 'Active', updatedAt: 5 }])
    for (const marker of [foreign.id, foreign.label, OTHER_LIBRARY])
      expect(JSON.stringify(parsed.manifest)).not.toContain(marker)
    const bootstrap = BootstrapRecordSchema.parse(await tables.meta.get('bootstrap'))
    await tables.meta.update('bootstrap', { value: { ...bootstrap.value, userId: OTHER_USER } })
    await expect(readFullBackupSnapshot(access, session)).rejects.toThrow(
      'Library ownership unavailable',
    )
    expect(await runtime.readCurrentOutboxToken()).toBeNull()
    expect(await tables.outbox.count()).toBe(1)
    expect(await retryFailedOutbox({ access, session })).toEqual({ kind: 'failed' })
  })

  it('refuses a whole pull or snapshot before overwriting a contradictory local entity', async () => {
    const { db, session, tables } = await ownershipFixture()
    const foreign = {
      id: TAG_ID,
      libraryId: OTHER_LIBRARY,
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
      label: 'Private marker',
      normalizedLabel: 'private marker',
    }
    await tables.tags.add(foreign)
    const items = [crypto.randomUUID(), TAG_ID].map((id, index) => ({
      id,
      type: 'tag' as const,
      revision: 2,
      updatedAt: 3,
      data: JSON.stringify({ label: 'Active' }),
      seq: String(6 + index),
      changeType: 'upsert' as const,
      deletedAt: null,
      lastOpId: null,
    }))
    const page = { libraryId: LIBRARY, cursor: '7', head: '7', hasMore: false, items }
    expect((await applyPullPage(db, session, page, 100)).kind).toBe('blocked-owner')
    expect((await reconcileFullSnapshot(db, session, items, '7', 100)).kind).toBe('blocked-owner')
    expect(await tables.tags.toArray()).toEqual([foreign])
    expect((await readSyncMeta(db, session))?.cursor).toBe('5')
  })

  it('allows owned local recovery with isolated metadata and refuses unsafe actions truthfully', async () => {
    const { tables, access, session, db } = await ownershipFixture()
    const meta = { key: 'sync', libraryId: OTHER_LIBRARY, value: { cursor: '7' } }
    await tables.meta.put(meta)
    const failed = queued({ status: 'failed', lastErrorCode: 'VALIDATION_FAILED', baseRevision: 1 })
    await tables.outbox.add(failed)
    expect(
      await discardFailedOutbox(
        { access, session },
        (await readSyncSummary(db, session)).discardFingerprints,
      ),
    ).toEqual({
      kind: 'failed',
    })
    expect(await retryFailedOutbox({ access, session }, [failed.opId])).toEqual({
      kind: 'ok',
      value: 1,
    })
    const conflict = {
      id: crypto.randomUUID(),
      entityId: TAG_ID,
      entityType: 'tag',
      libraryId: LIBRARY,
      baseRevision: 1,
      createdAt: 5,
      local: null,
      remote: { label: 'Active' },
      status: 'open' as const,
      remoteRevision: 2,
    }
    await tables.conflicts.add(conflict)
    const choice = {
      conflictId: conflict.id,
      choice: 'use-server' as const,
      expectedLocalRev: null,
      expectedLocalDeleted: true,
      expectedRemoteRevision: 2,
    }
    const isolated = await tables.outbox.add(queued({ userId: OTHER_USER, entityId: TAG_ID }))
    expect(await resolveConflict({ access, session }, choice)).toEqual({ kind: 'failed' })
    expect(await tables.conflicts.get(conflict.id)).toEqual(conflict)
    await tables.outbox.update(isolated, { userId: ALICE })
    expect((await resolveConflict({ access, session }, choice)).kind).toBe('ok')
    expect(await tables.tags.get(TAG_ID)).toMatchObject({ label: 'Active' })
    expect(await tables.meta.get('sync')).toEqual(meta)
  })

  it('refuses a stale claim for the entire receipt batch and never releases a replacement row', async () => {
    const { db, session, tables } = await ownershipFixture()
    await tables.outbox.bulkAdd([queued(), queued()])
    const claims = await claimPushBatch(db, session, 200)
    const affected = claims[1]
    if (affected === undefined) throw new Error('missing second claim')
    await tables.outbox.update(affected.seq, { userId: OTHER_USER })
    const snapshot = await tables.outbox.toArray()
    const result = await applyPushReceipts(
      db,
      session,
      claims.map(({ operation }) => accepted(operation)),
      300,
      claims,
    )
    expect(result.invalidBatch).toBe(true)
    expect(await tables.outbox.toArray()).toEqual(snapshot)
    await releasePushBatch(db, session, claims, 'failed')
    expect(await tables.outbox.get(affected.seq)).toEqual(snapshot[1])
    await tables.outbox.update(affected.seq, { userId: ALICE, opId: crypto.randomUUID() })
    await releasePushBatch(db, session, claims)
    expect((await tables.outbox.get(affected.seq))?.status).toBe('in-flight')
  })

  it('checks the active registry and completed database, not just the cached profile', async () => {
    const { db, session, registryDb, tables, runtime, hooks, state, bodies } =
      await ownershipFixture()
    await tables.outbox.add(queued())
    const snapshot = await tables.outbox.toArray()
    expect(await claimPushBatch(db, { ...session, userId: OTHER_USER }, 100)).toEqual([])
    expect(await claimPushBatch(db, { ...session, libraryId: OTHER_LIBRARY }, 100)).toEqual([])
    const wrong = await readSyncSummary(db, { ...session, userId: OTHER_USER })
    expect(wrong).toMatchObject({ pendingCount: 0, failedEntries: [], ownershipBlocked: true })
    const originalMe = hooks.me
    hooks.me = async () => {
      await deviceTables(registryDb).deviceState.put({ key: 'activeUserId', userId: OTHER_USER })
      return originalMe()
    }
    await runtime.syncNow()
    expect(bodies).toEqual([])
    expect(state.syncPhase).not.toBe('syncing')
    expect(await tables.outbox.toArray()).toEqual(snapshot)
    await deviceTables(registryDb).deviceState.put({ key: 'activeUserId', userId: ALICE })
    hooks.me = originalMe
    await runtime.syncNow()
    expect(bodies).toHaveLength(1)
    expect(await tables.outbox.count()).toBe(0)
    expect(state.ownershipStopped).toBe(false)
  })

  it('never honors foreign cooldowns or relabels metadata and keeps local storage open', async () => {
    const { db, session, tables, runtime, state, calls, library } = await ownershipFixture()
    const meta = {
      key: 'sync',
      libraryId: OTHER_LIBRARY,
      value: { nextRetryAt: Date.now() + 60_000, lastSyncedAt: 7, discardedKeys: ['private'] },
    }
    await tables.meta.put(meta)
    await runtime.syncNow()
    expect(calls).toEqual([])
    expect(state).toMatchObject({
      syncPhase: 'error',
      isolatedWork: true,
      syncRetryAfterAt: null,
      lastSyncedAt: null,
    })
    expect(library.state).toBe('open')
    expect(await writeSyncMeta(db, session, { lastAttemptAt: 3 })).toBeNull()
    expect(await tables.meta.get('sync')).toEqual(meta)
    expect((await readSyncSummary(db, session)).syncMeta.discardedKeys).toEqual([])
  })

  it.each(['online user', 'online library', 'bootstrapped owner'])(
    'leaves fresh edits unattempted if the %s changes at preflight',
    async (change) => {
      const { tables, runtime, state, hooks, bodies } = await ownershipFixture()
      await tables.outbox.add(queued())
      const snapshot = await tables.outbox.toArray()
      hooks.me = async () => {
        if (change === 'bootstrapped owner') {
          const bootstrap = BootstrapRecordSchema.parse(await tables.meta.get('bootstrap'))
          await tables.meta.update('bootstrap', {
            value: { ...bootstrap.value, userId: OTHER_USER },
          })
        }
        return Response.json({
          user: { id: change === 'online user' ? OTHER_USER : ALICE, email: 'test@example.test' },
          libraries: [{ id: change === 'online library' ? OTHER_LIBRARY : LIBRARY, name: 'Test' }],
        })
      }
      await runtime.run('local-edit')
      expect(bodies).toEqual([])
      expect(state.syncPhase).not.toBe('syncing')
      expect(await tables.outbox.toArray()).toEqual(snapshot)
    },
  )

  it.each(['validation', 'session', 'registry', 'row', 'entity'])(
    'does not resend or re-identify uncertain work after %s drift during backoff',
    async (change) => {
      const { tables, runtime, state, hooks, pushes, registryDb } = await ownershipFixture()
      const row = queued()
      const seq = await tables.outbox.add(row)
      const originalMe = hooks.me
      const originalPush = hooks.push
      hooks.push = () => new Response(null, { status: 503 })
      hooks.sleep = async () => {
        if (change === 'registry')
          await deviceTables(registryDb).deviceState.put({
            key: 'activeUserId',
            userId: OTHER_USER,
          })
        if (change === 'row') await tables.outbox.update(seq, { libraryId: OTHER_LIBRARY })
        if (change === 'entity')
          await tables.tags.add({
            id: row.entityId,
            libraryId: OTHER_LIBRARY,
            revision: null,
            updatedAt: 5,
            deletedAt: null,
            label: 'Private marker',
            normalizedLabel: 'private marker',
          })
        if (change === 'session')
          hooks.me = () =>
            Promise.resolve(
              Response.json({
                user: { id: OTHER_USER, email: 'other@example.test' },
                libraries: [],
              }),
            )
        if (change === 'validation')
          hooks.me = () =>
            Promise.resolve(
              Response.json(
                { error: { code: 'VALIDATION_FAILED', message: 'Invalid' } },
                { status: 400 },
              ),
            )
      }
      await runtime.syncNow()
      expect(pushes).toHaveLength(1)
      expect(state.syncPhase).not.toBe('syncing')
      expect(await tables.outbox.get(seq)).toMatchObject({
        opId: row.opId,
        attempts: 1,
        status:
          change === 'registry' || change === 'row' || change === 'entity'
            ? 'in-flight'
            : 'pending',
      })
      if (change === 'entity') await tables.tags.update(row.entityId, { libraryId: LIBRARY })
      if (change === 'row') await tables.outbox.update(seq, { libraryId: LIBRARY })
      if (change === 'registry')
        await deviceTables(registryDb).deviceState.put({ key: 'activeUserId', userId: ALICE })
      hooks.me = originalMe
      hooks.push = originalPush
      await runtime.syncNow()
      expect(pushes).toHaveLength(2)
      expect(pushes[1]).toEqual(pushes[0])
      expect(await tables.outbox.count()).toBe(0)
    },
  )

  it.each(['claim', 'replay'])(
    'recovers automatically after going offline during %s',
    async (stage) => {
      const { runtime, tables, hooks, pushes, state } = await ownershipFixture()
      const row = queued()
      const seq = await tables.outbox.add(row)
      const push = hooks.push
      const disconnect = () => {
        hooks.connected = false
        void runtime.run('local-edit')
      }
      const reading = (entry: OutboxEntry) => {
        if (entry.opId === row.opId && entry.status === 'in-flight' && hooks.connected) disconnect()
        return entry
      }
      if (stage === 'claim') tables.outbox.hook('updating', disconnect)
      else {
        hooks.push = () => new Response(null, { status: 503 })
        hooks.sleep = () => {
          tables.outbox.hook('reading', reading)
          return Promise.resolve()
        }
      }
      await runtime.syncNow()
      tables.outbox.hook('updating').unsubscribe(disconnect)
      tables.outbox.hook('reading').unsubscribe(reading)
      expect(state).toMatchObject({
        session: 'offline',
        syncPhase: 'idle',
        syncError: null,
        ownershipStopped: false,
      })
      expect(pushes).toHaveLength(stage === 'claim' ? 0 : 1)
      expect(await tables.outbox.get(seq)).toMatchObject({
        status: 'pending',
        attempts: stage === 'claim' ? 0 : 1,
        opId: row.opId,
      })
      hooks.connected = true
      hooks.push = push
      await runtime.run('online')
      expect(pushes.at(-1)?.[0]?.opId).toBe(row.opId)
      expect(await tables.outbox.count()).toBe(0)
      expect(state.lastSyncedAt).toBe(hooks.now)
    },
  )

  it('honors a refused Retry-After write after correcting metadata without automatic replay', async () => {
    const { runtime, tables, hooks, calls, pushes, state } = await ownershipFixture()
    const row = queued()
    await tables.outbox.add(row)
    const push = hooks.push
    const meta = { key: 'sync', libraryId: OTHER_LIBRARY, value: { cursor: '5' } }
    hooks.beforeReply = async () => {
      await tables.meta.put(meta)
    }
    hooks.push = () => new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
    await runtime.syncNow()
    expect(await tables.meta.get('sync')).toEqual(meta)
    expect(state).toMatchObject({ ownershipStopped: true, syncRetryAfterAt: 30_500 })
    expect(calls).toEqual(['/api/me', '/api/sync/push'])
    hooks.beforeReply = () => Promise.resolve()
    hooks.push = push
    await tables.meta.update('sync', { libraryId: LIBRARY })
    hooks.now = 30_499
    await runtime.syncNow()
    expect(calls).toHaveLength(2)
    hooks.now = 30_500
    await runtime.run('retry-timer')
    expect(calls).toHaveLength(2)
    await runtime.syncNow()
    expect(pushes.map((batch) => batch[0]?.opId)).toEqual([row.opId, row.opId])
    expect(await tables.outbox.count()).toBe(0)
    expect(state).toMatchObject({
      ownershipStopped: false,
      syncRetryAfterAt: null,
      lastSyncedAt: 30_500,
    })
  })

  it.each([1, PUSH_MAX_OPERATIONS + 1])(
    'preflights only real batches when draining %i operations',
    async (size) => {
      const { runtime, tables, calls, pushes, state } = await ownershipFixture()
      await tables.outbox.bulkAdd(Array.from({ length: size }, () => queued()))
      await runtime.run('local-edit')
      expect(pushes.flat()).toHaveLength(size)
      const preflightAndPush = ['/api/me', '/api/sync/push']
      expect(calls.slice(0, -1)).toEqual(
        size === 1 ? preflightAndPush : [...preflightAndPush, ...preflightAndPush],
      )
      expect(calls.at(-1)).toMatch(/^\/api\/sync\/changes\?/)
      expect(state.lastSyncedAt).not.toBeNull()
    },
  )

  it.each(['receipt', 'replay'])(
    'does not latch an ownership error if a resolution supersedes a claim at %s',
    async (stage) => {
      const { runtime, tables, hooks, access, session, state, pushes } = await ownershipFixture()
      await tables.setlists.add({
        id: SETLIST_ID,
        libraryId: LIBRARY,
        name: 'Local list',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
        localRev: 1,
      })
      await tables.setlistEntries.add({
        id: ENTRY_ID,
        libraryId: LIBRARY,
        setlistId: SETLIST_ID,
        arrangementId: ARR_ID,
        position: 0,
        keyOverride: null,
        capoOverride: null,
        revision: 1,
        updatedAt: 2,
        deletedAt: 2,
      })
      const conflictId = crypto.randomUUID()
      await tables.conflicts.add({
        id: conflictId,
        libraryId: LIBRARY,
        entityType: 'setlist',
        entityId: SETLIST_ID,
        createdAt: 3,
        status: 'open',
        baseRevision: 1,
        remoteRevision: 2,
        remoteDeleted: true,
        local: { name: 'Local list' },
        remote: null,
      })
      const child = queued({
        entityId: ENTRY_ID,
        entityType: 'setlistEntry',
        mutation: { op: 'delete' },
        baseRevision: 1,
      })
      const independent = queued()
      await tables.outbox.bulkAdd([child, independent])
      const resolve = async () => {
        const result = await resolveConflict(
          { access, session },
          {
            conflictId,
            choice: 'keep-deleted',
            expectedLocalRev: 1,
            expectedLocalDeleted: false,
            expectedRemoteRevision: 2,
          },
        )
        if (result.kind !== 'ok') throw new Error('Resolution failed')
      }
      const push = hooks.push
      if (stage === 'receipt') hooks.beforeReply = resolve
      else {
        hooks.push = () => new Response(null, { status: 503 })
        hooks.sleep = resolve
      }
      await runtime.syncNow()
      expect(pushes).toHaveLength(1)
      expect(pushes[0]?.map((op) => op.opId)).toEqual([independent.opId, child.opId])
      expect(state).toMatchObject({
        ownershipStopped: false,
        syncPhase: 'error',
        syncError: 'server-error',
      })
      expect(await tables.outbox.toArray()).toMatchObject([
        { opId: independent.opId, status: 'pending', attempts: 1 },
      ])
      expect((await tables.conflicts.get(conflictId))?.status).toBe('resolved')
      hooks.beforeReply = () => Promise.resolve()
      hooks.push = push
      await runtime.run('online')
      expect(pushes[1]?.map((op) => op.opId)).toEqual([independent.opId])
      expect(await tables.outbox.count()).toBe(0)
      expect(state.syncError).toBeNull()
    },
  )

  it.each(['preflight', 'push'])(
    'honors Retry-After despite quota during %s and resumes with the original operation',
    async (stage) => {
      const { hooks, runtime, state, tables, registry, library, calls, pushes } =
        await ownershipFixture()
      const row = queued()
      const seq = await tables.outbox.add(row)
      const me = hooks.me
      const push = hooks.push
      const busy = () => new Response(null, { status: 503, headers: { 'Retry-After': '30' } })
      if (stage === 'preflight') hooks.me = () => Promise.resolve(busy())
      else hooks.push = busy
      const put = vi
        .spyOn(tables.meta, 'put')
        .mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'))
      await runtime.syncNow()
      expect(put).toHaveBeenCalledTimes(1)
      put.mockRestore()
      expect(state).toMatchObject({
        bootstrap: 'idle',
        syncPhase: 'error',
        syncError: 'storage-full',
        syncRetryAfterAt: 30_500,
        ownershipStopped: false,
      })
      expect(registry.state).toBe('open')
      expect(library.state).toBe('open')
      expect(await tables.outbox.get(seq)).toMatchObject({
        opId: row.opId,
        status: 'pending',
        attempts: stage === 'preflight' ? 0 : 1,
      })
      const before = calls.length
      hooks.me = me
      hooks.push = push
      hooks.now = 30_499
      await runtime.run('online')
      await runtime.syncNow()
      expect(calls).toHaveLength(before)
      expect(state.syncRetryAfterAt).toBe(30_500)
      hooks.now = 30_500
      await runtime.run('online')
      expect(pushes.flat().map((op) => op.opId)).toEqual(
        stage === 'preflight' ? [row.opId] : [row.opId, row.opId],
      )
      expect(state).toMatchObject({
        bootstrap: 'idle',
        syncPhase: 'idle',
        syncError: null,
        lastSyncedAt: hooks.now,
        syncRetryAfterAt: null,
      })
      expect(await tables.outbox.count()).toBe(0)
    },
  )

  it.each(['first', 'later'])(
    'stops automatic resync on a wrong-library %s snapshot page until manual recovery',
    async (stage) => {
      const { runtime, hooks, calls, db, session, tables, state } = await ownershipFixture()
      const before = await writeSyncMeta(db, session, { resyncRequired: true })
      const valid = hooks.snapshot
      hooks.snapshot = (path) => {
        if (stage === 'later' && !path.includes('after='))
          return Response.json({
            libraryId: LIBRARY,
            cursor: '6',
            totals: { ...emptyTotals, tag: 1 },
            items: [
              {
                type: 'tag',
                id: TAG_ID,
                revision: 1,
                updatedAt: 4,
                data: JSON.stringify({ label: 'Uncommitted' }),
              },
            ],
            next: TAG_ID,
          })
        return Response.json({
          libraryId: OTHER_LIBRARY,
          cursor: '6',
          totals: stage === 'first' ? emptyTotals : null,
          items: [],
          next: null,
        })
      }
      await runtime.syncNow()
      expect(calls).toHaveLength(stage === 'first' ? 2 : 3)
      expect(state).toMatchObject({
        syncPhase: 'error',
        ownershipStopped: true,
        syncRetryAfterAt: null,
        lastSyncedAt: null,
      })
      expect(JSON.stringify(state)).not.toContain(OTHER_LIBRARY)
      expect(await readSyncMeta(db, session)).toEqual(before)
      expect(await tables.tags.count()).toBe(0)
      hooks.snapshot = valid
      hooks.now += 600_000
      const beforeAutomatic = [...calls]
      await runtime.run('retry-timer')
      await runtime.run('online')
      await runtime.run('sync-continuation')
      expect(calls).toEqual(beforeAutomatic)
      await runtime.syncNow()
      expect(state).toMatchObject({
        ownershipStopped: false,
        syncError: null,
        lastSyncedAt: hooks.now,
      })
      expect(await readSyncMeta(db, session)).toMatchObject({ cursor: '6', resyncRequired: false })
    },
  )

  it.each([
    ['snapshot', 'switch', 'UnknownError'],
    ['snapshot', 'reopen', 'QuotaExceededError'],
    ['pull', 'switch', 'QuotaExceededError'],
    ['pull', 'reopen', 'UnknownError'],
    ['snapshot', 'current', 'UnknownError'],
    ['pull', 'current', 'QuotaExceededError'],
  ] as const)(
    'attributes a delayed %s failure after %s (%s) only to the pinned database',
    async (stage, transition, fault) => {
      const { db, session, tables, runtime, hooks, registryDb, registry, library, deps, state } =
        await ownershipFixture()
      if (stage === 'snapshot') await writeSyncMeta(db, session, { resyncRequired: true })
      if (transition === 'switch') {
        await commitBootstrap(
          {
            libraryId: OTHER_LIBRARY,
            userId: OTHER_USER,
            cursor: '11',
            totals: emptyTotals,
            records: {
              songs: [],
              arrangements: [],
              setlists: [],
              setlistEntries: [],
              tags: [],
              songTags: [],
            },
          },
          deps,
          1000,
        )
      }
      const put = vi
        .spyOn(tables.meta, 'put')
        .mockRejectedValueOnce(new DOMException('synthetic storage failure', fault))
      let refreshed = false
      hooks.beforeFailure = async () => {
        if (transition === 'current') return
        // Inject registry drift, not a second switch operation through the single-flight lock.
        if (transition === 'switch') {
          await activateProfile(
            registryDb,
            {
              userId: OTHER_USER,
              email: 'other@example.test',
              libraryId: OTHER_LIBRARY,
              libraryName: 'Other',
              deviceId: crypto.randomUUID(),
              deviceRegisteredAt: 1,
              enrolledAt: 1,
              lastActiveAt: 1,
            },
            ALICE,
          )
        } else library.suspend()
        refreshed = await runtime.refresh()
      }
      await runtime.syncNow()
      expect(put).toHaveBeenCalledTimes(1)
      put.mockRestore()
      expect(registry.state).toBe('open')
      expect(state.bootstrap).toBe('idle')
      if (transition === 'current') {
        if (fault === 'UnknownError') expect(library.state).toBe('unavailable')
        else {
          expect(library.state).toBe('open')
          expect(state).toMatchObject({ syncPhase: 'error', syncError: 'storage-full' })
        }
        return
      }
      expect(refreshed).toBe(true)
      expect(runtime.library === library).toBe(transition === 'reopen')
      expect(runtime.library?.state).toBe('open')
      const current = runtime.library?.db
      if (!current) throw new Error('Missing replacement connection')
      expect(current).not.toBe(db)
      const active =
        transition === 'switch' ? { userId: OTHER_USER, libraryId: OTHER_LIBRARY } : session
      expect(state.profile).toMatchObject(active)
      expect(state).toMatchObject({
        library: 'complete',
        libraryStorage: null,
        syncError: null,
        syncPhase: 'idle',
        ownershipStopped: false,
        lastSyncedAt: null,
      })
      expect((await readSyncMeta(current, active))?.cursor).toBe(
        transition === 'switch' ? '11' : '5',
      )
    },
  )

  it('holds an occupied library without re-entering enrollment (I8-4)', async () => {
    const { runtime, tables, state, calls } = await ownershipFixture()
    const saved = BootstrapRecordSchema.parse(await tables.meta.get('bootstrap'))
    await tables.preferences.put({
      key: 'app.theme',
      libraryId: LIBRARY,
      value: 'dark',
      updatedAt: 1,
    })
    await tables.meta.update('bootstrap', { value: { ...saved.value, userId: OTHER_USER } })
    const initial = calls.length
    for (const reason of ['launch', 'online', 'try-again'] as const) await runtime.run(reason)
    expect(calls).toHaveLength(initial)
    expect(state).toMatchObject({
      library: 'incomplete',
      isolatedWork: true,
      libraryStorage: null,
      bootstrap: 'occupied-unverified',
    })
    expect(await runtime.readCurrentOutboxToken()).toBeNull()
    expect(await tables.preferences.count()).toBe(1)
    expect((await tables.meta.get('bootstrap'))?.value).toMatchObject({ userId: OTHER_USER })
    await tables.meta.put(saved)
    await runtime.syncNow()
    expect(state).toMatchObject({
      library: 'complete',
      syncPhase: 'idle',
      isolatedWork: false,
      bootstrap: 'idle',
    })
    expect(calls.some((path) => path.startsWith('/api/sync/changes'))).toBe(true)
  })

  it('retains the invalid-page stop across performance and summary refresh (I8-5)', async () => {
    const { runtime, state, calls, hooks } = await ownershipFixture()
    await runtime.syncNow()
    const previous = state.lastSyncedAt
    expect(previous).not.toBeNull()
    const healthy = hooks.changes
    hooks.changes = () =>
      Response.json({
        libraryId: LIBRARY,
        head: '6',
        cursor: '6',
        hasMore: false,
        items: [
          {
            type: 'tag',
            id: TAG_ID,
            revision: 1,
            seq: '6',
            updatedAt: 1,
            deletedAt: null,
            lastOpId: null,
            changeType: 'upsert',
            data: '{}',
          },
        ],
      })
    await runtime.syncNow()
    expect(state.syncPhase).toBe('error')
    const stopped = calls.length
    runtime.setPerformanceActive(true)
    await runtime.refresh()
    runtime.setPerformanceActive(false)
    await runtime.run('online')
    expect(calls).toHaveLength(stopped)
    expect(state).toMatchObject({
      syncPhase: 'error',
      lastSyncedAt: previous,
      syncError: 'server-error',
    })
    hooks.changes = healthy
    await runtime.syncNow()
    expect(state).toMatchObject({ syncPhase: 'idle', syncError: null })
  })

  it('distinguishes an unverifiable outgoing count from an empty incomplete library', async () => {
    const { runtime, tables, session, db, state } = await ownershipFixture()
    const bootstrap = BootstrapRecordSchema.parse(await tables.meta.get('bootstrap'))
    await tables.meta.delete('bootstrap')
    await runtime.refresh()
    expect(state).toMatchObject({ library: 'incomplete', outbox: 0, isolatedWork: true })
    expect(await runtime.readCurrentOutboxToken()).toBeNull()
    await tables.outbox.add(queued())
    await runtime.refresh()
    expect(await readOutboxCount(db, session)).toBeNull()
    expect(state).toMatchObject({ library: 'incomplete', isolatedWork: true, libraryStorage: null })
    await tables.meta.put({ ...bootstrap, value: { ...bootstrap.value, userId: OTHER_USER } })
    await runtime.retryLibrary()
    expect(state).toMatchObject({ library: 'incomplete', isolatedWork: true })
    await tables.meta.put(bootstrap)
    await runtime.retryLibrary()
    expect(state).toMatchObject({ library: 'complete', isolatedWork: false, outbox: 1 })
  })

  it.each(['cursor', 'completion', 'cooldown'])(
    'attributes %s write faults to the library, not enrollment or the registry',
    async (stage) => {
      const { hooks, runtime, state, tables, registry, library, calls } = await ownershipFixture()
      const original = tables.meta.put.bind(tables.meta)
      const put = vi.spyOn(tables.meta, 'put')
      if (stage === 'cursor')
        hooks.changes = () =>
          Response.json({ error: { code: 'CURSOR_EXPIRED', message: 'Expired' } }, { status: 410 })
      if (stage === 'cooldown')
        hooks.me = () => Promise.resolve(new Response(null, { status: 503 }))
      if (stage === 'completion') {
        put.mockImplementationOnce((record) => original(record))
      }
      put.mockRejectedValueOnce(
        new DOMException('storage', stage === 'cooldown' ? 'UnknownError' : 'QuotaExceededError'),
      )
      await runtime.syncNow()
      expect(put).toHaveBeenCalledTimes(stage === 'completion' ? 2 : 1)
      put.mockRestore()
      expect(registry.state).toBe('open')
      expect(state.bootstrap).toBe('idle')
      expect(state.lastSyncedAt).toBeNull()
      expect(calls.some((path) => path.includes('snapshot'))).toBe(false)
      if (stage === 'cooldown') expect(library.state).toBe('unavailable')
      else
        expect(state).toMatchObject({
          syncPhase: 'error',
          syncError: 'storage-full',
          ownershipStopped: false,
        })
    },
  )

  it('does not turn a suspended library during retry persistence into an ownership stop', async () => {
    const { hooks, runtime, state, tables, registry, library, calls, pushes } =
      await ownershipFixture()
    await tables.outbox.add(queued())
    const me = hooks.me
    hooks.me = () =>
      Promise.resolve(new Response(null, { status: 503, headers: { 'Retry-After': '30' } }))
    const put = vi.spyOn(tables.meta, 'put').mockImplementationOnce(() => {
      runtime.suspend()
      library.suspend()
      throw new DOMException('closed', 'DatabaseClosedError')
    })
    await runtime.syncNow()
    expect(put).toHaveBeenCalledTimes(1)
    put.mockRestore()
    expect(registry.state).toBe('open')
    expect(state.ownershipStopped).toBe(false)
    hooks.me = me
    await runtime.resumeAfterPageShow()
    await runtime.run('pageshow')
    expect(calls).toEqual(['/api/me'])
    hooks.now += 30_001
    await runtime.run('online')
    expect(pushes).toHaveLength(1)
    expect(state.syncError).toBeNull()
  })

  it('replaces a prior push error with offline state when connectivity drops at preflight', async () => {
    const { hooks, runtime, state, tables } = await ownershipFixture()
    await tables.outbox.add(queued())
    hooks.push = () => new Response(null, { status: 500 })
    await runtime.syncNow()
    expect(state.syncPhase).toBe('error')
    hooks.me = () => {
      hooks.connected = false
      return Promise.reject(new TypeError('offline'))
    }
    await runtime.syncNow()
    expect(state).toMatchObject({
      session: 'offline',
      syncPhase: 'idle',
      syncError: null,
      ownershipStopped: false,
    })
  })

  it('stops automatic sync on lost library membership after a successful preflight', async () => {
    const { runtime, hooks, tables, state, calls } = await ownershipFixture()
    await tables.outbox.add(queued())
    hooks.push = () =>
      Response.json({ error: { code: 'LIBRARY_NOT_FOUND', message: 'Missing' } }, { status: 404 })
    await runtime.syncNow()
    expect(state).toMatchObject({ syncPhase: 'error', ownershipStopped: true })
    runtime.setPerformanceActive(true)
    runtime.setPerformanceActive(false)
    await runtime.run('online')
    expect(calls).toEqual(['/api/me', '/api/sync/push'])
    expect(state.ownershipStopped).toBe(true)
    expect(await tables.outbox.count()).toBe(1)
  })

  it.each(['cancel', 'retry', 'retry with isolated tail'])(
    'preserves FIFO and the latest edit after %s with a concurrent follow-up',
    async (mode) => {
      const { db, session, access, tables } = await ownershipFixture()
      const edit = async (label: string) => {
        const result = await runWrite(
          access,
          session,
          async (ctx) => {
            const existing = await ctx.get('tag', TAG_ID)
            ctx.put('tag', {
              id: TAG_ID,
              libraryId: LIBRARY,
              revision: null,
              updatedAt: 100,
              deletedAt: null,
              ...existing,
              label,
              normalizedLabel: label,
            })
          },
          100,
        )
        expect(result.kind).toBe('ok')
      }
      await edit('first')
      const initial = await claimPushBatch(db, session, 101)
      await releasePushBatch(db, session, initial, 'unsent')
      expect((await tables.outbox.toArray())[0]?.attempts).toBe(0)
      const head = await claimPushBatch(db, session, 102)
      await edit('second')
      if (mode === 'cancel') await releasePushBatch(db, session, head, 'unsent')
      else {
        await releasePushBatch(db, session, head, 'failed')
        expect(await retryFailedOutbox({ access, session })).toEqual({ kind: 'ok', value: 1 })
      }
      const tail = await tables.outbox.orderBy('seq').last()
      if (tail?.seq === undefined) throw new Error('expected queued follow-up')
      const mixed = mode === 'retry with isolated tail'
      if (mixed) await tables.outbox.update(tail.seq, { userId: OTHER_USER })
      await edit('latest')
      if (mixed) {
        expect(await tables.outbox.get(tail.seq)).toEqual({ ...tail, userId: OTHER_USER })
        expect(await claimPushBatch(db, session, 103)).toEqual([])
        await tables.outbox.update(tail.seq, { userId: ALICE })
      }
      const labels = mixed ? ['first', 'second', 'latest'] : ['first', 'latest']
      expect(await tables.outbox.count()).toBe(labels.length)
      let remote: unknown
      for (const [index, label] of labels.entries()) {
        const revision = index + 1
        const batch = await claimPushBatch(db, session, 103 + revision)
        expect(batch).toHaveLength(1)
        const op = batch[0]?.operation
        if (op?.mutation.op !== 'put') throw new Error('expected metadata update')
        if (revision === 1) expect(op.opId === head[0]?.operation.opId).toBe(mode === 'cancel')
        expect(op.baseRevision).toBe(revision === 1 ? null : revision - 1)
        remote = op.mutation.body
        expect(remote).toEqual({ label })
        expect(
          (await applyPushReceipts(db, session, [accepted(op, revision)], 105, batch))
            .acceptedCount,
        ).toBe(1)
      }
      expect(await tables.outbox.count()).toBe(0)
      const pulled = await applyPullPage(
        db,
        session,
        {
          libraryId: LIBRARY,
          cursor: '7',
          head: '7',
          hasMore: false,
          items: [
            {
              type: 'tag',
              id: TAG_ID,
              seq: '7',
              changeType: 'upsert',
              data: JSON.stringify(remote),
              revision: labels.length,
              lastOpId: null,
              updatedAt: 500,
              deletedAt: null,
            },
          ],
        },
        106,
      )
      expect(pulled.kind).toBe('ok')
      expect((await tables.tags.get(TAG_ID))?.label).toBe('latest')
    },
  )
})
