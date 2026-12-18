import type Dexie from 'dexie'
import type { Table, Transaction } from 'dexie'

import { utf8Bytes } from '@/bootstrap/snapshot'

import {
  PUSH_MAX_OPERATIONS,
  PUSH_TARGET_PAYLOAD_BYTES,
  type ChangesResponse,
  type ConflictReason,
  type PushOperation,
  type PushReceipt,
} from '../../../shared/api/sync'
import type { SnapshotItem } from '../../../shared/api/snapshot'
import {
  ENTITY_BODY_SCHEMAS,
  EntityTypeSchema,
  MAX_BODY_BYTES,
  type EntityBody,
  type EntityType,
} from '../../../shared/entities'
import { fitUtf16, LIMITS } from '../../../shared/limits'
import { MutationSchema, type Mutation } from '../../../shared/mutations'
import { readBootstrapRecord } from '../library-status'
import {
  libraryTables,
  type ArrangementRecord,
  type ConflictRecord,
  type OutboxEntry,
  type SetlistEntryRecord,
  type SongRecord,
  type SongTagRecord,
} from '../records'
import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import {
  isReplica,
  receiptFloor,
  replicaOwner,
  verifiedReplicaMeta,
  matchesReplica,
  type ReplicaOwner,
} from './commands'
import { resolveReviewedConflict } from './recovery'
import { fitArrangementNameForBody } from './fit-name'
import {
  entityKey,
  isParentType,
  ownershipTables,
  ownsDatabase,
  ownsEntry,
  ownsRecord,
  portableBody,
  readIsolatedKeys,
  requireEnrollment,
  strandedConflictKeys,
} from './ownership'
import { bodyOf, localRevOf, recordOf, TABLE_OF, touchRevOf, type RecordOfType } from './records'
import { checkIdentity, failureOf, type WriteResult } from './writes'

/**
 * Atomic Dexie sync storage engine (C3 PLAN.md §3.2, AM2, AM3, AM8, AM9, AM10, AM13).
 * Persists all sync state in existing `meta['sync']`, `outbox`, `conflicts`, and the 6 entity
 * tables with zero Dexie schema bump (`LIBRARY_SCHEMA` stays v1).
 */
export const SYNC_META_KEY = 'sync'

export interface SyncMeta {
  readonly cursor: string | null
  readonly lastSyncedAt: number | null
  readonly lastAttemptAt: number | null
  readonly consecutiveFailures: number
  readonly nextRetryAt: number | null
  readonly resyncRequired: boolean
  readonly discardedKeys: readonly string[]
  readonly pullIncomplete: boolean
}

export const DEFAULT_SYNC_META: SyncMeta = {
  cursor: null,
  lastSyncedAt: null,
  lastAttemptAt: null,
  consecutiveFailures: 0,
  nextRetryAt: null,
  resyncRequired: false,
  discardedKeys: [],
  pullIncomplete: false,
}

export interface ClaimedPushOperation {
  readonly seq: number
  readonly operation: PushOperation
  readonly previousAttempts: number
  readonly previousAttemptAt: number | undefined
  readonly claimedAt: number
}

export interface PullApplyResult {
  readonly kind: 'ok' | 'invalid-remote' | NonNullable<PullBarrier>
  readonly appliedCount: number
  readonly conflictCount: number
  readonly rebasedCount: number
}

export type ReconcileResult = PullApplyResult

export type ConflictResolutionChoice =
  'keep-mine' | 'use-server' | 'save-as-new' | 'keep-deleted' | 'restore-mine'

export interface ResolveConflictInput {
  readonly conflictId: string
  readonly choice: ConflictResolutionChoice
  readonly expectedLocalRev: number | null
  readonly expectedLocalDeleted: boolean
  readonly expectedRemoteRevision: number | null
  /** Deterministic child-state fingerprint for parent conflicts so sibling-tab child edits trigger `changed` (Sol R2 #2). */
  readonly expectedDependentToken?: string
  readonly copySuffix?: string
  readonly fallbackSongTitle?: string
  readonly fallbackSetlistName?: string
}

export interface SyncActionDeps {
  readonly access: LibraryAccess
  readonly session: LibrarySession
  readonly now?: () => number
  readonly newId?: () => string
}

function isEntityType(value: string): value is EntityType {
  return EntityTypeSchema.safeParse(value).success
}

function normalizeSyncMeta(raw: unknown, fallbackCursor: string | null): SyncMeta {
  if (typeof raw !== 'object' || raw === null) {
    return { ...DEFAULT_SYNC_META, cursor: fallbackCursor }
  }
  const obj = raw as Record<string, unknown>
  const cursor =
    typeof obj.cursor === 'string' && /^(0|[1-9][0-9]*)$/.test(obj.cursor)
      ? obj.cursor
      : fallbackCursor
  const lastSyncedAt =
    typeof obj.lastSyncedAt === 'number' && Number.isFinite(obj.lastSyncedAt)
      ? obj.lastSyncedAt
      : null
  const lastAttemptAt =
    typeof obj.lastAttemptAt === 'number' && Number.isFinite(obj.lastAttemptAt)
      ? obj.lastAttemptAt
      : null
  const consecutiveFailures =
    typeof obj.consecutiveFailures === 'number' &&
    Number.isInteger(obj.consecutiveFailures) &&
    obj.consecutiveFailures >= 0
      ? obj.consecutiveFailures
      : 0
  const nextRetryAt =
    typeof obj.nextRetryAt === 'number' && Number.isFinite(obj.nextRetryAt) ? obj.nextRetryAt : null
  const resyncRequired = obj.resyncRequired === true
  const discardedKeys = Array.isArray(obj.discardedKeys)
    ? obj.discardedKeys.filter((k): k is string => typeof k === 'string')
    : []
  const pullIncomplete = obj.pullIncomplete === true
  return {
    cursor,
    lastSyncedAt,
    lastAttemptAt,
    consecutiveFailures,
    nextRetryAt,
    resyncRequired,
    discardedKeys,
    pullIncomplete,
  }
}

export async function readSyncMetaInTx(db: Dexie, owner: LibrarySession): Promise<SyncMeta | null> {
  if (!ownsDatabase(db, owner)) return null
  const tables = libraryTables(db)
  const [syncRow, bootstrap] = await Promise.all([
    tables.meta.get(SYNC_META_KEY),
    readBootstrapRecord(db, owner),
  ])
  if (bootstrap === null || (syncRow !== undefined && !ownsRecord(syncRow, owner.libraryId)))
    return null
  if (!isReplica(db)) return normalizeSyncMeta(syncRow?.value, bootstrap.value.cursor)
  const principal = await replicaOwner(db, owner)
  const value = syncRow
    ? verifiedReplicaMeta(syncRow.value, principal)
    : { ...DEFAULT_SYNC_META, cursor: bootstrap.value.cursor }
  if (!value || Number(value.cursor) < Number(bootstrap.value.cursor)) return null
  const normalized = normalizeSyncMeta(value, bootstrap.value.cursor)
  const floor = await receiptFloor(db, principal)
  if (floor === null) return null
  if (floor > Number(normalized.cursor) || (await tables.meta.get('replica-progress')))
    return { ...normalized, pullIncomplete: true }
  return normalized
}

async function writeSyncMetaInTx(
  db: Dexie,
  owner: LibrarySession,
  patch: Partial<SyncMeta>,
): Promise<SyncMeta | null> {
  const tables = libraryTables(db)
  const current = await readSyncMetaInTx(db, owner)
  if (current === null) return null
  const next: SyncMeta = {
    ...current,
    ...patch,
    discardedKeys:
      patch.discardedKeys !== undefined ? [...new Set(patch.discardedKeys)] : current.discardedKeys,
  }
  const value = isReplica(db) ? { ...next, replica: await replicaOwner(db, owner) } : next
  await tables.meta.put({ key: SYNC_META_KEY, libraryId: owner.libraryId, value })
  return next
}

export async function readSyncMeta(db: Dexie, owner: LibrarySession): Promise<SyncMeta | null> {
  const tables = libraryTables(db)
  return db.transaction('r', tables.meta, async () => readSyncMetaInTx(db, owner))
}

/** Retry accounting may only increase the saved floors. A verified complete
 * turn is the sole operation that clears them. */
export function recordReplicaRetry(db: Dexie, owner: ReplicaOwner, now: number, until: number) {
  const { meta } = libraryTables(db)
  return db.transaction('rw', meta, async () => {
    const current = await readSyncMetaInTx(db, owner)
    if (!current || !matchesReplica(await replicaOwner(db, owner), owner)) return null
    const next = verifiedReplicaMeta(
      {
        ...current,
        replica: owner,
        lastAttemptAt: Math.max(current.lastAttemptAt ?? 0, now),
        consecutiveFailures: current.consecutiveFailures + 1,
        nextRetryAt: Math.max(current.nextRetryAt ?? 0, until),
      },
      owner,
    )
    if (!next) return null
    await meta.put({ key: SYNC_META_KEY, libraryId: owner.libraryId, value: next })
    return next
  })
}

export async function writeSyncMeta(
  db: Dexie,
  owner: LibrarySession,
  patch: Partial<SyncMeta>,
): Promise<SyncMeta | null> {
  const tables = libraryTables(db)
  if (isReplica(db)) return null
  if (patch.lastSyncedAt === undefined)
    return db.transaction('rw', tables.meta, async () => writeSyncMetaInTx(db, owner, patch))
  return db.transaction('rw', ownershipTables(db), async () => {
    if ((await pullBarrier(db, await tables.outbox.toArray(), owner)) !== null) return null
    return writeSyncMetaInTx(db, owner, patch)
  })
}

type PullBarrier = 'blocked-owner' | 'blocked-unsettled' | 'blocked-conflict' | null

async function pullBarrier(
  db: Dexie,
  rows: readonly OutboxEntry[],
  owner: LibrarySession,
  conflicts?: readonly ConflictRecord[],
  incoming?: readonly Pick<SnapshotItem, 'type' | 'id'>[],
): Promise<PullBarrier> {
  const comparisons = conflicts ?? (await libraryTables(db).conflicts.toArray())
  const isolated = await readIsolatedKeys(db, owner, rows, comparisons, incoming)
  if (isolated.size > 0) return 'blocked-owner'
  if (strandedConflictKeys(rows, comparisons, isolated).size > 0) return 'blocked-conflict'
  return rows.some((row) => row.status !== 'failed' && row.attempts >= 1)
    ? 'blocked-unsettled'
    : null
}

export async function readPullBarrier(db: Dexie, owner: LibrarySession): Promise<PullBarrier> {
  const tables = libraryTables(db)
  return db.transaction('r', ownershipTables(db), async () => {
    if ((await readSyncMetaInTx(db, owner)) === null) return 'blocked-owner'
    return pullBarrier(db, await tables.outbox.toArray(), owner)
  })
}

function parentKeysOfBody(type: EntityType, body: Record<string, unknown>): string[] {
  switch (type) {
    case 'arrangement':
      return typeof body.songId === 'string' ? [entityKey('song', body.songId)] : []
    case 'setlistEntry':
      return typeof body.setlistId === 'string' ? [entityKey('setlist', body.setlistId)] : []
    case 'songTag': {
      const keys: string[] = []
      if (typeof body.songId === 'string') keys.push(entityKey('song', body.songId))
      if (typeof body.tagId === 'string') keys.push(entityKey('tag', body.tagId))
      return keys
    }
    case 'song':
    case 'setlist':
    case 'tag':
      return []
  }
}

type WireMutation = PushOperation['mutation']

