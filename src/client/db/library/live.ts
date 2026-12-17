import { liveQuery, type Collection, type Dexie } from 'dexie'

import type { BackupManifest } from '@/backup/schema'
import { BootstrapRecordSchema, readBootstrapRecord, type BootstrapRecord } from '../library-status'
import type { ManagedDatabase } from '../open'
import { libraryDbName } from '../names'
import {
  libraryTables,
  type ArrangementRecord,
  type ConflictRecord,
  type OutboxEntry,
  type PreferenceRecord,
  type SetlistEntryRecord,
  type SetlistRecord,
  type SongRecord,
  type SongTagRecord,
  type TagRecord,
} from '../records'
import { EntityTypeSchema } from '../../../shared/entities'
import { DeleteMutationSchema } from '../../../shared/mutations'
import { localRevOf, TABLE_OF } from './records'
import { computeDependentFingerprintInTx, readSyncMeta, type SyncMeta } from './sync-operations'
import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { checkIdentity } from './writes'

/**
 * Live reads for library screens (B2 PLAN.md §4.5, §17 AM8). A query follows its handle: while
 * the database is closed (a storage reconnect, a restored page) the last value stays on screen,
 * and when it opens again the query subscribes to the new connection. Nothing is torn down.
 */
export interface Observer {
  /** Re-subscribes, e.g. after the handle was replaced for the same library. */
  restart(): void
  stop(): void
}

export function observe<T>(
  handle: () => ManagedDatabase | null,
  query: (db: Dexie) => Promise<T>,
  onValue: (value: T) => void,
  onError: (error: unknown) => void,
): Observer {
  let current: ManagedDatabase | null = null
  let unsubscribeState: (() => void) | null = null
  let subscription: { unsubscribe(): void } | null = null
  let stopped = false

  const detachQuery = (): void => {
    subscription?.unsubscribe()
    subscription = null
  }
  const attachQuery = (): void => {
    detachQuery()
    const db = current?.db ?? null
    if (stopped || current?.state !== 'open' || db === null) return
    subscription = liveQuery(() => query(db)).subscribe({
      next: onValue,
      error: (error: unknown) => {
        // A read that fails while open is a storage error with Try Again (A3 §15 C5).
        onError(error)
      },
    })
  }
  const attachHandle = (): void => {
    unsubscribeState?.()
    unsubscribeState = null
    detachQuery()
    current = handle()
    if (current === null || stopped) return
    unsubscribeState = current.subscribe((state) => {
      if (state === 'open') attachQuery()
      else detachQuery()
    })
    attachQuery()
  }

  attachHandle()
  return {
    restart: attachHandle,
    stop() {
      stopped = true
      unsubscribeState?.()
      detachQuery()
    },
  }
}

// Queries --------------------------------------------------------------------------------------

export interface LibraryLists {
  readonly songs: readonly SongRecord[]
  readonly tags: readonly TagRecord[]
  readonly songTags: readonly SongTagRecord[]
}

/** Live songs only, without reading tags or tag links (e.g. for Import's duplicate index). */
export async function readLiveSongs(db: Dexie, libraryId: string): Promise<SongRecord[]> {
  const songs = await libraryTables(db).songs.toArray()
  return songs.filter((song) => song.deletedAt === null && song.libraryId === libraryId)
}

/** Live songs, tags and tag links: small tables, read whole (5,000 songs is about 1–2 MB). */
export async function readLists(db: Dexie, libraryId: string): Promise<LibraryLists> {
  const tables = libraryTables(db)
  const [songs, tags, songTags] = await Promise.all([
    readLiveSongs(db, libraryId),
    tables.tags.toArray(),
    tables.songTags.toArray(),
  ])
  return {
    songs,
    tags: tags.filter((tag) => tag.deletedAt === null && tag.libraryId === libraryId),
    songTags: songTags.filter((link) => link.deletedAt === null && link.libraryId === libraryId),
  }
}

export interface LibraryListSnapshot {
  readonly lists: LibraryLists
  readonly record: BootstrapRecord | null
}

/** An explicit transaction bypasses Dexie's live-query cache, which can outlive a suspended tab's
 * connection. Read the rows and their enrollment together even if a peer notification was missed. */
