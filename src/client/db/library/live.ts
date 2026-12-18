import { liveQuery, type Collection, type Dexie } from 'dexie'

import { readBootstrapRecord, type BootstrapRecord } from '../library-status'
import { readGeneration, sameGeneration, type WriteGeneration } from '../write-generation'
import { captureCut, type ConsentCut } from './consent'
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
import { DeleteMutationSchema, PutMutationSchema } from '../../../shared/mutations'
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
  ownsConflict,
  ownsEntry,
  ownsRecord,
  readIsolatedKeys,
  requireEnrollment,
  strandedConflictKeys,
  unsyncedWork,
} from './ownership'
import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { checkIdentity } from './writes'
import { decisionPairs, reviewToken, validDecision } from './decisions'
import { V2ReceiptSchema } from '../../../shared/api/sync-v2'
import { canonicalJson } from '../../../shared/lossless-json'
import {
  captureIntents,
  matchesReplica,
  isReplica,
  replicaOwner,
  replicaWork,
  restoreTagReservations,
  outputIsolation,
  type Intent,
  type ReplicaOwner,
} from './commands'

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
  return db.transaction(
    'r',
    isReplica(db) ? db.tables : [songs, tags, songTags, meta],
    async () => {
      const empty = { songs: [], tags: [], songTags: [] }
      if (!ownsDatabase(db, session)) return { lists: empty, record: null, ownershipBlocked: true }
      const record = await readBootstrapRecord(db, session)
      if (record === null) {
        // Missing enrollment needs the normal reopen check. A contradictory stamp is not a
        // storage failure: keep observing the enrollment key so a correction can recover.
        const ownershipBlocked = (await meta.get('bootstrap')) !== undefined
        return { lists: empty, record, ownershipBlocked }
      }
      const lists = await readLists(db, session.libraryId)
      if (!isReplica(db)) return { lists, record }
      const isolated = await outputIsolation(db, session)
      return {
        record,
        lists: {
          songs: lists.songs.filter((row) => !isolated.has(entityKey('song', row.id))),
          tags: lists.tags.filter((row) => !isolated.has(entityKey('tag', row.id))),
          songTags: lists.songTags.filter(
            (row) =>
              !isolated.has(entityKey('songTag', row.id)) &&
              !isolated.has(entityKey('song', row.songId)) &&
              !isolated.has(entityKey('tag', row.tagId)),
          ),
        },
      }
    },
  )
}

export interface SongDetail {
  readonly song: SongRecord | null
  readonly arrangements: readonly ArrangementRecord[]
  readonly tags: readonly TagRecord[]
  readonly tagLinks?: readonly SongTagRecord[]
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
    if (!isReplica(db)) return detail(db, new Set())
    return db.transaction('r', db.tables, async () => {
      if (!ownsDatabase(db, owner) || !(await readBootstrapRecord(db, owner)))
        return { song: null, arrangements: [], tags: [] }
      return detail(db, await outputIsolation(db, owner))
    })
  }
  async function detail(db: Dexie, isolated: ReadonlySet<string>): Promise<SongDetail> {
    const tables = libraryTables(db)
    const song = await readSong(db, songId, owner)
    if (song === null || isolated.has(entityKey('song', songId)))
      return { song: null, arrangements: [], tags: [] }
    const [arrangements, links] = await Promise.all([
      readArrangements(db, [songId], owner.libraryId),
      tables.songTags.where('songId').equals(songId).toArray(),
    ])
    const active = links.filter(
      (link) =>
        link.deletedAt === null &&
        ownsRecord(link, owner.libraryId) &&
        !isolated.has(entityKey('songTag', link.id)) &&
        !isolated.has(entityKey('tag', link.tagId)),
    )
    const rows = await tables.tags.bulkGet(active.map((link) => link.tagId))
    const tags: TagRecord[] = [],
      tagLinks: SongTagRecord[] = []
    for (const [index, link] of active.entries()) {
      const tag = rows[index]
      if (tag?.deletedAt !== null || !ownsRecord(tag, owner.libraryId)) continue
      tags.push(tag)
      tagLinks.push(link)
    }
    return {
      song,
      arrangements: arrangements.filter((row) => !isolated.has(entityKey('arrangement', row.id))),
      tags,
      tagLinks,
    }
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
  if (isReplica(db))
    return db.transaction('r', db.tables, async () => {
      if (!(await readBootstrapRecord(db, owner))) return []
      return listSetlists(db, owner, await outputIsolation(db, owner))
    })
  return listSetlists(db, owner, new Set())
}

