import type { Dexie } from 'dexie'
import { z } from 'zod'

import { CursorSchema, SnapshotTotalsSchema } from '../../shared/api/snapshot'
import { IdSchema } from '../../shared/ids'
import type { DatabaseState } from './open'
import type { Profile } from './profiles'
import { libraryTables } from './records'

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
  }),
})

export type BootstrapRecord = z.infer<typeof BootstrapRecordSchema>

/** A valid completion record for this profile, or null. */
export async function readBootstrapRecord(
  db: Dexie,
  profile: Pick<Profile, 'userId' | 'libraryId'>,
): Promise<BootstrapRecord | null> {
  const raw: unknown = await libraryTables(db).meta.get('bootstrap')
  const parsed = BootstrapRecordSchema.safeParse(raw)
  if (!parsed.success) return null
  const record = parsed.data
  return record.libraryId === profile.libraryId && record.value.userId === profile.userId
    ? record
    : null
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