function parseMutation(raw: unknown): WireMutation | null {
  const parsed = MutationSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function isolatedOperation(operation: PushOperation, keys: ReadonlySet<string>): boolean {
  const { entityType, entityId, mutation } = operation
  if (keys.has(entityKey(entityType, entityId))) return true
  // An isolated child may not have a trustworthy local parent link.
  if (mutation.op === 'delete' && isParentType(entityType)) {
    for (const key of keys) {
      if (entityType === 'song' && key.startsWith('arrangement:')) return true
      if (entityType === 'setlist' && key.startsWith('setlistEntry:')) return true
      if ((entityType === 'song' || entityType === 'tag') && key.startsWith('songTag:')) return true
    }
  }
  return false
}

/**
 * Atomically claims the next bounded push batch respecting strict head-op-only per entity,
 * parent/child staging barriers (AM13), open conflicts, failed entities, and discarded keys.
 */
export async function claimPushBatch(
  db: Dexie,
  owner: LibrarySession,
  now: number,
  maxOps: number = PUSH_MAX_OPERATIONS,
  maxBytes: number = PUSH_TARGET_PAYLOAD_BYTES,
): Promise<ClaimedPushOperation[]> {
  if (isReplica(db)) return []
  const tables = libraryTables(db)
  return db.transaction('rw', ownershipTables(db), async () => {
    const [rawOutbox, allConflicts, meta, arrangements, setlistEntries, songTags] =
      await Promise.all([
        tables.outbox.orderBy('seq').toArray(),
        tables.conflicts.toArray(),
        readSyncMetaInTx(db, owner),
        tables.arrangements.toArray(),
        tables.setlistEntries.toArray(),
        tables.songTags.toArray(),
      ])

    if (meta === null) return []
    const isolated = await readIsolatedKeys(db, owner, rawOutbox, allConflicts)
    // Recover interrupted sends without changing their idempotency or coalescing boundaries.
    const allOutbox: OutboxEntry[] = []
    for (const row of rawOutbox) {
      if (isolated.has(entityKey(row.entityType, row.entityId))) continue
      if (row.status === 'in-flight' && row.seq !== undefined) {
        await tables.outbox.update(row.seq, { status: 'pending' })
        allOutbox.push({ ...row, status: 'pending' })
      } else {
        allOutbox.push(row)
      }
    }

    const local = (row: { libraryId: string }) => ownsRecord(row, owner.libraryId)
    const arrById = new Map(arrangements.filter(local).map((r) => [r.id, r]))
    const entryById = new Map(setlistEntries.filter(local).map((r) => [r.id, r]))
    const songTagById = new Map(songTags.filter(local).map((r) => [r.id, r]))

    const parentKeysForEntry = (
      type: EntityType,
      id: string,
      mutation: WireMutation | null,
    ): string[] => {
      if (mutation !== null && mutation.op === 'put') {
        return parentKeysOfBody(type, mutation.body as Record<string, unknown>)
      }
      switch (type) {
        case 'arrangement': {
          const r = arrById.get(id)
          return r !== undefined ? [entityKey('song', r.songId)] : []
        }
        case 'setlistEntry': {
          const r = entryById.get(id)
          return r !== undefined ? [entityKey('setlist', r.setlistId)] : []
        }
        case 'songTag': {
          const r = songTagById.get(id)
          return r !== undefined ? [entityKey('song', r.songId), entityKey('tag', r.tagId)] : []
        }
        default:
          return []
      }
    }

    const openConflictKeys = new Set<string>()
    const parentsWithChildWork = new Set<string>()
    const unsettledParentCreates = new Set<string>()

    for (const conflict of allConflicts) {
      if (!local(conflict) || conflict.status !== 'open') continue
      if (isolated.has(entityKey(conflict.entityType, conflict.entityId))) continue
      openConflictKeys.add(entityKey(conflict.entityType, conflict.entityId))
      if (isEntityType(conflict.entityType)) {
        const body =
          typeof conflict.local === 'object' && conflict.local !== null
            ? (conflict.local as Record<string, unknown>)
            : null
        const pKeys =
          body !== null
            ? parentKeysOfBody(conflict.entityType, body)
            : parentKeysForEntry(conflict.entityType, conflict.entityId, null)
        for (const pk of pKeys) parentsWithChildWork.add(pk)
      }
    }

    const discardedKeys = new Set(meta.discardedKeys)
    const headByKey = new Map<string, OutboxEntry>()
    const blockedKeys = new Set<string>()

    for (const row of allOutbox) {
      const key = entityKey(row.entityType, row.entityId)
      if (!headByKey.has(key)) headByKey.set(key, row)
      if (row.status === 'failed') blockedKeys.add(key)

      if (isEntityType(row.entityType)) {
        const mut = parseMutation(row.mutation)
        if (mut?.op === 'put' && (typeof mut.body !== 'object' || mut.body === null)) {
          blockedKeys.add(key)
          continue
        }
        for (const pk of parentKeysForEntry(row.entityType, row.entityId, mut)) {
          parentsWithChildWork.add(pk)
        }
        if (
          isParentType(row.entityType) &&
          row.baseRevision === null &&
          mut !== null &&
          mut.op === 'put'
        ) {
          unsettledParentCreates.add(key)
        }
      }
    }

    interface Candidate {
      readonly row: OutboxEntry
      readonly seq: number
      readonly op: PushOperation
      readonly tier: number
    }
    const candidates: Candidate[] = []

    for (const [key, row] of headByKey) {
      if (row.seq === undefined) continue
      if (row.status !== 'pending') continue
      if (blockedKeys.has(key) || openConflictKeys.has(key) || discardedKeys.has(key)) continue
      if (!isEntityType(row.entityType)) continue
      const mutation = parseMutation(row.mutation)
      if (mutation === null) continue
      const op = {
        opId: row.opId,
        entityType: row.entityType,
        entityId: row.entityId,
        baseRevision: row.baseRevision,
        mutation,
      }
      if (isolatedOperation(op, isolated)) continue

      // AM13 parent-delete barrier (unsent deletes only; attempted ops replay for their receipt).
      if (
        row.attempts === 0 &&
        mutation.op === 'delete' &&
        isParentType(row.entityType) &&
        parentsWithChildWork.has(key)
      ) {
        continue
      }

      // AM13 child-put barrier (unsent puts only; attempted ops replay for their receipt).
      if (row.attempts === 0 && mutation.op === 'put' && !isParentType(row.entityType)) {
        const pKeys = parentKeysForEntry(row.entityType, row.entityId, mutation)
        const parentBlocked = pKeys.some(
          (pk) =>
            unsettledParentCreates.has(pk) ||
            openConflictKeys.has(pk) ||
            blockedKeys.has(pk) ||
            discardedKeys.has(pk),
        )
        if (parentBlocked) continue
      }

      // Ordering tiers: 0 = parent puts, 1 = child puts, 2 = child deletes, 3 = parent deletes.
      const tier =
        mutation.op === 'put'
          ? isParentType(row.entityType)
            ? 0
            : 1
          : isParentType(row.entityType)
            ? 3
            : 2

      candidates.push({ row, seq: row.seq, op, tier })
    }

    candidates.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.seq - b.seq))

    const claimed: ClaimedPushOperation[] = []
    let totalBytes = 128
    for (const candidate of candidates) {
      if (claimed.length >= maxOps) break
      const opBytes = utf8Bytes(JSON.stringify(candidate.op)) + 4
      if (claimed.length > 0 && totalBytes + opBytes > maxBytes) break
      totalBytes += opBytes
      await tables.outbox.update(candidate.seq, {
        status: 'in-flight',
        attempts: candidate.row.attempts + 1,
        lastAttemptAt: now,
      })
      claimed.push({
        seq: candidate.seq,
        operation: candidate.op,
        previousAttempts: candidate.row.attempts,
        previousAttemptAt: candidate.row.lastAttemptAt,
        claimedAt: now,
      })
    }
    return claimed
  })
}

function matchesClaim(
  row: OutboxEntry | undefined,
  owner: LibrarySession,
  claim: ClaimedPushOperation,
): row is OutboxEntry {
  const { operation } = claim
  if (
    row === undefined ||
    !ownsEntry(row, owner) ||
    row.status !== 'in-flight' ||
    row.seq !== claim.seq ||
    row.opId !== operation.opId ||
    row.entityType !== operation.entityType ||
    row.entityId !== operation.entityId ||
    row.baseRevision !== operation.baseRevision ||
    row.attempts !== claim.previousAttempts + 1 ||
    row.lastAttemptAt !== claim.claimedAt
  )
    return false
  const mutation = parseMutation(row.mutation)
  return mutation !== null && JSON.stringify(mutation) === JSON.stringify(operation.mutation)
}

/** A retry must still be the same batch, including references that became ambiguous while asleep. */
export async function checkPushReplay(
  db: Dexie,
  owner: LibrarySession,
  claimed: readonly ClaimedPushOperation[],
): Promise<'ok' | 'stale' | 'blocked-owner'> {
  if (isReplica(db)) return 'blocked-owner'
  const tables = libraryTables(db)
  return db.transaction('r', ownershipTables(db), async () => {
    if ((await readSyncMetaInTx(db, owner)) === null) return 'blocked-owner'
    const rows = await tables.outbox.toArray()
    const isolated = await readIsolatedKeys(db, owner, rows)
    const bySeq = new Map(rows.map((row) => [row.seq, row]))
    let stale = false
    for (const claim of claimed) {
      const row = bySeq.get(claim.seq)
      if (
        isolatedOperation(claim.operation, isolated) ||
        (row !== undefined && !ownsEntry(row, owner))
      )
        return 'blocked-owner'
      if (!matchesClaim(row, owner, claim)) stale = true
    }
    if (stale && isolated.size > 0) return 'blocked-owner'
    return stale ? 'stale' : 'ok'
  })
}

/** Only a known cancellation before dispatch may restore an unattempted edit. */
export async function releasePushBatch(
  db: Dexie,
  owner: LibrarySession,
  claimed: readonly ClaimedPushOperation[],
  mode: 'retryable' | 'failed' | 'unsent' = 'retryable',
): Promise<void> {
  if (isReplica(db) || claimed.length === 0) return
  const tables = libraryTables(db)
  await db.transaction('rw', ownershipTables(db), async () => {
    if ((await readSyncMetaInTx(db, owner)) === null) return
    const isolated = await readIsolatedKeys(db, owner)
    for (const claim of claimed) {
      const row = await tables.outbox.get(claim.seq)
      if (!matchesClaim(row, owner, claim) || isolated.has(entityKey(row.entityType, row.entityId)))
        continue
      if (mode === 'failed') {
        await tables.outbox.update(claim.seq, {
          status: 'failed',
          lastErrorCode: 'VALIDATION_FAILED',
        })
        continue
      }
      // A concurrent writer can already have queued the next edit. Never make the head
      // coalescible again in front of it; replay that head under its original identity.
      const restore =
        mode === 'unsent' &&
        claim.previousAttempts === 0 &&
        (await tables.outbox
          .where('[entityType+entityId]')
          .equals([row.entityType, row.entityId])
          .count()) === 1
      await tables.outbox.update(claim.seq, {
        status: 'pending',
        ...(restore ? { attempts: 0, lastAttemptAt: claim.previousAttemptAt } : {}),
      })
    }
  })
}

