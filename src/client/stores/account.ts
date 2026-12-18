import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'

import type {
  BootstrapState,
  Mismatch,
  ProfileSummary,
  RemoveLocalOutcome,
  Session,
  SwitchOutcome,
} from '@/bootstrap/runner'
import type { LibraryCounts } from '@/db/library-counts'
import type { OutboxToken } from '@/db/library/live'
import { resetSongListOrigin } from '@/router'
import type { SyncErrorReason, SyncPhase } from '@/sync/state'

/** Actions the runtime provides; components only call the store. */
export interface AccountServices {
  tryAgain(): Promise<void>
  signIn(): Promise<void> | void
  /** Online-only Cloudflare Access logout; leaves local IndexedDB data untouched (AUTH-06). */
  signOut(): void
  /**
   * Switches to this signed-in user only if that is still who is signed in, the account and
   * songbook that were open (`shownFrom`, `shownLibrary`) still are, and the unsynced count the
   * person saw (`shownOutbox`) is still right (B2 PLAN.md §17 AM5, MR A1), as are the open charts
   * the warning showed (`stillAsShown`, B3 Sol R7).
   */
  switchAccount(
    targetUserId: string,
    shownOutbox: number,
    shownFrom: string | null,
    shownLibrary: string | null,
    stillAsShown: () => Promise<boolean>,
    token: string,
  ): Promise<SwitchOutcome>
  /** Destructive local device removal guarded by Web Locks and outbox-token verification. */
  removeLocalData(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean>,
  ): Promise<RemoveLocalOutcome>
  readOutboxToken(): Promise<OutboxToken | null>
  retryPendingRemovals(): Promise<void>
  /** Incremental sync controls (C3 SYN-04, OFF-05, AM8, AM15a). */
  syncNow?(): Promise<void>
  notifyLocalChange?(): void
  pauseAutoSync?(): () => void
  broadcastPerformanceEnded?(): void
}

