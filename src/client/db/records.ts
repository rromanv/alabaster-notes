import type { Dexie, Table } from 'dexie'
import { z } from 'zod'

// The CSP forbids eval (PLAN.md §9). Without `jitless`, Zod probes `new Function`,
// which the browser reports as a CSP violation even though Zod catches it.
z.config({ jitless: true })

/**
 * Local record shapes (PLAN.md §5.1). They include local-only sync metadata; A2's
 * shared domain schemas will become their source once `src/shared/` exists.
 */

/** IndexedDB cannot index booleans, so indexed flags are 0 | 1. */
export type Flag = 0 | 1

interface SyncedRecord {
  /** Stable UUID; Dexie cannot change a primary key after release. */
  readonly id: string
  readonly libraryId: string
  /** `null` until the record has been synced once. */
  revision: number | null
  updatedAt: number
  /** Tombstone timestamp; `null` while the record is live. */
  deletedAt: number | null
  /**
   * Local-only change counter (B2 PLAN.md §17 AM3): incremented inside every write transaction,
   * never synced. Forms compare it to spot an edit made elsewhere. Absent reads as 0.
   */
  localRev?: number
}

export interface SongRecord extends SyncedRecord {
  title: string
  titleSort: string
  language: string | null
  isFavorite: Flag
  isDraft: Flag
  isArchived: Flag
  alternateTitle?: string | null
  notes?: string | null
  sourceReference?: string | null
  /** Local-only: incremented by any write to the song or its arrangements or tag links (AM3). */
  touchRev?: number
  /** Local-only: when the song or anything in it last changed, for "Recently edited". */
  touchedAt?: number
}

export interface ArrangementRecord extends SyncedRecord {
  songId: string
  name: string
  source: string
  createdAt?: number
}

export interface SetlistRecord extends SyncedRecord {
  name: string
  date?: string | null
  notes?: string | null
  isArchived?: boolean
}

export interface SetlistEntryRecord extends SyncedRecord {
  setlistId: string
  position: number
  arrangementId: string
  keyOverride: string | null
  capoOverride: number | null
  notes?: string | null
  arrangementName?: string | null
  songTitle?: string | null
}

export interface TagRecord extends SyncedRecord {
  label: string
  normalizedLabel: string
}

export interface SongTagRecord extends SyncedRecord {
  songId: string
  tagId: string
}

export interface PreferenceRecord {
  readonly key: string
  readonly libraryId: string
  value: unknown
  updatedAt: number
}

export type OutboxStatus = 'pending' | 'in-flight' | 'failed'

export interface OutboxEntry {
  /** Auto-incremented; keeps FIFO order. */
  readonly seq?: number
  readonly opId: string
  readonly userId: string
  readonly libraryId: string
  readonly entityType: string
  /** Always the entity's stable `id`. */
  readonly entityId: string
  readonly baseRevision: number | null
  readonly mutation: unknown
  status: OutboxStatus
  attempts: number
  readonly createdAt: number
  /** Retry bookkeeping for C3; not indexed. */
  lastAttemptAt?: number
  nextAttemptAt?: number
  lastErrorCode?: string
}

export type ConflictReason = 'revision-mismatch' | 'deleted' | 'live-children' | 'parent-deleted'

export interface ConflictRecord {
  readonly id: string
  readonly libraryId: string
  readonly entityType: string
  readonly entityId: string
  status: 'open' | 'resolved'
  readonly baseRevision: number | null
  /** Both versions are kept as valid portable entity bodies until the musician chooses. */
  local: unknown
  remote: unknown
  readonly createdAt: number
  /** Additive sync-conflict metadata (C3 PLAN.md §3.2, zero Dexie schema bump). */
  localDeleted?: boolean
  remoteDeleted?: boolean
  remoteRevision?: number | null
  remoteUpdatedAt?: number
  remoteDeletedAt?: number | null
  localUpdatedAt?: number
  conflictReason?: ConflictReason
}

export interface MetaRecord {
  readonly key: string
  readonly libraryId: string
  value: unknown
}

/** Typed table accessors for a library database handle. */
export function libraryTables(db: Dexie): {
  songs: Table<SongRecord, string>
  arrangements: Table<ArrangementRecord, string>
  setlists: Table<SetlistRecord, string>
  setlistEntries: Table<SetlistEntryRecord, string>
  tags: Table<TagRecord, string>
  songTags: Table<SongTagRecord, string>
  preferences: Table<PreferenceRecord, string>
  outbox: Table<OutboxEntry, number>
  conflicts: Table<ConflictRecord, string>
  meta: Table<MetaRecord, string>
} {
  return {
    songs: db.table('songs'),
    arrangements: db.table('arrangements'),
    setlists: db.table('setlists'),
    setlistEntries: db.table('setlistEntries'),
    tags: db.table('tags'),
    songTags: db.table('songTags'),
    preferences: db.table('preferences'),
    outbox: db.table('outbox'),
    conflicts: db.table('conflicts'),
    meta: db.table('meta'),
  }
}

// Device registry records -------------------------------------------------------

/** One enrolled account on this device (A3 PLAN.md §4.2); validated by db/profiles.ts on read. */
export interface ProfileRecord {
  readonly userId: string
  readonly libraryId: string
  email: string
  libraryName: string
  readonly deviceId: string
  readonly enrolledAt: number
  deviceRegisteredAt: number | null
  lastActiveAt: number
}

/** Stored state is validated when read back; anything invalid counts as absent. */
export const activeUserIdRecord = z.object({
  key: z.literal('activeUserId'),
  userId: z.string().min(1).nullable(),
})

export type ActiveUserIdRecord = z.infer<typeof activeUserIdRecord>

export type DeviceStateRecord =
  | { readonly key: 'activeUserId'; userId: string | null }
  | { readonly key: 'enrollmentPaused'; paused: boolean }
  | { readonly key: 'pendingLibraryDeletions'; libraryIds: string[] }
  | { readonly key: string; userId?: string | null; paused?: boolean; libraryIds?: string[] }

export function deviceTables(db: Dexie): {
  profiles: Table<ProfileRecord, string>
  deviceState: Table<DeviceStateRecord, string>
} {
  return { profiles: db.table('profiles'), deviceState: db.table('deviceState') }
}