export function readListSnapshot(db: Dexie, session: LibrarySession): Promise<LibraryListSnapshot> {
  const { songs, tags, songTags, meta } = libraryTables(db)
  return db.transaction('r', [songs, tags, songTags, meta], async () => {
    const [lists, record] = await Promise.all([
      readLists(db, session.libraryId),
      readBootstrapRecord(db, session),
    ])
    return { lists, record }
  })
}

export interface SongDetail {
  readonly song: SongRecord | null
  readonly arrangements: readonly ArrangementRecord[]
  readonly tags: readonly TagRecord[]
}

/** Arrangement order: by `createdAt`, then those without one by id (B2 PLAN.md §3.1). */
export function byCreation(a: ArrangementRecord, b: ArrangementRecord): number {
  const left = a.createdAt ?? Number.POSITIVE_INFINITY
  const right = b.createdAt ?? Number.POSITIVE_INFINITY
  if (left !== right) return left - right
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function readSongDetail(songId: string): (db: Dexie) => Promise<SongDetail> {
  return async (db) => {
    const tables = libraryTables(db)
    const song = (await tables.songs.get(songId)) ?? null
    if (song === null || song.deletedAt !== null) return { song: null, arrangements: [], tags: [] }
    const [arrangements, links] = await Promise.all([
      tables.arrangements.where('songId').equals(songId).toArray(),
      tables.songTags.where('songId').equals(songId).toArray(),
    ])
    const tagIds = links.filter((link) => link.deletedAt === null).map((link) => link.tagId)
    const tags = (await tables.tags.bulkGet(tagIds)).filter(
      (tag): tag is TagRecord => tag !== undefined && tag.deletedAt === null,
    )
    return {
      song,
      arrangements: arrangements.filter((entry) => entry.deletedAt === null).sort(byCreation),
      tags,
    }
  }
}

/** One live song as stored now, or `null` when it's gone. */
export async function readSong(db: Dexie, id: string): Promise<SongRecord | null> {
  const record = await libraryTables(db).songs.get(id)
  return record === undefined || record.deletedAt !== null ? null : record
}

/** One live arrangement as stored now, or `null` when it's gone. */
export async function readArrangement(db: Dexie, id: string): Promise<ArrangementRecord | null> {
  const record = await libraryTables(db).arrangements.get(id)
  return record === undefined || record.deletedAt !== null ? null : record
}

export async function readOutboxCount(db: Dexie): Promise<number> {
  return libraryTables(db).outbox.count()
}

/** Live arrangements of the given songs, for the search index (one read, not live). */
export async function readArrangements(
  db: Dexie,
  songIds: readonly string[],
): Promise<ArrangementRecord[]> {
  if (songIds.length === 0) return []
  const rows = await libraryTables(db)
    .arrangements.where('songId')
    .anyOf([...songIds])
    .toArray()
  return rows.filter((row) => row.deletedAt === null).sort(byCreation)
}

/** Every live arrangement, read in pages so building the index never holds one huge array. */
export async function forEachArrangementPage(
  db: Dexie,
  pageSize: number,
  visit: (page: ArrangementRecord[]) => Promise<void> | void,
): Promise<void> {
  const table = libraryTables(db).arrangements
  let last: string | null = null
  for (;;) {
    const query: Collection<ArrangementRecord, string> =
      last === null ? table.orderBy('id') : table.where('id').above(last)
    const page: ArrangementRecord[] = await query.limit(pageSize).toArray()
    if (page.length === 0) return
    last = page.at(-1)?.id ?? null
    await visit(page.filter((row) => row.deletedAt === null))
    if (page.length < pageSize) return
  }
}

// Setlists (C1 PLAN.md §2.2, SET-01–SET-04) ----------------------------------------------------

export function byEntryOrder(a: SetlistEntryRecord, b: SetlistEntryRecord): number {
  if (a.position !== b.position) return a.position - b.position
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export interface SetlistListItem {
  readonly setlist: SetlistRecord
  readonly entryCount: number
}

export async function readSetlists(db: Dexie): Promise<SetlistListItem[]> {
  const tables = libraryTables(db)
  const [setlists, entries] = await Promise.all([
    tables.setlists.toArray(),
    tables.setlistEntries.toArray(),
  ])
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue
    counts.set(entry.setlistId, (counts.get(entry.setlistId) ?? 0) + 1)
  }
  return setlists
    .filter((setlist) => setlist.deletedAt === null)
    .map((setlist) => ({ setlist, entryCount: counts.get(setlist.id) ?? 0 }))
}

export type SetlistEntryStatus = 'ok' | 'archived' | 'missing'

export interface ResolvedSetlistEntry {
  readonly entry: SetlistEntryRecord
  readonly status: SetlistEntryStatus
  /** Live or tombstoned arrangement record if present locally (for SET-04 name precedence). */
  readonly arrangement: ArrangementRecord | null
  /** Live or tombstoned parent song record if present locally. */
  readonly song: SongRecord | null
  /** Live sibling arrangements of the song, in display order, for quick switching. */
  readonly siblings: readonly ArrangementRecord[]
}

export interface SetlistDetail {
  readonly setlist: SetlistRecord | null
  readonly entries: readonly ResolvedSetlistEntry[]
}

export function readSetlistDetail(setlistId: string): (db: Dexie) => Promise<SetlistDetail> {
  return async (db) => {
    const tables = libraryTables(db)
    const setlist = (await tables.setlists.get(setlistId)) ?? null
    if (setlist === null || setlist.deletedAt !== null) return { setlist: null, entries: [] }
    const rawEntries = (await tables.setlistEntries.where('setlistId').equals(setlistId).toArray())
      .filter((entry) => entry.deletedAt === null)
      .sort(byEntryOrder)
    if (rawEntries.length === 0) return { setlist, entries: [] }

    const arrIds = [...new Set(rawEntries.map((entry) => entry.arrangementId))]
    const arrList = await tables.arrangements.bulkGet(arrIds)
    const arrById = new Map<string, ArrangementRecord>()
    for (const arr of arrList) {
      if (arr !== undefined) arrById.set(arr.id, arr)
    }

    const songIds = [...new Set([...arrById.values()].map((arr) => arr.songId))]
    const [songList, siblingList] = await Promise.all([
      tables.songs.bulkGet(songIds),
      songIds.length === 0
        ? Promise.resolve([] as ArrangementRecord[])
        : tables.arrangements.where('songId').anyOf(songIds).toArray(),
    ])
    const songById = new Map<string, SongRecord>()
    for (const song of songList) {
      if (song !== undefined) songById.set(song.id, song)
    }
    const siblingsBySong = new Map<string, ArrangementRecord[]>()
    for (const arr of siblingList) {
      if (arr.deletedAt !== null) continue
      const list = siblingsBySong.get(arr.songId) ?? []
      list.push(arr)
      siblingsBySong.set(arr.songId, list)
    }
    for (const list of siblingsBySong.values()) list.sort(byCreation)

    const resolved: ResolvedSetlistEntry[] = rawEntries.map((entry) => {
      const arrangement = arrById.get(entry.arrangementId) ?? null
      const song = arrangement === null ? null : (songById.get(arrangement.songId) ?? null)
      const isLive =
        arrangement !== null &&
        arrangement.deletedAt === null &&
        song !== null &&
        song.deletedAt === null
      const status: SetlistEntryStatus = !isLive
        ? 'missing'
        : song.isArchived === 1
          ? 'archived'
          : 'ok'
      const siblings = isLive ? (siblingsBySong.get(song.id) ?? []) : []
      return { entry, status, arrangement, song, siblings }
    })
    return { setlist, entries: resolved }
  }
}

export interface LocalImportSnapshot {
  readonly songs: ReadonlyMap<string, SongRecord>
  readonly arrangements: ReadonlyMap<string, ArrangementRecord>
  readonly setlists: ReadonlyMap<string, SetlistRecord>
  readonly setlistEntries: ReadonlyMap<string, SetlistEntryRecord>
}

/** Reads every live record needed to audit artist/tag spellings and missing song details. */
export async function readCatalogAuditSnapshot(
  db: Dexie,
  libraryId: string,
): Promise<{
  readonly songs: SongRecord[]
  readonly arrangements: ArrangementRecord[]
  readonly tags: TagRecord[]
  readonly songTags: SongTagRecord[]
}> {
  const tables = libraryTables(db)
  return db.transaction(
    'r',
    [tables.songs, tables.arrangements, tables.tags, tables.songTags],
    async () => {
      const [songs, arrangements, tags, songTags] = await Promise.all([
        tables.songs
          .filter((row) => row.libraryId === libraryId && row.deletedAt === null)
          .toArray(),
        tables.arrangements
          .filter((row) => row.libraryId === libraryId && row.deletedAt === null)
          .toArray(),
        tables.tags
          .filter((row) => row.libraryId === libraryId && row.deletedAt === null)
          .toArray(),
        tables.songTags
          .filter((row) => row.libraryId === libraryId && row.deletedAt === null)
          .toArray(),
      ])
      return { songs, arrangements, tags, songTags }
    },
  )
}

/** Reads every record (including tombstones) needed to plan a non-destructive setlist import. */
export async function readLocalImportSnapshot(db: Dexie): Promise<LocalImportSnapshot> {
  const tables = libraryTables(db)
  const [songs, arrangements, setlists, setlistEntries] = await Promise.all([
    tables.songs.toArray(),
    tables.arrangements.toArray(),
    tables.setlists.toArray(),
    tables.setlistEntries.toArray(),
  ])
  return {
    songs: new Map(songs.map((row) => [row.id, row])),
    arrangements: new Map(arrangements.map((row) => [row.id, row])),
    setlists: new Map(setlists.map((row) => [row.id, row])),
    setlistEntries: new Map(setlistEntries.map((row) => [row.id, row])),
  }
}

export interface OutboxToken {
  readonly count: number
  /** Canonical digest of `(seq, opId)` pairs so coalesced edits to the same row change the token. */
  readonly token: string
}

export async function readOutboxToken(db: Dexie): Promise<OutboxToken> {
  const rows = await libraryTables(db).outbox.toArray()
  rows.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  const token = rows.map((row) => `${row.seq ?? 0}:${row.opId}`).join('|')
  return { count: rows.length, token }
}

interface BackupRows {
  readonly songs: ReadonlyMap<string, SongRecord>
  readonly arrangements: ReadonlyMap<string, ArrangementRecord>
  readonly setlists: ReadonlyMap<string, SetlistRecord>
  readonly setlistEntries: ReadonlyMap<string, SetlistEntryRecord>
  readonly tags: ReadonlyMap<string, TagRecord>
  readonly songTags: ReadonlyMap<string, SongTagRecord>
  readonly preferences: readonly PreferenceRecord[]
}

export interface FullBackupSnapshot extends BackupRows {
  readonly openConflicts: readonly ConflictRecord[]
}

export type ConflictTarget = Pick<ConflictRecord, 'id' | 'entityType' | 'entityId'>
export interface ConflictCheck extends ConflictTarget {
  readonly status: ConflictRecord['status']
  readonly remoteDeleted: boolean
  readonly remoteLabel: string | null
}

export interface BackupRestoreSnapshot extends BackupRows {
  readonly conflictChecks: readonly ConflictCheck[]
  readonly tagDeletes: OutstandingTagDeletes
}

export interface OutstandingTagDeletes {
  readonly libraryId: string
  readonly tags: ReadonlySet<string>
  readonly songTags: ReadonlySet<string>
}

// Failed and in-flight deletes are still outstanding. Read only the tag portion
// of the compound outbox index, never the contents of unrelated queued edits.
export async function readTagDeletes(
  db: Dexie,
  owner: LibrarySession,
): Promise<OutstandingTagDeletes> {
  const tags = new Set<string>()
  const songTags = new Set<string>()
  await libraryTables(db)
    .outbox.where('entityType')
    .anyOf('tag', 'songTag')
    .each((row) => {
      if (row.userId !== owner.userId || row.libraryId !== owner.libraryId) return
      if (!DeleteMutationSchema.safeParse(row.mutation).success) return
      const ids = row.entityType === 'tag' ? tags : songTags
      ids.add(row.entityId)
    })
  return { libraryId: owner.libraryId, tags, songTags }
}

/** Keep only the state that can affect this preview, never the history of chart bodies. */
export async function readConflictChecks(
  db: Dexie,
  targets: readonly ConflictTarget[],
  hasOrdinaryTags: boolean,
): Promise<ConflictCheck[]> {
  if (!hasOrdinaryTags && targets.length === 0) return []
  const table = libraryTables(db).conflicts
  const entities = new Set(targets.map((item) => `${item.entityType}:${item.entityId}`))
  const hasTags = hasOrdinaryTags || targets.some((item) => item.entityType === 'tag')
  const [matching, open] = await Promise.all([
    table.bulkGet(targets.map((item) => item.id)),
    table.where('status').equals('open').toArray(),
  ])
  const checks = new Map<string, ConflictCheck>()
  for (const row of [...matching, ...open]) {
    if (!row || libraryDbName(row.libraryId) !== db.name) continue
    const { id, entityType, entityId, status, remote } = row
    const tag = hasTags && entityType === 'tag' && status === 'open'
    if (!tag && !entities.has(`${entityType}:${entityId}`)) continue
    const remoteLabel =
      tag &&
      typeof remote === 'object' &&
      remote !== null &&
      'label' in remote &&
      typeof remote.label === 'string'
        ? remote.label
        : null
    checks.set(id, {
      id,
      entityType,
      entityId,
      status,
      remoteDeleted: row.remoteDeleted === true,
      remoteLabel,
    })
  }
  return [...checks.values()].sort((left, right) => left.id.localeCompare(right.id))
}

/** Read the complete restore preview (including tombstones) in one transaction. */
export async function readBackupRestoreSnapshot(
  db: Dexie,
  manifest: Pick<BackupManifest, 'openConflicts' | 'tags'>,
): Promise<BackupRestoreSnapshot> {
  const tables = libraryTables(db)
  return db.transaction(
    'r',
    [
      tables.songs,
      tables.arrangements,
      tables.setlists,
      tables.setlistEntries,
      tables.tags,
      tables.songTags,
      tables.preferences,
      tables.conflicts,
      tables.meta,
      tables.outbox,
    ],
    async () => {
      const { libraryId, value } = BootstrapRecordSchema.parse(await tables.meta.get('bootstrap'))
      if (libraryDbName(libraryId) !== db.name) throw new Error('Library mismatch')
      const [
        songs,
        arrangements,
        setlists,
        setlistEntries,
        tags,
        songTags,
        preferences,
        conflictChecks,
        tagDeletes,
      ] = await Promise.all([
        tables.songs.toArray(),
        tables.arrangements.toArray(),
        tables.setlists.toArray(),
        tables.setlistEntries.toArray(),
        tables.tags.toArray(),
        tables.songTags.toArray(),
        tables.preferences.toArray(),
        readConflictChecks(db, manifest.openConflicts, manifest.tags.length > 0),
        readTagDeletes(db, { libraryId, userId: value.userId }),
      ])
      return {
        conflictChecks,
        tagDeletes,
        songs: new Map(songs.map((row) => [row.id, row])),
        arrangements: new Map(arrangements.map((row) => [row.id, row])),
        setlists: new Map(setlists.map((row) => [row.id, row])),
        setlistEntries: new Map(setlistEntries.map((row) => [row.id, row])),
        tags: new Map(tags.map((row) => [row.id, row])),
        songTags: new Map(songTags.map((row) => [row.id, row])),
        preferences,
      }
    },
  )
}

/**
 * Point-in-time consistent snapshot for full backup export under shared `ACCOUNT_LOCK` +
 * active-profile verification (C2 PLAN.md §1, BAK-02).
 */
export async function readFullBackupSnapshot(
  access: LibraryAccess,
  session: LibrarySession,
): Promise<FullBackupSnapshot> {
  const work = async (): Promise<FullBackupSnapshot> => {
    const db = await checkIdentity(access, session)
    const tables = libraryTables(db)
    return db.transaction(
      'r',
      [
        tables.songs,
        tables.arrangements,
        tables.setlists,
        tables.setlistEntries,
        tables.tags,
        tables.songTags,
        tables.preferences,
        tables.conflicts,
      ],
      async () => {
        const [
          songs,
          arrangements,
          setlists,
          setlistEntries,
          tags,
          songTags,
          preferences,
          conflicts,
        ] = await Promise.all([
          tables.songs.toArray(),
          tables.arrangements.toArray(),
          tables.setlists.toArray(),
          tables.setlistEntries.toArray(),
          tables.tags.toArray(),
          tables.songTags.toArray(),
          tables.preferences.toArray(),
          tables.conflicts.toArray(),
        ])
        return {
          songs: new Map(songs.map((row) => [row.id, row])),
          arrangements: new Map(arrangements.map((row) => [row.id, row])),
          setlists: new Map(setlists.map((row) => [row.id, row])),
          setlistEntries: new Map(setlistEntries.map((row) => [row.id, row])),
          tags: new Map(tags.map((row) => [row.id, row])),
          songTags: new Map(songTags.map((row) => [row.id, row])),
          preferences: preferences.filter((pref) => pref.libraryId === session.libraryId),
          openConflicts: conflicts.filter(
            (conflict) => conflict.libraryId === session.libraryId && conflict.status === 'open',
          ),
        }
      },
    )
  }
  const locks = access.locks
  return locks === undefined ? work() : locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work)
}