async function listSetlists(db: Dexie, owner: LibrarySession, isolated: Set<string>) {
  const tables = libraryTables(db)
  const [setlists, entries] = await Promise.all([
    tables.setlists.toArray(),
    tables.setlistEntries.toArray(),
  ])
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (
      entry.deletedAt !== null ||
      !ownsRecord(entry, owner.libraryId) ||
      !exportableEntry(entry, isolated)
    )
      continue
    counts.set(entry.setlistId, (counts.get(entry.setlistId) ?? 0) + 1)
  }
  return setlists
    .filter(
      (setlist) =>
        setlist.deletedAt === null &&
        ownsRecord(setlist, owner.libraryId) &&
        !isolated.has(entityKey('setlist', setlist.id)),
    )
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

export function entryTitle({
  entry,
  arrangement,
  song,
}: Pick<ResolvedSetlistEntry, 'entry' | 'arrangement' | 'song'>): string | null {
  return song?.title ?? entry.songTitle ?? arrangement?.name ?? entry.arrangementName ?? null
}

export function readSetlistDetail(
  setlistId: string,
  owner: LibrarySession,
): (db: Dexie) => Promise<SetlistDetail> {
  return async (db) => {
    const unavailable = { setlist: null, entries: [], incomplete: true }
    if (!ownsDatabase(db, owner)) return unavailable
    const tables = libraryTables(db)
    return db.transaction('r', ownershipTables(db), async () => {
      if ((await readBootstrapRecord(db, owner)) === null) return unavailable
      const setlist = await tables.setlists.get(setlistId)
      if (setlist?.deletedAt !== null) return { setlist: null, entries: [] }
      if (!ownsRecord(setlist, owner.libraryId)) return unavailable
      const isolated = await outputIsolation(db, owner)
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
  tagIds: readonly string[] = [],
): Promise<boolean> {
  const read = async () => {
    const db = await checkIdentity(access, session)
    return db.transaction('r', ownershipTables(db), async (transaction) => {
      await requireEnrollment(db, session)
      const sources = [
        { type: 'song' as const, id: songId },
        ...(arrangementId === null ? [] : [{ type: 'arrangement' as const, id: arrangementId }]),
        ...tagIds.map((id) => ({ type: 'tag' as const, id })),
      ]
      if (tagIds.length) {
        const links = await libraryTables(db).songTags.where('songId').equals(songId).toArray()
        const targets = links.filter((link) => tagIds.includes(link.tagId))
        const checks = targets.map(({ id }) => ({
          type: 'songTag' as const,
          id,
          checkSourceLinks: true,
        }))
        const held = await readIsolatedKeys(transaction, session, undefined, undefined, checks)
        if (checks.some(({ id }) => held.has(entityKey('songTag', id)))) return false
      }
      const isolated = await readIsolatedKeys(transaction, session, undefined, undefined, sources)
      if (isReplica(db)) {
        const disputed = await outputIsolation(db, session)
        if (sources.some(({ type, id }) => disputed.has(entityKey(type, id)))) return false
      }
      if (sources.some(({ type, id }) => isolated.has(entityKey(type, id)))) return false
      const record =
        arrangementId === null ? undefined : await libraryTables(db).arrangements.get(arrangementId)
      return access.library()?.db === db && (!record || record.songId === songId)
    })
  }
  return access.locks ? access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, read) : read()
}

/** Print and bundle output must stay bound to the exact storage and profile which
 * supplied the preview, including when a peer changes only the outbox. */
export async function readOutput(
  access: LibraryAccess,
  session: LibrarySession,
  selection: { songId: string } | { setlistId: string },
) {
  const registry = access.registry()
  const handle = access.library()
  if (!registry || !handle) return null
  const db = await checkIdentity(access, session).catch(() => null)
  if (!db || db !== handle.db) return null
  const snapshot = await db.transaction('r', ownershipTables(db), async () => {
    const generation = await readGeneration(db)
    if (!generation || !(await readBootstrapRecord(db, session))) return null
    if ('setlistId' in selection) {
      const detail = await readSetlistDetail(selection.setlistId, session)(db)
      return { generation, setlist: detail, song: undefined }
    }
    const { songId } = selection
    const isolated = await outputIsolation(db, session)
    if (isolated.has(entityKey('song', songId))) return null
    const raw = await libraryTables(db).arrangements.where('songId').equals(songId).toArray()
    if (
      raw.some(
        (row) =>
          row.deletedAt === null &&
          (!ownsRecord(row, session.libraryId) || isolated.has(entityKey('arrangement', row.id))),
      )
    )
      return null
    const detail = await readSongDetail(songId, session)(db)
    return { generation, song: detail, setlist: undefined }
  })
  const current = () =>
    access.registry() === registry &&
    access.library() === handle &&
    handle.state === 'open' &&
    handle.db === db
  if (!snapshot || !current()) return null
  return {
    ...snapshot,
    verify: async () => {
      if (!current() || (await checkIdentity(access, session)) !== db) return false
      const valid = await db.transaction(
        'r',
        libraryTables(db).meta,
        async () =>
          !!(await readBootstrapRecord(db, session)) &&
          sameGeneration(await readGeneration(db), snapshot.generation),
      )
      return valid && current()
    },
  }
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
    const snapshot = await db.transaction('r', ownershipTables(db), async () => {
      await requireEnrollment(db, session)
      const generation = await readGeneration(db)
      if (!generation) throw new Error('Export unavailable')
      const isolated = await outputIsolation(db, session)
      return { ...(await readCatalogSongs(db, session, isolated, selected)), generation }
    })
    if (access.library()?.db !== db) throw new Error('Export unavailable')
    const { songs, arrangements, chartless, withheld } = snapshot
    if (selected ? withheld || selected.size !== songs.length : withheld && !arrangements.length) {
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
      verify: async () => {
        const current = await checkIdentity(access, session)
        if (current !== db) return false
        const valid = await db.transaction(
          'r',
          libraryTables(db).meta,
          async () =>
            !!(await readBootstrapRecord(db, session)) &&
            sameGeneration(await readGeneration(db), snapshot.generation),
        )
        return valid && access.library()?.db === db
      },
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
  readonly retained?: true
  readonly partialBackup?: true
  /** Opaque confirmation token for the complete database, not an active sync count. */
  readonly token: string
}

export async function readConsent(
  db: Dexie,
  owner: LibrarySession,
): Promise<{ cut: ConsentCut; removal: OutboxToken; owned: number } | null> {
  if (!ownsDatabase(db, owner)) return null
  const consent = await db.transaction('r', ownershipTables(db), async (transaction) => {
    const generation = await readGeneration(db)
    if (!generation || !(await readBootstrapRecord(db, owner))) return null
    const tables = libraryTables(db)
    const rows = await tables.outbox.orderBy('seq').toArray()
    const comparisons = await tables.conflicts.toArray()
    const isolated = await readIsolatedKeys(transaction, owner, rows, comparisons)
    const work = await replicaWork(db, owner, isolated, rows, comparisons)
    const stranded = strandedConflictKeys(rows, comparisons, isolated)
    return {
      generation,
      retained: isReplica(db) && (await db.table('archiveEvidence').count()) > 0,
      count: unsyncedWork(rows, comparisons) + work.physical,
      owned: unsyncedWork(rows, comparisons, isolated) + work.extra,
      partial: isolated.size > 0 || stranded.size > 0,
    }
  })
  if (consent === null) return null
  const cut = await captureCut(db, owner, consent.generation)
  if (cut === null) return null
  return {
    cut,
    owned: consent.owned,
    removal: {
      count: consent.count,
      ...(consent.retained ? { retained: true as const } : {}),
      ...(consent.partial || cut.partial ? { partialBackup: true as const } : {}),
      token: cut.token,
    },
  }
}

export async function readOutboxToken(
  db: Dexie,
  owner: LibrarySession,
): Promise<OutboxToken | null> {
  return (await readConsent(db, owner))?.removal ?? null
}

export interface ConflictCheck extends Pick<
  ConflictRecord,
  'id' | 'entityType' | 'entityId' | 'status'
> {
  readonly remoteDeleted: boolean
  readonly remoteLabel: string | null
}

export interface OutstandingTagDeletes {
  readonly libraryId: string
  readonly tags: ReadonlySet<string>
  readonly songTags: ReadonlySet<string>
  readonly renames: ReadonlySet<string>
  readonly awaitingPull: boolean
}

function restoreChecks(
  owner: LibrarySession,
  rows: readonly OutboxEntry[],
  comparisons: readonly ConflictRecord[],
  isolated: ReadonlySet<string>,
  awaitingPull: boolean,
) {
  const conflictChecks: ConflictCheck[] = []
  for (const row of comparisons) {
    const { id, entityType, entityId, status, remote } = row
    if (!ownsConflict(row, owner) || isolated.has(entityKey(entityType, entityId))) continue
    const remoteLabel =
      entityType === 'tag' &&
      status === 'open' &&
      remote &&
      typeof remote === 'object' &&
      'label' in remote &&
      typeof remote.label === 'string'
        ? remote.label
        : null
    conflictChecks.push({
      id,
      entityType,
      entityId,
      status,
      remoteDeleted: row.remoteDeleted === true,
      remoteLabel,
    })
  }
  const tags = new Set<string>()
  const songTags = new Set<string>()
  const renames = new Set<string>()
  for (const row of rows) {
    if (row.entityType !== 'tag' && row.entityType !== 'songTag') continue
    if (!ownsEntry(row, owner) || isolated.has(entityKey(row.entityType, row.entityId))) continue
    if (DeleteMutationSchema.safeParse(row.mutation).success) {
      const ids = row.entityType === 'tag' ? tags : songTags
      ids.add(row.entityId)
    } else if (
      row.entityType === 'tag' &&
      row.baseRevision !== null &&
      PutMutationSchema.safeParse(row.mutation).success
    ) {
      renames.add(row.entityId)
    }
  }
  return {
    conflictChecks,
    tagDeletes: { libraryId: owner.libraryId, tags, songTags, renames, awaitingPull },
  }
}

export interface BackupRestoreSnapshot {
  readonly conflictChecks: readonly ConflictCheck[]
  readonly tagDeletes: OutstandingTagDeletes
  readonly hasRecoveryWork?: boolean
  readonly fresh?: boolean
  readonly tagReservations?: Awaited<ReturnType<typeof restoreTagReservations>>
  readonly binding?: {
    db: Dexie
    owner: ReplicaOwner | LibrarySession
    generation: WriteGeneration | null
  }
  readonly partialBackup?: boolean
  readonly songs: ReadonlyMap<string, SongRecord>
  readonly arrangements: ReadonlyMap<string, ArrangementRecord>
  readonly setlists: ReadonlyMap<string, SetlistRecord>
  readonly setlistEntries: ReadonlyMap<string, SetlistEntryRecord>
  readonly tags: ReadonlyMap<string, TagRecord>
  readonly songTags: ReadonlyMap<string, SongTagRecord>
  readonly preferences: readonly PreferenceRecord[]
}

export interface FullBackupSnapshot extends Omit<
  BackupRestoreSnapshot,
  'conflictChecks' | 'tagDeletes'
> {
  readonly recovery?: Awaited<ReturnType<typeof captureIntents>>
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
    isReplica(db)
      ? db.tables
      : [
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
      const work = await replicaWork(db, owner, isolated, rows, comparisons)
      const fresh = isReplica(db)
      const generation = fresh ? await readGeneration(db) : null
      if (
        fresh &&
        (!generation || isolated.size || strandedConflictKeys(rows, comparisons, isolated).size)
      )
        throw new Error('Unverified restore destination')
      const principal = generation ? await replicaOwner(db, owner) : null
      const sync = await readSyncMetaInTx(db, owner)
      const fence = fresh ? undefined : await tables.meta.get('tag-delete-through')
      const awaitingPull =
        fence !== undefined &&
        (!ownsRecord(fence, owner.libraryId) ||
          typeof fence.value !== 'string' ||
          !/^[1-9]\d*$/.test(fence.value) ||
          !sync?.cursor ||
          BigInt(sync.cursor) < BigInt(fence.value))
      const tagReservations = principal
        ? await restoreTagReservations(db, principal, Number(sync?.cursor ?? 0), comparisons)
        : undefined
      return {
        fresh,
        ...restoreChecks(owner, rows, comparisons, isolated, awaitingPull),
        hasRecoveryWork:
          rows.length > 0 ||
          comparisons.length > 0 ||
          work.physical > 0 ||
          awaitingPull ||
          (fresh &&
            ((await db.table('archiveEvidence').count()) > 0 ||
              (await db.table('intents').count()) > 0 ||
              (await db.table('shadow').count()) > 0)),
        binding: {
          db,
          owner: principal ?? { userId: owner.userId, libraryId: owner.libraryId },
          generation,
        },
        ...(tagReservations ? { tagReservations } : {}),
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
      isReplica(db)
        ? db.tables
        : [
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
        const fresh = isReplica(db)
        const isolated = await readIsolatedKeys(
          transaction,
          session,
          outbox,
          fresh ? conflicts : projected,
        )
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
        if (fresh && (isolated.size || stranded.size))
          throw new Error('Recovery evidence cannot be exported')
        return {
          ...(fresh ? { fresh: true, recovery: await captureIntents(db, session) } : {}),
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
  readonly decision?: {
    copyAllowed: boolean
    equal: boolean
    missingArrangement?: boolean
    history: readonly ConflictRecord[]
  }
  readonly localRev: number | null
  readonly localDeleted: boolean
  /** Deterministic child-state fingerprint for parent conflicts (empty string for leaf entities). */
  readonly dependentToken: string
}

export interface SyncSummary {
  readonly reviewToken?: string
  readonly resolutionPending?: boolean
  readonly pendingResolutions?: readonly string[]
  readonly verifiedResolution?: string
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
    isReplica(db)
      ? db.tables
      : [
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
      const work = validDb ? await replicaWork(db, owner, isolated, outbox, conflicts) : null
      const stranded = validDb
        ? strandedConflictKeys(outbox, conflicts, isolated)
        : new Set<string>()
      const ownershipBlocked = syncMeta === null || isolated.size > 0 || stranded.size > 0
      const failedEntries: OutboxEntry[] = []
      const discardFingerprints = new Map<string, string>()
      for (const row of outbox) {
        if (!validDb || isolated.has(entityKey(row.entityType, row.entityId))) continue
        if (row.status === 'failed') {
          if (row.lastErrorCode !== 'CONFLICT') {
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
      let resolutionPending = false
      let token: string | undefined
      let verifiedResolution: string | undefined
      if (validDb && isReplica(db)) {
        const principal = await replicaOwner(db, owner)
        token = (await reviewToken(db)) ?? undefined
        if (token && syncMeta) {
          for (const pair of await decisionPairs(db, principal, isolated)) {
            openConflicts.push(pair.conflict)
            openConflictSnapshots.set(pair.conflict.id, {
              localRev: localRevOf(pair.local),
              localDeleted: pair.local.deletedAt !== null,
              dependentToken: token,
              decision: {
                copyAllowed: pair.copyAllowed,
                missingArrangement: pair.endpoints.some((endpoint) => endpoint.local === null),
                equal:
                  !!pair.remote.body &&
                  pair.local.deletedAt === null &&
                  canonicalJson(pair.conflict.local) === canonicalJson(pair.remote.body),
                history: pair.history.map((version) => ({
                  ...pair.conflict,
                  remote: version.body,
                  remoteRevision: version.fact.revision,
                  remoteUpdatedAt: version.fact.updatedAt ?? undefined,
                  remoteDeleted: version.fact.state === 'tombstone',
                })),
              },
            })
          }
        }
        resolutionPending = !!work?.pendingResolutions.length
        pendingCount = work?.pendingCount ?? 0
        const last = await tables.meta.get('verified-resolution')
        if (
          last &&
          ownsRecord(last, libraryId) &&
          last.value &&
          typeof last.value === 'object' &&
          'owner' in last.value &&
          canonicalJson(last.value.owner) === canonicalJson(principal) &&
          'opId' in last.value &&
          typeof last.value.opId === 'string'
        ) {
          const intent = await db.table<Intent, string>('intents').get(last.value.opId)
          if (
            intent?.resolution &&
            matchesReplica(intent, principal) &&
            validDecision(principal, intent.resolution, intent.desired, intent.before) &&
            V2ReceiptSchema.safeParse(intent.outcome).success &&
            intent.outcome?.reason === null &&
            intent.id === intent.outcome.opId
          )
            verifiedResolution = intent.id
        }
      }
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
        ...(isReplica(db)
          ? {
              reviewToken: token,
              resolutionPending,
              pendingResolutions: work?.pendingResolutions,
              verifiedResolution,
            }
          : {}),
        partialBackup: isolated.size > 0 || stranded.size > 0,
        unsyncedCount: work ? unsyncedWork(outbox, conflicts, isolated) + work.extra : 0,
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
