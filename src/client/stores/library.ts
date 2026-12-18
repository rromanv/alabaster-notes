import { defineStore } from 'pinia'
import { computed, ref, shallowRef, triggerRef, watch } from 'vue'
import { t } from '@/copy'

import type { LibraryAccess, LibrarySession } from '@/db/library/access'
import {
  byCreation,
  forEachArrangementPage,
  observe,
  readArrangements,
  readListSnapshot,
  readLiveSongs,
  readSyncSummary,
  type LibraryLists,
  type Observer,
  type SyncSummary,
} from '@/db/library/live'
import type { WriteDeps } from '@/db/library/operations'
import { ownsRecord } from '@/db/library/ownership'
import type { BootstrapRecord } from '@/db/library-status'
import { isValidLibraryId, libraryDbName } from '@/db/names'
import type { ManagedDatabase } from '@/db/open'
import { touchedAtOf, touchRevOf } from '@/db/library/records'
import type { ArrangementRecord, SongRecord } from '@/db/records'
import { isChunkLoadError } from '@/lib/chunk-error'
import type { ListSong } from '@/library/filters'
import { watchIndexProgress } from '@/library/index-progress'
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

interface IndexJob {
  readonly read: Read
  readonly progress: ReturnType<typeof watchIndexProgress>
}

