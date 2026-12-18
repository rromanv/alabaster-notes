import type { Dexie } from 'dexie'

import type { SnapshotTotals } from '../../shared/api/snapshot'
import type { V2Version } from '../../shared/api/sync-v2'
import { shadowRow } from './library/shadow'
import { BOOTSTRAP_LIBRARY_CREATION, type IndexedDbDeps } from './factory'
import { BootstrapRecordSchema, readBootstrapRecord, type BootstrapRecord } from './library-status'
import { libraryDbName } from './names'
import { errorNames, ManagedDatabase } from './open'
import {
  libraryTables,
  type ArrangementRecord,
  type SetlistEntryRecord,
  type SetlistRecord,
  type SongRecord,
  type SongTagRecord,
  type TagRecord,
} from './records'
import { LIBRARY_SCHEMA, FRESH_LIBRARY_SCHEMA } from './schema/library'
import { GENERATION } from './write-generation'

/**
 * The enrollment commit (A3 PLAN.md §4.4): the only runtime code that creates a library database.
 * It runs only after the whole snapshot validated and the identity was re-checked, and writes
 * every record plus the completion record in one transaction. Any failure rolls everything back,
 * so nothing partial is ever stored and no recovery path ever deletes local data.
 */
export interface BootstrapRecords {
  readonly songs: readonly SongRecord[]
  readonly arrangements: readonly ArrangementRecord[]
  readonly setlists: readonly SetlistRecord[]
  readonly setlistEntries: readonly SetlistEntryRecord[]
  readonly tags: readonly TagRecord[]
  readonly songTags: readonly SongTagRecord[]
}

export interface BootstrapPayload {
  readonly libraryId: string
  readonly userId: string
  readonly cursor: string
  readonly totals: SnapshotTotals
  readonly records: BootstrapRecords
  readonly replica?: {
    epoch: string
    deviceId: string
    enrolledAt: number
    deviceRegisteredAt: number
    versions: readonly V2Version[]
  }
}

export type CommitResult =
  | { readonly kind: 'committed'; readonly record: BootstrapRecord }
  | { readonly kind: 'already-complete' }
  | { readonly kind: 'storage-full' }
  | { readonly kind: 'failed' }

/** The store that holds each entity type, and the type each store's count must match. */
const STORES = {
  songs: 'song',
  arrangements: 'arrangement',
  setlists: 'setlist',
  setlistEntries: 'setlistEntry',
  tags: 'tag',
  songTags: 'songTag',
} as const satisfies Record<keyof BootstrapRecords, keyof SnapshotTotals>

/** Quota errors arrive directly, along Dexie's `inner` chain, or inside a BulkError's failures. */
export function isQuotaError(error: unknown): boolean {
  if (errorNames(error).has('QuotaExceededError')) return true
  const failures = (error as { failures?: unknown } | null)?.failures
  return Array.isArray(failures) && failures.some((failure: unknown) => isQuotaError(failure))
}

class CommitRefused extends Error {
  override readonly name = 'CommitRefused'
}

export async function commitBootstrap(
  payload: BootstrapPayload,
  deps: IndexedDbDeps,
  now: number,
): Promise<CommitResult> {
  const handle = new ManagedDatabase({
    name: libraryDbName(payload.libraryId),
    schema: payload.replica ? FRESH_LIBRARY_SCHEMA : LIBRARY_SCHEMA,
    mode: 'create-or-open',
    deps,
    capability: BOOTSTRAP_LIBRARY_CREATION,
  })
  // The catch below needs the database the try opened.
  let opened: Dexie | null = null
  try {
    const state = await handle.open()
    const db = handle.db
    opened = db
    if (state !== 'open' || db === null) return { kind: 'failed' }

    // A concurrent completion must belong to the same enrollment.
    if (await alreadyEnrolled(db, payload)) return { kind: 'already-complete' }

    const tables = libraryTables(db)
    const incarnation = crypto.randomUUID()
    const record = BootstrapRecordSchema.parse({
      key: 'bootstrap',
      libraryId: payload.libraryId,
      value: {
        status: 'complete',
        userId: payload.userId,
        cursor: payload.cursor,
        totals: payload.totals,
        completedAt: now,
        ...(payload.replica
          ? {
              replica: {
                epoch: payload.replica.epoch,
                deviceId: payload.replica.deviceId,
                enrolledAt: payload.replica.enrolledAt,
                deviceRegisteredAt: payload.replica.deviceRegisteredAt,
                incarnation,
              },
            }
          : {}),
      },
    })
    await db.transaction('rw', db.tables, async () => {
      const occupied = await Promise.all(db.tables.map((table) => table.count()))
      // A fresh database only: this never merges into, or overwrites, existing records.
      if (occupied.some((count) => count > 0)) throw new CommitRefused('not empty')
      for (const [store, type] of Object.entries(STORES) as [
        keyof BootstrapRecords,
        keyof SnapshotTotals,
      ][]) {
        const rows = payload.records[store]
        if (rows.some((row) => row.libraryId !== payload.libraryId)) {
          throw new CommitRefused('library mismatch')
        }
        await db.table(store).bulkAdd([...rows])
        // Read back inside the transaction: every expected record is there, no more.
        if ((await db.table(store).count()) !== payload.totals[type]) {
          throw new CommitRefused(`count mismatch in ${store}`)
        }
      }
      if (payload.replica) {
        const { versions } = payload.replica
        if (!record.value.replica) throw new CommitRefused('missing enrollment')
        const owner = {
          libraryId: payload.libraryId,
          userId: payload.userId,
          ...record.value.replica,
        }
        await db.table('shadow').bulkAdd(versions.map((version) => shadowRow(owner, version)))
      }
      await tables.meta.add({
        key: GENERATION,
        libraryId: payload.libraryId,
        value: { incarnation, sequence: 0 },
      })
      await tables.meta.put(record)
    })
    return { kind: 'committed', record }
  } catch (error: unknown) {
    if (isQuotaError(error)) return { kind: 'storage-full' }
    // Without Web Locks a second tab can commit between our check and our transaction.
    if (error instanceof CommitRefused && opened !== null) {
      if (await alreadyEnrolled(opened, payload).catch(() => false))
        return { kind: 'already-complete' }
    }
    return { kind: 'failed' }
  } finally {
    handle.dispose()
  }
}

async function alreadyEnrolled(db: Dexie, payload: BootstrapPayload) {
  const record = await readBootstrapRecord(db, payload)
  if (!record) return false
  const saved = record.value.replica,
    expected = payload.replica
  if (!expected) return !saved
  return (
    saved?.deviceId === expected.deviceId &&
    saved.epoch === expected.epoch &&
    saved.enrolledAt === expected.enrolledAt &&
    saved.deviceRegisteredAt === expected.deviceRegisteredAt
  )
}