export interface ConflictLocalSnapshot {
  readonly localRev: number | null
  readonly localDeleted: boolean
  /** Deterministic child-state fingerprint for parent conflicts (empty string for leaf entities). */
  readonly dependentToken: string
}

export interface SyncSummary {
  readonly pendingCount: number
  readonly failedCount: number
  readonly failedEntries: readonly OutboxEntry[]
  readonly openConflicts: readonly ConflictRecord[]
  /** Live local `(localRev, localDeleted)` captured in the exact same transaction as `openConflicts`. */
  readonly openConflictSnapshots: ReadonlyMap<string, ConflictLocalSnapshot>
  readonly setlistsById: ReadonlyMap<string, SetlistRecord>
  readonly syncMeta: SyncMeta
}

/** Reactive read of outbox counts, open conflicts (with live preconditions), and sync metadata. */
export async function readSyncSummary(db: Dexie, libraryId: string): Promise<SyncSummary> {
  const tables = libraryTables(db)
  return db.transaction(
    'r',
    [
      tables.outbox,
      tables.conflicts,
      tables.meta,
      tables.songs,
      tables.arrangements,
      tables.setlists,
      tables.setlistEntries,
      tables.tags,
      tables.songTags,
    ],
    async () => {
      const [outbox, conflicts, syncMeta, setlists] = await Promise.all([
        tables.outbox.orderBy('seq').toArray(),
        tables.conflicts.toArray(),
        readSyncMeta(db),
        tables.setlists.toArray(),
      ])
      let pendingCount = 0
      const failedEntries: OutboxEntry[] = []
      for (const row of outbox) {
        if (row.libraryId !== libraryId) continue
        if (row.status === 'failed') {
          if (row.lastErrorCode !== 'CONFLICT') failedEntries.push(row)
        } else {
          pendingCount += 1
        }
      }
      const openConflicts = conflicts
        .filter((c) => c.libraryId === libraryId && c.status === 'open')
        .sort((a, b) => a.createdAt - b.createdAt)
      const openConflictSnapshots = new Map<string, ConflictLocalSnapshot>()
      for (const conflict of openConflicts) {
        const parsed = EntityTypeSchema.safeParse(conflict.entityType)
        if (!parsed.success) continue
        const rec = await db
          .table<{ readonly deletedAt: number | null; readonly localRev?: number }, string>(
            TABLE_OF[parsed.data],
          )
          .get(conflict.entityId)
        const dependentToken = await computeDependentFingerprintInTx(
          db,
          parsed.data,
          conflict.entityId,
        )
        openConflictSnapshots.set(conflict.id, {
          localRev: rec === undefined ? null : localRevOf(rec),
          localDeleted: rec === undefined ? true : rec.deletedAt !== null,
          dependentToken,
        })
      }
      const setlistsById = new Map(
        setlists.filter((s) => s.libraryId === libraryId).map((s) => [s.id, s]),
      )
      return {
        pendingCount,
        failedCount: failedEntries.length,
        failedEntries,
        openConflicts,
        openConflictSnapshots,
        setlistsById,
        syncMeta,
      }
    },
  )
}