async function touchParentSongIfNeeded(
  db: Dexie,
  type: EntityType,
  record: RecordOfType[EntityType],
  now: number,
): Promise<void> {
  const tables = libraryTables(db)
  if (type === 'tag') {
    const links = await tables.songTags.where('tagId').equals(record.id).toArray()
    const touched = new Set<string>()
    for (const link of links) {
      if (
        !ownsRecord(link, record.libraryId) ||
        link.deletedAt !== null ||
        touched.has(link.songId)
      )
        continue
      touched.add(link.songId)
      const song = await tables.songs.get(link.songId)
      if (song?.deletedAt !== null || !ownsRecord(song, record.libraryId)) continue
      await tables.songs.put({
        ...song,
        touchRev: touchRevOf(song) + 1,
        touchedAt: Math.max(song.touchedAt ?? song.updatedAt, now),
      })
    }
    return
  }
  if (type !== 'arrangement' && type !== 'songTag') return
  const songId = (record as ArrangementRecord | SongTagRecord).songId
  const song = await tables.songs.get(songId)
  if (song?.deletedAt !== null || !ownsRecord(song, record.libraryId)) return
  await tables.songs.put({
    ...song,
    touchRev: touchRevOf(song) + 1,
    touchedAt: Math.max(song.touchedAt ?? song.updatedAt, now),
  })
}

async function rebaseUnsentFollowUps(
  outbox: Table<OutboxEntry, number>,
  owner: LibrarySession,
  type: EntityType,
  entityId: string,
  newRevision: number | null,
  expectedOldBase?: number | null,
): Promise<void> {
  const rows = await outbox.where('[entityType+entityId]').equals([type, entityId]).toArray()
  for (const row of rows) {
    if (row.seq === undefined || !ownsEntry(row, owner)) continue
    // AM8: rebase ONLY strictly unsent follow-ups (status === 'pending' && attempts === 0).
    if (row.status === 'pending' && row.attempts === 0) {
      if (expectedOldBase !== undefined && row.baseRevision !== expectedOldBase) continue
      await outbox.update(row.seq, { baseRevision: newRevision })
    }
  }
}

async function upsertOpenConflict(
  conflicts: Table<ConflictRecord, string>,
  params: {
    readonly libraryId: string
    readonly entityType: EntityType
    readonly entityId: string
    readonly baseRevision: number | null
    readonly local: unknown
    readonly remote: unknown
    readonly localDeleted: boolean
    readonly remoteDeleted: boolean
    readonly remoteRevision: number | null
    readonly remoteUpdatedAt: number
    readonly remoteDeletedAt: number | null
    readonly localUpdatedAt: number
    readonly conflictReason: ConflictReason
    readonly now: number
    readonly newId: () => string
  },
): Promise<void> {
  const existing = await conflicts
    .where('[entityType+entityId]')
    .equals([params.entityType, params.entityId])
    .filter((c) => c.libraryId === params.libraryId && c.status === 'open')
    .first()
  if (existing !== undefined) {
    await conflicts.put({
      ...existing,
      local: params.local,
      remote: params.remote,
      localDeleted: params.localDeleted,
      remoteDeleted: params.remoteDeleted,
      remoteRevision: params.remoteRevision,
      remoteUpdatedAt: params.remoteUpdatedAt,
      remoteDeletedAt: params.remoteDeletedAt,
      localUpdatedAt: params.localUpdatedAt,
      conflictReason: params.conflictReason,
    })
    return
  }
  await conflicts.put({
    id: params.newId(),
    libraryId: params.libraryId,
    entityType: params.entityType,
    entityId: params.entityId,
    status: 'open',
    baseRevision: params.baseRevision,
    local: params.local,
    remote: params.remote,
    createdAt: params.now,
    localDeleted: params.localDeleted,
    remoteDeleted: params.remoteDeleted,
    remoteRevision: params.remoteRevision,
    remoteUpdatedAt: params.remoteUpdatedAt,
    remoteDeletedAt: params.remoteDeletedAt,
    localUpdatedAt: params.localUpdatedAt,
    conflictReason: params.conflictReason,
  })
}

function parseServerBody(
  type: EntityType,
  json: string,
): EntityBody<EntityType> | 'blocked-owner' | null {
  try {
    const raw: unknown = JSON.parse(json)
    if (!portableBody(raw)) return 'blocked-owner'
    const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** A typed refusal commits the transaction, so check the entire batch before its first write. */
function parseIncoming<T extends SnapshotItem>(items: readonly T[]) {
  const checked: { item: T; parsedBody: EntityBody<EntityType> }[] = []
  for (const item of items) {
    const parsedBody = parseServerBody(item.type, item.data)
    if (parsedBody === 'blocked-owner') return null
    if (parsedBody === null) return 'invalid-remote' as const
    checked.push({ item, parsedBody })
  }
  return checked
}

/**
 * Applies push receipts atomically in ONE Dexie transaction (AM2, AM3, AM8, Sol #4, Opus NB #3/#12).
 * - Validates every receipt strictly against the claimed batch
 *   (`opId`, `entityType`, `entityId`, no duplicates) and verifies `(seq, opId, entity, in-flight)`
 *   in Dexie before touching any row.
 * - Never bumps `localRev` on accepted receipts so `ChartEditorView` autosave never falsely pauses.
 * - Includes post-pruning identical-content convergence fallback on conflict receipts (`attempts >= 1`).
 */
export async function applyPushReceipts(
  db: Dexie,
  owner: LibrarySession,
  receipts: readonly PushReceipt[],
  now: number,
  claimed: readonly ClaimedPushOperation[],
  newId: () => string = () => crypto.randomUUID(),
): Promise<{
  readonly acceptedCount: number
  readonly conflictCount: number
  readonly rejectedCount: number
  readonly invalidBatch: boolean
  readonly staleClaim?: true
  readonly hasPending: boolean
}> {
  const { libraryId } = owner
  const invalid = {
    acceptedCount: 0,
    conflictCount: 0,
    rejectedCount: 0,
    invalidBatch: true,
    hasPending: false,
  }
  const remaining = new Map(claimed.map((claim) => [claim.operation.opId, claim]))
  if (isReplica(db) || remaining.size !== claimed.length || receipts.length !== claimed.length)
    return invalid

  const tables = libraryTables(db)
  const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))
  return db.transaction(
    'rw',
    [...entityTables, tables.outbox, tables.conflicts, tables.meta],
    async () => {
      let acceptedCount = 0
      let conflictCount = 0
      let rejectedCount = 0
      if ((await readSyncMetaInTx(db, owner)) === null) return invalid
      const rows = await tables.outbox.toArray()
      const isolated = await readIsolatedKeys(db, owner, rows)
      const bySeq = new Map(rows.map((row) => [row.seq, row]))
      const verified = []
      let stale = false
      for (const receipt of receipts) {
        if (isolated.has(entityKey(receipt.entityType, receipt.entityId))) return invalid
        const claim = remaining.get(receipt.opId)
        if (
          claim === undefined ||
          claim.operation.entityType !== receipt.entityType ||
          claim.operation.entityId !== receipt.entityId
        )
          return invalid
        remaining.delete(receipt.opId)
        const entry = bySeq.get(claim.seq)
        const type = receipt.entityType
        const remoteBody =
          receipt.status === 'conflict' ? parseServerBody(type, receipt.serverData) : null
        if (
          remoteBody === 'blocked-owner' ||
          (receipt.status === 'conflict' && remoteBody === null)
        )
          return invalid
        const entityTable = db.table<RecordOfType[typeof type], string>(TABLE_OF[type])
        const liveRecord = await entityTable.get(receipt.entityId)
        if (liveRecord !== undefined && !ownsRecord(liveRecord, libraryId)) return invalid
        if (!matchesClaim(entry, owner, claim)) {
          stale = true
          continue
        }
        verified.push({
          receipt,
          remoteBody,
          entry: { ...entry, seq: claim.seq },
          type,
          entityTable,
          liveRecord,
        })
      }

      // A local resolution may supersede a claim during HTTP. Still check the entire batch
      // for identity failures before distinguishing this from an unsafe receipt.
      if (stale) return isolated.size > 0 ? invalid : { ...invalid, staleClaim: true as const }

      // A legacy unlink receipt retires the queue row before the next pull. Keep
      // its high water across offline reopen; replicas already use intent.tagSeq.
      let through = 0n
      for (const { receipt, remoteBody, entry, type, entityTable, liveRecord } of verified) {
        if (receipt.status === 'accepted' || receipt.status === 'already-applied') {
          if (
            (type === 'tag' || type === 'songTag') &&
            receipt.deletedAt !== null &&
            receipt.seq !== null &&
            BigInt(receipt.seq) > through
          ) {
            through = BigInt(receipt.seq)
          }
          await tables.outbox.delete(entry.seq)
          if (liveRecord !== undefined && receipt.revision !== null) {
            // AM3: update revision ONLY without bumping localRev.
            await entityTable.put({
              ...liveRecord,
              revision: receipt.revision,
            })
          }
          await rebaseUnsentFollowUps(
            tables.outbox,
            owner,
            type,
            receipt.entityId,
            receipt.revision,
            entry.baseRevision,
          )
          acceptedCount += 1
          continue
        }

        if (receipt.status === 'conflict') {
          const mut = parseMutation(entry.mutation)

          // AM2/Sol #4 post-pruning identical-content fallback: if our attempted `put` matches the
          // live server body identically after applied_operations pruning, converge cleanly!
          if (
            entry.attempts >= 1 &&
            receipt.conflictReason === 'revision-mismatch' &&
            receipt.serverDeletedAt === null &&
            receipt.serverRevision !== null &&
            remoteBody !== null &&
            mut?.op === 'put' &&
            bodiesMatchNormalized(type, mut.body, remoteBody)
          ) {
            await tables.outbox.delete(entry.seq)
            if (liveRecord !== undefined) {
              await entityTable.put({
                ...liveRecord,
                revision: receipt.serverRevision,
              })
            }
            await rebaseUnsentFollowUps(
              tables.outbox,
              owner,
              type,
              receipt.entityId,
              receipt.serverRevision,
              entry.baseRevision,
            )
            acceptedCount += 1
            continue
          }

          await tables.outbox.update(entry.seq, {
            status: 'failed',
            lastErrorCode: 'CONFLICT',
          })
          const localDeleted =
            liveRecord !== undefined ? liveRecord.deletedAt !== null : mut?.op === 'delete'
          const localBody =
            liveRecord !== undefined
              ? bodyOf(type, liveRecord as never)
              : mut?.op === 'put'
                ? mut.body
                : remoteBody
          if (remoteBody !== null && localBody !== null) {
            await upsertOpenConflict(tables.conflicts, {
              libraryId,
              entityType: type,
              entityId: receipt.entityId,
              baseRevision: entry.baseRevision,
              local: localBody,
              remote: remoteBody,
              localDeleted,
              remoteDeleted: receipt.serverDeletedAt !== null,
              remoteRevision: receipt.serverRevision,
              remoteUpdatedAt: receipt.serverUpdatedAt,
              remoteDeletedAt: receipt.serverDeletedAt,
              localUpdatedAt: liveRecord?.updatedAt ?? now,
              conflictReason: receipt.conflictReason,
              now,
              newId,
            })
          }
          conflictCount += 1
          continue
        }

        // Rejected (`VALIDATION_FAILED` / `NOT_FOUND` / `UNPROCESSABLE_ENTITY`)
        await tables.outbox.update(entry.seq, {
          status: 'failed',
          lastErrorCode: receipt.code,
        })
        rejectedCount += 1
      }

      if (through > 0n) {
        const prior = await tables.meta.get('tag-delete-through')
        if (prior && (!ownsRecord(prior, libraryId) || typeof prior.value !== 'string'))
          throw new Error('Invalid tag receipt boundary')
        if (!prior || BigInt(String(prior.value)) < through)
          await tables.meta.put({ key: 'tag-delete-through', libraryId, value: String(through) })
      }
      // Settlement only removes or fails the claimed heads and rebases pending follow-ups.
      const settled = new Set(claimed.map((claim) => claim.seq))
      const hasPending = rows.some(
        (row) =>
          row.status !== 'failed' &&
          row.seq !== undefined &&
          !settled.has(row.seq) &&
          !isolated.has(entityKey(row.entityType, row.entityId)),
      )
      return { acceptedCount, conflictCount, rejectedCount, invalidBatch: false, hasPending }
    },
  )
}

