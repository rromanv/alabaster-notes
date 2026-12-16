import type { MeResponse } from '../../shared/api/me'
import type { PushResponse } from '../../shared/api/sync'
import {
  getMe,
  getSnapshotPage,
  getSyncChanges,
  pushSyncBatch,
  registerDevice,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
} from '@/api/endpoints'
import type { ApiFailure, ApiOutcome, HttpDeps } from '@/api/http'
import { retryDelay } from '@/api/retry'
import { commitBootstrap, isQuotaError } from '@/db/bootstrap-commit'
import { deleteLibraryDatabase } from '@/db/delete-library'
import type { IndexedDbDeps } from '@/db/factory'
import { openExistingLibrary } from '@/db/library-schema'
import { ACCOUNT_LOCK, type LibrarySession } from '@/db/library/access'
import { ownsDatabase, sameOwner } from '@/db/library/ownership'
import { readOutboxToken, readSyncSummary, type OutboxToken } from '@/db/library/live'
import {
  applyPullPage,
  applyPushReceipts,
  checkPushReplay,
  claimPushBatch,
  readPullBarrier,
  readSyncMeta,
  reconcileFullSnapshot,
  releasePushBatch,
  writeSyncMeta,
  type ClaimedPushOperation,
  type SyncMeta,
} from '@/db/library/sync-operations'
import { LibraryOpenLock, type WebLockManager } from '@/db/library/open-lock'
import { readLibraryCounts, readOutboxCount, type LibraryCounts } from '@/db/library-counts'
import { libraryDatabaseView, readBootstrapRecord } from '@/db/library-status'
import type { DatabaseState, ManagedDatabase } from '@/db/open'
import {
  activateProfile,
  commitRemovalIntent,
  markDeviceRegistered,
  readActiveProfile,
  readActiveUserId,
  readAllProfileLibraryIds,
  readEnrollmentPaused,
  readPendingLibraryDeletions,
  readProfile,
  removePendingLibraryDeletion,
  setEnrollmentPaused,
  type Profile,
} from '@/db/profiles'
import {
  forgetOwner,
  hasDirtyForms,
  recoveryLibraryIds,
  subscribeRecoveries,
  unsavedEditors,
} from '@/editor/unsaved'
import { PERFORMING_LOCK } from '@/pwa/protocol'
import type { LibraryState, StorageErrorReason } from '@/readiness/derive'
import type { SyncErrorReason, SyncPhase } from '@/sync/state'

import { decideAccount, profileFor } from './account'
import { openAccountChannel, type AccountChannel, type AccountMessage } from './channel'
import { projectItems } from './project'
import { downloadSnapshot } from './snapshot'

/**
 * Enrollment and session checks (A3 PLAN.md §4.3–4.5, §15 C1, C4, C5). One run at a time per
 * device (Web Lock); nothing runs offline; nothing polls. A run writes local data only through
 * db/* functions, and only at two points: the profile switch and the one-transaction commit.
 */
export type Session =
  | 'unknown'
  | 'checking'
  | 'signed-in'
  | 'signed-out'
  | 'blocked'
  | 'denied'
  | 'unreachable'
  | 'offline'

export type BootstrapState =
  | 'idle'
  | 'downloading'
  | 'retry-wait'
  | 'unreachable'
  | 'failed'
  | 'storage-full'
  | 'no-library'
  | 'server-error'

export interface ProfileSummary {
  readonly userId: string
  readonly email: string
  readonly libraryId: string
}

interface SyncOwner extends LibrarySession {
  readonly deviceId: string
  readonly registry: NonNullable<ManagedDatabase['db']>
  readonly library: ManagedDatabase
  readonly db: NonNullable<ManagedDatabase['db']>
}

/** The account signals the UI reads (a Pinia store in the app, a plain object in tests). */
export interface AccountState {
  profile: ProfileSummary | null
  session: Session
  bootstrap: BootstrapState
  progress: { readonly received: number; readonly total: number } | null
  /** The signed-in account when it is not the active one; a switch must name this user. */
  mismatch: Mismatch | null
  counts: LibraryCounts | null
  outbox: number
  enrollmentPaused?: boolean
  pendingDeletion?: boolean
  library: LibraryState
  libraryStorage: StorageErrorReason | null
  /** Incremental sync signals (C3 PLAN.md §3.3, OFF-05). */
  syncPhase?: SyncPhase
  syncError?: SyncErrorReason
  isolatedWork?: boolean
  ownershipStopped?: boolean
  syncRetryAfterAt?: number | null
  lastSyncedAt?: number | null
  pendingCount?: number
  failedCount?: number
  conflictCount?: number
  pullIncomplete?: boolean
  resyncRequired?: boolean
  deviceLabel?: string
}

export interface Mismatch {
  readonly email: string
  readonly userId: string
}

export type Trigger =
  | 'launch'
  | 'online'
  | 'visible'
  | 'pageshow'
  | 'try-again'
  | 'storage-retry'
  | 'switch'
  | 'sync-now'
  | 'local-edit'
  | 'retry-timer'
  | 'sync-continuation'

interface LockLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>
}

export interface AccountRuntimeDeps {
  readonly state: AccountState
  readonly registry: ManagedDatabase
  readonly indexedDb: IndexedDbDeps
  readonly http: HttpDeps
  readonly label: string
  readonly online: () => boolean
  readonly navigate: (path: string) => void
  readonly locks?: LockLike
  /** Full Web Locks API supporting shared/exclusive + `ifAvailable` for `AUTH-06` local removal. */
  readonly openLocks?: WebLockManager
  readonly createChannel?: (name: string) => BroadcastChannel
  readonly now?: () => number
  readonly random?: () => number
  readonly newId?: () => string
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** Opens the active library; tests substitute their own. */
  readonly openLibrary?: (libraryId: string) => ManagedDatabase
  /** True when the app cold-launches directly onto a `/perform/*` route (C1 PERF-08). */
  readonly initialPerformance?: boolean
  /** Override `deleteDatabase` blocked timeout (defaults to 3,000ms). */
  readonly deleteBlockedTimeoutMs?: number
  /** Invoked when a non-superseded `refresh()` explicitly verifies ownership or absence. */
  readonly onOwnershipVerified?: () => void
  /** Optional sync loop overrides for deterministic unit tests. */
  readonly localEditDebounceMs?: number
  readonly maxPushBatchesPerRun?: number
  readonly maxPullPagesPerRun?: number
  readonly maxSyncMsPerRun?: number
}

export const LOCK_NAME = 'alabaster-enrollment'

/**
 * What a confirmed switch did. `ask-again`: the unsynced warning changed (B2 §17 AM5).
 * `unreadable`: the outgoing songbook's unsynced edits couldn't be counted, so nothing switched
 * until its storage is back (MR PLAN-MIDREVIEW.md A1; AGENTS.md: warn and offer backup first).
 */
export type SwitchOutcome = 'switched' | 'ask-again' | 'not-switched' | 'unreadable'

/** What a confirmed Remove Local Data operation did (C2 PLAN.md §2.5, AUTH-06). */
export type RemoveLocalOutcome =
  | 'removed'
  | 'blocked'
  | 'performing'
  | 'other-tabs-open'
  | 'locks-unavailable'
  | 'ask-again'
  | 'unreadable'
  | 'not-removed'
  | 'failed'
/** Throttles and bounded foreground sync budgets (A3 §4.5, C3 §3.3). */
const ENROLL_THROTTLE_MS = 30_000
const SESSION_THROTTLE_MS = 5 * 60_000
const DEFAULT_LOCAL_EDIT_DEBOUNCE_MS = 500
const DEFAULT_MAX_PUSH_BATCHES_PER_RUN = 10
const DEFAULT_MAX_PULL_PAGES_PER_RUN = 10
const DEFAULT_MAX_SYNC_MS_PER_RUN = 20_000
const BASE_RETRY_COOLDOWN_MS = 5_000
const MAX_RETRY_COOLDOWN_MS = 300_000

/** A signal can be aborted across any await; reading it through a call keeps that visible. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/** Triggers that denied/blocked stop (§15 C4). Only `visible` is throttled (§4.5). */
const AUTOMATIC: ReadonlySet<Trigger> = new Set([
  'online',
  'visible',
  'pageshow',
  'local-edit',
  'retry-timer',
  'sync-continuation',
])
/** Triggers suppressed during Performance Mode (C1 PERF-08, AM5, C3 AM11). */
const PERFORMANCE_SUPPRESSED: ReadonlySet<Trigger> = new Set([
  'launch',
  'online',
  'visible',
  'pageshow',
  'local-edit',
  'retry-timer',
  'sync-continuation',
])

const RESUME_PRIORITY: Readonly<Partial<Record<Trigger, number>>> = {
  'sync-now': 6,
  'try-again': 5,
  pageshow: 4,
  online: 3,
  'local-edit': 2,
  'retry-timer': 1,
  'sync-continuation': 1,
}

/** What the person saw when they confirmed a switch, rechecked before it happens. */
interface Shown {
  readonly library: string | null
  readonly outbox: number
  /** Whether the open charts are still as the warning showed them (B3 Sol R7). */
  readonly stillAsShown: () => Promise<boolean>
}

export class AccountRuntime {
  readonly #deps: AccountRuntimeDeps
  readonly #state: AccountState
  readonly #now: () => number
  readonly #random: () => number
  readonly #newId: () => string
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly #openLibrary: (libraryId: string) => ManagedDatabase
  readonly #channel: AccountChannel
  readonly #openLock: LibraryOpenLock
  readonly #unsubscribeRecoveries: () => void

  #library: ManagedDatabase | null = null
  #libraryId: string | null = null
  #unsubscribeLibrary: (() => void) | null = null
  /** Bumped by every profile refresh and switch: older reads are discarded. */
  #generation = 0
  #running: Promise<void> | null = null
  #runKind: 'auto' | 'switch' | 'remove' | null = null
  #abort: AbortController | null = null
  #lastAuto = 0
  /** Set by denied/blocked: only Try Again, Sign In or a relaunch run again (§15 C4). */
  #stopped = false
  /** A reconnect or restored page that arrived while a run was settling: run it afterwards. */
  #resume: Trigger | null = null
  #performanceActive = false
  /** Suppressed automatic check to run once Performance Mode ends while online. */
  #deferredTrigger: Trigger | null = null
  /** Monotonic sequence bumped on every local exit or peer `performance-ended` broadcast (AM14). */
  #perfEndSeq = 0
  /** Refcount of open modal workflows pausing automatic sync (Switch / Remove / Restore, AM8). */
  #autoSyncPauses = 0
  #editDebounceTimer: ReturnType<typeof setTimeout> | null = null
  #retryTimer: ReturnType<typeof setTimeout> | null = null
  // A server retry floor still applies if the library write is interrupted or out of space.
  #retryFloor: number | null = null
  #disposed = false

