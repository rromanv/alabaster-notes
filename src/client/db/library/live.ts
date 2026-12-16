import { liveQuery, type Collection, type Dexie } from 'dexie'

import { readBootstrapRecord, type BootstrapRecord } from '../library-status'
import type { ManagedDatabase } from '../open'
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
import { EntityTypeSchema, RESERVED_BODY_KEYS } from '../../../shared/entities'
import { bodyOf, localRevOf, TABLE_OF, type RecordOfType } from './records'
import {
  computeDependentFingerprintInTx,
  discardFingerprintInTx,
  DEFAULT_SYNC_META,
  readSyncMetaInTx,
  type SyncMeta,
} from './sync-operations'
import {
  entityKey,
  ownershipTables,
  ownsDatabase,
  ownsEntry,
  ownsRecord,
  readIsolatedKeys,
  requireEnrollment,
  strandedConflictKeys,
} from './ownership'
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
    // Keep Dexie's async observation scope alive across dependent reads in the transaction.
    subscription = liveQuery(async () => query(db)).subscribe({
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
  return songs.filter((song) => song.deletedAt === null && ownsRecord(song, libraryId))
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
    tags: tags.filter((tag) => tag.deletedAt === null && ownsRecord(tag, libraryId)),
    songTags: songTags.filter((link) => link.deletedAt === null && ownsRecord(link, libraryId)),
  }
}

export interface LibraryListSnapshot {
  readonly lists: LibraryLists
  readonly record: BootstrapRecord | null
  readonly ownershipBlocked?: boolean
}

/** An explicit transaction bypasses Dexie's live-query cache, which can outlive a suspended tab's
 * connection. Read the rows and their enrollment together even if a peer notification was missed. */