function bodiesMatchNormalized(
  type: EntityType,
  localMutationBody: unknown,
  remoteParsedBody: EntityBody<EntityType>,
): boolean {
  const parsedLocal = ENTITY_BODY_SCHEMAS[type].safeParse(localMutationBody)
  if (!parsedLocal.success) return false
  return JSON.stringify(parsedLocal.data) === JSON.stringify(remoteParsedBody)
}

function buildRemoteRecord<T extends EntityType>(
  type: T,
  body: EntityBody<T>,
  existing: RecordOfType[T] | undefined,
  envelope: {
    readonly id: string
    readonly libraryId: string
    readonly revision: number
    readonly updatedAt: number
    readonly deletedAt: number | null
  },
): RecordOfType[T] {
  const base = recordOf(type, body, envelope)
  const localRev = existing === undefined ? 1 : localRevOf(existing) + 1
  if (type === 'song') {
    const existingSong = existing as SongRecord | undefined
    return {
      ...base,
      localRev,
      touchRev: existingSong === undefined ? 1 : touchRevOf(existingSong) + 1,
      touchedAt: Math.max(existingSong?.touchedAt ?? 0, envelope.updatedAt),
    }
  }
  return { ...base, localRev }
}

/**
 * Computes parent entity keys (`song:<id>`, `setlist:<id>`, `tag:<id>`) that currently have
 * dependent local child work (outbox rows, open conflicts, or unsynced live children) so remote
 * parent tombstones never silently orphan or hide child work (AM10, Sol #2, Opus NB #1).
 */
async function parentsWithDependentWorkInTx(
  db: Dexie,
  libraryId: string,
  allOutbox: readonly OutboxEntry[],
  allConflicts: readonly ConflictRecord[],
): Promise<Set<string>> {
  const tables = libraryTables(db)
  const [arrangements, setlistEntries, songTags] = await Promise.all([
    tables.arrangements.toArray(),
    tables.setlistEntries.toArray(),
    tables.songTags.toArray(),
  ])
  const local = (row: { libraryId: string }) => ownsRecord(row, libraryId)
  const arrById = new Map(arrangements.filter(local).map((r) => [r.id, r]))
  const entryById = new Map(setlistEntries.filter(local).map((r) => [r.id, r]))
  const songTagById = new Map(songTags.filter(local).map((r) => [r.id, r]))

  const parents = new Set<string>()
  const addChildParents = (type: string, id: string, rawBody?: unknown): void => {
    if (typeof rawBody === 'object' && rawBody !== null && isEntityType(type)) {
      for (const pk of parentKeysOfBody(type, rawBody as Record<string, unknown>)) parents.add(pk)
    }
    if (type === 'arrangement') {
      const r = arrById.get(id)
      if (r !== undefined) parents.add(entityKey('song', r.songId))
    } else if (type === 'setlistEntry') {
      const r = entryById.get(id)
      if (r !== undefined) parents.add(entityKey('setlist', r.setlistId))
    } else if (type === 'songTag') {
      const r = songTagById.get(id)
      if (r !== undefined) {
        parents.add(entityKey('song', r.songId))
        parents.add(entityKey('tag', r.tagId))
      }
    }
  }

  for (const row of allOutbox) {
    if (row.libraryId !== libraryId) continue
    const mut = parseMutation(row.mutation)
    // Only live child edits/creates protect a remotely deleted parent; tombstoned child deletes do not (Opus R2 NB #3).
    if (mut?.op === 'delete') continue
    addChildParents(row.entityType, row.entityId, mut?.op === 'put' ? mut.body : undefined)
  }
  for (const conflict of allConflicts) {
    if (conflict.libraryId !== libraryId || conflict.status !== 'open') continue
    if (conflict.localDeleted === true) continue
    addChildParents(conflict.entityType, conflict.entityId, conflict.local)
  }
  for (const r of arrangements) {
    if (local(r) && r.deletedAt === null && r.revision === null) {
      parents.add(entityKey('song', r.songId))
    }
  }
  for (const r of setlistEntries) {
    if (local(r) && r.deletedAt === null && r.revision === null) {
      parents.add(entityKey('setlist', r.setlistId))
    }
  }
  for (const r of songTags) {
    if (local(r) && r.deletedAt === null && r.revision === null) {
      parents.add(entityKey('song', r.songId))
      parents.add(entityKey('tag', r.tagId))
    }
  }
  return parents
}

/**
 * Applies one incremental `/api/sync/changes` page atomically in ONE Dexie transaction (AM2, AM8, AM10).
 * Refuses with `blocked-unsettled` if any non-failed outbox row has `attempts >= 1`.
 */
export async function applyPullPage(
  db: Dexie,
  owner: LibrarySession,
  page: ChangesResponse,
  now: number,
  newId: () => string = () => crypto.randomUUID(),
): Promise<PullApplyResult> {
  if (isReplica(db))
    return { kind: 'blocked-owner', appliedCount: 0, conflictCount: 0, rebasedCount: 0 }
  const { libraryId } = owner
  const tables = libraryTables(db)
  const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))

  return db.transaction(
    'rw',
    [...entityTables, tables.outbox, tables.conflicts, tables.meta],
    async () => {
      const [allOutbox, allConflicts, meta] = await Promise.all([
        tables.outbox.orderBy('seq').toArray(),
        tables.conflicts.toArray(),
        readSyncMetaInTx(db, owner),
      ])

      const barrier = await pullBarrier(db, allOutbox, owner, allConflicts, page.items)
      const incoming =
        meta !== null && page.libraryId === libraryId && barrier === null
          ? parseIncoming(page.items)
          : null
      if (meta === null || incoming === null || incoming === 'invalid-remote') {
        return {
          kind: barrier ?? (incoming === 'invalid-remote' ? 'invalid-remote' : 'blocked-owner'),
          appliedCount: 0,
          conflictCount: 0,
          rebasedCount: 0,
        }
      }

      const parentsWithChildWork = await parentsWithDependentWorkInTx(
        db,
        libraryId,
        allOutbox,
        allConflicts,
      )
      const discarded = new Set(meta.discardedKeys)
      const outboxByKey = new Map<string, OutboxEntry[]>()
      for (const row of allOutbox) {
        const key = entityKey(row.entityType, row.entityId)
        const list = outboxByKey.get(key)
        if (list === undefined) outboxByKey.set(key, [row])
        else list.push(row)
      }
      const openConflictByKey = new Map<string, ConflictRecord>()
      for (const conflict of allConflicts) {
        if (conflict.libraryId === libraryId && conflict.status === 'open') {
          openConflictByKey.set(entityKey(conflict.entityType, conflict.entityId), conflict)
        }
      }

      let appliedCount = 0
      let conflictCount = 0
      let rebasedCount = 0

      for (const { item, parsedBody } of incoming) {
        const type = item.type
        const key = entityKey(type, item.id)
        const entityTable = db.table<RecordOfType[typeof type], string>(TABLE_OF[type])
        const existing = await entityTable.get(item.id)
        const rows = outboxByKey.get(key) ?? []
        const openConflict = openConflictByKey.get(key)
        const wasDiscarded = discarded.has(key)

        // Post-discard newer local edit (AM9/AM13, Sol #3): keep newer local body and rebase!
        if (wasDiscarded && rows.length > 0) {
          discarded.delete(key)
          if (item.changeType === 'upsert') {
            if (existing !== undefined) {
              await entityTable.put({ ...existing, revision: item.revision })
            }
            await rebaseUnsentFollowUps(tables.outbox, owner, type, item.id, item.revision)
            appliedCount += 1
            rebasedCount += 1
            continue
          }
          // Discarded key was deleted remotely while a newer edit exists locally -> preserve as conflict!
          const head = rows[0]
          const headMut = head !== undefined ? parseMutation(head.mutation) : null
          if (head?.seq !== undefined && head.status !== 'failed') {
            await tables.outbox.update(head.seq, { status: 'failed', lastErrorCode: 'CONFLICT' })
          }
          const localBody =
            existing !== undefined
              ? bodyOf(type, existing as never)
              : headMut?.op === 'put'
                ? headMut.body
                : parsedBody
          await upsertOpenConflict(tables.conflicts, {
            libraryId,
            entityType: type,
            entityId: item.id,
            baseRevision: head?.baseRevision ?? null,
            local: localBody,
            remote: parsedBody,
            localDeleted:
              existing !== undefined ? existing.deletedAt !== null : headMut?.op === 'delete',
            remoteDeleted: true,
            remoteRevision: item.revision,
            remoteUpdatedAt: item.updatedAt,
            remoteDeletedAt: item.deletedAt,
            localUpdatedAt: existing?.updatedAt ?? now,
            conflictReason: 'deleted',
            now,
            newId,
          })
          conflictCount += 1
          continue
        }

        // Clean or discarded-with-no-newer-edit entity:
        if (rows.length === 0 && openConflict === undefined) {
          // AM10 parent-delete child guard (Sol #2): never silently tombstone a parent with child work!
          if (
            item.changeType === 'delete' &&
            isParentType(type) &&
            parentsWithChildWork.has(key) &&
            existing !== undefined &&
            existing.deletedAt === null
          ) {
            discarded.delete(key)
            await upsertOpenConflict(tables.conflicts, {
              libraryId,
              entityType: type,
              entityId: item.id,
              baseRevision: existing.revision,
              local: bodyOf(type, existing as never),
              remote: parsedBody,
              localDeleted: false,
              remoteDeleted: true,
              remoteRevision: item.revision,
              remoteUpdatedAt: item.updatedAt,
              remoteDeletedAt: item.deletedAt,
              localUpdatedAt: existing.updatedAt,
              conflictReason: 'deleted',
              now,
              newId,
            })
            conflictCount += 1
            continue
          }

          const next = buildRemoteRecord(type, parsedBody as never, existing, {
            id: item.id,
            libraryId,
            revision: item.revision,
            updatedAt: item.updatedAt,
            deletedAt: item.deletedAt,
          })
          await entityTable.put(next)
          await touchParentSongIfNeeded(db, type, next, item.updatedAt)
          discarded.delete(key)
          appliedCount += 1
          continue
        }

        const head = rows[0]
        const headMut = head !== undefined ? parseMutation(head.mutation) : null

        // Sol #4: Echo match ONLY on exact `lastOpId` (never silently clear deletes without matching `lastOpId`)
        // or post-pruning identical `put` content when `lastOpId === null`.
        const headSeq = head?.seq
        const isEcho =
          head !== undefined &&
          head.status !== 'failed' &&
          ((item.lastOpId !== null && head.opId === item.lastOpId) ||
            (item.lastOpId === null &&
              headMut !== null &&
              headMut.op === 'put' &&
              item.changeType === 'upsert' &&
              bodiesMatchNormalized(type, headMut.body, parsedBody)))

        if (isEcho && headSeq !== undefined) {
          await tables.outbox.delete(headSeq)
          if (existing !== undefined) {
            await entityTable.put({
              ...existing,
              revision: item.revision,
              ...(item.changeType === 'delete' ? { deletedAt: item.deletedAt } : {}),
            })
          }
          await rebaseUnsentFollowUps(
            tables.outbox,
            owner,
            type,
            item.id,
            item.revision,
            head.baseRevision,
          )
          appliedCount += 1
          continue
        }

        // Local pending delete without matching `lastOpId`: keep queued so push confirms explicit receipt (Sol #4).
        if (
          openConflict === undefined &&
          head !== undefined &&
          head.status === 'pending' &&
          headMut?.op === 'delete' &&
          item.changeType === 'delete'
        ) {
          continue
        }

        // Sol R4 (AGENTS.md §Local Data Integrity): Never delete outbox rows without a receipt or
        // explicit user resolution — update an open `localDeleted` conflict to `remoteDeleted: true`
        // so the user finishes clearing it explicitly with Keep Deleted (preventing orphan restore).
        if (
          openConflict !== undefined &&
          openConflict.localDeleted === true &&
          item.changeType === 'delete'
        ) {
          await tables.conflicts.put({
            ...openConflict,
            remote: parsedBody,
            remoteDeleted: true,
            remoteRevision: item.revision,
            remoteUpdatedAt: item.updatedAt,
            remoteDeletedAt: item.deletedAt,
            conflictReason: 'deleted',
          })
          conflictCount += 1
          continue
        }

        // Already identical base revision (e.g. pull echoes our already-accepted revision before local edit).
        if (
          openConflict === undefined &&
          head !== undefined &&
          head.status === 'pending' &&
          head.baseRevision === item.revision &&
          item.changeType === 'upsert'
        ) {
          continue
        }

        // Genuine divergence between remote change and local work: never overwrite local work!
        if (head?.seq !== undefined && head.status !== 'failed') {
          await tables.outbox.update(head.seq, {
            status: 'failed',
            lastErrorCode: 'CONFLICT',
          })
        }
        const localDeleted =
          existing !== undefined ? existing.deletedAt !== null : headMut?.op === 'delete'
        const localBody =
          existing !== undefined
            ? bodyOf(type, existing as never)
            : headMut?.op === 'put'
              ? headMut.body
              : parsedBody
        await upsertOpenConflict(tables.conflicts, {
          libraryId,
          entityType: type,
          entityId: item.id,
          baseRevision: head?.baseRevision ?? openConflict?.baseRevision ?? null,
          local: localBody,
          remote: parsedBody,
          localDeleted,
          remoteDeleted: item.changeType === 'delete',
          remoteRevision: item.revision,
          remoteUpdatedAt: item.updatedAt,
          remoteDeletedAt: item.deletedAt,
          localUpdatedAt: existing?.updatedAt ?? now,
          conflictReason: item.changeType === 'delete' ? 'deleted' : 'revision-mismatch',
          now,
          newId,
        })
        conflictCount += 1
      }

      await writeSyncMetaInTx(db, owner, {
        cursor: page.cursor,
        pullIncomplete: page.hasMore,
        discardedKeys: [...discarded],
        resyncRequired: false,
      })

      return { kind: 'ok', appliedCount, conflictCount, rebasedCount }
    },
  )
}

