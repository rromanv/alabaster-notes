import type { MeResponse } from '../../shared/api/me'
import { canonicalJson } from '../../shared/lossless-json'
import type { PushResponse } from '../../shared/api/sync'
import {
  commandStatus,
  getMe,
  getReplicaPage,
  getSnapshotPage,
  getSyncChanges,
  pushCommands,
  pushSyncBatch,
  registerDevice,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
} from '@/api/endpoints'
import type { ApiFailure, ApiOutcome, HttpDeps } from '@/api/http'
import { MAX_ATTEMPTS, retryDelay } from '@/api/retry'
import { commitBootstrap, isQuotaError } from '@/db/bootstrap-commit'
import {
  deleteLibraryDatabase,
  deletingLibrary,
  type DeleteLibraryResult,
} from '@/db/delete-library'
import { GENERATION, readGeneration, sameGeneration } from '@/db/write-generation'
import type { IndexedDbDeps } from '@/db/factory'
import { openExistingLibrary } from '@/db/library-schema'
import { ACCOUNT_LOCK, type LibrarySession } from '@/db/library/access'
import {
  claimCommands,
  isReplica,
  matchesReplica,
  replayClaim,
  replicaOwner,
  validateOutcomes,
  type Claim,
  type ReplicaOwner,
} from '@/db/library/commands'
import {
  checkEnrollmentPages,
  completeReplicaTurn,
  enrollmentCooldown,
  enrollmentDigest,
  finishEnrollment,
  verifiedEnrollment,
  markReplicaStop,
  nextChanges,
  nextRead,
  pendingEnrollment,
  recordEnrollmentCooldown,
  replicaStopped,
  stageChanges,
  stageEnrollment,
} from '@/db/library/replica-pages'
import { ownsDatabase, sameOwner } from '@/db/library/ownership'
import { readConsent, readSyncSummary, type OutboxToken } from '@/db/library/live'
import { unchanged, type ConsentCut } from '@/db/library/consent'
import {
  applyPullPage,
  applyPushReceipts,
  checkPushReplay,
  claimPushBatch,
  readPullBarrier,
  readSyncMeta,
  recordReplicaRetry,
  reconcileFullSnapshot,
  releasePushBatch,
  writeSyncMeta,
  type ClaimedPushOperation,
  type SyncMeta,
} from '@/db/library/sync-operations'
import { LibraryOpenLock, type WebLockManager } from '@/db/library/open-lock'
import { readLibraryCounts, readOutboxCount, type LibraryCounts } from '@/db/library-counts'
import {
  isVacant,
  libraryDatabaseView,
  readBootstrapRecord,
  readProfileBootstrap,
} from '@/db/library-status'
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
  readRemovalIntent,
  readProfile,
  registryConsistent,
  removePendingLibraryDeletion,
  setEnrollmentPaused,
  type Profile,
  type RemovalIntent,
} from '@/db/profiles'
import {
  checkpoint,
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
  | 'occupied-unverified'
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
  readonly replica: ReplicaOwner | null
  readonly deviceId: string
  readonly enrolledAt: number
  registeredAt: number | null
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
  readonly freshReplica?: boolean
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
  readonly onIdentityInvalidated?: () => void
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
  readonly token: string | undefined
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
  #invalidSync = false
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
      deps.openLibrary ??
      ((libraryId) => openExistingLibrary(libraryId, deps.indexedDb, {}, deps.freshReplica))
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
      this.#restoreSyncPhase()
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

  #restoreSyncPhase(): void {
    if (this.#invalidSync || this.#state.ownershipStopped) {
      this.#state.syncPhase = 'error'
      this.#state.syncError ??= 'server-error'
    } else {
      this.#state.syncPhase = 'idle'
    }
  }

  #resetSyncState(): void {
    this.#invalidSync = false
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
      if (!(await registryConsistent(db))) {
        if (generation === this.#generation) {
          this.#closeLibrary()
          this.#state.profile = null
          this.#state.counts = null
          this.#state.library = 'incomplete'
          this.#holdEnrollment('occupied-unverified')
        }
        return false
      }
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
      !(this.#state.library === 'incomplete' && this.#state.isolatedWork) &&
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
      if (!(await registryConsistent(registry))) return
      initialPending = await readPendingLibraryDeletions(registry)
    } catch {
      return
    }
    if (initialPending.length === 0) {
      this.#state.pendingDeletion = false
      return
    }
    this.#state.pendingDeletion = true
    if (
      !this.#deps.locks ||
      !this.#openLock.hasWebLocks() ||
      this.#performanceActive ||
      this.#openLock.isPageSuspended()
    )
      return
    for (const libraryId of initialPending.sort()) {
      if (
        libraryId === this.#libraryId ||
        registry !== this.#deps.registry.db ||
        this.#isDisposed()
      )
        continue
      const intent = await readRemovalIntent(registry, libraryId)
      if (!intent || (await readAllProfileLibraryIds(registry)).has(libraryId)) continue
      // Never queue another open behind a native delete. A peer realm may also have
      // issued the delete; bound an open of that name outside performance exclusion.
      if (
        !deletingLibrary(this.#deps.indexedDb, libraryId) &&
        !(await this.#sameRemovalTarget(intent))
      )
        continue
      const perf = await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, () =>
        this.#withAccountLock(() =>
          this.#openLock.tryAcquireExclusive(libraryId, async () => {
            if (
              !(await registryConsistent(registry)) ||
              (await readAllProfileLibraryIds(registry)).has(libraryId) ||
              !(await readPendingLibraryDeletions(registry)).includes(libraryId) ||
              (await readRemovalIntent(registry, libraryId))?.id !== intent.id ||
              this.#deps.registry.db !== registry ||
              this.#isDisposed() ||
              this.#performanceActive ||
              this.#openLock.isPageSuspended()
            )
              return null
            return {
              request: deleteLibraryDatabase(
                this.#deps.indexedDb,
                libraryId,
                this.#deps.deleteBlockedTimeoutMs,
              ),
            }
          }),
        ),
      )
      if (perf.kind !== 'acquired') break
      if (perf.value.kind === 'acquired' && perf.value.value)
        await this.#finishRemoval(intent, perf.value.value.request)
    }
    if (registry === this.#deps.registry.db)
      this.#state.pendingDeletion = (await readPendingLibraryDeletions(registry)).length > 0
  }

  async #sameRemovalTarget(intent: RemovalIntent): Promise<boolean> {
    const handle = openExistingLibrary(
      intent.libraryId,
      this.#deps.indexedDb,
      {},
      this.#deps.freshReplica,
    )
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const state = await Promise.race([
        handle.open(),
        new Promise<null>((resolve) => {
          timeout = setTimeout(() => {
            resolve(null)
          }, this.#deps.deleteBlockedTimeoutMs ?? 3000)
        }),
      ])
      if (state === 'absent') return true
      const db = handle.db
      if (!db || state !== 'open' || !intent.generation || !ownsDatabase(db, intent)) return false
      const marker = await readBootstrapRecord(db, intent)
      return (
        !!marker &&
        (!marker.value.replica || marker.value.replica.deviceId === intent.deviceId) &&
        sameGeneration(await readGeneration(db), intent.generation)
      )
    } finally {
      clearTimeout(timeout)
      handle.dispose()
    }
  }

  async #finishRemoval(
    intent: RemovalIntent,
    request: Promise<DeleteLibraryResult>,
  ): Promise<RemoveLocalOutcome> {
    const registry = this.#deps.registry.db
    const result = await request
    const finish = async () => {
      if (
        !registry ||
        this.#disposed ||
        registry !== this.#deps.registry.db ||
        this.#openLock.isPageSuspended()
      )
        return false
      if (!(await removePendingLibraryDeletion(registry, intent))) return false
      this.#state.pendingDeletion = (await readPendingLibraryDeletions(registry)).length > 0
      return true
    }
    if (result.outcome === 'deleted') return (await finish()) ? 'removed' : 'blocked'
    if (result.outcome === 'blocked') {
      void result.lateDeleted
        ?.then(async (ok) => {
          if (ok && (await this.#withLock(finish))) await this.refresh()
        })
        .catch(() => undefined)
    }
    return result.outcome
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

  #holdEnrollment(reason: 'occupied-unverified' | 'failed' = 'failed'): void {
    this.#stopped = true
    this.#clearRetryTimer()
    this.#state.isolatedWork = true
    this.#state.ownershipStopped = true
    this.#state.bootstrap = reason
    this.#state.progress = null
    this.#restoreSyncPhase()
  }

  async #canActivate(profile: Profile, known: Profile | null): Promise<boolean> {
    const handle = openExistingLibrary(
      profile.libraryId,
      this.#deps.indexedDb,
      {},
      this.#deps.freshReplica,
    )
    try {
      const state = await handle.open()
      if (state === 'absent') return true
      const db = handle.db
      if (state !== 'open' || !db || !ownsDatabase(db, profile)) return false
      if (await isVacant(db)) return true
      return (
        known !== null &&
        sameOwner(known, profile) &&
        known.deviceId === profile.deviceId &&
        (await readProfileBootstrap(db, profile)) !== null
      )
    } catch {
      return false
    } finally {
      handle.dispose()
    }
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
      const record = ownsDatabase(db, profile) ? await readProfileBootstrap(db, profile) : null
      // Pre-generation v1 installations already have a complete bootstrap. Add only
      // the missing stamp, never replace malformed metadata or upgrade a replica.
      const registry = this.#deps.registry.db
      if (
        record &&
        !this.#deps.freshReplica &&
        db.verno === 1 &&
        registry?.verno === 1 &&
        (await db.table('meta').get(GENERATION)) === undefined
      ) {
        await this.#withAccountLock(async () => {
          const current = () =>
            generation === this.#generation &&
            !this.#disposed &&
            registry === this.#deps.registry.db &&
            library === this.#library &&
            library.db === db &&
            this.#openLock.hasHold(profile.libraryId) &&
            !this.#openLock.isPageSuspended()
          if (
            !current() ||
            !(await registryConsistent(registry)) ||
            (await readPendingLibraryDeletions(registry)).includes(profile.libraryId) ||
            (await registry.table('deviceState').get(`removal:${profile.libraryId}`)) !==
              undefined ||
            canonicalJson(await readActiveProfile(registry)) !== canonicalJson(profile)
          )
            return
          const meta = db.table('meta')
          await db.transaction('rw', meta, async () => {
            if (
              (await meta.get(GENERATION)) !== undefined ||
              canonicalJson(await readProfileBootstrap(db, profile)) !== canonicalJson(record) ||
              !current()
            )
              return
            await meta.add({
              key: GENERATION,
              libraryId: profile.libraryId,
              value: { incarnation: crypto.randomUUID(), sequence: 0 },
            })
          })
        })
      }
      const counts = record === null ? null : await readLibraryCounts(db)
      const summary = record === null ? null : await readSyncSummary(db, profile)
      const stopped = record !== null && isReplica(db) && (await replicaStopped(db))
      const occupied = record === null && (!ownsDatabase(db, profile) || !(await isVacant(db)))
      if (
        generation !== this.#generation ||
        library.db !== db ||
        !sameOwner(this.#state.profile, profile)
      )
        return
      this.#state.libraryStorage = null
      this.#state.counts = counts
      this.#state.outbox = summary?.unsyncedCount ?? 0
      this.#state.isolatedWork = summary?.ownershipBlocked ?? occupied
      if (occupied) this.#holdEnrollment('occupied-unverified')
      else if (record && this.#state.bootstrap === 'occupied-unverified')
        this.#state.bootstrap = 'idle'
      if (stopped) {
        this.#invalidSync = true
        this.#clearRetryTimer()
        this.#restoreSyncPhase()
      }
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
      case 'sign-out':
        this.#deps.onIdentityInvalidated?.()
        return
      case 'active-profile-changed':
        this.#deps.onIdentityInvalidated?.()
        this.#stopped = false
        this.#state.mismatch = null
        this.#state.bootstrap = 'idle'
        this.#state.progress = null
        this.#abort?.abort()
        void this.refresh()
        return
      case 'library-removal-started':
        if (message.libraryId === this.#state.profile?.libraryId)
          this.#deps.onIdentityInvalidated?.()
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
          this.#restoreSyncPhase()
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
    if (AUTOMATIC.has(trigger) && (this.#stopped || this.#invalidSync)) return Promise.resolve()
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
    this.#channel.post({ type: 'sign-out' })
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
      if (this.#state.library === 'incomplete' && this.#state.isolatedWork) return
      if (this.#state.library === 'complete') {
        if (this.#invalidSync && trigger !== 'sync-now' && trigger !== 'try-again') return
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
      await this.#enroll(signal, trigger)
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
        if (this.#performanceActive) this.#state.syncPhase = 'paused'
        else this.#restoreSyncPhase()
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
    this.#invalidSync = true
    this.#stopped = true
    this.#clearRetryTimer()
    this.#state.syncPhase = 'error'
    this.#state.syncError = 'server-error'
  }

  /** An invalid response can finish decoding just as performance cancels a
   * request. Like a retry floor, this negative marker authorizes no sync work.
   * Never apply the response or wait on performance exclusion to record it. */
  async #stopReplica(signal: AbortSignal, owner: SyncOwner) {
    const pinned = owner.replica
    if (!pinned || !this.#currentOwner(owner)) return
    try {
      if (!this.#deps.locks || !this.#openLock.hasWebLocks()) {
        this.#stopInvalidSync(signal, owner)
        return
      }
      await this.#underAccount(owner, async () => {
        if (
          !this.#currentOwner(owner) ||
          !matchesReplica(await replicaOwner(owner.db, owner), pinned)
        )
          return
        if (!this.#currentOwner(owner)) return
        this.#invalidSync = true
        this.#stopped = true
        this.#clearRetryTimer()
        if (!this.#performanceActive) this.#restoreSyncPhase()
        await markReplicaStop(owner.db, pinned)
      })
    } catch (error) {
      this.#stopInvalidSync(signal, owner)
      if (isQuotaError(error)) this.#syncStorageFailure(signal, owner, error)
    }
  }

  async #activeOwner(owner: SyncOwner): Promise<boolean> {
    if (!this.#currentOwner(owner)) return false
    let active: Profile | null
    try {
      if (
        isReplica(owner.db) &&
        (!(await registryConsistent(owner.registry)) ||
          (await readPendingLibraryDeletions(owner.registry)).includes(owner.libraryId))
      )
        return false
      active = await readActiveProfile(owner.registry)
    } catch (error) {
      if (this.#currentOwner(owner)) this.#onRegistryFailure(error)
      return false
    }
    return (
      this.#currentOwner(owner) &&
      sameOwner(active, owner) &&
      active?.deviceId === owner.deviceId &&
      (!isReplica(owner.db) ||
        (active.enrolledAt === owner.enrolledAt &&
          active.deviceRegisteredAt === owner.registeredAt))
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
    if (
      !this.#currentOwner(owner) ||
      (isAborted(signal) && (!owner.replica || retryAfterMs === null))
    )
      return false
    const now = this.#now()
    const computed = Math.min(
      MAX_RETRY_COOLDOWN_MS,
      BASE_RETRY_COOLDOWN_MS * 2 ** Math.min(consecutiveFailures ?? 0, 6),
    )
    const pinned = owner.replica
    const delay = retryAfterMs !== null ? Math.max(retryAfterMs, 1_000) : computed
    const backoff = Math.min(
      MAX_RETRY_COOLDOWN_MS,
      1000 * 2 ** Math.min(9, consecutiveFailures ?? 0),
    )
    const cooldownMs = pinned
      ? Math.max(delay, backoff + Math.floor((this.#random() * backoff) / 2))
      : delay
    let nextRetryAt = Math.min(
      Number.MAX_SAFE_INTEGER,
      Math.max(this.#retryFloor ?? 0, now + cooldownMs),
    )
    this.#retryFloor = nextRetryAt
    let failures = (consecutiveFailures ?? 0) + 1
    const updated = await this.#underAccount(owner, async () => {
      if (pinned) {
        if (!this.#deps.locks || !this.#openLock.hasWebLocks()) return false
        try {
          const saved = await recordReplicaRetry(owner.db, pinned, now, nextRetryAt)
          if (!saved) {
            this.#stopOwnership(owner)
            return false
          }
          failures = saved.consecutiveFailures
          nextRetryAt = saved.nextRetryAt ?? nextRetryAt
          return true
        } catch (error) {
          this.#syncStorageFailure(signal, owner, error)
          return false
        }
      }
      return this.#saveSyncMeta(signal, owner, {
        lastAttemptAt: now,
        ...(consecutiveFailures === undefined
          ? {}
          : { consecutiveFailures: consecutiveFailures + 1 }),
        nextRetryAt,
      })
    })
    if (!this.#currentOwner(owner)) return false
    if (isAborted(signal)) {
      if (pinned && updated !== true) this.#stopped = true
      return false
    }
    this.#state.syncRetryAfterAt = nextRetryAt
    // Refusing a write must not waive the server deadline or schedule another automatic attempt.
    if (this.#stopped) return false
    if (pinned && (updated !== true || failures >= MAX_ATTEMPTS)) {
      this.#clearRetryTimer()
      this.#stopped = true
    } else this.#armRetryTimer(nextRetryAt)
    if (updated !== true) return false
    this.#retryFloor = null
    if (consecutiveFailures !== undefined) {
      this.#state.syncPhase = this.#stopped ? 'error' : 'paused'
      this.#state.syncError = this.#stopped ? 'server-error' : null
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
  async #freshCycle(
    signal: AbortSignal,
    owner: SyncOwner,
    trigger: Trigger,
    failures: number,
    deadline: number,
  ): Promise<void> {
    const { db } = owner
    const pushes = Math.min(
      this.#deps.maxPushBatchesPerRun ?? DEFAULT_MAX_PUSH_BATCHES_PER_RUN,
      DEFAULT_MAX_PUSH_BATCHES_PER_RUN,
    )
    const pages = Math.min(
      this.#deps.maxPullPagesPerRun ?? DEFAULT_MAX_PULL_PAGES_PER_RUN,
      DEFAULT_MAX_PULL_PAGES_PER_RUN,
    )
    const timeLeft = () => this.#now() < deadline
    const current = () =>
      !isAborted(signal) && this.#currentOwner(owner) && !this.#performanceActive
    const check = () => this.#sessionCheck(signal, owner, trigger, failures, deadline)
    const stop = () => this.#stopReplica(signal, owner)
    const fail = async (result: ApiFailure) => {
      if (
        result.kind === 'invalid' ||
        result.kind === 'validation' ||
        result.kind === 'cursor-expired' ||
        result.kind === 'conflict'
      )
        return stop()
      if (result.kind === 'retry') {
        await this.#recordSyncCooldown(signal, owner, result.retryAfterMs, failures)
        return
      }
      if (!current()) return
      if (result.kind === 'no-library') this.#stopOwnership(owner)
      else if (result.kind !== 'aborted') this.#applyFailure(result, false)
    }
    const gate = async <T>(work: () => Promise<T>) => {
      const seq = this.#perfEndSeq
      const result = await this.#commitUnderPerformingGate(signal, owner, work)
      if (result.kind === 'busy') this.#pauseForPerforming(trigger, seq)
      return result.kind === 'ok' ? result.value : undefined
    }
    try {
      const pinned = owner.replica
      if (
        !pinned ||
        pinned.deviceId !== owner.deviceId ||
        owner.registeredAt === null ||
        !this.#deps.freshReplica
      ) {
        this.#stopOwnership(owner)
        return
      }
      const http = () => this.#boundedHttp(deadline)
      type Dispatch = {
        claim: Claim
        response: ReturnType<typeof commandStatus> | ReturnType<typeof pushCommands>
      }
      const dispatch = async (previous: Claim | null): Promise<Dispatch | null> => {
        if (!timeLeft()) return null
        const claim = previous
          ? await replayClaim(db, pinned, previous, this.#now())
          : await claimCommands(db, pinned, this.#now())
        if (!claim || !current() || !timeLeft()) return null
        return {
          claim,
          response: claim.uncertain
            ? commandStatus(http(), claim.push, signal)
            : pushCommands(http(), claim.push, signal),
        }
      }
      let retry: Claim | null = null
      let progress = false
      let exhausted = true
      let rejected = false
      const resume = () => {
        if (
          progress &&
          !rejected &&
          current() &&
          !this.#stopped &&
          !this.#invalidSync &&
          !this.#state.isolatedWork
        )
          this.#recordResume('sync-continuation')
      }
      // Reserve time for a pull even when independent writes keep arriving. A
      // status miss must be followed by an exact resend, not a second lookup.
      const pushUntil = deadline - Math.min(5000, Math.max(0, deadline - this.#now()) / 3)
      for (let step = 0; step < pushes && current();) {
        if (!timeLeft() || (step > 0 && !retry && this.#now() >= pushUntil)) break
        if (!(await check())) return
        const previous: Claim | null = retry
        const dispatched: Dispatch | null | undefined = await gate((): Promise<Dispatch | null> =>
          dispatch(previous),
        )
        // Once dispatched, consume the result even if performance interrupted
        // the handoff. Only negative accounting can survive cancellation.
        if (dispatched === undefined) return
        if (dispatched === null) {
          exhausted = false
          break
        }
        const claim: Claim = dispatched.claim
        const result = await dispatched.response
        if (result.kind !== 'ok') {
          await fail(result)
          return
        }
        const outcomes = 'outcomes' in result.data ? result.data.outcomes : result.data.receipts
        const settle = await validateOutcomes(claim, result.data, outcomes)
        if (!current()) return
        if (outcomes.some((row) => row !== null)) {
          const committed = await gate(() => settle(db, pinned))
          if (committed === undefined) return
          progress ||= committed > 0
          rejected ||= outcomes.some((row) => row?.reason)
        }
        // A lookup and its one exact resend share one push slot. Recheck only
        // the missing commands after /me; known members have already settled.
        if (outcomes.includes(null)) {
          if (!claim.uncertain || previous) throw new Error('Invalid retry claim')
          retry = {
            uncertain: true,
            pending: claim.pending.filter((_, index) => outcomes[index] === null),
            push: {
              ...claim.push,
              commands: claim.push.commands.filter((_, index) => outcomes[index] === null),
            },
          }
          continue
        }
        step++
        retry = null
      }
      if (retry) {
        resume()
        return
      }
      for (let step = 0; step < pages && current(); step++) {
        if (!timeLeft()) break
        if (!(await check())) return
        const dispatched = await gate(async () => {
          const pending = await nextChanges(db, pinned)
          if (!current() || !timeLeft()) return null
          return { pending, response: getReplicaPage(http(), pending.request, signal) }
        })
        if (dispatched === null) break
        if (!dispatched) return
        const result = await dispatched.response
        if (result.kind !== 'ok') {
          await fail(result)
          return
        }
        if (!current()) {
          if (this.#currentOwner(owner))
            nextRead(dispatched.pending.request, result.data, dispatched.pending.received)
          return
        }
        const outcome = await gate(() => stageChanges(db, dispatched.pending, result.data))
        if (!outcome) return
        if (outcome === 'more' || outcome === 'behind') {
          progress = true
          continue
        }
        await this.#refreshSyncStateFromDb()
        if (!current()) return
        if (outcome === 'held' || this.#state.isolatedWork) {
          if (
            exhausted &&
            progress &&
            !rejected &&
            !this.#state.isolatedWork &&
            this.#state.pendingCount &&
            !(await replicaStopped(db))
          ) {
            resume()
            return
          }
          await stop()
          return
        }
        const finished = this.#now()
        const stamped = await gate(() =>
          completeReplicaTurn(
            db,
            pinned,
            result.data.high,
            finished,
            trigger === 'sync-now' || trigger === 'try-again',
          ),
        )
        if (stamped === false && current()) {
          this.#staleClaim(signal, owner)
          return
        }
        if (!stamped || !current()) return
        this.#invalidSync = false
        this.#state.ownershipStopped = false
        this.#state.syncPhase = 'idle'
        this.#state.syncError = null
        this.#state.lastSyncedAt = finished
        this.#channel.post({ type: 'sync-completed', libraryId: owner.libraryId })
        return
      }
      resume()
    } catch (error) {
      if (isQuotaError(error)) this.#syncStorageFailure(signal, owner, error)
      else await stop()
    }
  }

  async #syncCycle(signal: AbortSignal, trigger: Trigger): Promise<void> {
    const deadline =
      this.#now() +
      Math.min(
        this.#deps.maxSyncMsPerRun ?? DEFAULT_MAX_SYNC_MS_PER_RUN,
        DEFAULT_MAX_SYNC_MS_PER_RUN,
      )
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
    // Pin the incarnation before the first membership wait, not at dispatch.
    const replica = isReplica(db) ? await replicaOwner(db, profile).catch(() => null) : null
    const owner: SyncOwner = {
      replica,
      userId: profile.userId,
      libraryId: profile.libraryId,
      deviceId: profile.deviceId,
      enrolledAt: profile.enrolledAt,
      registeredAt: profile.deviceRegisteredAt,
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
    if (
      isReplica(db) !== !!this.#deps.freshReplica ||
      (isReplica(db) &&
        (replica?.deviceId !== owner.deviceId ||
          replica.enrolledAt !== owner.enrolledAt ||
          replica.deviceRegisteredAt !== owner.registeredAt))
    ) {
      this.#stopOwnership(owner)
      return
    }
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

    if (
      isReplica(db) &&
      syncMeta.consecutiveFailures >= MAX_ATTEMPTS &&
      trigger !== 'sync-now' &&
      trigger !== 'try-again'
    ) {
      this.#stopped = true
      this.#clearRetryTimer()
      this.#state.syncPhase = 'error'
      this.#state.syncError = 'server-error'
      return
    }

    // Step 2 (AM14, Neon #1, Sol #6): Respect persisted `nextRetryAt` cooldown BEFORE `#sessionCheck`.
    if (nextRetryAt !== null && this.#now() < nextRetryAt) {
      if (this.#state.syncError !== 'storage-full') {
        this.#state.syncPhase = 'paused'
        this.#state.syncError = null
      }
      if (
        this.#state.ownershipStopped ||
        (isReplica(db) && syncMeta.consecutiveFailures >= MAX_ATTEMPTS)
      )
        this.#stopped = true
      else this.#armRetryTimer(nextRetryAt)
      return
    }
    this.#clearRetryTimer()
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
    const confirmOwner = () =>
      this.#sessionCheck(signal, owner, trigger, failures, isReplica(db) ? deadline : undefined)
    if (!(await confirmOwner())) return

    // Step 5 (AM11): Fail closed if Web Locks are unavailable — ZERO push/pull calls without locks.
    if (!this.#openLock.hasWebLocks() || (isReplica(db) && !this.#deps.locks)) {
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
      owner.registeredAt = reg.data.device.registeredAt
    }

    // Step 6: Bounded push phase.
    this.#state.syncPhase = 'syncing'
    this.#state.syncError = null
    if (isReplica(db)) return this.#freshCycle(signal, owner, trigger, failures, deadline)
    if (this.#deps.freshReplica) {
      this.#stopOwnership(owner)
      return
    }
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
        if (pushOutcome.kind === 'invalid') {
          this.#stopInvalidSync(signal, owner)
          return
        }
        this.#applyFailure(pushOutcome, false)
        const isErr = pushOutcome.kind === 'server-error' || pushOutcome.kind === 'conflict'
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
          if (pullOutcome.kind === 'invalid') {
            this.#stopInvalidSync(signal, owner)
            return
          }
          this.#applyFailure(pullOutcome, false)
          const isErr = pullOutcome.kind === 'server-error' || pullOutcome.kind === 'validation'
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
    this.#invalidSync = false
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
    deadline?: number,
  ): Promise<boolean> {
    if (isAborted(signal) || !this.#currentOwner(owner)) return false
    if (deadline !== undefined && this.#now() >= deadline) return false
    this.#state.session = 'checking'
    const outcome =
      deadline === undefined
        ? await this.#meWithRetry(signal, {
            probePerforming: true,
            onRetryAfter: this.#openLock.hasWebLocks()
              ? (ms) => this.#recordSyncCooldown(signal, owner, ms)
              : undefined,
          })
        : await this.#freshMembership(signal, owner, deadline)
    if (owner.replica && (outcome.kind === 'invalid' || outcome.kind === 'validation')) {
      if (this.#currentOwner(owner)) this.#state.session = 'unreachable'
      await this.#stopReplica(signal, owner)
      return false
    }
    if (owner.replica && outcome.kind === 'retry' && isAborted(signal)) {
      await this.#recordSyncCooldown(signal, owner, outcome.retryAfterMs, failures)
      return false
    }
    if (isAborted(signal) || !this.#currentOwner(owner) || this.#storageError()) return false
    if (outcome.kind === 'paused-performing') {
      this.#pauseForPerforming(trigger, outcome.seqBefore)
      return false
    }
    if (outcome.kind === 'exhausted' || outcome.kind === 'retry') {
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
    return deadline === undefined || this.#now() < deadline
  }

  #boundedHttp(deadline: number): HttpDeps {
    const http = this.#deps.http
    return {
      ...http,
      timeoutMs: Math.max(
        1,
        Math.min(deadline - this.#now(), http.timeoutMs ?? DEFAULT_MAX_SYNC_MS_PER_RUN),
      ),
    }
  }

  async #freshMembership(signal: AbortSignal, owner: SyncOwner, deadline: number) {
    const seqBefore = this.#perfEndSeq
    if ((await this.#probePerforming()) === 'busy')
      return { kind: 'paused-performing' as const, seqBefore }
    const remaining = deadline - this.#now()
    if (remaining <= 0 || isAborted(signal) || !this.#currentOwner(owner))
      return { kind: 'aborted' as const }
    return getMe(this.#boundedHttp(deadline), signal)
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

  async #enroll(signal: AbortSignal, trigger: Trigger): Promise<void> {
    let rechecked = false
    const registry = this.#deps.registry.db
    const deadline = this.#deps.freshReplica
      ? this.#now() +
        Math.min(
          this.#deps.maxSyncMsPerRun ?? DEFAULT_MAX_SYNC_MS_PER_RUN,
          DEFAULT_MAX_SYNC_MS_PER_RUN,
        )
      : undefined
    if (deadline !== undefined && registry) {
      const active = await readActiveProfile(registry)
      const saved = await enrollmentCooldown(registry, active).catch(() => undefined)
      if (saved === undefined) {
        this.#holdEnrollment()
        return
      }
      if (
        saved &&
        (saved.until > this.#now() ||
          (saved.failures >= MAX_ATTEMPTS && trigger !== 'try-again' && trigger !== 'sync-now'))
      ) {
        this.#state.bootstrap = 'unreachable'
        this.#state.progress = null
        return
      }
    }
    for (let attempt = 0; ; attempt++) {
      const result = await this.#enrollOnce(signal, deadline)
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

  async #pauseEnrollment(
    signal: AbortSignal,
    registry: NonNullable<ManagedDatabase['db']>,
    retryAfter: number | null,
    expected: Profile | null,
  ) {
    if (
      this.#disposed ||
      registry !== this.#deps.registry.db ||
      !this.#deps.locks ||
      !this.#openLock.hasWebLocks()
    )
      return
    // A delivered server floor remains binding even if performance canceled
    // the request. Only write negative accounting, never advance enrollment.
    const saved = await this.#withAccountLock(() =>
      registry.transaction(
        'rw',
        registry.table('profiles'),
        registry.table('deviceState'),
        async () => {
          if (registry !== this.#deps.registry.db || !(await registryConsistent(registry)))
            return false
          const active = await readActiveProfile(registry)
          if (
            canonicalJson(active) !== canonicalJson(expected) ||
            this.#disposed ||
            registry !== this.#deps.registry.db ||
            (active ? !sameOwner(this.#state.profile, active) : this.#state.profile !== null)
          )
            return false
          const prior = await enrollmentCooldown(registry, active)
          const backoff = 1000 * 2 ** Math.min(prior?.failures ?? 0, 8)
          const delay = Math.max(
            retryAfter ?? 0,
            backoff + Math.floor((backoff * this.#random()) / 2),
          )
          await recordEnrollmentCooldown(
            registry,
            active,
            Math.min(Number.MAX_SAFE_INTEGER, this.#now() + delay),
          )
          return true
        },
      ),
    )
    if (registry !== this.#deps.registry.db || this.#isDisposed()) return
    if (!saved && !isAborted(signal)) this.#holdEnrollment()
    if (saved) {
      this.#state.bootstrap = 'unreachable'
      this.#state.progress = null
    }
  }

  /** Enrollment lock is already held. Return the HTTP promise inside an object so
   * account and performing locks cover dispatch, not the round trip. */
  async #enrollmentGate<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T | undefined> {
    if (
      !this.#deps.locks ||
      !this.#openLock.hasWebLocks() ||
      this.#performanceActive ||
      this.#openLock.isPageSuspended()
    )
      return
    const gate = await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, () =>
      this.#withAccountLock(async () => {
        if (
          this.#disposed ||
          isAborted(signal) ||
          this.#performanceActive ||
          this.#openLock.isPageSuspended()
        )
          return undefined
        return work()
      }),
    )
    if (gate.kind === 'acquired') return gate.value
    return undefined
  }

  async #freshEnrollment(profile: Profile, signal: AbortSignal, deadline: number) {
    const registry = this.#deps.registry.db
    if (!registry || !this.#openLock.hasWebLocks()) {
      this.#holdEnrollment()
      return
    }
    const current = async () => {
      if (
        !(await registryConsistent(registry)) ||
        (await readPendingLibraryDeletions(registry)).includes(profile.libraryId)
      )
        return false
      const active = await readActiveProfile(registry)
      return (
        active?.deviceId === profile.deviceId &&
        active.enrolledAt === profile.enrolledAt &&
        active.deviceRegisteredAt !== null &&
        active.deviceRegisteredAt === profile.deviceRegisteredAt &&
        sameOwner(active, profile) &&
        this.#deps.registry.db === registry &&
        !this.#disposed &&
        !isAborted(signal) &&
        !this.#performanceActive
      )
    }
    const verify = async () => {
      if (
        !(await current()) ||
        (await this.#probePerforming()) === 'busy' ||
        this.#now() >= deadline
      )
        return false
      const me = await getMe(this.#boundedHttp(deadline), signal)
      if (me.kind !== 'ok') {
        if (me.kind === 'retry')
          await this.#pauseEnrollment(signal, registry, me.retryAfterMs, profile)
        else this.#applyFailure(me, true)
        return false
      }
      if (
        me.data.user.id !== profile.userId ||
        !me.data.libraries.some((item) => item.id === profile.libraryId)
      ) {
        this.#holdEnrollment()
        return false
      }
      return (await current()) && this.#now() < deadline
    }
    try {
      const pending = await pendingEnrollment(registry, profile)
      let { request, received } = pending
      for (
        let page = 0;
        request &&
        page <
          Math.min(
            this.#deps.maxPullPagesPerRun ?? DEFAULT_MAX_PULL_PAGES_PER_RUN,
            DEFAULT_MAX_PULL_PAGES_PER_RUN,
          ) &&
        this.#now() < deadline;
        page++
      ) {
        if (!(await verify())) return
        const expected = request
        const dispatch = await this.#enrollmentGate(signal, async () =>
          (await current()) && this.#now() < deadline
            ? { response: getReplicaPage(this.#boundedHttp(deadline), expected, signal) }
            : null,
        )
        if (!dispatch) return
        const response = await dispatch.response
        if (response.kind !== 'ok') {
          if (response.kind === 'retry')
            await this.#pauseEnrollment(signal, registry, response.retryAfterMs, profile)
          else this.#applyFailure(response, true)
          return
        }
        const digest = await enrollmentDigest(profile, expected, response.data, received)
        const staged = await this.#enrollmentGate(signal, async () => {
          if (!(await current())) return undefined
          return stageEnrollment(registry, profile, expected, response.data, received, digest)
        })
        if (staged === undefined) return
        request = staged
        received += response.data.items.length
        this.#state.progress = { received, total: response.data.total }
      }
      if (request) {
        if (received > pending.received) this.#recordResume('sync-continuation')
        else this.#state.bootstrap = 'unreachable'
        return
      }
      const { payload, saved } = await verifiedEnrollment(registry, profile)
      if (!(await verify())) return
      const result = await this.#enrollmentGate(signal, async () => {
        if (!(await current()) || !this.#openLock.hasHold(profile.libraryId)) return undefined
        await checkEnrollmentPages(registry, profile, saved)
        if (!(await current()) || this.#now() >= deadline) return undefined
        this.#closeLibrary(false)
        const committed = await commitBootstrap(payload, this.#deps.indexedDb, this.#now())
        if (committed.kind === 'committed' && (await current()))
          await finishEnrollment(registry, profile, saved)
        return committed
      })
      if (!result || !(await current())) return
      if (result.kind === 'committed') {
        this.#state.bootstrap = 'idle'
        this.#channel.post({ type: 'library-completed', libraryId: profile.libraryId })
        this.#recordResume('sync-continuation')
      } else this.#state.bootstrap = result.kind === 'storage-full' ? 'storage-full' : 'failed'
      await this.refresh()
    } catch (error) {
      if (isQuotaError(error)) this.#state.bootstrap = 'storage-full'
      else this.#holdEnrollment()
    } finally {
      if (this.#state.bootstrap === 'downloading') this.#state.bootstrap = 'idle'
      this.#state.progress = null
    }
  }

  async #enrollOnce(
    signal: AbortSignal,
    deadline?: number,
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

    if (
      this.#deps.freshReplica &&
      (!this.#deps.locks ||
        !this.#openLock.hasWebLocks() ||
        !(await registryConsistent(registry)) ||
        (await this.#probePerforming()) === 'busy')
    ) {
      this.#state.bootstrap = 'idle'
      return done
    }
    if (deadline !== undefined && this.#now() >= deadline) return done
    const expected = deadline === undefined ? null : await readActiveProfile(registry)
    if (
      deadline !== undefined &&
      (isAborted(signal) || this.#now() >= deadline || registry !== this.#deps.registry.db)
    )
      return done
    this.#state.bootstrap = 'downloading'
    this.#state.session = 'checking'
    const me = await getMe(
      deadline === undefined ? this.#deps.http : this.#boundedHttp(deadline),
      signal,
    )
    if (deadline !== undefined && me.kind === 'retry') {
      await this.#pauseEnrollment(signal, registry, me.retryAfterMs, expected)
      return done
    }
    if (me.kind !== 'ok') return failed(me)
    this.#state.session = 'signed-in'

    const activeUserId = await readActiveUserId(registry)
    const active = activeUserId === null ? null : await readProfile(registry, activeUserId)
    if (
      deadline !== undefined &&
      (registry !== this.#deps.registry.db || canonicalJson(active) !== canonicalJson(expected))
    ) {
      this.#holdEnrollment()
      return done
    }
    if (deadline !== undefined && this.#now() >= deadline) {
      this.#state.bootstrap = 'unreachable'
      return done
    }
    const known = await readProfile(registry, me.data.user.id)
    const decision = decideAccount({
      me: me.data,
      active,
      known,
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
        if (!(await this.#canActivate(decision.profile, known))) {
          this.#holdEnrollment('occupied-unverified')
          return done
        }
        const activate = async () => {
          const activated = await activateProfile(registry, decision.profile, activeUserId, {
            outgoing: active,
            destination: known,
            valid: () =>
              this.#deps.registry.db === registry &&
              !isAborted(signal) &&
              !this.#disposed &&
              !this.#performanceActive &&
              (deadline === undefined || this.#now() < deadline),
          })
          if (activated && deadline !== undefined && !active)
            await recordEnrollmentCooldown(registry, null, null)
          return activated
        }
        if (
          isAborted(signal) ||
          !(this.#deps.freshReplica
            ? await this.#enrollmentGate(signal, () =>
                registry.transaction(
                  'rw',
                  registry.table('profiles'),
                  registry.table('deviceState'),
                  activate,
                ),
              )
            : await activate())
        ) {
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
    if (this.#state.library === 'unknown' || this.#state.isolatedWork) return done
    if (this.#state.library === 'complete') {
      this.#state.bootstrap = 'idle'
      return done
    }
    if (isAborted(signal)) return done

    if (profile.deviceRegisteredAt === null) {
      const register = () =>
        registerDevice(
          deadline === undefined ? this.#deps.http : this.#boundedHttp(deadline),
          { libraryId: profile.libraryId, deviceId: profile.deviceId, label: this.#deps.label },
          signal,
        )
      const verified = async () => {
        const current = await readActiveProfile(registry)
        return (
          current?.deviceId === profile.deviceId &&
          current.enrolledAt === profile.enrolledAt &&
          current.deviceRegisteredAt === profile.deviceRegisteredAt &&
          sameOwner(current, profile) &&
          registry === this.#deps.registry.db &&
          (await registryConsistent(registry)) &&
          !(await readPendingLibraryDeletions(registry)).includes(profile.libraryId)
        )
      }
      const dispatch = this.#deps.freshReplica
        ? await this.#enrollmentGate(signal, async () =>
            (await verified()) && deadline !== undefined && this.#now() < deadline
              ? { response: register() }
              : null,
          )
        : { response: register() }
      if (!dispatch) {
        if (!isAborted(signal) && sameOwner(this.#state.profile, profile))
          this.#state.bootstrap = 'idle'
        return done
      }
      const device = await dispatch.response
      if (deadline !== undefined && device.kind === 'retry') {
        await this.#pauseEnrollment(signal, registry, device.retryAfterMs, profile)
        return done
      }
      if (device.kind === 'no-library') return identityChanged
      if (device.kind !== 'ok') return failed(device)
      if (device.data.device.id !== profile.deviceId) {
        this.#holdEnrollment()
        return done
      }
      const stamp = () =>
        markDeviceRegistered(registry, profile.userId, device.data.device.registeredAt)
      if (this.#deps.freshReplica) {
        const marked = await this.#enrollmentGate(signal, () =>
          registry.transaction(
            'rw',
            registry.table('profiles'),
            registry.table('deviceState'),
            async () => {
              if (
                !(await verified()) ||
                isAborted(signal) ||
                this.#disposed ||
                this.#performanceActive ||
                registry !== this.#deps.registry.db
              )
                return false
              await recordEnrollmentCooldown(registry, profile, null)
              await stamp()
              return true
            },
          ),
        )
        if (!marked) {
          if (!isAborted(signal) && sameOwner(this.#state.profile, profile))
            this.#state.bootstrap = 'idle'
          return done
        }
        profile = { ...profile, deviceRegisteredAt: device.data.device.registeredAt }
      } else await stamp()
    }

    if (deadline !== undefined) {
      await this.#freshEnrollment(profile, signal, deadline)
      return done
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
    token?: string,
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
    const shown = { library: shownLibrary, outbox: shownOutbox, stillAsShown, token }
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
      const outgoing = await readActiveProfile(registry)
      if ((outgoing?.userId ?? null) !== from || (outgoing?.libraryId ?? null) !== shown.library) {
        await this.refresh()
        return 'not-switched'
      }
      if (!this.#deps.locks || (this.#deps.freshReplica && !this.#openLock.hasWebLocks()))
        return 'not-switched'
      const me = await this.#meWithRetry(signal, { probePerforming: true })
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
      const checked = from === null ? null : await this.#outgoingConsent()
      if (from !== null && !checked) return 'unreadable'
      if (isAborted(signal) || this.#performanceActive || this.#disposed) return 'not-switched'
      const activate = () =>
        this.#withAccountLock(() =>
          this.#activateFor(registry, me.data, outgoing, shown, checked?.cut ?? null, signal),
        )
      const result = this.#openLock.hasWebLocks()
        ? await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, activate)
        : { kind: 'acquired' as const, value: await activate() }
      if (result.kind !== 'acquired') return 'not-switched'
      if (result.value === 'switched' || result.value === 'not-switched') await this.refresh()
      return result.value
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
    outgoing: Profile | null,
    shown: Shown,
    cut: ConsentCut | null,
    signal: AbortSignal,
  ): Promise<SwitchOutcome> {
    const from = outgoing?.userId ?? null
    const drafts = checkpoint()
    // Rechecked under the exclusive lock: the songbook counted is the one the person saw.
    if (!this.#isOutgoing(this.#state.profile?.userId ?? null, from, shown.library)) {
      return 'not-switched'
    }
    const known = await readProfile(registry, me.user.id)
    const chosen = profileFor(me, known, this.#now(), this.#newId)
    if (chosen === null) {
      this.#state.bootstrap = 'no-library'
      return 'not-switched'
    }
    if (!(await this.#canActivate(chosen.profile, known))) return 'unreadable'
    // An edit may have landed after the person confirmed: if the warning they saw is out of date,
    // keep this account and ask again with the new count (§17 AM5). A count that can't be read
    // never authorizes the switch (MR A1).
    const pending = from === null ? 0 : await this.#outgoingOutbox()
    if (pending === null) return 'unreadable'
    if (
      pending !== shown.outbox ||
      (shown.token === undefined ? pending > 0 : shown.token !== (cut?.token ?? ''))
    ) {
      this.#state.outbox = pending
      return 'ask-again'
    }
    // The open charts are still as the warning showed them: one deleted or replaced elsewhere
    // while the switch waited isn't let go unseen (Sol R7). Writes wait on this lock, so what
    // storage says now is what the switch would leave behind.
    if (!(await shown.stillAsShown().catch(() => false))) return 'ask-again'
    if (from !== null && !(await this.#stillCurrent(cut))) return 'ask-again'
    if (isAborted(signal) || this.#performanceActive || this.#disposed) return 'not-switched'
    if (
      !(await activateProfile(registry, chosen.profile, from, {
        outgoing,
        destination: known,
        valid: () =>
          this.#deps.registry.db === registry &&
          !this.#disposed &&
          !isAborted(signal) &&
          !this.#openLock.isPageSuspended() &&
          !this.#performanceActive &&
          drafts === checkpoint() &&
          this.#isOutgoing(this.#state.profile?.userId ?? null, from, shown.library) &&
          (!cut || this.#library?.db === cut.db),
      }))
    ) {
      return 'not-switched'
    }
    this.#generation++
    this.#closeLibrary()
    this.#state.mismatch = null
    this.#state.bootstrap = 'idle'
    this.#state.session = 'signed-in'
    this.#channel.post({ type: 'active-profile-changed' })
    return 'switched'
  }

  /** Reads the active songbook's current `(count, token)` for Remove Local Data preflight. */
  async readCurrentOutboxToken(): Promise<OutboxToken | null> {
    return (await this.#outgoingConsent())?.removal ?? null
  }

  async #stillCurrent(cut: ConsentCut | null): Promise<boolean> {
    const owner = this.#state.profile
    const library = this.#library
    if (!owner || !library || this.#disposed) return false
    if (cut === null) return library.state === 'absent'
    const db = library.db
    return (
      db !== null &&
      (await unchanged(db, owner, cut)) &&
      library.db === db &&
      library === this.#library &&
      sameOwner(this.#state.profile, owner)
    )
  }

  async #outgoingConsent() {
    const library = this.#library
    if (library === null) return null
    const view = libraryDatabaseView(library.state)
    if (view.kind === 'absent') return { removal: { count: 0, token: '' }, cut: null }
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
      const active = await readActiveProfile(registry)
      if (
        !sameOwner(active, owner) ||
        !current() ||
        (isReplica(db) && (!active || !(await readProfileBootstrap(db, active))))
      )
        return null
    } catch (error) {
      if (current()) this.#onRegistryFailure(error)
      return null
    }
    try {
      const token = await readConsent(db, owner)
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
    if (!this.#deps.locks || !this.#openLock.hasWebLocks()) return 'locks-unavailable'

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
    return this.#withLock(async (): Promise<RemoveLocalOutcome> => {
      const checked = await this.#outgoingConsent()
      if (checked === null) return 'unreadable'
      if (checked.removal.token !== shownOutboxToken || checked.removal.count !== shownOutboxCount)
        return 'ask-again'
      if (this.#performanceActive) return 'performing'
      const drafts = checkpoint()
      type Started = { intent: RemovalIntent; request: Promise<DeleteLibraryResult> }
      try {
        const perf = await this.#openLock.tryAcquireExclusiveNamed(PERFORMING_LOCK, () =>
          this.#withAccountLock(async (): Promise<RemoveLocalOutcome | Started> => {
            if (this.#performanceActive) return 'performing'
            if (this.#openLock.isPageSuspended() || this.#isDisposed()) return 'not-removed'
            await this.#openLock.suspendTarget(shownLibrary)
            const res = await this.#openLock.tryAcquireExclusive(
              shownLibrary,
              async (): Promise<RemoveLocalOutcome | Started> => {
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
                if (!(await stillAsShown().catch(() => false))) return 'ask-again'
                if (!(await this.#stillCurrent(checked.cut))) return 'ask-again'
                if (this.#performanceActive || this.#abort?.signal.aborted || this.#disposed)
                  return 'not-removed'
                const valid = () =>
                  this.#deps.registry.db === registry &&
                  !this.#disposed &&
                  !this.#performanceActive &&
                  !this.#abort?.signal.aborted &&
                  !this.#openLock.isPageSuspended() &&
                  drafts === checkpoint()
                const intent = await commitRemovalIntent(
                  registry,
                  active,
                  checked.cut?.generation ?? null,
                  valid,
                )
                if (!intent) {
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

                const request = deleteLibraryDatabase(
                  this.#deps.indexedDb,
                  shownLibrary,
                  this.#deps.deleteBlockedTimeoutMs,
                )
                return { intent, request }
              },
            )
            if (res.kind === 'unavailable') return 'locks-unavailable'
            if (res.kind === 'busy') return 'other-tabs-open'
            return res.value
          }),
        )
        if (perf.kind === 'unavailable') return 'locks-unavailable'
        if (perf.kind === 'busy') return 'performing'
        if (typeof perf.value === 'string') return perf.value
        return await this.#finishRemoval(perf.value.intent, perf.value.request)
      } finally {
        await this.#openLock.restoreTarget(shownLibrary)
        await this.refresh()
      }
    }).catch((error: unknown): RemoveLocalOutcome => {
      this.#onRegistryFailure(error)
      return 'failed'
    })
  }
}
