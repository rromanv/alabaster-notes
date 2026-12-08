import { liveQuery, type Collection, type Dexie } from 'dexie'

import type { ManagedDatabase } from '../open'
import {
  libraryTables,
  type ArrangementRecord,
  type SongRecord,
  type SongTagRecord,
  type TagRecord,
} from '../records'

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

/** Live songs, tags and tag links: small tables, read whole (5,000 songs is about 1–2 MB). */
export async function readLists(db: Dexie): Promise<LibraryLists> {
  const tables = libraryTables(db)
  const [songs, tags, songTags] = await Promise.all([
    tables.songs.toArray(),
    tables.tags.toArray(),
    tables.songTags.toArray(),
  ])
  return {
    songs: songs.filter((song) => song.deletedAt === null),
    tags: tags.filter((tag) => tag.deletedAt === null),
    songTags: songTags.filter((link) => link.deletedAt === null),
  }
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