/**
 * Computes a deterministic child-state token for a parent entity (`song`, `setlist`, `tag`) inside
 * an active Dexie transaction so parent conflict resolution detects any sibling-tab child edits,
 * outbox rows, or child conflicts that appeared after the user started reviewing (Sol R2 #2).
 */
export async function computeDependentFingerprintInTx(
  db: Transaction,
  owner: LibrarySession,
  parentType: EntityType,
  parentId: string,
  isolated: ReadonlySet<string>,
): Promise<string> {
  if (!isParentType(parentType)) return ''
  const tables = {
    arrangements: db.table<ArrangementRecord, string>('arrangements'),
    setlistEntries: db.table<SetlistEntryRecord, string>('setlistEntries'),
    songTags: db.table<SongTagRecord, string>('songTags'),
    outbox: db.table<OutboxEntry, number>('outbox'),
    conflicts: db.table<ConflictRecord, string>('conflicts'),
  }
  const children: Array<{
    readonly type: EntityType
    readonly id: string
    readonly rev: number
    readonly del: boolean
  }> = []

  if (parentType === 'song') {
    const [arrs, links] = await Promise.all([
      tables.arrangements.where('songId').equals(parentId).toArray(),
      tables.songTags.where('songId').equals(parentId).toArray(),
    ])
    for (const a of arrs) {
      if (!ownsRecord(a, owner.libraryId)) continue
      children.push({
        type: 'arrangement',
        id: a.id,
        rev: localRevOf(a),
        del: a.deletedAt !== null,
      })
    }
    for (const l of links) {
      if (!ownsRecord(l, owner.libraryId)) continue
      children.push({ type: 'songTag', id: l.id, rev: localRevOf(l), del: l.deletedAt !== null })
    }
  } else if (parentType === 'setlist') {
    const entries = await tables.setlistEntries.where('setlistId').equals(parentId).toArray()
    for (const e of entries) {
      if (!ownsRecord(e, owner.libraryId)) continue
      children.push({
        type: 'setlistEntry',
        id: e.id,
        rev: localRevOf(e),
        del: e.deletedAt !== null,
      })
    }
  } else {
    const links = await tables.songTags.where('tagId').equals(parentId).toArray()
    for (const l of links) {
      if (!ownsRecord(l, owner.libraryId)) continue
      children.push({ type: 'songTag', id: l.id, rev: localRevOf(l), del: l.deletedAt !== null })
    }
  }

  children.sort((a, b) =>
    a.type !== b.type ? a.type.localeCompare(b.type) : a.id.localeCompare(b.id),
  )

  const parts: string[] = []
  for (const child of children) {
    if (isolated.has(entityKey(child.type, child.id))) continue
    const [outboxRows, conflictRows] = await Promise.all([
      tables.outbox.where('[entityType+entityId]').equals([child.type, child.id]).toArray(),
      tables.conflicts.where('[entityType+entityId]').equals([child.type, child.id]).toArray(),
    ])
    const outboxSig = outboxRows
      .map((r) => `${r.opId}:${r.status}`)
      .sort()
      .join(',')
    const conflictSig = conflictRows
      .filter((c) => c.libraryId === owner.libraryId && c.status === 'open')
      .map((c) => `${c.id}:${String(c.remoteRevision ?? '')}:${String(c.remoteDeleted ?? false)}`)
      .sort()
      .join(',')
    parts.push(
      `${child.type}:${child.id}:${child.rev}:${child.del ? '1' : '0'}:${outboxSig}:${conflictSig}`,
    )
  }
  return parts.join('|')
}

/** Consent covers exactly the work the discard can erase, not just the failed head. */
export async function discardFingerprintInTx(
  transaction: Transaction,
  owner: LibrarySession,
  entry: OutboxEntry,
  isolated: ReadonlySet<string>,
): Promise<string> {
  const { entityType: type, entityId: id } = entry
  if (!isEntityType(type) || isolated.has(entityKey(type, id))) throw new ResolutionChanged()
  const [record, queue, conflicts] = await Promise.all([
    transaction.table<RecordOfType[typeof type], string>(TABLE_OF[type]).get(id),
    transaction
      .table<OutboxEntry, number>('outbox')
      .where('[entityType+entityId]')
      .equals([type, id])
      .toArray(),
    transaction
      .table<ConflictRecord, string>('conflicts')
      .where('[entityType+entityId]')
      .equals([type, id])
      .toArray(),
  ])
  const children =
    entry.baseRevision === null
      ? await computeDependentFingerprintInTx(transaction, owner, type, id, isolated)
      : ''
  return JSON.stringify([
    type,
    id,
    record && [localRevOf(record), record.revision, record.deletedAt],
    queue.map((row) => [
      row.seq,
      row.opId,
      row.status,
      row.baseRevision,
      row.attempts,
      row.lastErrorCode,
    ]),
    conflicts
      .filter((row) => row.status === 'open')
      .map((row) => [row.id, row.remoteRevision, row.remoteDeleted, row.localUpdatedAt]),
    children,
  ])
}

/**
 * Non-destructive full-snapshot reconciliation for `410 CURSOR_EXPIRED`, `Discard` reload, or
 * `resyncRequired` (AM2, AM8, AM9, AM10, AM13). Preserves all local pending/failed outbox work,
 * post-discard edits, parent/child integrity, and open conflicts.
 */