  constructor(deps: AccountRuntimeDeps) {
    this.#deps = deps
    this.#state = deps.state
    this.#state.deviceLabel = deps.label
    this.#performanceActive = deps.initialPerformance ?? false
    this.#now = deps.now ?? (() => Date.now())
    this.#random = deps.random ?? Math.random
    this.#newId = deps.newId ?? (() => crypto.randomUUID())
    this.#sleep = deps.sleep ?? abortableSleep
    this.#openLibrary =
      deps.openLibrary ?? ((libraryId) => openExistingLibrary(libraryId, deps.indexedDb))
    this.#openLock = new LibraryOpenLock(deps.openLocks)
    void this.#openLock.setRecoveryLibraries(new Set(recoveryLibraryIds()))
    this.#unsubscribeRecoveries = subscribeRecoveries(() => {
      void this.#openLock.setRecoveryLibraries(new Set(recoveryLibraryIds()))
    })
    this.#channel = openAccountChannel((message) => {
      this.#onMessage(message)
    }, deps.createChannel)
  }

  /** The active library handle, for page lifecycle and storage Try Again (§15 C5). */
  get library(): ManagedDatabase | null {
    return this.#library
  }

  stop(): void {
    this.#disposed = true
    this.#clearEditDebounce()
    this.#clearRetryTimer()
    this.#abort?.abort()
    this.#unsubscribeRecoveries()
    this.#closeLibrary()
    this.#openLock.dispose()
    this.#channel.close()
  }

  #clearEditDebounce(): void {
    if (this.#editDebounceTimer !== null) {
      clearTimeout(this.#editDebounceTimer)
      this.#editDebounceTimer = null
    }
  }

  #clearRetryTimer(): void {
    if (this.#retryTimer !== null) {
      clearTimeout(this.#retryTimer)
      this.#retryTimer = null
    }
  }

  #armRetryTimer(nextRetryAt: number): void {
    this.#clearRetryTimer()
    const remaining = nextRetryAt - this.#now()
    if (remaining <= 0 || remaining > MAX_RETRY_COOLDOWN_MS) return
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null
      if (this.#disposed) return
      // Sol R2 #4: If a modal pause or Performance Mode is active when the cooldown timer expires,
      // preserve `'retry-timer'` as deferred work so releasing the pause/mode wakes sync cleanly!
      if (this.#performanceActive || this.#autoSyncPauses > 0) {
        this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, 'retry-timer')
        return
      }
      if (this.#deps.online() && this.#deps.registry.state === 'open') {
        void this.run('retry-timer')
      }
    }, remaining + 25)
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  /** Persisted pagehide: invalidates in-flight refreshes, aborts sync work, and drops clean open locks. */
  suspend(): void {
    this.#generation += 1
    this.#clearEditDebounce()
    this.#clearRetryTimer()
    this.#abort?.abort()
    this.#openLock.suspendForPageHide((libraryId) => this.#keepOpenLockOnPageHide(libraryId))
  }

  /** Persisted pageshow: re-acquires open locks BEFORE refresh or resume runs (C2 AUTH-06). */
  async resumeAfterPageShow(): Promise<boolean> {
    if (this.#disposed) return false
    return this.#openLock.resumeAfterPageShow()
  }

  #keepOpenLockOnPageHide(libraryId: string): boolean {
    if (recoveryLibraryIds().includes(libraryId)) return true
    if (libraryId === this.#libraryId && (unsavedEditors().length > 0 || hasDirtyForms())) {
      return true
    }
    return false
  }

  /** Whether a `/perform/*` route is active (C1 PERF-08, AM5). */
  isPerformanceActive(): boolean {
    return this.#performanceActive
  }

  /**
   * Suppresses automatic network checks during Performance Mode and aborts any in-flight
   * automatic check (never a confirmed account switch). Resumes deferred checks on exit.
   */
  setPerformanceActive(active: boolean): void {
    if (this.#performanceActive === active) return
    this.#performanceActive = active
    if (active) {
      this.#clearEditDebounce()
      // Sol R2 #4: Preserve an armed cooldown wake-up before clearing `#retryTimer` so exiting
      // Performance Mode replays `'retry-timer'` (either running immediately or re-arming).
      if (this.#retryTimer !== null) {
        this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, 'retry-timer')
        this.#clearRetryTimer()
      }
      this.#resume = null
      if (this.#runKind === 'auto') {
        this.#abort?.abort()
        // Never fall back to throttled `'visible'` on active-run interruption (Sol R2 #4).
        this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, 'sync-continuation')
      }
      if (this.#state.library === 'complete') {
        this.#state.syncPhase = 'paused'
      }
      return
    }
    this.#perfEndSeq += 1
    if (this.#state.syncPhase === 'paused') {
      this.#state.syncPhase = 'idle'
    }
    this.#replayDeferredIfReady()
  }

  /**
   * Broadcasts `{ type: 'performance-ended' }` to sibling tabs strictly AFTER the tab's shared
   * `PERFORMING_LOCK` promise has settled (C3 PLAN.md AM15a).
   */
  broadcastPerformanceEnded(): void {
    this.#perfEndSeq += 1
    this.#channel.post({ type: 'performance-ended' })
    this.#replayDeferredIfReady()
  }

  /** Explicit user-initiated Sync Now (SYN-04, OFF-05); bypasses throttles but respects `nextRetryAt`. */
  syncNow(): Promise<void> {
    return this.run('sync-now')
  }

  /** Debounced foreground push after a local library write (SYN-01, SYN-04). */
  notifyLocalChange(): void {
    if (this.#disposed || this.#state.library !== 'complete') return
    if (this.#performanceActive || this.#autoSyncPauses > 0) {
      this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, 'local-edit')
      return
    }
    if (!this.#deps.online()) return
    this.#clearEditDebounce()
    const delay = this.#deps.localEditDebounceMs ?? DEFAULT_LOCAL_EDIT_DEBOUNCE_MS
    this.#editDebounceTimer = setTimeout(() => {
      this.#editDebounceTimer = null
      if (!this.#disposed && !this.#performanceActive && this.#autoSyncPauses === 0) {
        void this.run('local-edit')
      }
    }, delay)
  }

  /**
   * Refcounted pause for destructive or restore modal flows (`SwitchAccountDialog`,
   * `RemoveLocalDataDialog`, `BackupRestoreDialog`, AM8). Returns an idempotent disposer.
   */
  pauseAutoSync(): () => void {
    this.#autoSyncPauses += 1
    this.#clearEditDebounce()
    let released = false
    return () => {
      if (released) return
      released = true
      this.#autoSyncPauses = Math.max(0, this.#autoSyncPauses - 1)
      if (this.#autoSyncPauses === 0) {
        this.#replayDeferredIfReady()
      }
    }
  }

  #replayDeferredIfReady(): void {
    if (
      this.#performanceActive ||
      this.#autoSyncPauses > 0 ||
      this.#disposed ||
      !this.#deps.online() ||
      this.#deps.registry.state !== 'open'
    ) {
      return
    }
    const deferred = this.#deferredTrigger
    if (deferred === null) return
    this.#deferredTrigger = null
    if (this.#running !== null) {
      this.#recordResume(deferred)
      return
    }
    void this.run(deferred)
  }

  #higherPriority(current: Trigger | null, incoming: Trigger): Trigger {
    if (current === null) return incoming
    return (RESUME_PRIORITY[incoming] ?? 0) >= (RESUME_PRIORITY[current] ?? 0) ? incoming : current
  }

  #recordResume(trigger: Trigger): void {
    this.#resume = this.#higherPriority(this.#resume, trigger)
  }

  #resetSyncState(): void {
    this.#clearEditDebounce()
    this.#clearRetryTimer()
    this.#retryFloor = null
    this.#stopped = false
    this.#state.syncPhase = 'idle'
    this.#state.syncError = null
    this.#state.isolatedWork = false
    this.#state.ownershipStopped = false
    this.#state.syncRetryAfterAt = null
    this.#state.lastSyncedAt = null
    this.#state.pendingCount = 0
    this.#state.failedCount = 0
    this.#state.conflictCount = 0
    this.#state.pullIncomplete = false
    this.#state.resyncRequired = false
    this.#state.outbox = 0
  }

  /**
   * Lock-free re-read of active profile, removal pause/pending flags, and active library.
   * Never acquires `LOCK_NAME` or `ACCOUNT_LOCK` (safe to call from inside locked operations).
   * Returns `true` ONLY when this non-superseded call explicitly verifies current ownership (with
   * active open locks and open/absent library) or confirms there is no active profile.
   */
  async refresh(): Promise<boolean> {
    const generation = ++this.#generation
    const db = this.#deps.registry.db
    if (db === null) return false
    let profile: Profile | null
    let paused: boolean
    let pending: string[]
    try {
      ;[profile, paused, pending] = await Promise.all([
        readActiveProfile(db),
        readEnrollmentPaused(db),
        readPendingLibraryDeletions(db),
      ])
    } catch {
      if (generation === this.#generation) this.#deps.registry.markUnavailable()
      return false
    }
    if (generation !== this.#generation) return false

    // Acquire the shared open lock FIRST when opening a library, then RE-READ active ownership
    // and pending deletions so a peer waiting behind an exclusive removal can never reopen the
    // deleted library (Sol R1 #1).
    if (profile !== null && !pending.includes(profile.libraryId)) {
      const targetId = profile.libraryId
      const acquired = await this.#openLock.setActive(targetId)
      if (generation !== this.#generation) return false
      if (!acquired) {
        await this.#openLock.setActive(null)
        this.#closeLibrary(false)
        this.#state.libraryStorage = 'unavailable'
        this.#state.library = 'unknown'
        return false
      }
      try {
        ;[profile, paused, pending] = await Promise.all([
          readActiveProfile(db),
          readEnrollmentPaused(db),
          readPendingLibraryDeletions(db),
        ])
      } catch {
        if (generation === this.#generation) {
          await this.#openLock.setActive(null)
          this.#deps.registry.markUnavailable()
        }
        return false
      }
      if (generation !== this.#generation) return false
      if (profile === null || profile.libraryId !== targetId || pending.includes(targetId)) {
        await this.#openLock.setActive(null)
        if (generation !== this.#generation) return false
        // Switched to another live library while waiting: follow it under its own lock.
        if (profile !== null && !pending.includes(profile.libraryId)) {
          return this.refresh()
        }
      }
    }

    this.#state.enrollmentPaused = paused
    this.#state.pendingDeletion = pending.length > 0
    const previous = this.#state.profile?.userId ?? null
    if (previous !== null && previous !== (profile?.userId ?? null)) {
      // Another tab switched while this one missed the message (bfcache, no channel): what this
      // tab knew about the old account no longer applies (PR #5 review).
      this.#state.mismatch = null
      this.#state.bootstrap = 'idle'
      this.#state.progress = null
      this.#stopped = false
    }
    const ownerChanged =
      previous !== (profile?.userId ?? null) ||
      (this.#state.profile?.libraryId ?? null) !== (profile?.libraryId ?? null)
    if (ownerChanged) {
      // A new account's songbook is unknown until it opens: the previous one's "complete",
      // counts and outbox must never show beside the new email (PR #5 round 3).
      this.#resetSyncState()
      this.#state.library = 'unknown'
      this.#state.libraryStorage = null
      this.#state.counts = null
    }
    this.#state.profile =
      profile === null
        ? null
        : { userId: profile.userId, email: profile.email, libraryId: profile.libraryId }
    if (profile === null) {
      this.#closeLibrary()
      this.#state.library = 'absent'
      this.#state.libraryStorage = null
      this.#state.counts = null
      this.#state.outbox = 0
      if (paused && pending.length === 0) {
        this.#state.session = 'signed-out'
        this.#state.bootstrap = 'idle'
        this.#state.mismatch = null
      }
      if (
        generation === this.#generation &&
        this.#deps.registry.state === 'open' &&
        this.#openLock.hasAllDesiredHolds()
      ) {
        this.#deps.onOwnershipVerified?.()
        return true
      }
      return false
    }
    // Never open a library queued for pending local deletion (C2 AUTH-06).
    if (pending.includes(profile.libraryId)) {
      this.#closeLibrary()
      this.#state.library = 'unknown'
      return false
    }
    if (ownerChanged || this.#libraryId !== profile.libraryId || this.#library === null) {
      this.#closeLibrary(false)
      const library = this.#openLibrary(profile.libraryId)
      this.#library = library
      this.#libraryId = profile.libraryId
      let lastState: DatabaseState = library.state
      this.#unsubscribeLibrary = library.subscribe((state) => {
        const reconnected = lastState === 'reconnecting' && state === 'open'
        lastState = state
        if (reconnected) {
          void this.refresh()
          return
        }
        void this.#onLibraryState(profile, state, this.#generation)
      })
      await library.open()
    } else if (this.#library.state === 'suspended') {
      // Resume only AFTER shared open lock + ownership recheck succeeded (Sol R1 #1).
      this.#library.resume()
      await this.#library.open()
    } else if (this.#library.state !== 'open') {
      await this.#library.open()
    }
    if (generation !== this.#generation) return false
    const activeLibrary = this.library
    if (activeLibrary === null) return false
    await this.#onLibraryState(profile, activeLibrary.state, generation)
    const currentLibrary = this.library
    const verified =
      generation === this.#generation &&
      this.#deps.registry.state === 'open' &&
      this.#openLock.hasHold(profile.libraryId) &&
      this.#openLock.hasAllDesiredHolds() &&
      this.#state.libraryStorage === null &&
      currentLibrary !== null &&
      (currentLibrary.state === 'open' || currentLibrary.state === 'absent')
    if (verified) this.#deps.onOwnershipVerified?.()
    return verified
  }

  /**
   * Offline-capable cleanup of any library queued in `pendingLibraryDeletions` from an earlier
   * blocked deletion (C2 AUTH-06, AM10). Call ONLY from unlocked entrypoints (never from `refresh`).
   */
  async drainPendingDeletions(): Promise<void> {
    if (this.#disposed || this.#deps.registry.db === null) return
    await this.#withLock(() => this.#drainPendingDeletionsLocked()).catch(() => undefined)
  }

  async #drainPendingDeletionsLocked(): Promise<void> {
    const registry = this.#deps.registry.db
    if (registry === null || this.#disposed) return
    // Fast short-circuit without acquiring ACCOUNT_LOCK when nothing is pending (PLAN §2.5).
    let initialPending: string[]
    try {
      initialPending = await readPendingLibraryDeletions(registry)
    } catch {
      return
    }
    if (initialPending.length === 0) {
      this.#state.pendingDeletion = false
      return
    }
    await this.#withAccountLock(async () => {
      const reg = this.#deps.registry.db
      if (reg === null || this.#disposed) return
      let pending: string[]
      let referenced: Set<string>
      try {
        ;[pending, referenced] = await Promise.all([
          readPendingLibraryDeletions(reg),
          readAllProfileLibraryIds(reg),
        ])
      } catch {
        return
      }
      if (pending.length === 0) {
        this.#state.pendingDeletion = false
        return
      }
      for (const libraryId of pending) {
        // Never delete a library referenced by ANY persisted profile (active or inactive) or open here.
        if (libraryId === this.#libraryId || referenced.has(libraryId)) continue
        const res = await this.#openLock.tryAcquireExclusive(libraryId, async () => {
          const del = await deleteLibraryDatabase(
            this.#deps.indexedDb,
            libraryId,
            this.#deps.deleteBlockedTimeoutMs,
          )
          if (del.outcome === 'deleted') {
            await removePendingLibraryDeletion(reg, libraryId)
          } else if (del.outcome === 'blocked') {
            void del.lateDeleted?.then(async (ok) => {
              if (!ok || this.#disposed) return
              const currentReg = this.#deps.registry.db
              if (currentReg === null) return
              await removePendingLibraryDeletion(currentReg, libraryId).catch(() => undefined)
              await this.refresh()
            })
          }
        })
        if (res.kind === 'unavailable' || this.#isDisposed()) break
      }
      try {
        this.#state.pendingDeletion = (await readPendingLibraryDeletions(reg)).length > 0
      } catch {
        // Ignore transient read failure; refresh() handles registry errors.
      }
    })
  }

  /** Offline-capable retry button for blocked/failed removals (C2 AUTH-06). */
  async retryPendingRemovals(): Promise<void> {
    await this.drainPendingDeletions()
    await this.refresh()
  }

  /** Storage Try Again for the library (§15 C5): verifies ownership under open lock before reopening. */
  retryLibrary(): Promise<boolean> {
    return this.refresh()
  }

  async #onLibraryState(profile: Profile, state: DatabaseState, generation: number): Promise<void> {
    if (generation !== this.#generation) return
    const view = libraryDatabaseView(state)
    switch (view.kind) {
      case 'storage-error':
        this.#state.libraryStorage = view.reason
        this.#state.library = 'unknown'
        return
      case 'pending':
        this.#state.libraryStorage = null
        this.#state.library = 'unknown'
        return
      case 'absent':
        this.#state.libraryStorage = null
        this.#state.library = 'incomplete'
        this.#state.counts = null
        this.#state.outbox = 0
        this.#state.isolatedWork = false
        return
      case 'open':
        break
    }
    const library = this.#library
    const db = library?.db ?? null
    if (library === null || db === null) return
    try {
      const record = ownsDatabase(db, profile) ? await readBootstrapRecord(db, profile) : null
      const counts = record === null ? null : await readLibraryCounts(db)
      const summary = record === null ? null : await readSyncSummary(db, profile)
      const outbox = summary === null ? await readOutboxCount(db, profile) : summary.unsyncedCount
      if (
        generation !== this.#generation ||
        library.db !== db ||
        !sameOwner(this.#state.profile, profile)
      )
        return
      this.#state.libraryStorage = null
      this.#state.counts = counts
      this.#state.outbox = outbox ?? 0
      this.#state.isolatedWork = summary?.ownershipBlocked ?? (outbox === null || outbox > 0)
      if (summary !== null) {
        this.#state.pendingCount = summary.pendingCount
        this.#state.failedCount = summary.failedCount
        this.#state.conflictCount = summary.openConflicts.length
        this.#state.lastSyncedAt = summary.syncMeta.lastSyncedAt
        this.#state.syncRetryAfterAt = this.#retryDeadline(summary.syncMeta.nextRetryAt)
        this.#state.pullIncomplete = summary.syncMeta.pullIncomplete
        this.#state.resyncRequired = summary.syncMeta.resyncRequired
      } else {
        this.#state.pendingCount = 0
        this.#state.failedCount = 0
        this.#state.conflictCount = 0
        this.#state.lastSyncedAt = null
        this.#state.syncRetryAfterAt = null
        this.#state.pullIncomplete = false
        this.#state.resyncRequired = false
      }
      this.#state.library = record === null ? 'incomplete' : 'complete'
    } catch {
      // A read that fails while open is a storage error with Try Again, never "not downloaded" —
      // ignore rejections caused by pagehide suspending/closing the database handle.
      if (generation === this.#generation && this.#library === library && library.db === db)
        library.markUnavailable()
    }
  }

  #closeLibrary(releaseActiveLock = true): void {
    this.#unsubscribeLibrary?.()
    this.#unsubscribeLibrary = null
    this.#library?.dispose()
    this.#library = null
    this.#libraryId = null
    if (releaseActiveLock) void this.#openLock.setActive(null)
  }

  #onMessage(message: AccountMessage): void {
    switch (message.type) {
      case 'abort-requested':
        this.#abort?.abort()
        return
      case 'active-profile-changed':
        this.#stopped = false
        this.#state.mismatch = null
        this.#state.bootstrap = 'idle'
        this.#state.progress = null
        this.#abort?.abort()
        void this.refresh()
        return
      case 'library-removal-started':
        if (message.libraryId === this.#libraryId) {
          this.#closeLibrary()
        }
        this.#stopped = false
        this.#state.mismatch = null
        this.#state.bootstrap = 'idle'
        this.#state.progress = null
        this.#abort?.abort()
        void this.refresh()
        return
      case 'library-completed':
        if (message.libraryId === this.#libraryId) {
          this.#closeLibrary(false)
          void this.refresh()
        }
        return
      case 'sync-completed':
        if (message.libraryId === this.#libraryId) {
          void this.#refreshSyncStateFromDb()
        }
        return
      case 'performance-ended':
        this.#perfEndSeq += 1
        if (this.#state.syncPhase === 'paused' && !this.#performanceActive) {
          this.#state.syncPhase = 'idle'
        }
        this.#replayDeferredIfReady()
        return
    }
  }

  async #refreshSyncStateFromDb(): Promise<void> {
    const db = this.#library?.db ?? null
    const owner = this.#state.profile
    if (db === null || owner === null || this.#disposed) return
    try {
      const summary = await readSyncSummary(db, owner)
      if (this.#library?.db !== db || !sameOwner(this.#state.profile, owner) || this.#isDisposed())
        return
      this.#state.isolatedWork = summary.ownershipBlocked
      this.#state.pendingCount = summary.pendingCount
      this.#state.failedCount = summary.failedCount
      this.#state.conflictCount = summary.openConflicts.length
      this.#state.outbox = summary.unsyncedCount
      this.#state.lastSyncedAt = summary.syncMeta.lastSyncedAt
      this.#state.syncRetryAfterAt = this.#retryDeadline(summary.syncMeta.nextRetryAt)
      this.#state.pullIncomplete = summary.syncMeta.pullIncomplete
      this.#state.resyncRequired = summary.syncMeta.resyncRequired
    } catch {
      // Transient read error while library closes/reopens; live observer recovers.
    }
  }

  /** Starts a run for a trigger, unless one is running or the trigger is throttled or blocked. */
  run(trigger: Trigger): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    if (
      this.#performanceActive &&
      (PERFORMANCE_SUPPRESSED.has(trigger) || trigger === 'sync-now')
    ) {
      if (PERFORMANCE_SUPPRESSED.has(trigger)) {
        this.#deferredTrigger =
          trigger === 'launch' ? 'launch' : this.#higherPriority(this.#deferredTrigger, trigger)
      }
      if (this.#state.library === 'complete') this.#state.syncPhase = 'paused'
      return Promise.resolve()
    }
    if (this.#autoSyncPauses > 0 && AUTOMATIC.has(trigger)) {
      this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, trigger)
      return Promise.resolve()
    }
    if (!this.#deps.online()) {
      // Denied and blocked outlast going offline: back online, their line and Try Again or
      // Sign In must still be there, because the stop keeps automatic runs from replacing them.
      const { session } = this.#state
      if (session !== 'denied' && session !== 'blocked') this.#state.session = 'offline'
      return Promise.resolve()
    }
    if (this.#running !== null) {
      // Priority-ordered single pending resume slot (AM9): never drop a higher-priority trigger.
      if (RESUME_PRIORITY[trigger] !== undefined) this.#recordResume(trigger)
      return this.#running
    }
    if (AUTOMATIC.has(trigger) && this.#stopped) return Promise.resolve()
    if (trigger === 'visible') {
      // Coming back into view is frequent; sync visibility uses 30s (bypassed with pending/incomplete work),
      // while enrollment uses 30s and legacy session-only checks without Web Locks keep 5m (A3 §4.5, C3 AM5).
      const hasPendingWork =
        (this.#state.pendingCount ?? 0) > 0 ||
        this.#state.resyncRequired === true ||
        this.#state.pullIncomplete === true
      const throttle =
        this.#state.library === 'complete'
          ? this.#openLock.hasWebLocks()
            ? ENROLL_THROTTLE_MS
            : SESSION_THROTTLE_MS
          : ENROLL_THROTTLE_MS
      if (!(this.#state.library === 'complete' && this.#openLock.hasWebLocks() && hasPendingWork)) {
        if (this.#now() - this.#lastAuto < throttle) return Promise.resolve()
      }
    }
    if (trigger === 'try-again' || trigger === 'sync-now') this.#stopped = false
    if (trigger !== 'sync-continuation') this.#lastAuto = this.#now()
    const abort = new AbortController()
    this.#abort = abort
    this.#runKind = 'auto'
    const run = this.#withLock(() => this.#run(abort.signal, trigger)).finally(() => {
      if (this.#running === run) {
        this.#running = null
        this.#runKind = null
      }
      if (this.#abort === abort) this.#abort = null
      const resume = this.#takeResume()
      // run() re-checks the connection, pauses, and denied/blocked stop before it starts.
      if (resume !== null && this.#running === null) {
        if (this.#performanceActive || (this.#autoSyncPauses > 0 && AUTOMATIC.has(resume))) {
          this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, resume)
        } else {
          void this.run(resume)
        }
      }
    })
    this.#running = run
    return run
  }

  /** The pending resume, cleared. A call, so its value is read after any await. */
  #takeResume(): Trigger | null {
    const resume = this.#resume
    this.#resume = null
    return resume
  }

  /**
   * Sign In: top-level navigation to `/api/me` (Access fronts and answers with 303). When local
   * removal paused enrollment or left a pending deletion, drains first and stops cleanly if a
   * removal is still pending before unpausing and navigating (C2 AUTH-06).
   */
  signIn(): Promise<void> {
    this.#stopped = false
    if (!this.#state.enrollmentPaused && !this.#state.pendingDeletion) {
      this.#deps.navigate(SIGN_IN_PATH)
      return Promise.resolve()
    }
    return (async () => {
      await this.drainPendingDeletions()
      if (this.#disposed || this.#state.pendingDeletion) {
        await this.refresh()
        return
      }
      const registry = this.#deps.registry.db
      if (registry !== null) {
        await setEnrollmentPaused(registry, false).catch(() => undefined)
        this.#state.enrollmentPaused = false
      }
      if (!this.#isDisposed()) this.#deps.navigate(SIGN_IN_PATH)
    })()
  }

  /** Online-only Cloudflare Access logout; leaves IndexedDB, profile, and outbox untouched. */
  signOut(): void {
    if (this.#disposed || !this.#deps.online()) return
    this.#deps.navigate(SIGN_OUT_PATH)
  }

  #withLock<T>(work: () => Promise<T>): Promise<T> {
    const { locks } = this.#deps
    return locks === undefined ? work() : locks.request(LOCK_NAME, work)
  }

  async #run(signal: AbortSignal, trigger: Trigger): Promise<void> {
    try {
      if (isAborted(signal)) return
      await this.#drainPendingDeletionsLocked()
      if (isAborted(signal)) return
      // Under the lock, re-read everything first (§15 C1): another tab may have finished already.
      await this.refresh()
      if (isAborted(signal) || this.#storageError()) return
      // Performance may have begun while waiting on LOCK_NAME or refresh() (C1 AM5).
      if (this.#performanceActive) {
        this.#deferredTrigger ??= 'visible'
        return
      }
      if (this.#state.pendingDeletion) {
        this.#state.bootstrap = 'idle'
        return
      }
      if (this.#state.library === 'unknown') return
      if (this.#state.library === 'complete') {
        await this.#syncCycle(signal, trigger)
        return
      }
      // After Remove Local Data, automatic runs AND storage-retry stay paused until explicit
      // Sign In or account-line Try Again (C2 AUTH-06, AM6).
      if (this.#state.enrollmentPaused && this.#state.profile === null) {
        if (trigger === 'try-again') {
          const registry = this.#deps.registry.db
          if (registry !== null) await setEnrollmentPaused(registry, false)
          this.#state.enrollmentPaused = false
        } else {
          this.#state.session = 'signed-out'
          this.#state.bootstrap = 'idle'
          return
        }
      }
      await this.#enroll(signal)
    } catch (error) {
      // Network outcomes never throw; what does is a registry read or write (OFF-04).
      this.#onRegistryFailure(error)
    } finally {
      // An aborted run never commits and never leaves a download or syncing line behind (§4.5).
      if (isAborted(signal)) {
        if (this.#state.bootstrap === 'downloading' || this.#state.bootstrap === 'retry-wait') {
          this.#state.bootstrap = 'idle'
        }
        this.#state.progress = null
      }
      if (this.#state.syncPhase === 'syncing') {
        this.#state.syncPhase = this.#performanceActive ? 'paused' : 'idle'
      }
    }
  }

  /**
   * Probes `PERFORMING_LOCK` before every automatic request (AM11, AM14). Maps `'unavailable'` to
   * `'ok'` so step 5 handles Web Locks fail-closed after `#sessionCheck`.
   */
  async #probePerforming(): Promise<'ok' | 'busy'> {
    if (this.#performanceActive) return 'busy'
    if (!this.#openLock.hasWebLocks()) return 'ok'
    const res = await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, () =>
      Promise.resolve(true),
    )
    return res.kind === 'busy' ? 'busy' : 'ok'
  }

  #currentOwner(owner: SyncOwner): boolean {
    return (
      !this.#disposed &&
      this.#deps.registry.db === owner.registry &&
      this.#library === owner.library &&
      owner.library.state === 'open' &&
      owner.library.db === owner.db &&
      this.#libraryId === owner.libraryId &&
      sameOwner(this.#state.profile, owner) &&
      ownsDatabase(owner.db, owner)
    )
  }

  #stopOwnership(owner: LibrarySession | SyncOwner): void {
    if (
      this.#disposed ||
      this.#abort?.signal.aborted === true ||
      !sameOwner(this.#state.profile, owner)
    )
      return
    if ('db' in owner && !this.#currentOwner(owner)) return
    this.#stopped = true
    this.#clearRetryTimer()
    this.#state.ownershipStopped = true
    this.#state.syncPhase = 'error'
    this.#state.syncError = 'server-error'
  }

  #staleClaim(signal: AbortSignal, owner: SyncOwner): void {
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    this.#state.syncPhase = 'error'
    this.#state.syncError = 'server-error'
  }

  /** An invalid page or missing comparison needs manual recovery, not a storage reset. */
  #stopInvalidSync(signal: AbortSignal, owner: SyncOwner): void {
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    this.#stopped = true
    this.#clearRetryTimer()
    this.#state.syncPhase = 'error'
    this.#state.syncError = 'server-error'
  }

  async #activeOwner(owner: SyncOwner): Promise<boolean> {
    if (!this.#currentOwner(owner)) return false
    let active: Profile | null
    try {
      active = await readActiveProfile(owner.registry)
    } catch (error) {
      if (this.#currentOwner(owner)) this.#onRegistryFailure(error)
      return false
    }
    return (
      this.#currentOwner(owner) && sameOwner(active, owner) && active?.deviceId === owner.deviceId
    )
  }

  /** The registry check must finish before entering a transaction in the library database. */
  async #underAccount<T>(owner: SyncOwner, work: () => Promise<T>): Promise<T | null> {
    const check = async () => {
      if (!(await this.#activeOwner(owner))) {
        this.#stopOwnership(owner)
        return null
      }
      return work()
    }
    const locks = this.#deps.openLocks
    return locks === undefined ? check() : locks.request(ACCOUNT_LOCK, { mode: 'shared' }, check)
  }

  /** Hold the performance and account locks only through commit and synchronous dispatch. */
  async #commitUnderPerformingGate<T>(
    signal: AbortSignal,
    owner: SyncOwner,
    work: () => Promise<T>,
  ): Promise<
    | { readonly kind: 'ok'; readonly value: T }
    | { readonly kind: 'busy' }
    | { readonly kind: 'aborted' }
  > {
    if (this.#performanceActive) return { kind: 'busy' }
    if (isAborted(signal) || this.#isDisposed()) return { kind: 'aborted' }
    const res = await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, () =>
      this.#underAccount(owner, async () => {
        if (this.#performanceActive) return { kind: 'busy' as const }
        if (isAborted(signal) || !this.#currentOwner(owner)) return { kind: 'aborted' as const }
        return { kind: 'ok' as const, value: await work() }
      }),
    )
    if (res.kind === 'busy') return { kind: 'busy' }
    if (res.kind === 'unavailable' || res.value === null) return { kind: 'aborted' }
    return res.value
  }

  #pauseForPerforming(trigger: Trigger, seqBefore: number): void {
    this.#state.syncPhase = 'paused'
    // Sol #5: Never downgrade manual or unthrottled sync triggers to throttled `'visible'`.
    const deferTrigger: Trigger =
      trigger === 'sync-now' || trigger === 'try-again' || trigger === 'visible'
        ? 'sync-continuation'
        : trigger
    this.#deferredTrigger = this.#higherPriority(this.#deferredTrigger, deferTrigger)
    // AM14: if a peer finished Performance Mode while our probe/commit ran, replay immediately.
    if (this.#perfEndSeq !== seqBefore && !this.#performanceActive) {
      this.#deferredTrigger = null
      this.#recordResume(deferTrigger)
    }
  }

  async #withRetry<T>(
    signal: AbortSignal,
    request: () => Promise<ApiOutcome<T>>,
    options?: {
      readonly probePerforming?: boolean
      readonly onRetryAfter?: (retryAfterMs: number) => Promise<boolean>
    },
  ): Promise<
    | ApiOutcome<T>
    | { readonly kind: 'exhausted'; readonly retryAfterMs: number | null }
    | { readonly kind: 'paused-performing'; readonly seqBefore: number }
  > {
    for (let attempt = 0; ; attempt++) {
      if (options?.probePerforming === true) {
        const seqBefore = this.#perfEndSeq
        if ((await this.#probePerforming()) === 'busy') {
          return { kind: 'paused-performing', seqBefore }
        }
      }
      if (isAborted(signal)) return { kind: 'aborted' }
      const outcome = await request()
      if (outcome.kind !== 'retry' || isAborted(signal)) return outcome
      // Sol #6: Persist server `Retry-After` floor IMMEDIATELY on arrival before sleeping so a
      // mid-sleep Performance Mode / BFCache abort can never lose the cooldown!
      if (outcome.retryAfterMs !== null && options?.onRetryAfter !== undefined) {
        if (!(await options.onRetryAfter(outcome.retryAfterMs))) return { kind: 'aborted' }
      }
      const delay = retryDelay(attempt, outcome.retryAfterMs, this.#random)
      if (delay === null) return { kind: 'exhausted', retryAfterMs: outcome.retryAfterMs }
      await this.#sleep(delay, signal)
      if (isAborted(signal)) return { kind: 'aborted' }
    }
  }

  #retryDeadline(persisted: number | null): number | null {
    if (this.#retryFloor === null || this.#retryFloor <= this.#now()) return persisted
    return Math.max(persisted ?? 0, this.#retryFloor)
  }

  // A late rejection belongs to the exact connection that started the work, even on a reopen.
  #syncStorageFailure(signal: AbortSignal, owner: SyncOwner, error: unknown): void {
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    if (isQuotaError(error)) {
      this.#state.syncPhase = 'error'
      this.#state.syncError = 'storage-full'
    } else {
      owner.library.markUnavailable()
    }
  }

  /** Called inside the account gate. An ownership refusal is not a storage failure. */
  async #saveSyncMeta(
    signal: AbortSignal,
    owner: SyncOwner,
    patch: Partial<SyncMeta>,
  ): Promise<boolean> {
    if (isAborted(signal) || !this.#currentOwner(owner)) return false
    try {
      const updated = await writeSyncMeta(owner.db, owner, patch)
      if (isAborted(signal) || !this.#currentOwner(owner)) return false
      if (updated !== null) return true
      this.#stopOwnership(owner)
    } catch (error) {
      this.#syncStorageFailure(signal, owner, error)
    }
    return false
  }

  /** Persist Retry-After immediately; only an exhausted retry increments consecutive failures. */
  async #recordSyncCooldown(
    signal: AbortSignal,
    owner: SyncOwner,
    retryAfterMs: number | null,
    consecutiveFailures?: number,
  ): Promise<boolean> {
    if (isAborted(signal) || !this.#currentOwner(owner)) return false
    const now = this.#now()
    const computed = Math.min(
      MAX_RETRY_COOLDOWN_MS,
      BASE_RETRY_COOLDOWN_MS * 2 ** Math.min(consecutiveFailures ?? 0, 6),
    )
    const cooldownMs = retryAfterMs !== null ? Math.max(retryAfterMs, 1_000) : computed
    const nextRetryAt = now + cooldownMs
    this.#retryFloor = nextRetryAt
    const updated = await this.#underAccount(owner, () =>
      this.#saveSyncMeta(signal, owner, {
        lastAttemptAt: now,
        ...(consecutiveFailures === undefined
          ? {}
          : { consecutiveFailures: consecutiveFailures + 1 }),
        nextRetryAt,
      }),
    )
    if (!this.#currentOwner(owner) || isAborted(signal)) return false
    this.#state.syncRetryAfterAt = nextRetryAt
    // Refusing a write must not waive the server deadline or schedule another automatic attempt.
    if (this.#stopped) return false
    this.#armRetryTimer(nextRetryAt)
    if (updated !== true) return false
    this.#retryFloor = null
    if (consecutiveFailures !== undefined) {
      this.#state.syncPhase = 'paused'
      this.#state.syncError = null
    }
    return true
  }

  async #reconcileSnapshotInCycle(
    owner: SyncOwner,
    signal: AbortSignal,
    trigger: Trigger,
    consecutiveFailures: number,
  ): Promise<'ok' | 'continue' | 'paused' | 'stopped'> {
    const { db, libraryId } = owner
    try {
      const barrier = await readPullBarrier(db, owner)
      if (barrier === 'blocked-owner') this.#stopOwnership(owner)
      if (barrier === 'blocked-conflict') this.#stopInvalidSync(signal, owner)
      if (barrier !== null) return 'stopped'
    } catch (error) {
      this.#syncStorageFailure(signal, owner, error)
      return 'stopped'
    }
    const pauseState = { paused: false, seq: this.#perfEndSeq }
    const download = await downloadSnapshot({
      libraryId,
      beforePage: async () => {
        pauseState.seq = this.#perfEndSeq
        const probe = await this.#probePerforming()
        if (probe === 'busy') {
          pauseState.paused = true
          return false
        }
        return !isAborted(signal) && this.#currentOwner(owner)
      },
      getPage: (next) =>
        this.#withRetry(
          signal,
          () =>
            getSnapshotPage(
              this.#deps.http,
              { libraryId, ...(next === undefined ? {} : { next }) },
              signal,
            ),
          {
            probePerforming: true,
            onRetryAfter: (ms) => this.#recordSyncCooldown(signal, owner, ms),
          },
        ).then((res) => {
          if (res.kind === 'paused-performing') {
            pauseState.paused = true
            pauseState.seq = res.seqBefore
            return { kind: 'aborted' as const }
          }
          if (res.kind === 'exhausted') {
            return { kind: 'retry' as const, retryAfterMs: res.retryAfterMs }
          }
          if (res.kind === 'ok' && res.data.libraryId !== libraryId) {
            return { kind: 'no-library' as const }
          }
          return res
        }),
    })
    if (isAborted(signal) || !this.#currentOwner(owner)) return 'stopped'
    if (pauseState.paused) {
      this.#pauseForPerforming(trigger, pauseState.seq)
      return 'paused'
    }
    if (download.kind !== 'complete') {
      if (download.kind === 'invalid') {
        if (download.ownershipBlocked) this.#stopOwnership(owner)
        else this.#stopInvalidSync(signal, owner)
        return 'stopped'
      }
      if (download.kind === 'stopped') {
        if (download.failure.kind === 'aborted') return 'stopped'
        if (download.failure.kind === 'retry') {
          await this.#recordSyncCooldown(
            signal,
            owner,
            download.failure.retryAfterMs,
            consecutiveFailures,
          )
          return 'stopped'
        }
        if (download.failure.kind === 'no-library') {
          this.#stopOwnership(owner)
          return 'stopped'
        }
        this.#applyFailure(download.failure, false)
        this.#state.syncPhase =
          download.failure.kind === 'server-error' ||
          download.failure.kind === 'invalid' ||
          download.failure.kind === 'validation'
            ? 'error'
            : 'idle'
        this.#state.syncError =
          download.failure.kind === 'validation'
            ? 'validation'
            : download.failure.kind === 'server-error'
              ? 'server-error'
              : null
        return 'stopped'
      }
      await this.#recordSyncCooldown(signal, owner, null, consecutiveFailures)
      return 'stopped'
    }
    const snapshotItems = download.items.map((item) => ({
      type: item.type,
      id: item.id,
      revision: item.revision,
      updatedAt: item.updatedAt,
      data: JSON.stringify(item.body),
    }))
    const seqBefore = this.#perfEndSeq
    try {
      const committed = await this.#commitUnderPerformingGate(signal, owner, () =>
        reconcileFullSnapshot(db, owner, snapshotItems, download.cursor, this.#now(), this.#newId),
      )
      if (committed.kind === 'busy') {
        this.#pauseForPerforming(trigger, seqBefore)
        return 'paused'
      }
      if (committed.kind === 'aborted') return 'stopped'
      if (committed.value.kind === 'blocked-owner') this.#stopOwnership(owner)
      if (committed.value.kind === 'blocked-conflict' || committed.value.kind === 'invalid-remote')
        this.#stopInvalidSync(signal, owner)
      if (committed.value.kind !== 'ok') return 'stopped'
      // Sol R2 #3: If a post-discard edit was rebased and unblocked, schedule an immediate push continuation!
      return committed.value.rebasedCount > 0 ? 'continue' : 'ok'
    } catch (error) {
      this.#syncStorageFailure(signal, owner, error)
      return 'stopped'
    }
  }

  /**
   * Bounded foreground incremental sync cycle for a complete library (C3 PLAN.md §3.3, AM8–AM15).
   * Step order: read meta -> nextRetryAt check -> PERFORMING_LOCK probe -> #sessionCheck ->
   * Web Locks fail-closed gate -> bounded Push -> unsettled barrier -> bounded Pull / Reconcile.
   */
  async #syncCycle(signal: AbortSignal, trigger: Trigger): Promise<void> {
    const library = this.#library
    const db = library?.db ?? null
    const registry = this.#deps.registry.db
    const profileSummary = this.#state.profile
    if (library === null || db === null || registry === null || profileSummary === null) return

    const profile = await readActiveProfile(registry)
    if (
      isAborted(signal) ||
      this.#deps.registry.db !== registry ||
      this.#library !== library ||
      library.db !== db
    )
      return
    if (profile === null || !sameOwner(profile, profileSummary)) {
      this.#stopOwnership(profileSummary)
      return
    }
    const owner: SyncOwner = {
      userId: profile.userId,
      libraryId: profile.libraryId,
      deviceId: profile.deviceId,
      db,
      library,
      registry,
    }
    const { libraryId } = owner
    if (!ownsDatabase(db, owner) || this.#libraryId !== libraryId) {
      this.#stopOwnership(profileSummary)
      return
    }
    if (!this.#currentOwner(owner)) return
    let syncMeta
    try {
      syncMeta = await readSyncMeta(db, owner)
      if (syncMeta === null) {
        this.#stopOwnership(owner)
        return
      }
    } catch (error) {
      this.#syncStorageFailure(signal, owner, error)
      return
    }
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    this.#state.lastSyncedAt = syncMeta.lastSyncedAt
    const nextRetryAt = this.#retryDeadline(syncMeta.nextRetryAt)
    this.#state.syncRetryAfterAt = nextRetryAt
    this.#state.pullIncomplete = syncMeta.pullIncomplete
    this.#state.resyncRequired = syncMeta.resyncRequired

    // Step 2 (AM14, Neon #1, Sol #6): Respect persisted `nextRetryAt` cooldown BEFORE `#sessionCheck`.
    if (nextRetryAt !== null && this.#now() < nextRetryAt) {
      if (this.#state.syncError !== 'storage-full') {
        this.#state.syncPhase = 'paused'
        this.#state.syncError = null
      }
      if (this.#state.ownershipStopped) this.#stopped = true
      else this.#armRetryTimer(nextRetryAt)
      return
    }
    this.#retryFloor = null
    this.#state.syncRetryAfterAt = null

    // Step 3 (AM11, AM14): Probe PERFORMING_LOCK BEFORE `#sessionCheck`.
    {
      const seqBefore = this.#perfEndSeq
      if ((await this.#probePerforming()) === 'busy') {
        this.#pauseForPerforming(trigger, seqBefore)
        return
      }
    }

    const onRetryAfter = (ms: number) => this.#recordSyncCooldown(signal, owner, ms)
    const failures = syncMeta.consecutiveFailures
    const confirmOwner = () => this.#sessionCheck(signal, owner, trigger, failures)
    if (!(await confirmOwner())) return

    // Step 5 (AM11): Fail closed if Web Locks are unavailable — ZERO push/pull calls without locks.
    if (!this.#openLock.hasWebLocks()) {
      this.#state.syncPhase = 'error'
      this.#state.syncError = 'locks-unavailable'
      return
    }

    if (profile.deviceRegisteredAt === null) {
      const reg = await this.#withRetry(
        signal,
        async () => {
          if (!(await this.#activeOwner(owner)) || isAborted(signal)) {
            if (!isAborted(signal)) this.#stopOwnership(owner)
            return { kind: 'aborted' as const }
          }
          return registerDevice(
            this.#deps.http,
            { libraryId, deviceId: profile.deviceId, label: this.#deps.label },
            signal,
          )
        },
        { probePerforming: true, onRetryAfter },
      )
      if (isAborted(signal) || !this.#currentOwner(owner)) return
      if (reg.kind === 'paused-performing') {
        this.#pauseForPerforming(trigger, reg.seqBefore)
        return
      }
      if (reg.kind === 'exhausted') {
        await this.#recordSyncCooldown(signal, owner, reg.retryAfterMs, failures)
        return
      }
      if (reg.kind !== 'ok') {
        if (reg.kind === 'aborted') return
        if (reg.kind === 'no-library') {
          this.#stopOwnership(owner)
          return
        }
        this.#applyFailure(reg, false)
        this.#state.syncPhase = reg.kind === 'server-error' ? 'error' : 'idle'
        this.#state.syncError = reg.kind === 'server-error' ? 'server-error' : null
        return
      }
      if (reg.data.device.id !== owner.deviceId) {
        this.#stopOwnership(owner)
        return
      }
      if (
        (await this.#underAccount(owner, () =>
          markDeviceRegistered(registry, profile.userId, reg.data.device.registeredAt),
        )) === null
      )
        return
    }

    // Step 6: Bounded push phase.
    this.#state.syncPhase = 'syncing'
    this.#state.syncError = null
    const startedAt = this.#now()
    const maxPushBatches = this.#deps.maxPushBatchesPerRun ?? DEFAULT_MAX_PUSH_BATCHES_PER_RUN
    const maxPullPages = this.#deps.maxPullPagesPerRun ?? DEFAULT_MAX_PULL_PAGES_PER_RUN
    const maxSyncMs = this.#deps.maxSyncMsPerRun ?? DEFAULT_MAX_SYNC_MS_PER_RUN
    let hitBudgetCap = false

    for (let batchIdx = 0; batchIdx < maxPushBatches; batchIdx += 1) {
      if (isAborted(signal)) return
      if (batchIdx > 0 && this.#now() - startedAt >= maxSyncMs) {
        hitBudgetCap = true
        break
      }
      const claimed: ClaimedPushOperation[] = []
      const release = (mode: 'failed' | 'retryable' = 'retryable') =>
        this.#underAccount(owner, () => releasePushBatch(db, owner, claimed, mode)).catch(
          () => undefined,
        )
      let checked = batchIdx === 0 && profile.deviceRegisteredAt !== null
      let pushOutcome
      try {
        pushOutcome = await this.#withRetry<PushResponse | null>(
          signal,
          async () => {
            // Identity failures are not push rejections. A retry must recheck the online
            // session as well as the durable batch after the backoff window.
            if (!checked && !(await confirmOwner())) return { kind: 'aborted' }
            checked = false
            const seqBefore = this.#perfEndSeq
            const dispatch = await this.#commitUnderPerformingGate(signal, owner, async () => {
              const firstAttempt = claimed.length === 0
              if (firstAttempt) {
                claimed.push(...(await claimPushBatch(db, owner, this.#now())))
                if (claimed.length === 0) return { kind: 'empty' as const }
              } else {
                const replay = await checkPushReplay(db, owner, claimed)
                if (replay !== 'ok') {
                  if (replay === 'blocked-owner') this.#stopOwnership(owner)
                  else this.#staleClaim(signal, owner)
                  return null
                }
              }
              const offline = !this.#deps.online() || this.#state.session === 'offline'
              if (
                isAborted(signal) ||
                this.#performanceActive ||
                !this.#currentOwner(owner) ||
                offline ||
                this.#state.session !== 'signed-in' ||
                this.#state.mismatch !== null
              ) {
                if (firstAttempt && (await this.#activeOwner(owner)))
                  await releasePushBatch(db, owner, claimed, 'unsent')
                if (isAborted(signal) || this.#performanceActive || !this.#currentOwner(owner))
                  return null
                if (offline) {
                  this.#state.session = 'offline'
                  this.#state.syncPhase = 'idle'
                  this.#state.syncError = null
                } else if (this.#state.mismatch === null) this.#stopOwnership(owner)
                return null
              }
              // Wrap rather than await: the locks protect dispatch, not the HTTP round trip.
              return {
                kind: 'sent' as const,
                response: pushSyncBatch(
                  this.#deps.http,
                  {
                    libraryId,
                    deviceId: owner.deviceId,
                    operations: claimed.map((claim) => claim.operation),
                  },
                  signal,
                ),
              }
            })
            if (dispatch.kind === 'busy') this.#pauseForPerforming(trigger, seqBefore)
            if (dispatch.kind !== 'ok' || dispatch.value === null) return { kind: 'aborted' }
            if (dispatch.value.kind === 'empty') return { kind: 'ok', data: null }
            return dispatch.value.response
          },
          { probePerforming: true, onRetryAfter },
        )
      } catch (error) {
        this.#syncStorageFailure(signal, owner, error)
        return
      }
      if (!this.#currentOwner(owner)) return

      if (pushOutcome.kind !== 'ok') {
        if (claimed.length > 0)
          await release(pushOutcome.kind === 'validation' ? 'failed' : 'retryable')
        if (isAborted(signal) || pushOutcome.kind === 'aborted' || !this.#currentOwner(owner))
          return
        if (pushOutcome.kind === 'no-library') {
          this.#stopOwnership(owner)
          return
        }
        if (pushOutcome.kind === 'paused-performing') {
          this.#pauseForPerforming(trigger, pushOutcome.seqBefore)
          return
        }
        if (pushOutcome.kind === 'validation') {
          await this.#refreshSyncStateFromDb()
          this.#state.syncPhase = 'error'
          this.#state.syncError = 'validation'
          return
        }
        if (pushOutcome.kind === 'exhausted') {
          await this.#recordSyncCooldown(signal, owner, pushOutcome.retryAfterMs, failures)
          return
        }
        this.#applyFailure(pushOutcome, false)
        const isErr =
          pushOutcome.kind === 'server-error' ||
          pushOutcome.kind === 'conflict' ||
          pushOutcome.kind === 'invalid'
        this.#state.syncPhase = isErr ? 'error' : 'idle'
        this.#state.syncError = isErr ? 'server-error' : null
        return
      }

      const response = pushOutcome.data
      if (response === null) break
      if (response.libraryId !== libraryId) {
        await release()
        this.#stopOwnership(owner)
        return
      }
      const seqBeforeReceipt = this.#perfEndSeq
      let receiptCommit
      try {
        receiptCommit = await this.#commitUnderPerformingGate(signal, owner, () =>
          applyPushReceipts(db, owner, response.receipts, this.#now(), claimed, this.#newId),
        )
      } catch (error) {
        await release()
        this.#syncStorageFailure(signal, owner, error)
        return
      }
      if (receiptCommit.kind === 'busy') {
        // Safe: server idempotency replays `already-applied` once performance ends.
        await release()
        this.#pauseForPerforming(trigger, seqBeforeReceipt)
        return
      }
      if (receiptCommit.kind === 'aborted') {
        await release()
        return
      }
      if (receiptCommit.value.invalidBatch) {
        await release()
        if (receiptCommit.value.staleClaim) this.#staleClaim(signal, owner)
        else this.#stopOwnership(owner)
        return
      }
      if (!receiptCommit.value.hasPending) break
      if (batchIdx + 1 === maxPushBatches) hitBudgetCap = true
    }

    if (hitBudgetCap) {
      await this.#refreshSyncStateFromDb()
      if (this.#state.isolatedWork) {
        this.#stopOwnership(owner)
        return
      }
      this.#state.syncPhase = 'idle'
      this.#recordResume('sync-continuation')
      return
    }

    // Step 7 (AM8): Unknown-outcome pull barrier — never pull/reconcile while any non-failed row has attempts >= 1.
    try {
      const barrier = await readPullBarrier(db, owner)
      if (barrier !== null) {
        await this.#refreshSyncStateFromDb()
        if (barrier === 'blocked-owner') {
          this.#stopOwnership(owner)
          return
        }
        if (barrier === 'blocked-conflict') {
          this.#stopInvalidSync(signal, owner)
          return
        }
        this.#state.syncPhase = 'idle'
        return
      }
      // Step 8: Bounded incremental pull or full-snapshot reconcile.
      syncMeta = await readSyncMeta(db, owner)
      if (syncMeta === null) {
        this.#stopOwnership(owner)
        return
      }
    } catch (error) {
      this.#syncStorageFailure(signal, owner, error)
      return
    }
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    if (syncMeta.cursor === null || syncMeta.resyncRequired || syncMeta.discardedKeys.length > 0) {
      const res = await this.#reconcileSnapshotInCycle(
        owner,
        signal,
        trigger,
        syncMeta.consecutiveFailures,
      )
      if (res === 'continue') {
        await this.#refreshSyncStateFromDb()
        this.#state.syncPhase = 'idle'
        this.#recordResume('sync-continuation')
        return
      }
      if (res !== 'ok') return
    } else {
      let cursor = syncMeta.cursor
      let rebasedDuringPull = false
      for (let pageIdx = 0; pageIdx < maxPullPages; pageIdx += 1) {
        if (isAborted(signal)) return
        if (pageIdx > 0 && this.#now() - startedAt >= maxSyncMs) {
          hitBudgetCap = true
          break
        }
        const pullOutcome = await this.#withRetry(
          signal,
          () => getSyncChanges(this.#deps.http, { libraryId, cursor }, signal),
          { probePerforming: true, onRetryAfter },
        )
        if (isAborted(signal) || !this.#currentOwner(owner)) return
        if (pullOutcome.kind === 'paused-performing') {
          this.#pauseForPerforming(trigger, pullOutcome.seqBefore)
          return
        }
        if (pullOutcome.kind === 'exhausted') {
          await this.#recordSyncCooldown(
            signal,
            owner,
            pullOutcome.retryAfterMs,
            syncMeta.consecutiveFailures,
          )
          return
        }
        if (pullOutcome.kind === 'aborted') return
        if (pullOutcome.kind === 'cursor-expired') {
          if (
            (await this.#underAccount(owner, () =>
              this.#saveSyncMeta(signal, owner, { resyncRequired: true }),
            )) !== true
          ) {
            return
          }
          const res = await this.#reconcileSnapshotInCycle(
            owner,
            signal,
            trigger,
            syncMeta.consecutiveFailures,
          )
          if (res === 'continue') {
            rebasedDuringPull = true
            break
          }
          if (res !== 'ok') return
          break
        }
        if (pullOutcome.kind !== 'ok') {
          if (pullOutcome.kind === 'no-library') {
            this.#stopOwnership(owner)
            return
          }
          this.#applyFailure(pullOutcome, false)
          const isErr =
            pullOutcome.kind === 'server-error' ||
            pullOutcome.kind === 'validation' ||
            pullOutcome.kind === 'invalid'
          this.#state.syncPhase = isErr ? 'error' : 'idle'
          this.#state.syncError =
            pullOutcome.kind === 'validation'
              ? 'validation'
              : pullOutcome.kind === 'server-error'
                ? 'server-error'
                : null
          return
        }

        const seqBeforeApply = this.#perfEndSeq
        let applyRes
        try {
          applyRes = await this.#commitUnderPerformingGate(signal, owner, () =>
            applyPullPage(db, owner, pullOutcome.data, this.#now(), this.#newId),
          )
        } catch (error) {
          this.#syncStorageFailure(signal, owner, error)
          return
        }
        if (applyRes.kind === 'busy') {
          this.#pauseForPerforming(trigger, seqBeforeApply)
          return
        }
        if (applyRes.kind === 'aborted') return
        if (applyRes.value.kind === 'blocked-owner') {
          this.#stopOwnership(owner)
          return
        }
        if (
          applyRes.value.kind === 'blocked-conflict' ||
          applyRes.value.kind === 'invalid-remote'
        ) {
          this.#stopInvalidSync(signal, owner)
          return
        }
        if (applyRes.value.kind === 'blocked-unsettled') {
          await this.#refreshSyncStateFromDb()
          this.#state.syncPhase = 'idle'
          return
        }
        if (applyRes.value.rebasedCount > 0) rebasedDuringPull = true
        cursor = pullOutcome.data.cursor
        if (!pullOutcome.data.hasMore) break
        if (pageIdx + 1 === maxPullPages) {
          hitBudgetCap = true
        }
      }
      if (hitBudgetCap || rebasedDuringPull) {
        await this.#refreshSyncStateFromDb()
        this.#state.syncPhase = 'idle'
        this.#recordResume('sync-continuation')
        return
      }
    }

    // Step 9: Mark synced cleanly under PERFORMING_LOCK and notify sibling tabs.
    const finishedAt = this.#now()
    const seqBeforeFinish = this.#perfEndSeq
    const metaCommit = await this.#commitUnderPerformingGate(signal, owner, () =>
      this.#saveSyncMeta(signal, owner, {
        lastSyncedAt: finishedAt,
        lastAttemptAt: finishedAt,
        consecutiveFailures: 0,
        nextRetryAt: null,
      }),
    )
    if (metaCommit.kind === 'busy') {
      this.#pauseForPerforming(trigger, seqBeforeFinish)
      return
    }
    if (metaCommit.kind === 'aborted' || !metaCommit.value) return
    this.#clearRetryTimer()
    await this.#refreshSyncStateFromDb()
    if (isAborted(signal) || !this.#currentOwner(owner)) return
    if (this.#state.isolatedWork) {
      this.#stopOwnership(owner)
      return
    }
    this.#state.ownershipStopped = false
    this.#state.lastSyncedAt = finishedAt
    this.#state.syncRetryAfterAt = null
    this.#state.syncPhase = (this.#state.failedCount ?? 0) > 0 ? 'error' : 'idle'
    this.#state.syncError = (this.#state.failedCount ?? 0) > 0 ? 'failed-items' : null
    this.#channel.post({ type: 'sync-completed', libraryId })
  }

  /** A full device is the storage-full line; anything else is the registry's storage error. */
  #onRegistryFailure(error: unknown): void {
    this.#state.progress = null
    if (isQuotaError(error)) {
      this.#state.bootstrap = 'storage-full'
      return
    }
    this.#state.bootstrap = 'idle'
    this.#deps.registry.markUnavailable()
  }

  #storageError(): boolean {
    return this.#state.libraryStorage !== null || this.#deps.registry.state !== 'open'
  }

  /** `/api/me` with the bounded retry (§4.1); `exhausted` when the attempts ran out. */
  async #meWithRetry(
    signal: AbortSignal,
    options?: {
      readonly probePerforming?: boolean
      readonly onRetryAfter?: (retryAfterMs: number) => Promise<boolean>
    },
  ): Promise<
    | ApiOutcome<MeResponse>
    | { readonly kind: 'exhausted'; readonly retryAfterMs: number | null }
    | { readonly kind: 'paused-performing'; readonly seqBefore: number }
  > {
    return this.#withRetry(signal, () => getMe(this.#deps.http, signal), options)
  }

  async #sessionCheck(
    signal: AbortSignal,
    owner: SyncOwner,
    trigger: Trigger,
    failures: number,
  ): Promise<boolean> {
    if (isAborted(signal) || !this.#currentOwner(owner)) return false
    this.#state.session = 'checking'
    const outcome = await this.#meWithRetry(signal, {
      probePerforming: true,
      onRetryAfter: this.#openLock.hasWebLocks()
        ? (ms) => this.#recordSyncCooldown(signal, owner, ms)
        : undefined,
    })
    if (isAborted(signal) || !this.#currentOwner(owner) || this.#storageError()) return false
    if (outcome.kind === 'paused-performing') {
      this.#pauseForPerforming(trigger, outcome.seqBefore)
      return false
    }
    if (outcome.kind === 'exhausted') {
      this.#state.session = 'unreachable'
      if (this.#openLock.hasWebLocks() || outcome.retryAfterMs !== null) {
        await this.#recordSyncCooldown(signal, owner, outcome.retryAfterMs, failures)
      }
      return false
    }
    if (outcome.kind !== 'ok') {
      if (outcome.kind === 'no-library') this.#stopOwnership(owner)
      else if (outcome.kind !== 'aborted') {
        this.#applyFailure(outcome, false)
        this.#state.syncPhase = 'idle'
        this.#state.syncError = null
      } else {
        this.#state.session = this.#stopped ? 'unknown' : 'unreachable'
      }
      return false
    }
    this.#state.session = 'signed-in'
    this.#state.mismatch = this.#mismatchWith(outcome.data)
    // A failed switch, or "no songbook" for an earlier account, no longer applies.
    const { bootstrap } = this.#state
    if (
      bootstrap === 'unreachable' ||
      bootstrap === 'server-error' ||
      (bootstrap === 'no-library' && outcome.data.libraries.length > 0)
    ) {
      this.#state.bootstrap = 'idle'
    }
    if (this.#state.mismatch !== null) {
      this.#clearRetryTimer()
      this.#state.syncPhase = 'idle'
      return false
    }
    if (!outcome.data.libraries.some((item) => item.id === owner.libraryId)) {
      this.#stopOwnership(owner)
      return false
    }
    return true
  }

  #mismatchWith(me: MeResponse): Mismatch | null {
    const active = this.#state.profile
    return active !== null && active.userId !== me.user.id
      ? { email: me.user.email, userId: me.user.id }
      : null
  }

  /** Maps a failure to signals. Returns true when the run may retry it after a wait. */
  #applyFailure(failure: ApiFailure, enrolling: boolean): boolean {
    switch (failure.kind) {
      case 'aborted':
        return false
      case 'offline':
        this.#state.session = 'offline'
        if (enrolling) this.#state.bootstrap = 'idle'
        return false
      case 'retry':
        return true
      // Without a session there is no "other signed-in account" to offer a switch to.
      case 'auth-required':
        this.#state.session = 'signed-out'
        this.#state.mismatch = null
        if (enrolling) this.#state.bootstrap = 'idle'
        return false
      case 'blocked':
        this.#state.session = 'blocked'
        this.#state.mismatch = null
        this.#stopped = true
        if (enrolling) this.#state.bootstrap = 'idle'
        return false
      case 'denied':
        this.#state.session = 'denied'
        this.#state.mismatch = null
        this.#stopped = true
        if (enrolling) this.#state.bootstrap = 'idle'
        return false
      case 'no-library':
        this.#state.bootstrap = 'no-library'
        return false
      case 'server-error':
        if (enrolling) this.#state.bootstrap = 'server-error'
        else this.#state.session = 'unreachable'
        return false
      case 'expired':
      case 'cursor-expired':
      case 'conflict':
      case 'validation':
      case 'invalid':
        if (enrolling) this.#state.bootstrap = 'failed'
        else this.#state.session = 'unreachable'
        return false
    }
  }

  async #enroll(signal: AbortSignal): Promise<void> {
    let rechecked = false
    for (let attempt = 0; ; attempt++) {
      const result = await this.#enrollOnce(signal)
      if (isAborted(signal)) return
      if (result.kind === 'recheck') {
        // Straight back to `/api/me`, once per run, without spending a retry or waiting.
        if (rechecked) {
          // `/api/me` lists the library but the server keeps saying it is not there.
          this.#state.bootstrap = 'failed'
          this.#state.progress = null
          return
        }
        rechecked = true
        attempt--
        continue
      }
      if (result.kind !== 'retry') return
      const delay = retryDelay(attempt, result.retryAfterMs, this.#random)
      if (delay === null) {
        this.#state.bootstrap = 'unreachable'
        this.#state.progress = null
        return
      }
      this.#state.bootstrap = 'retry-wait'
      await this.#sleep(delay, signal)
      if (isAborted(signal)) return
    }
  }

  async #enrollOnce(
    signal: AbortSignal,
  ): Promise<
    | { readonly kind: 'done' }
    | { readonly kind: 'recheck' }
    | { readonly kind: 'retry'; readonly retryAfterMs: number | null }
  > {
    const registry = this.#deps.registry.db
    if (registry === null) return { kind: 'done' }
    const done = { kind: 'done' } as const
    const failed = (failure: ApiFailure) =>
      this.#applyFailure(failure, true)
        ? ({
            kind: 'retry',
            retryAfterMs: failure.kind === 'retry' ? failure.retryAfterMs : null,
          } as const)
        : done
    // `/api/me` just listed this library, so "not found" now means the session changed hands
    // mid-run: start over from `/api/me`, which shows the mismatch (PR #5 review).
    const identityChanged = { kind: 'recheck' } as const

    this.#state.bootstrap = 'downloading'
    this.#state.session = 'checking'
    const me = await getMe(this.#deps.http, signal)
    if (me.kind !== 'ok') return failed(me)
    this.#state.session = 'signed-in'

    const activeUserId = await readActiveUserId(registry)
    const active = activeUserId === null ? null : await readProfile(registry, activeUserId)
    const decision = decideAccount({
      me: me.data,
      active,
      known: await readProfile(registry, me.data.user.id),
      now: this.#now(),
      newDeviceId: this.#newId,
    })
    let profile: Profile
    switch (decision.kind) {
      case 'no-library':
        this.#state.bootstrap = 'no-library'
        return done
      case 'mismatch':
        this.#state.mismatch = { email: me.data.user.email, userId: me.data.user.id }
        this.#state.bootstrap = 'idle'
        return done
      case 'activate': {
        const pendingDeletions = await readPendingLibraryDeletions(registry)
        if (pendingDeletions.includes(decision.profile.libraryId)) {
          this.#state.pendingDeletion = true
          this.#state.bootstrap = 'idle'
          return done
        }
        if (!(await activateProfile(registry, decision.profile, activeUserId))) {
          // Another tab changed the active account meanwhile: follow it instead.
          await this.refresh()
          return done
        }
        this.#channel.post({ type: 'active-profile-changed' })
        await this.refresh()
        profile = decision.profile
        break
      }
      case 'continue':
        profile = decision.profile
        break
    }
    this.#state.mismatch = null
    if (this.#state.library === 'complete') {
      this.#state.bootstrap = 'idle'
      return done
    }
    if (isAborted(signal)) return done

    if (profile.deviceRegisteredAt === null) {
      const device = await registerDevice(
        this.#deps.http,
        { libraryId: profile.libraryId, deviceId: profile.deviceId, label: this.#deps.label },
        signal,
      )
      if (device.kind === 'no-library') return identityChanged
      if (device.kind !== 'ok') return failed(device)
      await markDeviceRegistered(registry, profile.userId, device.data.device.registeredAt)
    }

    this.#state.progress = { received: 0, total: 0 }
    const download = await downloadSnapshot({
      libraryId: profile.libraryId,
      getPage: (next) =>
        getSnapshotPage(
          this.#deps.http,
          { libraryId: profile.libraryId, ...(next === undefined ? {} : { next }) },
          signal,
        ),
      onProgress: (received, total) => {
        this.#state.progress = { received, total }
      },
    })
    switch (download.kind) {
      case 'stopped':
        return download.failure.kind === 'no-library' ? identityChanged : failed(download.failure)
      case 'invalid':
        this.#state.bootstrap = 'failed'
        this.#state.progress = null
        return done
      case 'restarts-exhausted':
        return { kind: 'retry', retryAfterMs: null }
      case 'complete':
        break
    }
    if (isAborted(signal)) return done

    // Re-check identity and the active pointer just before writing (§4.3).
    const recheck = await getMe(this.#deps.http, signal)
    if (recheck.kind !== 'ok') return failed(recheck)
    if (
      recheck.data.user.id !== profile.userId ||
      !recheck.data.libraries.some((library) => library.id === profile.libraryId) ||
      (await readActiveUserId(registry)) !== profile.userId ||
      isAborted(signal)
    ) {
      this.#state.progress = null
      await this.refresh()
      // Nothing is written; say what changed, so the next step is on screen (PR #5 review).
      if (recheck.data.user.id !== profile.userId) {
        this.#state.mismatch = this.#mismatchWith(recheck.data)
        this.#state.bootstrap = 'idle'
      } else if (!recheck.data.libraries.some((library) => library.id === profile.libraryId)) {
        this.#state.bootstrap = 'no-library'
      } else {
        this.#state.bootstrap = 'idle'
      }
      return done
    }

    // The library database is created here, after everything validated (§4.2).
    this.#closeLibrary(false)
    const commit = await commitBootstrap(
      {
        libraryId: profile.libraryId,
        userId: profile.userId,
        cursor: download.cursor,
        totals: download.totals,
        records: projectItems(download.items, profile.libraryId),
      },
      this.#deps.indexedDb,
      this.#now(),
    )
    this.#state.progress = null
    switch (commit.kind) {
      case 'committed':
      case 'already-complete':
        this.#state.bootstrap = 'idle'
        this.#channel.post({ type: 'library-completed', libraryId: profile.libraryId })
        break
      case 'storage-full':
        this.#state.bootstrap = 'storage-full'
        break
      case 'failed':
        this.#state.bootstrap = 'failed'
        break
    }
    await this.refresh()
    return done
  }

  /**
   * Confirmed switch to the signed-in account (A3 PLAN.md §4.3, §15 C1). Asks other tabs to stop,
   * then under the lock moves the pointer only if it still names the account the person saw.
   * The previous library database is never written or deleted.
   */
  async switchAccount(
    targetUserId: string,
    shownOutbox = 0,
    shownFrom: string | null = this.#state.profile?.userId ?? null,
    shownLibrary: string | null = this.#state.profile?.libraryId ?? null,
    // Only the switch dialog confirms a switch, and it always passes its check: the store and its
    // services require it (B3 Opus R8). The default is for callers with no open chart to check.
    stillAsShown: () => Promise<boolean> = () => Promise.resolve(true),
  ): Promise<SwitchOutcome> {
    if (this.#disposed || !this.#deps.online()) return 'not-switched'
    const from = this.#state.profile?.userId ?? null
    // Consent names the account and songbook that were open when the person confirmed (MR A1).
    if (!this.#isOutgoing(from, shownFrom, shownLibrary)) return 'not-switched'
    this.#channel.post({ type: 'abort-requested' })
    // A pending resume belonged to the run being stopped; the switch runs afterwards anyway.
    this.#resume = null
    this.#abort?.abort()
    const previous = this.#running
    // The switch is the run in flight (single-flight): an automatic run meanwhile joins it rather
    // than replacing its controller, so pagehide (suspend) and stop() abort the switch.
    const abort = new AbortController()
    this.#abort = abort
    const shown = { library: shownLibrary, outbox: shownOutbox, stillAsShown }
    const switching =
      previous === null
        ? this.#switch(from, shown, targetUserId, abort.signal)
        : previous
            .catch(() => undefined)
            .then(() => this.#switch(from, shown, targetUserId, abort.signal))
    const settled = switching.then(
      () => undefined,
      () => undefined,
    )
    this.#running = settled
    this.#runKind = 'switch'
    let outcome: SwitchOutcome = 'not-switched'
    try {
      outcome = await switching
    } finally {
      if (this.#running === settled) {
        this.#running = null
        this.#runKind = null
      }
      if (this.#abort === abort) this.#abort = null
    }
    // A reconnect or restored page may have arrived while the switch ran.
    const resume = this.#takeResume()
    if (outcome === 'switched') await this.run('switch')
    else if (resume !== null) await this.run(resume)
    return outcome
  }

  /** True when the open account and songbook are still the ones the person saw (MR A1). */
  #isOutgoing(from: string | null, shownFrom: string | null, shownLibrary: string | null): boolean {
    return from === shownFrom && (this.#state.profile?.libraryId ?? null) === shownLibrary
  }

  #switch(
    from: string | null,
    shown: Shown,
    targetUserId: string,
    signal: AbortSignal,
  ): Promise<SwitchOutcome> {
    return this.#withLock(async () => {
      const registry = this.#deps.registry.db
      if (registry === null) return 'not-switched'
      if ((await readActiveUserId(registry)) !== from) {
        await this.refresh()
        return 'not-switched'
      }
      const me = await this.#meWithRetry(signal)
      if (me.kind !== 'ok') {
        // Not silent: the notice says the switch could not be checked, and keeps Switch.
        if (me.kind === 'exhausted') this.#state.bootstrap = 'unreachable'
        else if (me.kind === 'server-error') this.#state.bootstrap = 'server-error'
        else if (me.kind !== 'paused-performing') this.#applyFailure(me, false)
        return 'not-switched'
      }
      if (me.data.user.id !== targetUserId) {
        // The signed-in account changed after the person confirmed: show who it is now and
        // ask again. Consent names one account (AUTH-10, PR #5 review). The server answered,
        // so an outage line from an earlier try no longer applies.
        this.#state.mismatch = this.#mismatchWith(me.data)
        this.#state.bootstrap = 'idle'
        this.#state.session = 'signed-in'
        return 'not-switched'
      }
      return this.#withAccountLock(() => this.#activateFor(registry, me.data, from, shown))
    }).catch((error: unknown): SwitchOutcome => {
      this.#onRegistryFailure(error)
      return 'not-switched'
    })
  }

  /**
   * The outgoing songbook's unsynced edits: 0 for a songbook that was never downloaded, null when
   * its storage can't be read now. A failed count on an open library marks that library
   * unavailable (Try Again recovers it), never the device registry.
   */
  async #outgoingOutbox(): Promise<number | null> {
    const library = this.#library
    if (library === null) return null
    const view = libraryDatabaseView(library.state)
    if (view.kind === 'absent') return 0
    const db = library.db
    if (view.kind !== 'open' || db === null) return null
    try {
      const owner = this.#state.profile
      if (owner === null) return null
      const count = await readOutboxCount(db, owner)
      return this.#library?.db === db && sameOwner(this.#state.profile, owner) ? count : null
    } catch {
      if (this.#library === library && library.state === 'open' && library.db === db) {
        library.markUnavailable()
      }
      return null
    }
  }

  /**
   * B2 writes hold the account lock shared; the switch holds it exclusive while it re-counts the
   * outgoing library's pending edits and moves the pointer (B2 PLAN.md §4.1, §17 AM5).
   */
  #withAccountLock<T>(work: () => Promise<T>): Promise<T> {
    const locks = this.#deps.locks
    return locks === undefined ? work() : locks.request(ACCOUNT_LOCK, work)
  }

  async #activateFor(
    registry: NonNullable<ManagedDatabase['db']>,
    me: MeResponse,
    from: string | null,
    shown: Shown,
  ): Promise<SwitchOutcome> {
    // Rechecked under the exclusive lock: the songbook counted is the one the person saw.
    if (!this.#isOutgoing(this.#state.profile?.userId ?? null, from, shown.library)) {
      return 'not-switched'
    }
    const chosen = profileFor(me, await readProfile(registry, me.user.id), this.#now(), this.#newId)
    if (chosen === null) {
      this.#state.bootstrap = 'no-library'
      return 'not-switched'
    }
    // An edit may have landed after the person confirmed: if the warning they saw is out of date,
    // keep this account and ask again with the new count (§17 AM5). A count that can't be read
    // never authorizes the switch (MR A1).
    const pending = from === null ? 0 : await this.#outgoingOutbox()
    if (pending === null) return 'unreadable'
    if (pending !== shown.outbox) {
      this.#state.outbox = pending
      return 'ask-again'
    }
    // The open charts are still as the warning showed them: one deleted or replaced elsewhere
    // while the switch waited isn't let go unseen (Sol R7). Writes wait on this lock, so what
    // storage says now is what the switch would leave behind.
    if (!(await shown.stillAsShown().catch(() => false))) return 'ask-again'
    if (!(await activateProfile(registry, chosen.profile, from))) {
      await this.refresh()
      return 'not-switched'
    }
    this.#generation++
    this.#closeLibrary()
    this.#state.mismatch = null
    this.#state.bootstrap = 'idle'
    this.#state.session = 'signed-in'
    this.#channel.post({ type: 'active-profile-changed' })
    await this.refresh()
    return 'switched'
  }

  /** Reads the active songbook's current `(count, token)` for Remove Local Data preflight. */
  async readCurrentOutboxToken(): Promise<OutboxToken | null> {
    return this.#outgoingOutboxToken()
  }

  async #outgoingOutboxToken(): Promise<OutboxToken | null> {
    const library = this.#library
    if (library === null) return null
    const view = libraryDatabaseView(library.state)
    if (view.kind === 'absent') return { count: 0, token: '' }
    const db = library.db
    if (view.kind !== 'open' || db === null) return null
    const owner = this.#state.profile
    const registry = this.#deps.registry.db
    if (owner === null || registry === null) return null
    const current = () =>
      !this.#disposed &&
      this.#library === library &&
      library.db === db &&
      this.#deps.registry.db === registry &&
      sameOwner(this.#state.profile, owner)
    try {
      if (!sameOwner(await readActiveProfile(registry), owner) || !current()) return null
    } catch (error) {
      if (current()) this.#onRegistryFailure(error)
      return null
    }
    try {
      const token = await readOutboxToken(db, owner)
      return current() ? token : null
    } catch {
      if (current()) library.markUnavailable()
      return null
    }
  }

  /**
   * Confirmed destructive local removal (C2 PLAN.md §2.5, AUTH-06).
   * Never mutates `alabaster-device` or deletes IndexedDB if Web Locks are unavailable, if any
   * peer tab holds an open lock or in-memory recovery for `shownLibrary`, or if outbox/editor
   * state changed since confirmation. Unconditionally releases exclusive lock, restores shared
   * hold, and refreshes ownership on every pre-commit exit before returning.
   */
  async removeLocalData(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean> = () => Promise.resolve(true),
  ): Promise<RemoveLocalOutcome> {
    if (this.#disposed) return 'not-removed'
    const from = this.#state.profile?.userId ?? null
    if (!this.#isOutgoing(from, shownFrom, shownLibrary)) return 'not-removed'
    if (!this.#openLock.hasWebLocks()) return 'locks-unavailable'

    this.#channel.post({ type: 'abort-requested' })
    this.#resume = null
    this.#abort?.abort()
    const previous = this.#running
    const abort = new AbortController()
    this.#abort = abort
    const removing =
      previous === null
        ? this.#removeLocal(
            shownFrom,
            shownLibrary,
            shownOutboxToken,
            shownOutboxCount,
            stillAsShown,
          )
        : previous
            .catch(() => undefined)
            .then(() =>
              this.#removeLocal(
                shownFrom,
                shownLibrary,
                shownOutboxToken,
                shownOutboxCount,
                stillAsShown,
              ),
            )
    const settled = removing.then(
      () => undefined,
      () => undefined,
    )
    this.#running = settled
    this.#runKind = 'remove'
    let outcome: RemoveLocalOutcome = 'not-removed'
    try {
      outcome = await removing
    } finally {
      if (this.#running === settled) {
        this.#running = null
        this.#runKind = null
      }
      if (this.#abort === abort) this.#abort = null
    }
    return outcome
  }

  #removeLocal(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean>,
  ): Promise<RemoveLocalOutcome> {
    return this.#withLock(() =>
      this.#withAccountLock(async (): Promise<RemoveLocalOutcome> => {
        if (this.#performanceActive) return 'performing'
        const perf = await this.#openLock.tryAcquireExclusiveNamed(
          PERFORMING_LOCK,
          async (): Promise<RemoveLocalOutcome> => {
            if (this.#performanceActive) return 'performing'
            let outcome: RemoveLocalOutcome = 'not-removed'
            try {
              await this.#openLock.suspendTarget(shownLibrary)
              const res = await this.#openLock.tryAcquireExclusive(
                shownLibrary,
                async (): Promise<RemoveLocalOutcome> => {
                  const registry = this.#deps.registry.db
                  if (registry === null) return 'not-removed'
                  const active = await readActiveProfile(registry)
                  if (
                    active === null ||
                    active.userId !== shownFrom ||
                    active.libraryId !== shownLibrary ||
                    !this.#isOutgoing(active.userId, shownFrom, shownLibrary)
                  ) {
                    return 'not-removed'
                  }
                  const outbox = await this.#outgoingOutboxToken()
                  if (outbox === null) return 'unreadable'
                  if (outbox.token !== shownOutboxToken || outbox.count !== shownOutboxCount) {
                    return 'ask-again'
                  }
                  if (!(await stillAsShown().catch(() => false))) return 'ask-again'
                  if (!(await commitRemovalIntent(registry, shownFrom, shownLibrary))) {
                    return 'not-removed'
                  }

                  // Durable removal intent is now committed — clear local session & delete library DB.
                  this.#generation++
                  this.#closeLibrary()
                  forgetOwner({ userId: shownFrom, libraryId: shownLibrary })
                  this.#resetSyncState()
                  this.#state.profile = null
                  this.#state.library = 'absent'
                  this.#state.libraryStorage = null
                  this.#state.counts = null
                  this.#state.mismatch = null
                  this.#state.bootstrap = 'idle'
                  this.#state.progress = null
                  this.#state.enrollmentPaused = true
                  this.#state.pendingDeletion = true
                  this.#channel.post({ type: 'library-removal-started', libraryId: shownLibrary })
                  this.#channel.post({ type: 'active-profile-changed' })

                  const del = await deleteLibraryDatabase(
                    this.#deps.indexedDb,
                    shownLibrary,
                    this.#deps.deleteBlockedTimeoutMs,
                  )
                  if (del.outcome === 'deleted') {
                    await removePendingLibraryDeletion(registry, shownLibrary)
                    this.#state.pendingDeletion =
                      (await readPendingLibraryDeletions(registry)).length > 0
                    return 'removed'
                  }
                  if (del.outcome === 'blocked') {
                    void del.lateDeleted?.then(async (ok) => {
                      if (!ok || this.#disposed) return
                      const reg = this.#deps.registry.db
                      if (reg === null) return
                      await removePendingLibraryDeletion(reg, shownLibrary).catch(() => undefined)
                      await this.refresh()
                    })
                    return 'blocked'
                  }
                  return 'failed'
                },
              )
              if (res.kind === 'unavailable') outcome = 'locks-unavailable'
              else if (res.kind === 'busy') outcome = 'other-tabs-open'
              else outcome = res.value
            } finally {
              // Exclusive lock has already exited; restore shared hold (if still owned) and refresh.
              await this.#openLock.restoreTarget(shownLibrary)
              await this.refresh()
            }
            return outcome
          },
        )
        if (perf.kind === 'unavailable') return 'locks-unavailable'
        if (perf.kind === 'busy') return 'performing'
        return perf.value
      }),
    ).catch((error: unknown): RemoveLocalOutcome => {
      this.#onRegistryFailure(error)
      return 'failed'
    })
  }
}