export function readListSnapshot(db: Dexie, session: LibrarySession): Promise<LibraryListSnapshot> {
  const { songs, tags, songTags, meta } = libraryTables(db)
  return db.transaction('r', [songs, tags, songTags, meta], async () => {
    const empty = { songs: [], tags: [], songTags: [] }
    if (!ownsDatabase(db, session)) return { lists: empty, record: null, ownershipBlocked: true }
    const record = await readBootstrapRecord(db, session)
    if (record === null) {
      // Missing enrollment needs the normal reopen check. A contradictory stamp is not a
      // storage failure: keep observing the enrollment key so a correction can recover.
      const ownershipBlocked = (await meta.get('bootstrap')) !== undefined
      return { lists: empty, record, ownershipBlocked }
    }
    return { lists: await readLists(db, session.libraryId), record }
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

export function readSongDetail(
  songId: string,
  owner: LibrarySession,
): (db: Dexie) => Promise<SongDetail> {
  return async (db) => {
    const tables = libraryTables(db)
    const song = await readSong(db, songId, owner)
    if (song === null) return { song: null, arrangements: [], tags: [] }
    const [arrangements, links] = await Promise.all([
      readArrangements(db, [songId], owner.libraryId),
      tables.songTags.where('songId').equals(songId).toArray(),
    ])
    const tagIds = links
      .filter((link) => link.deletedAt === null && ownsRecord(link, owner.libraryId))
      .map((link) => link.tagId)
    const tags = (await tables.tags.bulkGet(tagIds)).filter(
      (tag): tag is TagRecord => tag?.deletedAt === null && ownsRecord(tag, owner.libraryId),
    )
    return { song, arrangements, tags }
  }
}

/** One live song as stored now, or `null` when it's gone. */
export async function readSong(
  db: Dexie,
  id: string,
  owner: LibrarySession,
): Promise<SongRecord | null> {
  if (!ownsDatabase(db, owner)) return null
  const record = await libraryTables(db).songs.get(id)
  return record?.deletedAt === null && ownsRecord(record, owner.libraryId) ? record : null
}

/** One live arrangement as stored now, or `null` when it's gone. */
export async function readArrangement(
  db: Dexie,
  id: string,
  owner: LibrarySession,
): Promise<ArrangementRecord | null> {
  if (!ownsDatabase(db, owner)) return null
  const record = await libraryTables(db).arrangements.get(id)
  return record?.deletedAt === null && ownsRecord(record, owner.libraryId) ? record : null
}

export { readOutboxCount } from '../library-counts'

/** Live arrangements of the given songs, for the search index (one read, not live). */
export async function readArrangements(
  db: Dexie,
  songIds: readonly string[],
  libraryId: string,
): Promise<ArrangementRecord[]> {
  if (songIds.length === 0 || !ownsDatabase(db, { libraryId })) return []
  const rows = await libraryTables(db)
    .arrangements.where('songId')
    .anyOf([...songIds])
    .toArray()
  return rows.filter((row) => row.deletedAt === null && ownsRecord(row, libraryId)).sort(byCreation)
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

export async function readSetlists(db: Dexie, owner: LibrarySession): Promise<SetlistListItem[]> {
  if (!ownsDatabase(db, owner)) return []
  const tables = libraryTables(db)
  const [setlists, entries] = await Promise.all([
    tables.setlists.toArray(),
    tables.setlistEntries.toArray(),
  ])
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.deletedAt !== null || !ownsRecord(entry, owner.libraryId)) continue
    counts.set(entry.setlistId, (counts.get(entry.setlistId) ?? 0) + 1)
  }
  return setlists
    .filter((setlist) => setlist.deletedAt === null && ownsRecord(setlist, owner.libraryId))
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
  /** A filtered export is safe, but a performance must not silently skip disputed entries. */
  readonly incomplete?: boolean
}

export function readSetlistDetail(
  setlistId: string,
  owner: LibrarySession,
): (db: Dexie) => Promise<SetlistDetail> {
  return async (db) => {
    const unavailable = { setlist: null, entries: [], incomplete: true }
    if (!ownsDatabase(db, owner)) return unavailable
    const tables = libraryTables(db)
    return db.transaction('r', ownershipTables(db), async (transaction) => {
      if ((await readBootstrapRecord(db, owner)) === null) return unavailable
      const setlist = await tables.setlists.get(setlistId)
      if (setlist?.deletedAt !== null) return { setlist: null, entries: [] }
      if (!ownsRecord(setlist, owner.libraryId)) return unavailable
      const isolated = await readIsolatedKeys(transaction, owner)
      if (isolated.has(entityKey('setlist', setlistId))) return unavailable
      const liveEntries = (
        await tables.setlistEntries.where('setlistId').equals(setlistId).toArray()
      ).filter((entry) => entry.deletedAt === null)
      const rawEntries = liveEntries
        .filter((entry) => ownsRecord(entry, owner.libraryId) && exportableEntry(entry, isolated))
        .sort(byEntryOrder)
      if (rawEntries.length === 0)
        return { setlist, entries: [], incomplete: liveEntries.length > 0 }

      const arrIds = [...new Set(rawEntries.map((entry) => entry.arrangementId))]
      const arrList = await tables.arrangements.bulkGet(arrIds)
      const arrById = new Map<string, ArrangementRecord>()
      const foreign = new Set<string>()
      for (const arr of arrList) {
        if (arr === undefined) continue
        if (ownsRecord(arr, owner.libraryId) && !isolated.has(entityKey('song', arr.songId)))
          arrById.set(arr.id, arr)
        else foreign.add(arr.id)
      }

      const songIds = [...new Set([...arrById.values()].map((arr) => arr.songId))]
      const [songList, siblingList] = await Promise.all([
        tables.songs.bulkGet(songIds),
        songIds.length === 0
          ? Promise.resolve([] as ArrangementRecord[])
          : tables.arrangements.where('songId').anyOf(songIds).toArray(),
      ])
      const songById = new Map<string, SongRecord>()
      const foreignSongs = new Set<string>()
      for (const song of songList) {
        if (song === undefined) continue
        if (ownsRecord(song, owner.libraryId)) songById.set(song.id, song)
        else foreignSongs.add(song.id)
      }
      for (const arr of arrById.values()) if (foreignSongs.has(arr.songId)) foreign.add(arr.id)
      const siblingsBySong = new Map<string, ArrangementRecord[]>()
      for (const arr of siblingList) {
        if (
          arr.deletedAt !== null ||
          !ownsRecord(arr, owner.libraryId) ||
          isolated.has(entityKey('arrangement', arr.id))
        )
          continue
        const list = siblingsBySong.get(arr.songId) ?? []
        list.push(arr)
        siblingsBySong.set(arr.songId, list)
      }
      for (const list of siblingsBySong.values()) list.sort(byCreation)

      // A genuinely missing link retains its cached label. A contradictory link must not export it.
      const resolved: ResolvedSetlistEntry[] = rawEntries
        .filter((entry) => !foreign.has(entry.arrangementId))
        .map((entry) => {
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
      return { setlist, entries: resolved, incomplete: resolved.length !== liveEntries.length }
    })
  }
}

// A missing arrangement is portable unless the queue or an open conflict contradicts it.
function exportableEntry(entry: SetlistEntryRecord, isolated: ReadonlySet<string>): boolean {
  return (
    !isolated.has(entityKey('setlistEntry', entry.id)) &&
    !isolated.has(entityKey('setlist', entry.setlistId)) &&
    !isolated.has(entityKey('arrangement', entry.arrangementId))
  )
}

export interface LocalImportSnapshot {
  readonly songs: ReadonlyMap<string, SongRecord>
  readonly arrangements: ReadonlyMap<string, ArrangementRecord>
  readonly setlists: ReadonlyMap<string, SetlistRecord>
  readonly setlistEntries: ReadonlyMap<string, SetlistEntryRecord>
}

/** Do not label a withheld chart as missing. Only verified song IDs can leave this read. */
async function readCatalogSongs(
  db: Dexie,
  owner: LibrarySession,
  isolated: ReadonlySet<string>,
  selection?: ReadonlySet<string>,
) {
  const tables = libraryTables(db)
  let withheld = false
  const songs = await tables.songs
    .filter((song) => {
      if (song.deletedAt !== null || (selection && !selection.has(song.id))) return false
      if (ownsRecord(song, owner.libraryId) && !isolated.has(entityKey('song', song.id)))
        return true
      withheld = true
      return false
    })
    .toArray()
  const songIds = new Set(songs.map((row) => row.id))
  const chartless = new Set(songIds)
  const arrangements = await tables.arrangements
    .filter((row) => {
      if (row.deletedAt !== null || !songIds.has(row.songId)) return false
      chartless.delete(row.songId)
      if (ownsRecord(row, owner.libraryId) && !isolated.has(entityKey('arrangement', row.id)))
        return true
      withheld = true
      return false
    })
    .toArray()
  return { songs, songIds, arrangements, chartless, withheld }
}

/** Never let a disputed spelling or relationship become a source for a different key. */
export async function readCatalogAuditSnapshot(
  db: Dexie,
  owner: LibrarySession,
): Promise<{
  readonly songs: SongRecord[]
  readonly arrangements: ArrangementRecord[]
  readonly tags: TagRecord[]
  readonly songTags: SongTagRecord[]
  readonly unavailable: boolean
}> {
  const tables = libraryTables(db)
  return db.transaction('r', ownershipTables(db), async (transaction) => {
    if (!ownsDatabase(db, owner) || !(await readBootstrapRecord(db, owner))) {
      return { songs: [], arrangements: [], tags: [], songTags: [], unavailable: true }
    }
    const isolated = await readIsolatedKeys(transaction, owner)
    const eligible = (
      type: keyof RecordOfType,
      row: { id: string; libraryId: string; deletedAt: number | null },
    ) =>
      row.deletedAt === null &&
      ownsRecord(row, owner.libraryId) &&
      !isolated.has(entityKey(type, row.id))
    const [{ songs, songIds, arrangements }, tags] = await Promise.all([
      readCatalogSongs(db, owner, isolated),
      tables.tags.filter((row) => eligible('tag', row)).toArray(),
    ])
    const tagIds = new Set(tags.map((row) => row.id))
    const songTags = await tables.songTags
      .filter((row) => eligible('songTag', row) && songIds.has(row.songId) && tagIds.has(row.tagId))
      .toArray()
    return { songs, arrangements, tags, songTags, unavailable: false }
  })
}

/** A recovery may outlive its source. Absence is safe; contrary ownership or a different
 * stored parent is not. Do not require a live record to export a deleted draft. */
export async function canExportDraft(
  access: LibraryAccess,
  session: LibrarySession,
  songId: string,
  arrangementId: string | null,
): Promise<boolean> {
  const read = async () => {
    const db = await checkIdentity(access, session)
    return db.transaction('r', ownershipTables(db), async (transaction) => {
      await requireEnrollment(db, session)
      const sources = [
        { type: 'song' as const, id: songId },
        ...(arrangementId === null ? [] : [{ type: 'arrangement' as const, id: arrangementId }]),
      ]
      const isolated = await readIsolatedKeys(transaction, session, undefined, undefined, sources)
      if (sources.some(({ type, id }) => isolated.has(entityKey(type, id)))) return false
      const record =
        arrangementId === null ? undefined : await libraryTables(db).arrangements.get(arrangementId)
      return access.library()?.db === db && (!record || record.songId === songId)
    })
  }
  return access.locks ? access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, read) : read()
}

/** Titles and files must come from the same verified read, not a cached selection. */
export async function readSongExport(
  access: LibraryAccess,
  session: LibrarySession,
  ids?: readonly string[],
) {
  const read = async () => {
    const db = await checkIdentity(access, session)
    const selected = ids === undefined ? undefined : new Set(ids)
    const snapshot = await db.transaction('r', ownershipTables(db), async (transaction) => {
      await requireEnrollment(db, session)
      const isolated = await readIsolatedKeys(transaction, session)
      return readCatalogSongs(db, session, isolated, selected)
    })
    if (access.library()?.db !== db) throw new Error('Export unavailable')
    const { songs, arrangements, chartless, withheld } = snapshot
    if (!arrangements.length && (withheld || (selected && selected.size !== songs.length))) {
      throw new Error('Export unavailable')
    }
    const verified = new Set(arrangements.map((row) => row.songId))
    const byId = new Map(
      songs
        .filter((song) => verified.has(song.id) || chartless.has(song.id))
        .map((song) => [song.id, song]),
    )
    return {
      songs: selected
        ? [...selected].map((id) => byId.get(id)).filter((song) => song !== undefined)
        : [...byId.values()],
      arrangements: arrangements.sort(byCreation),
    }
  }
  return access.locks ? access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, read) : read()
}

/** Reads every record (including tombstones) needed to plan a non-destructive setlist import. */
export async function readLocalImportSnapshot(
  db: Dexie,
  owner: LibrarySession,
): Promise<LocalImportSnapshot> {
  const tables = libraryTables(db)
  return db.transaction('r', ownershipTables(db), async (transaction) => {
    await requireEnrollment(db, owner)
    const [songs, arrangements, setlists, setlistEntries] = await Promise.all([
      tables.songs.toArray(),
      tables.arrangements.toArray(),
      tables.setlists.toArray(),
      tables.setlistEntries.toArray(),
    ])
    // Matching considers every song, even for an unrelated file. Never project unverified
    // choices, or turn an occupied key into a seemingly available import destination.
    const isolated = await readIsolatedKeys(transaction, owner)
    if (
      [songs, arrangements, setlists, setlistEntries].some((rows) =>
        rows.some((row) => !ownsRecord(row, owner.libraryId)),
      ) ||
      [...isolated].some((key) => !key.startsWith('tag:') && !key.startsWith('songTag:'))
    )
      throw new Error('Import ownership unavailable')
    return {
      songs: new Map(songs.map((row) => [row.id, row])),
      arrangements: new Map(arrangements.map((row) => [row.id, row])),
      setlists: new Map(setlists.map((row) => [row.id, row])),
      setlistEntries: new Map(setlistEntries.map((row) => [row.id, row])),
    }
  })
}

export interface OutboxToken {
  readonly count: number
  readonly partialBackup?: true
  /** Opaque confirmation token for the complete database, not an active sync count. */
  readonly token: string
}

export async function readOutboxToken(
  db: Dexie,
  owner: LibrarySession,
): Promise<OutboxToken | null> {
  if (!ownsDatabase(db, owner)) return null
  // Consent covers every physical row, even without valid bootstrap or sync metadata.
  const consent = await db.transaction(
    'r',
    [...ownershipTables(db), libraryTables(db).preferences],
    async (transaction) => {
      const tables = libraryTables(db)
      const rows = await tables.outbox.orderBy('seq').toArray()
      const comparisons = await tables.conflicts.toArray()
      const isolated = await readIsolatedKeys(transaction, owner, rows, comparisons)
      const stranded = strandedConflictKeys(rows, comparisons, isolated)
      const stamps = rows.map((row) => [
        row.seq,
        row.opId,
        row.userId,
        row.libraryId,
        ownsEntry(row, owner),
        isolated.has(entityKey(row.entityType, row.entityId)),
        stranded.has(entityKey(row.entityType, row.entityId)),
      ])
      // Unqueued records can also be omitted from a backup. Check only at destructive
      // preflight/confirmation, not on every reactive sync summary or claim.
      let partial = isolated.size > 0 || stranded.size > 0
      for (const table of [...Object.values(TABLE_OF), 'preferences']) {
        if (partial) break
        const mismatch = await transaction
          .table<{ libraryId: string }, string>(table)
          .filter((row) => !ownsRecord(row, owner.libraryId))
          .first()
        partial = mismatch !== undefined
      }
      return { stamps, partial }
    },
  )
  if (!consent.partial && consent.stamps.length === 0) return { count: 0, token: '' }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(consent)),
  )
  return {
    count: consent.stamps.length,
    ...(consent.partial ? { partialBackup: true as const } : {}),
    token: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    ),
  }
}