export async function reconcileFullSnapshot(
  db: Dexie,
  owner: LibrarySession,
  items: readonly SnapshotItem[],
  snapshotCursor: string,
  now: number,
  newId: () => string = () => crypto.randomUUID(),
): Promise<ReconcileResult> {
  if (isReplica(db))
    return { kind: 'blocked-owner', appliedCount: 0, conflictCount: 0, rebasedCount: 0 }
  const { libraryId } = owner
  const tables = libraryTables(db)
  const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))

  return db.transaction(
    'rw',
    [...entityTables, tables.outbox, tables.conflicts, tables.meta],
    async () => {
      const [allOutbox, allConflicts, meta] = await Promise.all([
        tables.outbox.orderBy('seq').toArray(),
        tables.conflicts.toArray(),
        readSyncMetaInTx(db, owner),
      ])

      const barrier = await pullBarrier(db, allOutbox, owner, allConflicts, items)
      const incoming = meta !== null && barrier === null ? parseIncoming(items) : null
      if (meta === null || incoming === null || incoming === 'invalid-remote') {
        return {
          kind: barrier ?? (incoming === 'invalid-remote' ? 'invalid-remote' : 'blocked-owner'),
          appliedCount: 0,
          conflictCount: 0,
          rebasedCount: 0,
        }
      }

      const parentsWithChildWork = await parentsWithDependentWorkInTx(
        db,
        libraryId,
        allOutbox,
        allConflicts,
      )
      const discarded = new Set(meta.discardedKeys)
      const outboxByKey = new Map<string, OutboxEntry[]>()
      for (const row of allOutbox) {
        const key = entityKey(row.entityType, row.entityId)
        const list = outboxByKey.get(key)
        if (list === undefined) outboxByKey.set(key, [row])
        else list.push(row)
      }
      const openConflictByKey = new Map<string, ConflictRecord>()
      for (const conflict of allConflicts) {
        if (conflict.libraryId === libraryId && conflict.status === 'open') {
          openConflictByKey.set(entityKey(conflict.entityType, conflict.entityId), conflict)
        }
      }

      const remoteByKey = new Map<string, SnapshotItem>()
      for (const item of items) {
        remoteByKey.set(entityKey(item.type, item.id), item)
      }

      let appliedCount = 0
      let conflictCount = 0
      let rebasedCount = 0

      // 1. Reconcile all live remote items.
      for (const { item, parsedBody } of incoming) {
        const type = item.type
        const key = entityKey(type, item.id)
        const entityTable = db.table<RecordOfType[typeof type], string>(TABLE_OF[type])
        const existing = await entityTable.get(item.id)
        const rows = outboxByKey.get(key) ?? []
        const openConflict = openConflictByKey.get(key)
        const wasDiscarded = discarded.has(key)

        // Sol #3 (AM9/AM13): If user saved a NEW edit after Discard, preserve local body & rebase!
        if (wasDiscarded && rows.length > 0) {
          if (existing !== undefined) {
            await entityTable.put({ ...existing, revision: item.revision })
          }
          await rebaseUnsentFollowUps(tables.outbox, owner, type, item.id, item.revision)
          discarded.delete(key)
          appliedCount += 1
          rebasedCount += 1
          continue
        }

        if (rows.length === 0 && openConflict === undefined) {
          const unchanged =
            existing !== undefined &&
            existing.deletedAt === null &&
            existing.revision === item.revision &&
            existing.updatedAt === item.updatedAt &&
            !wasDiscarded
          if (!unchanged) {
            const next = buildRemoteRecord(type, parsedBody as never, existing, {
              id: item.id,
              libraryId,
              revision: item.revision,
              updatedAt: item.updatedAt,
              deletedAt: null,
            })
            await entityTable.put(next)
            await touchParentSongIfNeeded(db, type, next, item.updatedAt)
            appliedCount += 1
          }
          discarded.delete(key)
          continue
        }

        const head = rows[0]
        const headMut = head !== undefined ? parseMutation(head.mutation) : null

        // Identical-content convergence after pruning/compaction.
        if (
          head?.seq !== undefined &&
          head.status !== 'failed' &&
          headMut?.op === 'put' &&
          bodiesMatchNormalized(type, headMut.body, parsedBody)
        ) {
          await tables.outbox.delete(head.seq)
          if (existing !== undefined) {
            await entityTable.put({ ...existing, revision: item.revision })
          }
          await rebaseUnsentFollowUps(
            tables.outbox,
            owner,
            type,
            item.id,
            item.revision,
            head.baseRevision,
          )
          appliedCount += 1
          continue
        }

        // Local pending edit based on this exact revision is still valid to push!
        if (
          openConflict === undefined &&
          head !== undefined &&
          head.status === 'pending' &&
          head.baseRevision === item.revision
        ) {
          continue
        }

        if (head?.seq !== undefined && head.status !== 'failed') {
          await tables.outbox.update(head.seq, {
            status: 'failed',
            lastErrorCode: 'CONFLICT',
          })
        }
        const localDeleted =
          existing !== undefined ? existing.deletedAt !== null : headMut?.op === 'delete'
        const localBody =
          existing !== undefined
            ? bodyOf(type, existing as never)
            : headMut?.op === 'put'
              ? headMut.body
              : parsedBody
        await upsertOpenConflict(tables.conflicts, {
          libraryId,
          entityType: type,
          entityId: item.id,
          baseRevision: head?.baseRevision ?? openConflict?.baseRevision ?? null,
          local: localBody,
          remote: parsedBody,
          localDeleted,
          remoteDeleted: false,
          remoteRevision: item.revision,
          remoteUpdatedAt: item.updatedAt,
          remoteDeletedAt: null,
          localUpdatedAt: existing?.updatedAt ?? now,
          conflictReason: 'revision-mismatch',
          now,
          newId,
        })
        conflictCount += 1
      }

      // 2. Reconcile local live entities absent from remote snapshot (deleted remotely).
      const allTypes: readonly EntityType[] = [
        'song',
        'arrangement',
        'setlist',
        'setlistEntry',
        'tag',
        'songTag',
      ]
      for (const type of allTypes) {
        const entityTable = db.table<RecordOfType[typeof type], string>(TABLE_OF[type])
        const localRows = await entityTable.toArray()
        for (const record of localRows) {
          if (!ownsRecord(record, libraryId) || record.deletedAt !== null) continue
          const key = entityKey(type, record.id)
          if (remoteByKey.has(key)) continue
          const rows = outboxByKey.get(key) ?? []
          const openConflict = openConflictByKey.get(key)
          const wasDiscarded = discarded.has(key)

          // Unsynced local create: preserve untouched so next push uploads it!
          if (record.revision === null && !wasDiscarded) continue

          // Sol #3: Discarded key missing remotely WITH a newer post-discard edit -> open conflict!
          if (wasDiscarded && rows.length > 0) {
            discarded.delete(key)
            const head = rows[0]
            if (head?.seq !== undefined && head.status !== 'failed') {
              await tables.outbox.update(head.seq, { status: 'failed', lastErrorCode: 'CONFLICT' })
            }
            const localBody = bodyOf(type, record as never)
            await upsertOpenConflict(tables.conflicts, {
              libraryId,
              entityType: type,
              entityId: record.id,
              baseRevision: head?.baseRevision ?? record.revision,
              local: localBody,
              remote: openConflict?.remote ?? localBody,
              localDeleted: false,
              remoteDeleted: true,
              remoteRevision: null,
              remoteUpdatedAt: now,
              remoteDeletedAt: now,
              localUpdatedAt: record.updatedAt,
              conflictReason: 'deleted',
              now,
              newId,
            })
            conflictCount += 1
            continue
          }

          if (rows.length === 0 && openConflict === undefined) {
            // AM10 parent-delete child guard (Sol #2): never tombstone a parent with dependent child work!
            if (isParentType(type) && parentsWithChildWork.has(key)) {
              discarded.delete(key)
              const localBody = bodyOf(type, record as never)
              await upsertOpenConflict(tables.conflicts, {
                libraryId,
                entityType: type,
                entityId: record.id,
                baseRevision: record.revision,
                local: localBody,
                remote: localBody,
                localDeleted: false,
                remoteDeleted: true,
                remoteRevision: null,
                remoteUpdatedAt: now,
                remoteDeletedAt: now,
                localUpdatedAt: record.updatedAt,
                conflictReason: 'deleted',
                now,
                newId,
              })
              conflictCount += 1
              continue
            }

            const tomb = {
              ...record,
              deletedAt: now,
              updatedAt: now,
              localRev: localRevOf(record) + 1,
            }
            await entityTable.put(tomb)
            await touchParentSongIfNeeded(db, type, tomb, now)
            discarded.delete(key)
            appliedCount += 1
            continue
          }

          const head = rows[0]
          const headMut = head !== undefined ? parseMutation(head.mutation) : null
          // Keep pending delete queued so push confirms explicit server receipt (PLAN.md §3.2 #6, Sol #4).
          if (head?.seq !== undefined && headMut?.op === 'delete') {
            continue
          }

          // Local edit against remotely deleted entity -> open conflict!
          if (head?.seq !== undefined && head.status !== 'failed') {
            await tables.outbox.update(head.seq, {
              status: 'failed',
              lastErrorCode: 'CONFLICT',
            })
          }
          const localBody = bodyOf(type, record as never)
          await upsertOpenConflict(tables.conflicts, {
            libraryId,
            entityType: type,
            entityId: record.id,
            baseRevision: head?.baseRevision ?? openConflict?.baseRevision ?? record.revision,
            local: localBody,
            remote: openConflict?.remote ?? localBody,
            localDeleted: false,
            remoteDeleted: true,
            remoteRevision: null,
            remoteUpdatedAt: now,
            remoteDeletedAt: now,
            localUpdatedAt: record.updatedAt,
            conflictReason: 'deleted',
            now,
            newId,
          })
          conflictCount += 1
        }
      }

      // 3. Sol R3/R4 (AGENTS.md §Local Data Integrity): For any open `localDeleted` conflict whose
      //    entity is absent from the remote snapshot, mark `remoteDeleted: true` WITHOUT auto-deleting
      //    outbox rows so the user clears it explicitly with Keep Deleted (never offering orphan restore).
      for (const [key, conflict] of openConflictByKey) {
        if (remoteByKey.has(key)) continue
        if (conflict.localDeleted !== true) continue
        await tables.conflicts.put({
          ...conflict,
          remoteDeleted: true,
          remoteRevision: null,
          remoteUpdatedAt: now,
          remoteDeletedAt: now,
          conflictReason: 'deleted',
        })
        conflictCount += 1
      }

      await writeSyncMetaInTx(db, owner, {
        cursor: snapshotCursor,
        resyncRequired: false,
        pullIncomplete: false,
        discardedKeys: [],
      })

      return { kind: 'ok', appliedCount, conflictCount, rebasedCount }
    },
  )
}

class ResolutionChanged extends Error {
  override readonly name = 'Changed'
}
class ResolutionInvalid extends Error {
  override readonly name = 'Invalid'
}

/**
 * Resolves an open sync conflict atomically in ONE Dexie transaction with live preconditions
 * `(expectedLocalRev, expectedLocalDeleted, expectedRemoteRevision)` and orphan-free child
 * handling across all 6 entity types (AM3, AM8, AM10, AM13).
 */
