import { defineStore } from 'pinia'
import { computed, ref, shallowRef, triggerRef, watch } from 'vue'

import type { LibraryAccess, LibrarySession } from '@/db/library/access'
import {
  byCreation,
  forEachArrangementPage,
  observe,
  readArrangements,
  readLists,
  readLiveSongs,
  readSyncSummary,
  type LibraryLists,
  type Observer,
  type SyncSummary,
} from '@/db/library/live'
import type { WriteDeps } from '@/db/library/operations'
import { ownsRecord } from '@/db/library/ownership'
import { isValidLibraryId, libraryDbName } from '@/db/names'
import type { ManagedDatabase } from '@/db/open'
import { touchedAtOf, touchRevOf } from '@/db/library/records'
import type { ArrangementRecord, SongRecord } from '@/db/records'
import { isChunkLoadError } from '@/lib/chunk-error'
import type { ListSong } from '@/library/filters'
import { titleMatches, type RowSummary } from '@/library/search'
import type { SongIndex } from '@/library/song-index'

import { useAccountStore } from './account'
import { useReadinessStore } from './readiness'

/**
 * The open songbook (B2 PLAN.md §4.1, §5, §17 AM8). A session names one user's library and ends
 * only when the user or library changes: a storage reconnect keeps everything on screen, and live
 * reads resume on the reopened connection. Everything here is in memory and keyed to the session,
 * so another account's songs can never show after a switch.
 */
const SLICE_MS = 8
const PAGE = 200

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** A read of the open songbook failed or found it closed: storage, never the caller's logic. */
export class LibraryReadError extends Error {
  override readonly name = 'LibraryReadError'
}

/** The handle, Dexie instance and library ID one read used, so a failure is pinned to them (MR W1). */
interface Read {
  readonly handle: ManagedDatabase
  readonly db: NonNullable<ManagedDatabase['db']>
  readonly libraryId: string
}