/** Transient account, enrollment, and sync state (A3 §4.5, C2 AUTH-06, C3 §3.3). */
export const useAccountStore = defineStore('account', () => {
  const profile = ref<ProfileSummary | null>(null)
  const session = ref<Session>('unknown')
  watch(
    [() => profile.value?.userId, () => profile.value?.libraryId],
    (_next, [oldUser, oldLibrary]) => {
      if (oldUser !== undefined || oldLibrary !== undefined) resetSongListOrigin()
    },
    { flush: 'sync' },
  )
  // A background check can report the same expired session after every offline edit.
  let authenticated = false
  watch(
    session,
    (next) => {
      if (next === 'signed-in') authenticated = true
      if (next === 'signed-out' && authenticated) {
        authenticated = false
        resetSongListOrigin()
      }
    },
    { flush: 'sync' },
  )
  const bootstrap = ref<BootstrapState>('idle')
  const progress = ref<{ readonly received: number; readonly total: number } | null>(null)
  const mismatch = ref<Mismatch | null>(null)
  const counts = ref<LibraryCounts | null>(null)
  const outbox = ref(0)
  const enrollmentPaused = ref(false)
  const pendingDeletion = ref(false)
  /** Post-removal status text persisted across `AppShell`'s `songbookKey` remount (C2 AUTH-06). */
  const removedNotice = ref<string | null>(null)
  /** Open state for `RemoveLocalDataDialog`, hosted in `AppShell` outside `:key="songbookKey"`. */
  const removeDialogOpen = ref(false)

  // Incremental sync & conflict recovery signals (C3 PLAN.md §3.3, AM15b).
  const syncPhase = ref<SyncPhase>('idle')
  const syncError = ref<SyncErrorReason>(null)
  const isolatedWork = ref(false)
  const ownershipStopped = ref(false)
  const syncRetryAfterAt = ref<number | null>(null)
  const retryCoolingDown = ref(false)
  const lastSyncedAt = ref<number | null>(null)
  const pendingCount = ref(0)
  const failedCount = ref(0)
  const conflictCount = ref(0)
  const pullIncomplete = ref(false)
  const resyncRequired = ref(false)
  const deviceLabel = ref('')
  const conflictDialogOpen = ref(false)
  const focusedConflictId = ref<string | null>(null)
  /** Always-mounted global status announcement for completed conflict resolution (Neon R1 NB). */
  const syncAnnouncement = ref<string | null>(null)
  let announcementGeneration = 0
  watch(
    [
      () => profile.value?.userId,
      () => profile.value?.libraryId,
      () => bootstrap.value === 'occupied-unverified',
    ],
    () => {
      announcementGeneration++
      syncAnnouncement.value = null
      closeConflictDialog()
    },
    { flush: 'sync' },
  )

  let cooldownTimer: ReturnType<typeof setTimeout> | null = null
  let services: AccountServices | null = null

  function clearCooldownTimer(): void {
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer)
      cooldownTimer = null
    }
  }

  function updateCooldown(until: number | null): void {
    clearCooldownTimer()
    if (until === null) {
      retryCoolingDown.value = false
      return
    }
    const remaining = until - Date.now()
    if (remaining <= 0) {
      retryCoolingDown.value = false
      return
    }
    retryCoolingDown.value = true
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null
      retryCoolingDown.value = false
      if (syncPhase.value === 'paused') syncPhase.value = 'idle'
    }, remaining)
  }

  watch(
    syncRetryAfterAt,
    (next) => {
      updateCooldown(next)
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    clearCooldownTimer()
  })

  function connect(next: AccountServices): void {
    services = next
  }

  async function tryAgain(): Promise<void> {
    await services?.tryAgain()
  }

  async function signIn(): Promise<void> {
    await services?.signIn()
  }

  function signOut(): void {
    resetSongListOrigin()
    services?.signOut()
  }

  async function syncNow(): Promise<void> {
    await services?.syncNow?.()
  }

  function notifyLocalChange(): void {
    services?.notifyLocalChange?.()
  }

  function pauseAutoSync(): () => void {
    return services?.pauseAutoSync?.() ?? (() => undefined)
  }

  function broadcastPerformanceEnded(): void {
    services?.broadcastPerformanceEnded?.()
  }

  function openConflictDialog(conflictId: string | null = null): void {
    focusedConflictId.value = conflictId
    conflictDialogOpen.value = true
  }

  function announceSync(message: string): void {
    // Clear first so consecutive resolutions with the same text reliably re-announce to screen readers.
    syncAnnouncement.value = null
    const generation = ++announcementGeneration
    queueMicrotask(() => {
      if (generation === announcementGeneration) syncAnnouncement.value = message
    })
  }

  function closeConflictDialog(): void {
    conflictDialogOpen.value = false
    focusedConflictId.value = null
  }

  async function switchAccount(
    targetUserId: string,
    shownOutbox: number,
    shownFrom: string | null,
    shownLibrary: string | null,
    stillAsShown: () => Promise<boolean>,
    token: string,
  ): Promise<SwitchOutcome> {
    const outcome =
      (await services?.switchAccount(
        targetUserId,
        shownOutbox,
        shownFrom,
        shownLibrary,
        stillAsShown,
        token,
      )) ?? 'not-switched'
    if (outcome === 'switched') resetSongListOrigin()
    return outcome
  }

  async function removeLocalData(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean>,
  ): Promise<RemoveLocalOutcome> {
    const outcome =
      (await services?.removeLocalData(
        shownFrom,
        shownLibrary,
        shownOutboxToken,
        shownOutboxCount,
        stillAsShown,
      )) ?? 'not-removed'
    if (outcome === 'removed') resetSongListOrigin()
    return outcome
  }

  async function readOutboxToken(): Promise<OutboxToken | null> {
    return (await services?.readOutboxToken()) ?? null
  }

  async function retryPendingRemovals(): Promise<void> {
    await services?.retryPendingRemovals()
  }

  return {
    profile,
    session,
    bootstrap,
    progress,
    mismatch,
    counts,
    outbox,
    enrollmentPaused,
    pendingDeletion,
    removedNotice,
    removeDialogOpen,
    syncPhase,
    syncError,
    isolatedWork,
    ownershipStopped,
    syncRetryAfterAt,
    retryCoolingDown,
    lastSyncedAt,
    pendingCount,
    failedCount,
    conflictCount,
    pullIncomplete,
    resyncRequired,
    deviceLabel,
    conflictDialogOpen,
    focusedConflictId,
    syncAnnouncement,
    connect,
    tryAgain,
    signIn,
    signOut,
    syncNow,
    notifyLocalChange,
    pauseAutoSync,
    broadcastPerformanceEnded,
    openConflictDialog,
    closeConflictDialog,
    announceSync,
    switchAccount,
    removeLocalData,
    readOutboxToken,
    retryPendingRemovals,
  }
})

export type AccountStore = ReturnType<typeof useAccountStore>