export interface BackupRestoreSnapshot {
  readonly partialBackup?: boolean
  readonly songs: ReadonlyMap<string, SongRecord>
  readonly arrangements: ReadonlyMap<string, ArrangementRecord>
  readonly setlists: ReadonlyMap<string, SetlistRecord>
  readonly setlistEntries: ReadonlyMap<string, SetlistEntryRecord>
  readonly tags: ReadonlyMap<string, TagRecord>
  readonly songTags: ReadonlyMap<string, SongTagRecord>
  readonly preferences: readonly PreferenceRecord[]
}

export interface FullBackupSnapshot extends BackupRestoreSnapshot {
  readonly partial: boolean
  /** Recheck in-memory references against the same snapshot without exposing isolated IDs. */
  readonly excludesDraft?: (songId: string, arrangementId: string | null) => boolean
  readonly openConflicts: readonly ConflictRecord[]
}

/** Preview must not treat an occupied ID as absent or disclose an unverified local label. */
export async function readBackupRestoreSnapshot(
  db: Dexie,
  owner: LibrarySession,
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
      tables.meta,
      tables.outbox,
      tables.conflicts,
    ],
    async (transaction) => {
      await requireEnrollment(db, owner)
      const [songs, arrangements, setlists, setlistEntries, tags, songTags, preferences] =
        await Promise.all([
          tables.songs.toArray(),
          tables.arrangements.toArray(),
          tables.setlists.toArray(),
          tables.setlistEntries.toArray(),
          tables.tags.toArray(),
          tables.songTags.toArray(),
          tables.preferences.toArray(),
        ])
      for (const records of [
        songs,
        arrangements,
        setlists,
        setlistEntries,
        tags,
        songTags,
        preferences,
      ]) {
        if (records.some((record) => !ownsRecord(record, owner.libraryId))) {
          throw new Error('Restore ownership unavailable')
        }
      }
      const [rows, comparisons] = await Promise.all([
        tables.outbox.toArray(),
        tables.conflicts.toArray(),
      ])
      const isolated = await readIsolatedKeys(transaction, owner, rows, comparisons)
      return {
        partialBackup:
          isolated.size > 0 || strandedConflictKeys(rows, comparisons, isolated).size > 0,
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
        tables.meta,
        tables.outbox,
      ],
      async (transaction) => {
        await requireEnrollment(db, session)
        const [
          songs,
          arrangements,
          setlists,
          setlistEntries,
          tags,
          songTags,
          preferences,
          conflicts,
          outbox,
        ] = await Promise.all([
          tables.songs.toArray(),
          tables.arrangements.toArray(),
          tables.setlists.toArray(),
          tables.setlistEntries.toArray(),
          tables.tags.toArray(),
          tables.songTags.toArray(),
          tables.preferences.toArray(),
          tables.conflicts.toArray(),
          tables.outbox.toArray(),
        ])
        const local = (row: { libraryId: string }) => ownsRecord(row, session.libraryId)
        const foreignSongs = new Set(songs.filter((row) => !local(row)).map((row) => row.id))
        const foreignArrangements = new Set(
          arrangements
            .filter((row) => !local(row) || foreignSongs.has(row.songId))
            .map((row) => row.id),
        )
        const entities = {
          songs: new Map(songs.filter(local).map((row) => [row.id, row])),
          arrangements: new Map(
            arrangements
              .filter((row) => !foreignArrangements.has(row.id))
              .map((row) => [row.id, row]),
          ),
          setlists: new Map(setlists.filter(local).map((row) => [row.id, row])),
          setlistEntries: new Map(
            setlistEntries
              .filter((row) => local(row) && !foreignArrangements.has(row.arrangementId))
              .map((row) => [row.id, row]),
          ),
          tags: new Map(tags.filter(local).map((row) => [row.id, row])),
          songTags: new Map(songTags.filter(local).map((row) => [row.id, row])),
        }
        // Archive export uses the current record for the local side. Never export a stamped
        // body; only substitute an independent local record if both stamps match enrollment.
        const projected = conflicts.map((conflict) => {
          const side = conflict.local
          if (
            conflict.status !== 'open' ||
            conflict.libraryId !== session.libraryId ||
            typeof side !== 'object' ||
            side === null ||
            !('userId' in side) ||
            !('libraryId' in side) ||
            side.userId !== session.userId ||
            side.libraryId !== session.libraryId ||
            RESERVED_BODY_KEYS.some((key) => key !== 'libraryId' && Object.hasOwn(side, key))
          )
            return conflict
          const parsed = EntityTypeSchema.safeParse(conflict.entityType)
          if (!parsed.success) return conflict
          const record = entities[TABLE_OF[parsed.data]].get(conflict.entityId)
          if (record === undefined) return conflict
          return { ...conflict, local: bodyOf(parsed.data, record) }
        })
        const isolated = await readIsolatedKeys(transaction, session, outbox, projected)
        const stranded = strandedConflictKeys(outbox, projected, isolated)
        // Include records which have no operation of their own but depend on a barred key.
        for (const [id, arr] of entities.arrangements) {
          if (isolated.has(entityKey('song', arr.songId)))
            isolated.add(entityKey('arrangement', id))
        }
        for (const [id, entry] of entities.setlistEntries) {
          if (!exportableEntry(entry, isolated)) isolated.add(entityKey('setlistEntry', id))
        }
        for (const [id, link] of entities.songTags) {
          if (
            isolated.has(entityKey('song', link.songId)) ||
            isolated.has(entityKey('tag', link.tagId))
          )
            isolated.add(entityKey('songTag', id))
        }
        for (const type of Object.keys(TABLE_OF) as (keyof RecordOfType)[]) {
          const records = entities[TABLE_OF[type]]
          for (const id of records.keys()) if (isolated.has(entityKey(type, id))) records.delete(id)
        }
        return {
          ...entities,
          excludesDraft: (songId, arrangementId) =>
            foreignSongs.has(songId) ||
            isolated.has(entityKey('song', songId)) ||
            (arrangementId !== null &&
              (foreignArrangements.has(arrangementId) ||
                (entities.arrangements.has(arrangementId) &&
                  entities.arrangements.get(arrangementId)?.songId !== songId) ||
                isolated.has(entityKey('arrangement', arrangementId)))),
          partial:
            isolated.size > 0 ||
            stranded.size > 0 ||
            preferences.some((row) => !local(row)) ||
            songs.length !== entities.songs.size ||
            arrangements.length !== entities.arrangements.size ||
            setlists.length !== entities.setlists.size ||
            setlistEntries.length !== entities.setlistEntries.size ||
            tags.length !== entities.tags.size ||
            songTags.length !== entities.songTags.size,
          preferences: preferences.filter(local),
          openConflicts: projected.filter(
            (conflict) =>
              local(conflict) &&
              conflict.status === 'open' &&
              !stranded.has(entityKey(conflict.entityType, conflict.entityId)) &&
              !isolated.has(entityKey(conflict.entityType, conflict.entityId)),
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
  readonly ownershipBlocked: boolean
  readonly partialBackup?: boolean
  /** Includes owned failures without a reviewable comparison, but never counts a comparison twice. */
  readonly unsyncedCount: number
  readonly pendingCount: number
  readonly failedCount: number
  readonly failedEntries: readonly OutboxEntry[]
  readonly discardFingerprints: ReadonlyMap<string, string>
  readonly openConflicts: readonly ConflictRecord[]
  /** Live local `(localRev, localDeleted)` captured in the exact same transaction as `openConflicts`. */
  readonly openConflictSnapshots: ReadonlyMap<string, ConflictLocalSnapshot>
  readonly setlistsById: ReadonlyMap<string, SetlistRecord>
  readonly syncMeta: SyncMeta
}

/** Reactive read of outbox counts, open conflicts (with live preconditions), and sync metadata. */
export async function readSyncSummary(db: Dexie, owner: LibrarySession): Promise<SyncSummary> {
  const { libraryId } = owner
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
    async (transaction) => {
      const [outbox, conflicts, syncMeta, setlists] = await Promise.all([
        tables.outbox.orderBy('seq').toArray(),
        tables.conflicts.toArray(),
        readSyncMetaInTx(db, owner),
        tables.setlists.toArray(),
      ])
      let pendingCount = 0
      // A foreign sync cursor blocks syncing, not access to this owner's enrolled library.
      const validDb =
        syncMeta !== null ||
        (ownsDatabase(db, owner) && (await readBootstrapRecord(db, owner)) !== null)
      const isolated = validDb
        ? await readIsolatedKeys(transaction, owner, outbox, conflicts)
        : new Set<string>()
      const stranded = validDb
        ? strandedConflictKeys(outbox, conflicts, isolated)
        : new Set<string>()
      const ownershipBlocked = syncMeta === null || isolated.size > 0 || stranded.size > 0
      let strandedCount = 0
      const failedEntries: OutboxEntry[] = []
      const discardFingerprints = new Map<string, string>()
      for (const row of outbox) {
        if (!validDb || isolated.has(entityKey(row.entityType, row.entityId))) continue
        if (row.status === 'failed') {
          if (row.lastErrorCode === 'CONFLICT') {
            if (stranded.has(entityKey(row.entityType, row.entityId))) strandedCount += 1
          } else {
            failedEntries.push(row)
            discardFingerprints.set(
              row.opId,
              await discardFingerprintInTx(transaction, owner, row, isolated),
            )
          }
        } else {
          pendingCount += 1
        }
      }
      const visible = conflicts
        .filter(
          (c) =>
            validDb &&
            c.libraryId === libraryId &&
            c.status === 'open' &&
            !stranded.has(entityKey(c.entityType, c.entityId)) &&
            !isolated.has(entityKey(c.entityType, c.entityId)),
        )
        .sort((a, b) => a.createdAt - b.createdAt)
      const openConflictSnapshots = new Map<string, ConflictLocalSnapshot>()
      const openConflicts: ConflictRecord[] = []
      for (const conflict of visible) {
        const parsed = EntityTypeSchema.safeParse(conflict.entityType)
        if (!parsed.success) continue
        const rec = await transaction
          .table<RecordOfType[typeof parsed.data], string>(TABLE_OF[parsed.data])
          .get(conflict.entityId)
        if (rec !== undefined && !ownsRecord(rec, libraryId)) continue
        // Pair what the dialog displays with the exact revision it can resolve. Keep the
        // preserved alternative when there is no record; never rewrite the stored conflict here.
        openConflicts.push(
          rec === undefined
            ? conflict
            : {
                ...conflict,
                local: bodyOf(parsed.data, rec),
                localDeleted: rec.deletedAt !== null,
                localUpdatedAt: rec.updatedAt,
              },
        )
        const dependentToken = await computeDependentFingerprintInTx(
          transaction,
          owner,
          parsed.data,
          conflict.entityId,
          isolated,
        )
        openConflictSnapshots.set(conflict.id, {
          localRev: rec === undefined ? null : localRevOf(rec),
          localDeleted: rec === undefined ? true : rec.deletedAt !== null,
          dependentToken,
        })
      }
      const setlistsById = new Map(
        setlists
          .filter(
            (s) => validDb && ownsRecord(s, libraryId) && !isolated.has(entityKey('setlist', s.id)),
          )
          .map((s) => [s.id, s]),
      )
      return {
        ownershipBlocked,
        partialBackup: isolated.size > 0 || stranded.size > 0,
        unsyncedCount: pendingCount + failedEntries.length + openConflicts.length + strandedCount,
        pendingCount,
        failedCount: failedEntries.length,
        failedEntries,
        discardFingerprints,
        openConflicts,
        openConflictSnapshots,
        setlistsById,
        syncMeta: syncMeta ?? DEFAULT_SYNC_META,
      }
    },
  )
}