export const useLibraryStore = defineStore('library', () => {
  const account = useAccountStore()
  const readiness = useReadinessStore()
  let access: LibraryAccess | null = null

  const session = shallowRef<LibrarySession | null>(null)
  const lists = shallowRef<LibraryLists | null>(null)
  const syncSummary = shallowRef<SyncSummary | null>(null)
  const indexReady = ref(false)
  /** The index itself; `triggerRef` after each change makes search and row summaries recompute. */
  const indexRef = shallowRef<SongIndex | null>(null)
  let observers: Observer[] = []
  let generation = 0
  /** Per-song request numbers, so an older re-index never overwrites a newer one. */
  const requests = new Map<string, number>()

  function connect(next: LibraryAccess): void {
    access = next
    sync()
  }

  function stop(): void {
    generation += 1
    for (const observer of observers) observer.stop()
    observers = []
    session.value = null
    lists.value = null
    syncSummary.value = null
    indexRef.value = null
    indexReady.value = false
    requests.clear()
    building = null
  }

  function start(next: LibrarySession): void {
    const current = access
    if (current === null) return
    stop()
    session.value = next
    const mine = generation
    let seenInitialSyncSummary = false
    let prevPendingCount = 0
    const onError = (): void => {
      current.library()?.markUnavailable()
    }
    observers = [
      observe(
        () => current.library(),
        (db) => readLists(db, next.libraryId),
        (value) => {
          if (mine !== generation) return
          lists.value = value
          // Failures are reported where they happen; the index stays title-only until the next
          // list change builds it again.
          refreshIndex(value, mine).catch((error: unknown) => {
            reportIndexFailure(error, mine)
          })
        },
        onError,
      ),
      observe(
        () => current.library(),
        (db) => readSyncSummary(db, next),
        (summary) => {
          if (mine !== generation) return
          syncSummary.value = summary
          account.isolatedWork = summary.ownershipBlocked
          const totalOutbox =
            summary.pendingCount + summary.failedCount + summary.openConflicts.length
          account.outbox = totalOutbox
          account.pendingCount = summary.pendingCount
          account.failedCount = summary.failedCount
          account.conflictCount = summary.openConflicts.length
          account.lastSyncedAt = summary.syncMeta.lastSyncedAt
          // A quota failure may leave the current session's retry floor only in memory.
          const floor = account.syncRetryAfterAt
          account.syncRetryAfterAt =
            floor !== null && floor > Date.now()
              ? Math.max(floor, summary.syncMeta.nextRetryAt ?? 0)
              : summary.syncMeta.nextRetryAt
          account.pullIncomplete = summary.syncMeta.pullIncomplete
          account.resyncRequired = summary.syncMeta.resyncRequired
          if (seenInitialSyncSummary && summary.pendingCount > prevPendingCount) {
            account.notifyLocalChange()
          }
          seenInitialSyncSummary = true
          prevPendingCount = summary.pendingCount
        },
        onError,
      ),
    ]
  }

  /** Starts, keeps or ends the session as the account and library state change. */
  function sync(): void {
    const profile = account.profile
    const current = session.value
    if (
      current !== null &&
      (profile === null ||
        profile.userId !== current.userId ||
        profile.libraryId !== current.libraryId)
    ) {
      stop()
    }
    if (session.value === null && profile !== null && readiness.library === 'complete') {
      start({ userId: profile.userId, libraryId: profile.libraryId })
    }
  }

  watch(
    () => [account.profile?.userId, account.profile?.libraryId, readiness.library] as const,
    sync,
  )

  // Failures ----------------------------------------------------------------------------------

  function currentRead(): Read | null {
    const current = session.value
    const handle = access?.library() ?? null
    const db = handle?.db ?? null
    if (current === null || handle === null || db === null || handle.state !== 'open') return null
    if (!isValidLibraryId(current.libraryId) || db.name !== libraryDbName(current.libraryId)) {
      return null
    }
    return { handle, db, libraryId: current.libraryId }
  }

  /**
   * A read on this songbook failed: mark it unavailable (its storage error offers Try Again), but
   * only if nothing moved on meanwhile. A late failure from a switched, suspended, reconnecting
   * or reopened handle is ignored, as live reads do (MR PLAN-MIDREVIEW.md W1).
   */
  function reportReadFailure(read: Read, mine: number): void {
    if (mine !== generation || access?.library() !== read.handle) return
    if (read.handle.state !== 'open' || read.handle.db !== read.db) return
    read.handle.markUnavailable()
  }

  /** A missing index chunk shows Reload; any other index failure leaves search on titles. */
  function reportIndexFailure(error: unknown, mine: number): void {
    if (mine === generation && isChunkLoadError(error)) readiness.reportChunkFailure()
  }

  // Index -----------------------------------------------------------------------------------

  const tagLabels = computed(() => {
    const labels = new Map<string, string>()
    for (const tag of lists.value?.tags ?? []) labels.set(tag.id, tag.label)
    return labels
  })

  const tagIdsBySong = computed(() => {
    const map = new Map<string, string[]>()
    for (const link of lists.value?.songTags ?? []) {
      const ids = map.get(link.songId) ?? []
      ids.push(link.tagId)
      map.set(link.songId, ids)
    }
    return map
  })

  function labelsOf(songId: string): string[] {
    return (tagIdsBySong.value.get(songId) ?? [])
      .map((id) => tagLabels.value.get(id))
      .filter((label): label is string => label !== undefined)
  }

  function songInput(song: SongRecord): {
    id: string
    title: string
    alternateTitle: string | null
    language: string | null
  } {
    return {
      id: song.id,
      title: song.title,
      alternateTitle: song.alternateTitle ?? null,
      language: song.language,
    }
  }

  async function buildIndex(value: LibraryLists, mine: number): Promise<void> {
    const read = currentRead()
    if (read === null) return
    const bySong = new Map<string, ArrangementRecord[]>()
    try {
      await forEachArrangementPage(read.db, PAGE, async (page) => {
        for (const arrangement of page) {
          if (!ownsRecord(arrangement, read.libraryId)) continue
          const list = bySong.get(arrangement.songId) ?? []
          list.push(arrangement)
          bySong.set(arrangement.songId, list)
        }
        await yieldToBrowser()
      })
    } catch {
      reportReadFailure(read, mine)
      return
    }
    // MiniSearch loads only now, so the first screen never carries it.
    const { SongIndex } = await import('@/library/song-index')
    if (mine !== generation) return
    const index = new SongIndex()
    let sliceStart = performance.now()
    for (const song of value.songs) {
      if (mine !== generation) return
      const arrangements = (bySong.get(song.id) ?? []).sort(byCreation)
      index.upsert(songInput(song), touchRevOf(song), arrangements, labelsOf(song.id))
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToBrowser()
        sliceStart = performance.now()
      }
    }
    if (mine !== generation) return
    indexRef.value = index
    indexReady.value = true
    triggerRef(indexRef)
  }

  /** The build under way for one session; a new session never waits on the last one's. */
  let building: { generation: number; done: Promise<void> } | null = null

  async function refreshIndex(value: LibraryLists, mine: number): Promise<void> {
    if (!indexReady.value) {
      if (building?.generation !== mine) {
        const current = {
          generation: mine,
          done: buildIndex(value, mine).finally(() => {
            if (building === current) building = null
          }),
        }
        building = current
      }
      await building.done
      if (mine !== generation || lists.value === null) return
      // Anything that changed while building is picked up by the incremental pass below.
      value = lists.value
    }
    const index = indexRef.value
    if (index === null) return
    const live = new Set(value.songs.map((song) => song.id))
    let removed = false
    for (const id of index.ids()) {
      if (live.has(id)) continue
      index.remove(id)
      // A re-index still reading this song's charts must not bring it back.
      requests.set(id, (requests.get(id) ?? 0) + 1)
      removed = true
    }
    const changed = value.songs.filter((song) => index.tokenOf(song.id) !== touchRevOf(song))
    if (changed.length > 0) await reindex(changed, mine)
    else if (removed) triggerRef(indexRef)
  }

  async function reindex(songs: readonly SongRecord[], mine: number): Promise<void> {
    const read = currentRead()
    if (read === null) return
    const stamp = new Map(songs.map((song) => [song.id, (requests.get(song.id) ?? 0) + 1]))
    for (const [id, number] of stamp) requests.set(id, number)
    let arrangements: ArrangementRecord[]
    try {
      arrangements = await readArrangements(
        read.db,
        songs.map((song) => song.id),
        read.libraryId,
      )
    } catch {
      reportReadFailure(read, mine)
      return
    }
    const index = indexRef.value
    if (mine !== generation || index === null) return
    // Only songs still in the library: one removed while its charts were read never comes back.
    let live = new Set((lists.value?.songs ?? []).map((song) => song.id))
    let sliceStart = performance.now()
    for (const song of songs) {
      if (mine !== generation) return
      if (requests.get(song.id) !== stamp.get(song.id) || !live.has(song.id)) continue
      index.upsert(
        songInput(song),
        touchRevOf(song),
        arrangements.filter((entry) => entry.songId === song.id),
        labelsOf(song.id),
      )
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToBrowser()
        if (mine !== generation || indexRef.value !== index) return
        live = new Set((lists.value?.songs ?? []).map((s) => s.id))
        sliceStart = performance.now()
      }
    }
    triggerRef(indexRef)
  }

  // Views -------------------------------------------------------------------------------------

  const listSongs = computed<ListSong[]>(() =>
    (lists.value?.songs ?? []).map((song) => ({
      id: song.id,
      title: song.title,
      language: song.language,
      isFavorite: song.isFavorite === 1,
      isDraft: song.isDraft === 1,
      isArchived: song.isArchived === 1,
      touchedAt: touchedAtOf(song),
    })),
  )

  const songsById = computed(
    () => new Map((lists.value?.songs ?? []).map((song) => [song.id, song])),
  )

  /** Search hits in score order; titles only until the index is ready. */
  function search(query: string): string[] {
    if (indexReady.value && indexRef.value !== null) return indexRef.value.search(query)
    return titleMatches((lists.value?.songs ?? []).map(songInput), query)
  }

  function summaryOf(songId: string): RowSummary | undefined {
    return indexRef.value?.summaryOf(songId)
  }

  /** Live arrangements of these songs, in display order (for exports). */
  async function arrangementsOf(songIds: readonly string[]): Promise<ArrangementRecord[]> {
    const read = currentRead()
    if (read === null) throw new LibraryReadError('The songbook isn’t open.')
    const mine = generation
    let arrangements: ArrangementRecord[]
    try {
      arrangements = await readArrangements(read.db, songIds, read.libraryId)
    } catch {
      reportReadFailure(read, mine)
      throw new LibraryReadError('A songbook read failed.')
    }
    if (mine !== generation) throw new LibraryReadError('The songbook isn’t open.')
    return arrangements
  }

  /**
   * The live songs as stored now, not as the lists last saw them: a duplicate check right after a
   * write must see what the write added (IMP-03).
   */
  async function songsNow(): Promise<SongRecord[]> {
    const read = currentRead()
    if (read === null) throw new LibraryReadError('The songbook isn’t open.')
    const mine = generation
    let songs: SongRecord[]
    try {
      songs = await readLiveSongs(read.db, read.libraryId)
    } catch {
      reportReadFailure(read, mine)
      throw new LibraryReadError('A songbook read failed.')
    }
    if (mine !== generation) throw new LibraryReadError('The songbook isn’t open.')
    return songs
  }

  /**
   * Write dependencies for work that began in `owner`'s songbook. Null when that songbook is no
   * longer the open one, so nothing typed for one account is ever saved into another (AUTH-10).
   */
  function writeDepsFor(owner: LibrarySession | null): WriteDeps | null {
    const current = session.value
    if (access === null || current === null || owner === null) return null
    if (owner.userId !== current.userId || owner.libraryId !== current.libraryId) return null
    return { access, session: owner }
  }

  function writeDeps(): WriteDeps | null {
    return writeDepsFor(session.value)
  }

  return {
    session,
    lists,
    syncSummary,
    indexReady,
    listSongs,
    songsById,
    tagLabels,
    tagIdsBySong,
    connect,
    stop,
    search,
    summaryOf,
    labelsOf,
    writeDeps,
    writeDepsFor,
    arrangementsOf,
    songsNow,
    access: () => access,
    /** The search index in use, if built; the same instance survives a reopen (§17 AM8). */
    index: () => indexRef.value,
  }
})

export type LibraryStore = ReturnType<typeof useLibraryStore>