export async function resolveConflict(
  deps: SyncActionDeps,
  input: ResolveConflictInput,
): Promise<WriteResult<void>> {
  const now = (deps.now ?? Date.now)()
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const suffix = input.copySuffix ?? '(copy)'

  const legacy = async (db: Dexie): Promise<WriteResult<void>> => {
    const tables = libraryTables(db)
    const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))

    await db.transaction(
      'rw',
      [...entityTables, tables.outbox, tables.conflicts, tables.meta],
      async (transaction) => {
        await requireEnrollment(db, deps.session)
        const conflict = await tables.conflicts.get(input.conflictId)
        if (
          conflict === undefined ||
          conflict.status !== 'open' ||
          !isEntityType(conflict.entityType)
        ) {
          throw new ResolutionChanged()
        }
        const type = conflict.entityType
        const isolated = await readIsolatedKeys(db, deps.session)
        if (
          conflict.libraryId !== deps.session.libraryId ||
          isolated.has(entityKey(type, conflict.entityId))
        )
          throw new Error('Conflict ownership unavailable')
        const entityTable = db.table<RecordOfType[typeof type], string>(TABLE_OF[type])
        const live = await entityTable.get(conflict.entityId)

        const actualLocalRev = live === undefined ? null : localRevOf(live)
        const actualLocalDeleted = live === undefined ? true : live.deletedAt !== null
        const actualRemoteRev = conflict.remoteRevision ?? null
        if (
          actualLocalRev !== input.expectedLocalRev ||
          actualLocalDeleted !== input.expectedLocalDeleted ||
          actualRemoteRev !== input.expectedRemoteRevision
        ) {
          throw new ResolutionChanged()
        }
        // Sol R2 #2: For parent conflicts, verify dependent child work did not change since review began!
        if (input.expectedDependentToken !== undefined && isParentType(type)) {
          const actualDependentToken = await computeDependentFingerprintInTx(
            transaction,
            deps.session,
            type,
            conflict.entityId,
            isolated,
          )
          if (actualDependentToken !== input.expectedDependentToken) {
            throw new ResolutionChanged()
          }
        }

        const clearEntityOutbox = async (t: EntityType, id: string): Promise<void> => {
          if (isolated.has(entityKey(t, id))) throw new Error('Conflict ownership unavailable')
          const rows = await tables.outbox.where('[entityType+entityId]').equals([t, id]).toArray()
          for (const row of rows) {
            if (!ownsEntry(row, deps.session)) throw new Error('Conflict ownership unavailable')
            if (row.seq !== undefined) await tables.outbox.delete(row.seq)
          }
        }

        const resolveEntityConflicts = async (t: EntityType, id: string): Promise<void> => {
          const rows = await tables.conflicts
            .where('[entityType+entityId]')
            .equals([t, id])
            .toArray()
          for (const row of rows) {
            if (row.libraryId === deps.session.libraryId && row.status === 'open') {
              await tables.conflicts.put({ ...row, status: 'resolved' })
            }
          }
        }

        const enqueueOp = async (
          t: EntityType,
          id: string,
          baseRevision: number | null,
          mutation: Mutation,
        ): Promise<void> => {
          await tables.outbox.add({
            opId: newId(),
            userId: deps.session.userId,
            libraryId: deps.session.libraryId,
            entityType: t,
            entityId: id,
            baseRevision,
            mutation,
            status: 'pending',
            attempts: 0,
            createdAt: now,
          })
        }

        const putValidatedNewEntity = async <K extends EntityType>(
          t: K,
          id: string,
          body: EntityBody<K>,
        ): Promise<RecordOfType[K]> => {
          const parsed = ENTITY_BODY_SCHEMAS[t].safeParse(body)
          if (!parsed.success || utf8Bytes(JSON.stringify(parsed.data)) > MAX_BODY_BYTES) {
            throw new ResolutionInvalid(`${t} body`)
          }
          const rec = recordOf(t, parsed.data as EntityBody<K>, {
            id,
            libraryId: deps.session.libraryId,
            revision: null,
            updatedAt: now,
            deletedAt: null,
          })
          const finalRec =
            t === 'song'
              ? ({ ...rec, localRev: 1, touchRev: 1, touchedAt: now } as RecordOfType[K])
              : ({ ...rec, localRev: 1 } as RecordOfType[K])
          await db.table<RecordOfType[K], string>(TABLE_OF[t]).put(finalRec)
          await enqueueOp(t, id, null, { op: 'put', body: parsed.data as EntityBody<K> })
          return finalRec
        }

        const cascadeDeleteChildren = async (
          parentType: EntityType,
          parentId: string,
          enqueueDeletes: boolean,
        ): Promise<void> => {
          const softDeleteChild = async <K extends EntityType>(
            childType: K,
            child: RecordOfType[K],
          ): Promise<void> => {
            if (!ownsRecord(child, deps.session.libraryId)) return
            const [existingOutbox, existingConflicts] = await Promise.all([
              tables.outbox.where('[entityType+entityId]').equals([childType, child.id]).toArray(),
              tables.conflicts
                .where('[entityType+entityId]')
                .equals([childType, child.id])
                .toArray(),
            ])
            const openConflict = existingConflicts.find(
              (c) => c.libraryId === deps.session.libraryId && c.status === 'open',
            )
            const hadOutbox = existingOutbox.length > 0
            const alreadyDeletedRemotely = openConflict?.remoteDeleted === true
            const targetRev = openConflict?.remoteRevision ?? child.revision

            if (child.deletedAt === null || (targetRev !== null && targetRev !== child.revision)) {
              const tTable = db.table<RecordOfType[K], string>(TABLE_OF[childType])
              await tTable.put({
                ...child,
                ...(targetRev !== null ? { revision: targetRev } : {}),
                deletedAt: child.deletedAt ?? now,
                updatedAt: now,
                localRev: localRevOf(child) + 1,
              })
            }
            // Always clear queued outbox rows and open conflicts even if child was already tombstoned.
            await clearEntityOutbox(childType, child.id)
            await resolveEntityConflicts(childType, child.id)
            // Sol R2 #1: Re-enqueue child delete at authoritative remote revision when child is still live in the cloud
            // (including an already-tombstoned child whose earlier delete conflicted with a remote child edit)!
            if (
              enqueueDeletes &&
              !alreadyDeletedRemotely &&
              targetRev !== null &&
              (child.deletedAt === null || openConflict !== undefined || hadOutbox)
            ) {
              await enqueueOp(childType, child.id, targetRev, { op: 'delete' })
            }
          }

          if (parentType === 'song') {
            const [arrs, links] = await Promise.all([
              tables.arrangements.where('songId').equals(parentId).toArray(),
              tables.songTags.where('songId').equals(parentId).toArray(),
            ])
            for (const arr of arrs) await softDeleteChild('arrangement', arr)
            for (const link of links) await softDeleteChild('songTag', link)
          } else if (parentType === 'setlist') {
            const entries = await tables.setlistEntries
              .where('setlistId')
              .equals(parentId)
              .toArray()
            for (const entry of entries) await softDeleteChild('setlistEntry', entry)
          } else if (parentType === 'tag') {
            const links = await tables.songTags.where('tagId').equals(parentId).toArray()
            for (const link of links) await softDeleteChild('songTag', link)
          }
        }

        const cloneLocalAsNew = async (addSuffix: boolean): Promise<void> => {
          const rawLocal = live !== undefined ? bodyOf(type, live as never) : conflict.local
          const parsedLocal = ENTITY_BODY_SCHEMAS[type].safeParse(rawLocal)
          if (!parsedLocal.success) throw new ResolutionInvalid('local body')

          if (type === 'song') {
            const src = parsedLocal.data as EntityBody<'song'>
            const title = addSuffix ? fitUtf16(`${src.title} ${suffix}`, LIMITS.title) : src.title
            const newSongId = newId()
            await putValidatedNewEntity('song', newSongId, { ...src, title })
            const [arrs, links] = await Promise.all([
              tables.arrangements.where('songId').equals(conflict.entityId).toArray(),
              tables.songTags.where('songId').equals(conflict.entityId).toArray(),
            ])
            for (const arr of arrs) {
              if (!ownsRecord(arr, deps.session.libraryId) || arr.deletedAt !== null) continue
              if (isolated.has(entityKey('arrangement', arr.id)))
                throw new Error('Conflict ownership unavailable')
              const arrBody = bodyOf('arrangement', arr)
              const fittedName = fitArrangementNameForBody(
                newSongId,
                arrBody.name,
                arrBody.name,
                arrBody.source,
                arrBody.createdAt,
              )
              if (fittedName === null) throw new ResolutionInvalid('arrangement clone')
              await putValidatedNewEntity('arrangement', newId(), {
                ...arrBody,
                songId: newSongId,
                name: fittedName,
              })
            }
            for (const link of links) {
              if (!ownsRecord(link, deps.session.libraryId) || link.deletedAt !== null) continue
              if (isolated.has(entityKey('songTag', link.id)))
                throw new Error('Conflict ownership unavailable')
              const tag = await tables.tags.get(link.tagId)
              if (tag?.deletedAt !== null || !ownsRecord(tag, deps.session.libraryId)) continue
              await putValidatedNewEntity('songTag', newId(), {
                songId: newSongId,
                tagId: link.tagId,
              })
            }
            return
          }

          if (type === 'arrangement') {
            const src = parsedLocal.data as EntityBody<'arrangement'>
            const parentSong = await tables.songs.get(src.songId)
            if (parentSong !== undefined && !ownsRecord(parentSong, deps.session.libraryId))
              throw new Error('Conflict ownership unavailable')
            let targetSongId = src.songId
            if (parentSong === undefined || parentSong.deletedAt !== null) {
              // Parent song was deleted remotely: create a standalone restored song + attach chart!
              targetSongId = newId()
              const fallbackTitle = fitUtf16(
                parentSong !== undefined ? `${parentSong.title} ${suffix}` : src.name,
                LIMITS.title,
              )
              await putValidatedNewEntity('song', targetSongId, {
                title: fallbackTitle || (input.fallbackSongTitle ?? 'Song'),
                language: parentSong?.language ?? 'en',
                isFavorite: false,
                isDraft: false,
                isArchived: false,
              })
            }
            const preferredName = addSuffix ? `${src.name} ${suffix}` : src.name
            const fittedName = fitArrangementNameForBody(
              targetSongId,
              preferredName,
              suffix,
              src.source,
              src.createdAt,
            )
            if (fittedName === null) throw new ResolutionInvalid('arrangement copy name')
            const created = await putValidatedNewEntity('arrangement', newId(), {
              ...src,
              songId: targetSongId,
              name: fittedName,
            })
            await touchParentSongIfNeeded(db, 'arrangement', created, now)
            return
          }

          if (type === 'setlist') {
            const src = parsedLocal.data as EntityBody<'setlist'>
            const name = addSuffix
              ? fitUtf16(`${src.name} ${suffix}`, LIMITS.setlistName)
              : src.name
            const newSetlistId = newId()
            await putValidatedNewEntity('setlist', newSetlistId, { ...src, name })
            const entries = await tables.setlistEntries
              .where('setlistId')
              .equals(conflict.entityId)
              .toArray()
            for (const entry of entries) {
              if (!ownsRecord(entry, deps.session.libraryId) || entry.deletedAt !== null) continue
              if (isolated.has(entityKey('setlistEntry', entry.id)))
                throw new Error('Conflict ownership unavailable')
              const eBody = bodyOf('setlistEntry', entry)
              await putValidatedNewEntity('setlistEntry', newId(), {
                ...eBody,
                setlistId: newSetlistId,
              })
            }
            return
          }

          if (type === 'setlistEntry') {
            const src = parsedLocal.data as EntityBody<'setlistEntry'>
            const parentSetlist = await tables.setlists.get(src.setlistId)
            if (parentSetlist !== undefined && !ownsRecord(parentSetlist, deps.session.libraryId))
              throw new Error('Conflict ownership unavailable')
            let targetSetlistId = src.setlistId
            if (parentSetlist === undefined || parentSetlist.deletedAt !== null) {
              targetSetlistId = newId()
              const name = fitUtf16(
                parentSetlist !== undefined
                  ? `${parentSetlist.name} ${suffix}`
                  : `${input.fallbackSetlistName ?? 'Setlist'} ${suffix}`,
                LIMITS.setlistName,
              )
              await putValidatedNewEntity('setlist', targetSetlistId, {
                name: name || (input.fallbackSetlistName ?? 'Setlist'),
              })
            }
            const siblings = await tables.setlistEntries
              .where('setlistId')
              .equals(targetSetlistId)
              .filter(
                (e: SetlistEntryRecord) =>
                  ownsRecord(e, deps.session.libraryId) && e.deletedAt === null,
              )
              .toArray()
            const maxPos = siblings.reduce((m, e) => Math.max(m, e.position), -1)
            await putValidatedNewEntity('setlistEntry', newId(), {
              ...src,
              setlistId: targetSetlistId,
              position: maxPos + 1,
            })
            return
          }

          if (type === 'tag') {
            const src = parsedLocal.data as EntityBody<'tag'>
            const label = addSuffix ? fitUtf16(`${src.label} ${suffix}`, LIMITS.tag) : src.label
            const newTagId = newId()
            await putValidatedNewEntity('tag', newTagId, { ...src, label })
            const links = await tables.songTags.where('tagId').equals(conflict.entityId).toArray()
            for (const link of links) {
              if (!ownsRecord(link, deps.session.libraryId) || link.deletedAt !== null) continue
              if (isolated.has(entityKey('songTag', link.id)))
                throw new Error('Conflict ownership unavailable')
              const song = await tables.songs.get(link.songId)
              if (song?.deletedAt !== null || !ownsRecord(song, deps.session.libraryId)) continue
              await putValidatedNewEntity('songTag', newId(), {
                songId: link.songId,
                tagId: newTagId,
              })
            }
            return
          }

          // songTag
          const src = parsedLocal.data as EntityBody<'songTag'>
          const [song, tag] = await Promise.all([
            tables.songs.get(src.songId),
            tables.tags.get(src.tagId),
          ])
          if (
            song?.deletedAt !== null ||
            !ownsRecord(song, deps.session.libraryId) ||
            tag?.deletedAt !== null ||
            !ownsRecord(tag, deps.session.libraryId)
          ) {
            throw new ResolutionInvalid('songTag parents deleted')
          }
          await putValidatedNewEntity('songTag', newId(), src)
        }

        const applyServerSide = async (): Promise<void> => {
          await clearEntityOutbox(type, conflict.entityId)
          if (conflict.remoteDeleted === true) {
            if (live !== undefined) {
              const tomb = {
                ...live,
                revision: conflict.remoteRevision ?? live.revision,
                deletedAt: conflict.remoteDeletedAt ?? now,
                updatedAt: conflict.remoteUpdatedAt ?? now,
                localRev: localRevOf(live) + 1,
              }
              await entityTable.put(tomb)
              await touchParentSongIfNeeded(db, type, tomb, now)
            }
            await cascadeDeleteChildren(type, conflict.entityId, false)
            return
          }
          const parsedRemote = ENTITY_BODY_SCHEMAS[type].safeParse(conflict.remote)
          if (!parsedRemote.success) throw new ResolutionInvalid('remote body')
          // Defense-in-depth (Sol R3): never resurrect a child entity under a deleted local parent.
          if (type === 'arrangement') {
            const parent = await tables.songs.get(
              (parsedRemote.data as EntityBody<'arrangement'>).songId,
            )
            if (parent?.deletedAt !== null || !ownsRecord(parent, deps.session.libraryId)) {
              throw new ResolutionInvalid('parent song deleted')
            }
          } else if (type === 'setlistEntry') {
            const parent = await tables.setlists.get(
              (parsedRemote.data as EntityBody<'setlistEntry'>).setlistId,
            )
            if (parent?.deletedAt !== null || !ownsRecord(parent, deps.session.libraryId)) {
              throw new ResolutionInvalid('parent setlist deleted')
            }
          } else if (type === 'songTag') {
            const body = parsedRemote.data as EntityBody<'songTag'>
            const [song, tag] = await Promise.all([
              tables.songs.get(body.songId),
              tables.tags.get(body.tagId),
            ])
            if (
              song?.deletedAt !== null ||
              !ownsRecord(song, deps.session.libraryId) ||
              tag?.deletedAt !== null ||
              !ownsRecord(tag, deps.session.libraryId)
            ) {
              throw new ResolutionInvalid('parent deleted')
            }
          }
          const next = buildRemoteRecord(type, parsedRemote.data as never, live, {
            id: conflict.entityId,
            libraryId: deps.session.libraryId,
            revision: conflict.remoteRevision ?? live?.revision ?? 1,
            updatedAt: conflict.remoteUpdatedAt ?? now,
            deletedAt: null,
          })
          await entityTable.put(next)
          await touchParentSongIfNeeded(db, type, next, now)
        }

        if (input.choice === 'use-server') {
          await applyServerSide()
        } else if (input.choice === 'keep-deleted') {
          await clearEntityOutbox(type, conflict.entityId)
          if (conflict.remoteDeleted === true) {
            if (live !== undefined) {
              await entityTable.put({
                ...live,
                revision: conflict.remoteRevision ?? live.revision,
                deletedAt: conflict.remoteDeletedAt ?? now,
                updatedAt: conflict.remoteUpdatedAt ?? now,
                localRev: localRevOf(live) + 1,
              })
            }
            await cascadeDeleteChildren(type, conflict.entityId, false)
          } else {
            await cascadeDeleteChildren(type, conflict.entityId, true)
            const targetRev = conflict.remoteRevision ?? live?.revision ?? null
            if (live !== undefined) {
              const tomb = {
                ...live,
                revision: targetRev,
                deletedAt: now,
                updatedAt: now,
                localRev: localRevOf(live) + 1,
              }
              await entityTable.put(tomb)
              await touchParentSongIfNeeded(db, type, tomb, now)
            }
            await enqueueOp(type, conflict.entityId, targetRev, { op: 'delete' })
          }
        } else if (input.choice === 'keep-mine' || input.choice === 'restore-mine') {
          if (
            actualLocalDeleted ||
            live === undefined ||
            conflict.conflictReason === 'live-children'
          ) {
            throw new ResolutionInvalid('cannot keep-mine')
          }
          if (conflict.remoteDeleted === true || conflict.conflictReason === 'parent-deleted') {
            // Tombstones are permanent on server (AM3): clone under new IDs and tombstone old ID locally.
            await cloneLocalAsNew(false)
            await clearEntityOutbox(type, conflict.entityId)
            await entityTable.put({
              ...live,
              revision: conflict.remoteRevision ?? live.revision,
              deletedAt: conflict.remoteDeletedAt ?? now,
              updatedAt: now,
              localRev: localRevOf(live) + 1,
            })
            await cascadeDeleteChildren(type, conflict.entityId, false)
          } else {
            const targetRev = conflict.remoteRevision ?? live.revision
            const localBody = bodyOf(type, live as never)
            const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(localBody)
            if (!parsed.success || utf8Bytes(JSON.stringify(parsed.data)) > MAX_BODY_BYTES) {
              throw new ResolutionInvalid('local body')
            }
            await clearEntityOutbox(type, conflict.entityId)
            await entityTable.put({
              ...live,
              revision: targetRev,
              updatedAt: now,
              localRev: localRevOf(live) + 1,
            })
            await enqueueOp(type, conflict.entityId, targetRev, {
              op: 'put',
              body: parsed.data as EntityBody<typeof type>,
            })
          }
        } else {
          // 'save-as-new': clone local as brand-new copy + accept server version at original ID.
          if (actualLocalDeleted || live === undefined) throw new ResolutionInvalid('local deleted')
          await cloneLocalAsNew(true)
          await applyServerSide()
        }

        await tables.conflicts.put({ ...conflict, status: 'resolved' })
      },
    )

    return { kind: 'ok', value: undefined }
  }

  try {
    return await resolveReviewedConflict(deps, { ...input, copySuffix: suffix }, now, legacy)
  } catch (error: unknown) {
    if (error instanceof ResolutionChanged) return { kind: 'changed' }
    if (error instanceof ResolutionInvalid) return { kind: 'invalid' }
    const inner = (error as { inner?: unknown } | null)?.inner
    if (inner instanceof ResolutionChanged) return { kind: 'changed' }
    if (inner instanceof ResolutionInvalid) return { kind: 'invalid' }
    return failureOf(error)
  }
}

