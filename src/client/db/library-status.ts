import type { Dexie } from 'dexie'
import { z } from 'zod'

import { CursorSchema, SnapshotTotalsSchema } from '../../shared/api/snapshot'
import { IdSchema } from '../../shared/ids'
import type { DatabaseState } from './open'
import type { Profile } from './profiles'
import { libraryTables } from './records'
import { readGeneration } from './write-generation'

export const enrollmentSchema = z.strictObject({
  epoch: IdSchema,
  deviceId: IdSchema,
  enrolledAt: z.number().int().nonnegative(),
  deviceRegisteredAt: z.number().int().nonnegative(),
  incarnation: z.uuid(),
})

/** The record a completed enrollment commit writes last (A3 PLAN.md §4.2). */
export const BootstrapRecordSchema = z.object({
  key: z.literal('bootstrap'),
  libraryId: IdSchema,
  value: z.object({
    status: z.literal('complete'),
    userId: IdSchema,
    cursor: CursorSchema,
    totals: SnapshotTotalsSchema,
    completedAt: z.number().int().nonnegative(),
    replica: enrollmentSchema.optional(),
  }),
})

export type BootstrapRecord = z.infer<typeof BootstrapRecordSchema>

/** Missing completion is not evidence of emptiness, even when the queue is empty. */
export function isVacant(db: Dexie): Promise<boolean> {
  return db.transaction('r', db.tables, async () => {
    for (const table of db.tables) {
      if ((await table.limit(1).primaryKeys()).length !== 0) return false
    }
    return true
  })
}

/** A valid completion record for this profile, or null. */
export async function readBootstrapRecord(
  db: Dexie,
  profile: Pick<Profile, 'userId' | 'libraryId'>,
): Promise<BootstrapRecord | null> {
  const raw: unknown = await libraryTables(db).meta.get('bootstrap')
  const parsed = BootstrapRecordSchema.safeParse(raw)
  if (!parsed.success) return null
  const record = parsed.data
  if (db.tables.some((table) => table.name === 'commands') !== !!record.value.replica) return null
  if (
    record.value.replica &&
    (await readGeneration(db))?.incarnation !== record.value.replica.incarnation
  )
    return null
  return record.libraryId === profile.libraryId && record.value.userId === profile.userId
    ? record
    : null
}

/** An enrolled fresh replica cannot silently re-register or adopt the registry
 * timestamps of a different enrollment, even with the same account and IDs. */
export async function readProfileBootstrap(db: Dexie, profile: Profile) {
  const record = await readBootstrapRecord(db, profile)
  const binding = record?.value.replica
  if (
    binding &&
    (binding.deviceId !== profile.deviceId ||
      binding.enrolledAt !== profile.enrolledAt ||
      binding.deviceRegisteredAt !== profile.deviceRegisteredAt)
  )
    return null
  return record
}

/** Storage errors share A1's reasons and actions (A3 PLAN.md §4.2). */
export type LibraryStorageError = 'blocked' | 'reload-required' | 'unavailable'

export type LibraryDatabaseView =
  | { readonly kind: 'pending' }
  | { readonly kind: 'storage-error'; readonly reason: LibraryStorageError }
  | { readonly kind: 'absent' }
  | { readonly kind: 'open' }

/**
 * The library database's open state as readiness sees it. Errors never read as "not downloaded",
 * so they never start a fresh download.
 */
export function libraryDatabaseView(state: DatabaseState): LibraryDatabaseView {
  switch (state) {
    case 'blocked':
      return { kind: 'storage-error', reason: 'blocked' }
    case 'newer-version':
    case 'closed-by-newer-version':
      return { kind: 'storage-error', reason: 'reload-required' }
    case 'unavailable':
      return { kind: 'storage-error', reason: 'unavailable' }
    case 'opening':
    case 'reconnecting':
    case 'suspended':
      return { kind: 'pending' }
    case 'absent':
      return { kind: 'absent' }
    case 'open':
      return { kind: 'open' }
  }
}