export const useLibraryStore = defineStore('library', () => {
  const account = useAccountStore()
  const readiness = useReadinessStore()
  let access: LibraryAccess | null = null

  const session = shallowRef<LibrarySession | null>(null)
  const lists = shallowRef<LibraryLists | null>(null)
  const listsCurrent = ref(false)
  const syncSummary = shallowRef<SyncSummary | null>(null)
  const indexPhase = ref<'building' | 'updating' | 'ready' | 'degraded'>('building')
  // A job can finish against the previous lists before the next live read settles.
  const indexState = computed(() =>
    !listsCurrent.value && indexPhase.value === 'ready' ? 'updating' : indexPhase.value,
  )
  const indexReady = computed(() => indexState.value === 'ready')
  /** The index itself; `triggerRef` after each change makes search and row summaries recompute. */
  const indexRef = shallowRef<SongIndex | null>(null)
  let observers: Observer[] = []
  let observedHandle: ManagedDatabase | null = null
  let unsubscribeHandle: (() => void) | undefined
  let generation = 0
  let indexing: IndexJob | null = null
  const listProgress = shallowRef<ReturnType<typeof watchIndexProgress> | null>(null)

  function connect(next: LibraryAccess): void {
    access = next
    sync()
  }

  function stop(): void {
    generation += 1
    for (const observer of observers) observer.stop()
    observers = []
    unsubscribeHandle?.()
    unsubscribeHandle = undefined
    observedHandle = null
    session.value = null
    lists.value = null
    listsCurrent.value = false
    syncSummary.value = null
    indexRef.value = null
    indexPhase.value = 'building'
    stopListWatch()
    stopIndexing()
  }

  function stopListWatch(): void {
    listProgress.value?.stop()
    listProgress.value = null
  }

  function invalidateLists(): void {
    // Keep the last index for provisional matches, never for a definitive miss after a disconnect.
    stopListWatch()
    stopIndexing()
    listsCurrent.value = false
    indexPhase.value = 'degraded'
  }

  function sessionHandle(): ManagedDatabase | null {
    const current = session.value
    const handle = access?.library() ?? null
    if (current === null || !isValidLibraryId(current.libraryId)) return null
    return handle?.name === libraryDbName(current.libraryId) ? handle : null
  }

  function followHandle(handle: ManagedDatabase | null): void {
    unsubscribeHandle?.()
    observedHandle = handle
    if (handle?.state !== 'open') invalidateLists()
    unsubscribeHandle = handle?.subscribe((state) => {
      // Other readers and page suspension can close storage without an observer error.
      if (state !== 'open') invalidateLists()
    })
  }

  function start(next: LibrarySession): void {
    if (access === null) return
    stop()
    session.value = next
    followHandle(sessionHandle())
    const mine = generation
    let enrollment: BootstrapRecord['value'] | undefined
    let seenInitialSyncSummary = false
    let prevPendingCount = 0
    const active = () => mine === generation && observedHandle === access?.library()
    const onError = (): void => {
      if (active()) observedHandle?.markUnavailable()
    }
    observers = [
      observe(
        () => observedHandle,
        async (db) => {
          // A live read can stall before the indexing watchdog has a job to monitor.
          stopListWatch()
          listsCurrent.value = false
          const pending = watchIndexProgress(() => {
            if (listProgress.value === pending && observedHandle?.db === db) onError()
          })
          listProgress.value = pending
          try {
            return await readListSnapshot(db, next)
          } catch {
            // liveQuery swallows AbortError and DatabaseClosedError even on an active read.
            // It still discards all failures from detached or superseded queries.
            throw new LibraryReadError('Library list read failed.')
          }
        },
        ({ lists: value, record, ownershipBlocked }) => {
          if (!active()) return
          if (record === null) {
            // On reconnect the enrollment gate checks this too. If already open, request a recheck.
            invalidateLists()
            indexRef.value = null
            lists.value = null
            enrollment = undefined
            if (!ownershipBlocked && readiness.library === 'complete') onError()
            return
          }
          stopListWatch()
          // Local touch revisions start over if another tab re-enrolls the same library.
          if (
            enrollment?.completedAt !== record.value.completedAt ||
            enrollment.cursor !== record.value.cursor
          ) {
            stopIndexing()
            indexRef.value = null
          }
          enrollment = record.value
          lists.value = value
          refreshIndex()
          listsCurrent.value = true
        },
        onError,
      ),
      observe(
        () => observedHandle,
        async (db) => ({ db, summary: await readSyncSummary(db, next) }),
        ({ db, summary }) => {
          if (!active() || observedHandle?.db !== db) return
          const previous = syncSummary.value
          if (
            seenInitialSyncSummary &&
            summary.verifiedResolution &&
            previous?.pendingResolutions?.includes(summary.verifiedResolution) &&
            !summary.ownershipBlocked
          ) {
            account.announceSync(t('sync.resolution.verified'))
          }
          syncSummary.value = summary
          account.isolatedWork = summary.ownershipBlocked
          account.outbox = summary.unsyncedCount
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
    if (account.bootstrap === 'occupied-unverified') {
      stop()
      return
    }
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
    const handle = sessionHandle()
    if (handle !== observedHandle) {
      // The runtime can replace the whole manager for the same account, not just reopen it.
      invalidateLists()
      followHandle(handle)
      for (const observer of observers) observer.restart()
    }
  }

  watch(
    () => [account.profile?.userId, account.profile?.libraryId, readiness.library] as const,
    sync,
  )
  watch(() => account.bootstrap === 'occupied-unverified', sync, { flush: 'sync' })

  // Failures ----------------------------------------------------------------------------------

  function currentRead(): Read | null {
    const current = session.value
    const handle = sessionHandle()
    const db = handle?.db ?? null
    if (current === null || handle === null || db === null || handle.state !== 'open') return null
    if (db.name !== handle.name) return null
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

  function stopIndexing(): void {
    indexing?.progress.stop()
    indexing = null
  }

  function isCurrent(job: IndexJob): boolean {
    return indexing === job && job.read.db === currentRead()?.db
  }

  function progress(job: IndexJob): void {
    if (!isCurrent(job)) throw new LibraryReadError('Index job superseded.')
    job.progress.renew()
    indexPhase.value = indexRef.value === null ? 'building' : 'updating'
  }

  // One writer per open connection. Its catch-up loop consumes list changes made during a read.
  function refreshIndex(): void {
    const read = currentRead()
    if (indexing !== null && indexing.read.db === read?.db) return
    stopIndexing()
    if (read === null || lists.value === null) {
      indexPhase.value = 'degraded'
      return
    }
    const job: IndexJob = {
      read,
      progress: watchIndexProgress(() => {
        if (indexing === job) indexPhase.value = 'degraded'
      }),
    }
    indexing = job
    void runIndex(job, lists.value)
  }

  const canRetryIndex = computed(() => listsCurrent.value && indexState.value === 'degraded')
  function retryIndex(): void {
    if (!canRetryIndex.value) return
    stopIndexing()
    refreshIndex()
  }

  async function runIndex(job: IndexJob, initial: LibraryLists): Promise<void> {
    try {
      const index = indexRef.value ?? (await buildIndex(job, initial))
      while (isCurrent(job) && lists.value !== null) {
        const songs = lists.value.songs
        for (const id of index.ids()) {
          if (!songsById.value.has(id)) index.remove(id)
        }
        const changed = songs.filter((song) => index.tokenOf(song.id) !== touchRevOf(song))
        if (changed.length === 0) {
          indexRef.value = index
          triggerRef(indexRef)
          indexPhase.value = 'ready'
          return
        }
        progress(job)
        await reindex(job, index, changed)
      }
    } catch (error) {
      if (!isCurrent(job)) return
      indexPhase.value = 'degraded'
      // A partially failed upsert cannot be trusted, even if the old revision token survived.
      if (error instanceof LibraryReadError) {
        listsCurrent.value = false
        reportReadFailure(job.read, generation)
      } else {
        indexRef.value = null
        if (isChunkLoadError(error)) readiness.reportChunkFailure()
      }
    } finally {
      if (indexing === job) {
        stopIndexing()
        if (indexPhase.value !== 'ready') indexPhase.value = 'degraded'
      }
    }
  }

  async function buildIndex(job: IndexJob, value: LibraryLists): Promise<SongIndex> {
    progress(job)
    const bySong = new Map<string, ArrangementRecord[]>()
    try {
      await forEachArrangementPage(job.read.db, PAGE, async (page) => {
        progress(job)
        for (const arrangement of page) {
          if (!ownsRecord(arrangement, job.read.libraryId)) continue
          const list = bySong.get(arrangement.songId) ?? []
          list.push(arrangement)
          bySong.set(arrangement.songId, list)
        }
        await yieldToBrowser()
      })
    } catch {
      throw new LibraryReadError('Index page read failed.')
    }
    // MiniSearch loads only now, so the first screen never carries it.
    progress(job)
    const { SongIndex } = await import('@/library/song-index')
    progress(job)
    const index = new SongIndex()
    let sliceStart = performance.now()
    for (const song of value.songs) {
      const arrangements = (bySong.get(song.id) ?? []).sort(byCreation)
      index.upsert(songInput(song), touchRevOf(song), arrangements, labelsOf(song.id))
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToBrowser()
        progress(job)
        sliceStart = performance.now()
      }
    }
    return index
  }

  async function reindex(
    job: IndexJob,
    index: SongIndex,
    songs: readonly SongRecord[],
  ): Promise<void> {
    let sliceStart = performance.now()
    // Give the inactivity timer a progress signal even for a large sync or bulk edit.
    for (let offset = 0; offset < songs.length; offset += PAGE) {
      const batch = songs.slice(offset, offset + PAGE)
      let arrangements: ArrangementRecord[]
      try {
        arrangements = await readArrangements(
          job.read.db,
          batch.map((song) => song.id),
          job.read.libraryId,
        )
      } catch {
        throw new LibraryReadError('Index update read failed.')
      }
      progress(job)
      for (const song of batch) {
        const live = songsById.value.get(song.id)
        if (!live || touchRevOf(live) !== touchRevOf(song)) continue
        index.upsert(
          songInput(song),
          touchRevOf(song),
          arrangements.filter((entry) => entry.songId === song.id),
          labelsOf(song.id),
        )
        if (performance.now() - sliceStart > SLICE_MS) {
          await yieldToBrowser()
          progress(job)
          sliceStart = performance.now()
        }
      }
    }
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

  /** Keep serving the existing index during catch-up so non-title matches stay mounted. */
  function search(query: string): string[] {
    if (indexRef.value !== null) return indexRef.value.search(query)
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
    listsCurrent: computed(() => listsCurrent.value),
    listReadPending: computed(() => listProgress.value !== null),
    syncSummary,
    indexState,
    indexReady,
    canRetryIndex,
    retryIndex,
    listSongs,
    songsById,
    tagLabels,
    tagIdsBySong,
    connect,
    stop,
    // A getter returning the lookup function keeps private terms out of Pinia action traces.
    search: computed(() => search),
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