/** Retries non-conflict failed outbox entries by resetting them to `pending`, `attempts: 0` with fresh `opId`. */
export async function retryFailedOutbox(
  deps: SyncActionDeps,
  opIds?: readonly string[],
): Promise<WriteResult<number>> {
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const work = async (): Promise<WriteResult<number>> => {
    const db = await checkIdentity(deps.access, deps.session)
    if (isReplica(db)) return { kind: 'changed' }
    const tables = libraryTables(db)
    const targetSet = opIds !== undefined ? new Set(opIds) : null
    const count = await db.transaction('rw', ownershipTables(db), async () => {
      await requireEnrollment(db, deps.session)
      const rows = await tables.outbox.toArray()
      const isolated = await readIsolatedKeys(db, deps.session, rows)
      let reset = 0
      for (const row of rows) {
        if (row.seq === undefined || isolated.has(entityKey(row.entityType, row.entityId))) continue
        if (row.status !== 'failed' || row.lastErrorCode === 'CONFLICT') continue
        if (targetSet !== null && !targetSet.has(row.opId)) continue
        await tables.outbox.update(row.seq, {
          opId: newId(),
          status: 'pending',
          attempts: 0,
          lastErrorCode: undefined,
        })
        reset += 1
      }
      return reset
    })
    return { kind: 'ok', value: count }
  }
  try {
    const locks = deps.access.locks
    return locks === undefined
      ? await work()
      : await locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work)
  } catch (error: unknown) {
    return failureOf(error)
  }
}

/**
 * Discards non-conflict failed outbox entries atomically (PLAN.md §3.2 #8, AM13):
 * - Deletes ALL outbox rows for each discarded entity (failed row + any follow-ups built on it).
 * - If `baseRevision === null` (local-only rejected creation): tombstones the local record and
 *   cascades soft-delete to dependent live children (clearing their outbox & open conflicts).
 * - If `baseRevision !== null` (previously synced): records `${entityType}:${entityId}` in
 *   `meta['sync'].discardedKeys` and sets `resyncRequired: true` so the next sync reloads server state.
 */
export async function discardFailedOutbox(
  deps: SyncActionDeps,
  reviewed: ReadonlyMap<string, string>,
): Promise<WriteResult<number>> {
  const now = (deps.now ?? Date.now)()
  const work = async (): Promise<WriteResult<number>> => {
    const db = await checkIdentity(deps.access, deps.session)
    if (isReplica(db)) return { kind: 'changed' }
    const tables = libraryTables(db)
    const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))
    const count = await db.transaction(
      'rw',
      [...entityTables, tables.outbox, tables.conflicts, tables.meta],
      async (transaction) => {
        const rows = await tables.outbox.orderBy('seq').toArray()
        const meta = await readSyncMetaInTx(db, deps.session)
        if (meta === null) throw new Error('Sync ownership unavailable')
        const isolated = await readIsolatedKeys(db, deps.session, rows)
        const discarded = new Set(meta.discardedKeys)
        let needsResync = meta.resyncRequired
        const targets: OutboxEntry[] = []

        for (const row of rows) {
          if (row.seq === undefined || isolated.has(entityKey(row.entityType, row.entityId)))
            continue
          if (row.status !== 'failed' || row.lastErrorCode === 'CONFLICT') continue
          const expected = reviewed.get(row.opId)
          if (expected === undefined) continue
          if (expected !== (await discardFingerprintInTx(transaction, deps.session, row, isolated)))
            throw new ResolutionChanged()
          targets.push(row)
        }
        if (targets.length !== reviewed.size) throw new ResolutionChanged()

        const clearEntityWork = async (t: EntityType, id: string): Promise<void> => {
          if (isolated.has(entityKey(t, id))) throw new Error('Sync ownership unavailable')
          const outRows = await tables.outbox
            .where('[entityType+entityId]')
            .equals([t, id])
            .toArray()
          for (const outRow of outRows) {
            if (!ownsEntry(outRow, deps.session)) throw new ResolutionChanged()
            if (outRow.seq !== undefined) await tables.outbox.delete(outRow.seq)
          }
          const cRows = await tables.conflicts
            .where('[entityType+entityId]')
            .equals([t, id])
            .toArray()
          for (const cRow of cRows) {
            if (cRow.libraryId === deps.session.libraryId && cRow.status === 'open') {
              await tables.conflicts.put({ ...cRow, status: 'resolved' })
            }
          }
        }

        const tombstoneLocalAndChildren = async (t: EntityType, id: string): Promise<void> => {
          const tTable = db.table<RecordOfType[typeof t], string>(TABLE_OF[t])
          const rec = await tTable.get(id)
          if (rec !== undefined && !ownsRecord(rec, deps.session.libraryId))
            throw new ResolutionChanged()
          if (rec !== undefined && rec.deletedAt === null) {
            const tomb = { ...rec, deletedAt: now, updatedAt: now, localRev: localRevOf(rec) + 1 }
            await tTable.put(tomb)
            await touchParentSongIfNeeded(db, t, tomb, now)
          }
          await clearEntityWork(t, id)

          const softDeleteChild = async <K extends EntityType>(
            childType: K,
            child: RecordOfType[K],
          ): Promise<void> => {
            if (!ownsRecord(child, deps.session.libraryId)) return
            if (child.deletedAt === null) {
              await db.table<RecordOfType[K], string>(TABLE_OF[childType]).put({
                ...child,
                deletedAt: now,
                updatedAt: now,
                localRev: localRevOf(child) + 1,
              })
            }
            await clearEntityWork(childType, child.id)
          }

          if (t === 'song') {
            const [arrs, links] = await Promise.all([
              tables.arrangements.where('songId').equals(id).toArray(),
              tables.songTags.where('songId').equals(id).toArray(),
            ])
            for (const arr of arrs) await softDeleteChild('arrangement', arr)
            for (const link of links) await softDeleteChild('songTag', link)
          } else if (t === 'setlist') {
            const entries = await tables.setlistEntries.where('setlistId').equals(id).toArray()
            for (const entry of entries) await softDeleteChild('setlistEntry', entry)
          } else if (t === 'tag') {
            const links = await tables.songTags.where('tagId').equals(id).toArray()
            for (const link of links) await softDeleteChild('songTag', link)
          }
        }

        for (const row of targets) {
          if (!isEntityType(row.entityType)) {
            if (row.seq !== undefined) await tables.outbox.delete(row.seq)
            continue
          }
          if (row.baseRevision === null) {
            await tombstoneLocalAndChildren(row.entityType, row.entityId)
          } else {
            await clearEntityWork(row.entityType, row.entityId)
            discarded.add(entityKey(row.entityType, row.entityId))
            needsResync = true
          }
        }

        if (targets.length > 0) {
          await writeSyncMetaInTx(db, deps.session, {
            discardedKeys: [...discarded],
            resyncRequired: needsResync,
          })
        }
        return targets.length
      },
    )
    return { kind: 'ok', value: count }
  }
  try {
    const locks = deps.access.locks
    return locks === undefined
      ? await work()
      : await locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work)
  } catch (error: unknown) {
    if (
      error instanceof ResolutionChanged ||
      (error as { inner?: unknown } | null)?.inner instanceof ResolutionChanged
    )
      return { kind: 'changed' }
    return failureOf(error)
  }
}
