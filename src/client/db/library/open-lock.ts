/**
 * Per-library cross-tab shared/exclusive Web Lock coordinator (C2 PLAN.md §2.5, AUTH-06).
 *
 * Every tab holds AT MOST ONE shared Web Lock on `alabaster-open:<libraryId>` per `(tab, libraryId)`
 * whenever either:
 *   1. That library is the tab's active session, OR
 *   2. This tab holds an in-memory `Recovery` draft for that library (inactive-owner recovery).
 *
 * Keeping a single reference-counted hold per `(tab, libraryId)` guarantees:
 * - A peer tab with an active session OR an in-memory recovery blocks another tab's exclusive
 *   removal (`ifAvailable: true` returns `null` -> `'other-tabs-open'`).
 * - The initiating tab itself can suspend ONLY its own target hold during confirmed removal without
 *   self-deadlocking on its own active session or own in-memory recovery, while leaving all other
 *   libraries' holds untouched.
 * - On every pre-commit abort/error exit, the exclusive lock is released first, and `restoreTarget`
 *   unconditionally re-acquires the shared hold before input is re-enabled.
 */
export interface WebLockManager {
  request<T>(
    name: string,
    options: { readonly mode?: 'exclusive' | 'shared'; readonly ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>
}

export function openLibraryLockName(libraryId: string): string {
  return `alabaster-open:${libraryId}`
}

export type ExclusiveAcquireResult<T> =
  | { readonly kind: 'acquired'; readonly value: T }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unavailable' }

interface SharedHold {
  release: (() => void) | null
  cancelled: boolean
  readonly acquired: Promise<void>
  readonly released: Promise<void>
}

export class LibraryOpenLock {
  readonly #locks: WebLockManager | undefined
  readonly #holds = new Map<string, SharedHold>()
  #activeLibraryId: string | null = null
  #recoveryLibraryIds = new Set<string>()
  #suspendedTarget: string | null = null
  #pageSuspended = false
  #keepWhilePageSuspended: ((libraryId: string) => boolean) | null = null
  #disposed = false

  constructor(locks: WebLockManager | undefined) {
    this.#locks = locks
  }

  hasWebLocks(): boolean {
    return this.#locks !== undefined
  }

  /** Updates the tab's active library and awaits acquiring its shared hold if needed. */
  async setActive(libraryId: string | null): Promise<void> {
    this.#activeLibraryId = libraryId
    await this.#reconcile()
  }

  /** Updates the set of libraries with in-memory recoveries in this tab and reconciles holds. */
  async setRecoveryLibraries(ids: ReadonlySet<string>): Promise<void> {
    this.#recoveryLibraryIds = new Set(ids)
    await this.#reconcile()
  }

  /**
   * Persisted `pagehide`: drops shared holds for clean non-recovery libraries so BFCached tabs
   * cannot block removal in another tab, while keeping holds for dirty or recovery-backed ones.
   */
  suspendForPageHide(keepWhileSuspended: (libraryId: string) => boolean): void {
    this.#pageSuspended = true
    this.#keepWhilePageSuspended = keepWhileSuspended
    void this.#reconcile()
  }

  /**
   * Persisted `pageshow`: re-acquires shared holds for active + recovery libraries BEFORE any
   * `refresh()` or resume runs, ensuring peer exclusion is active before UI interaction resumes.
   */
  async resumeAfterPageShow(): Promise<void> {
    this.#pageSuspended = false
    this.#keepWhilePageSuspended = null
    await this.#reconcile()
  }

  /**
   * Suspends ONLY this tab's shared hold for `libraryId` during confirmed removal and resolves
   * once the underlying Web Lock has actually been released. Other libraries remain held.
   */
  async suspendTarget(libraryId: string): Promise<void> {
    this.#suspendedTarget = libraryId
    const hold = this.#holds.get(libraryId)
    if (hold === undefined) return
    this.#holds.delete(libraryId)
    hold.cancelled = true
    hold.release?.()
    await hold.released
  }

  /**
   * Restores the shared hold for `libraryId` after a pre-commit exit (or reconciles to released
   * after a committed removal where active/recovery reasons were cleared).
   */
  async restoreTarget(libraryId: string): Promise<void> {
    if (this.#suspendedTarget === libraryId) {
      this.#suspendedTarget = null
    }
    await this.#reconcile()
  }

  /**
   * Non-blocking exclusive lock probe for an arbitrary Web Lock name (e.g. `PERFORMING_LOCK`).
   */
  async tryAcquireExclusiveNamed<T>(
    name: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveAcquireResult<T>> {
    const locks = this.#locks
    if (locks === undefined) return { kind: 'unavailable' }
    return locks.request(name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (lock === null) return { kind: 'busy' } as const
      const value = await work()
      return { kind: 'acquired', value } as const
    })
  }

  /**
   * Non-blocking exclusive lock probe for `openLibraryLockName(libraryId)`. Returns `'unavailable'`
   * when Web Locks are absent, `'busy'` when any peer holds a shared/exclusive lock, or runs
   * `work` exclusively and returns `{ kind: 'acquired', value }`.
   */
  tryAcquireExclusive<T>(
    libraryId: string,
    work: () => Promise<T>,
  ): Promise<ExclusiveAcquireResult<T>> {
    return this.tryAcquireExclusiveNamed(openLibraryLockName(libraryId), work)
  }

  dispose(): void {
    this.#disposed = true
    this.#activeLibraryId = null
    this.#recoveryLibraryIds.clear()
    this.#suspendedTarget = null
    for (const hold of this.#holds.values()) {
      hold.cancelled = true
      hold.release?.()
    }
    this.#holds.clear()
  }

  #desiredLibraries(): Set<string> {
    const wanted = new Set<string>()
    if (this.#disposed || this.#locks === undefined) return wanted
    if (this.#activeLibraryId !== null) wanted.add(this.#activeLibraryId)
    for (const id of this.#recoveryLibraryIds) wanted.add(id)
    if (this.#suspendedTarget !== null) wanted.delete(this.#suspendedTarget)
    if (this.#pageSuspended) {
      const keep = this.#keepWhilePageSuspended
      for (const id of [...wanted]) {
        if (keep === null || !keep(id)) wanted.delete(id)
      }
    }
    return wanted
  }

  async #reconcile(): Promise<void> {
    const locks = this.#locks
    if (locks === undefined) return
    const wanted = this.#desiredLibraries()

    // Release holds no longer needed.
    const releases: Promise<void>[] = []
    for (const [id, hold] of this.#holds.entries()) {
      if (wanted.has(id)) continue
      this.#holds.delete(id)
      hold.cancelled = true
      hold.release?.()
      releases.push(hold.released)
    }

    // Acquire missing holds (one shared hold per libraryId).
    const acquires: Promise<void>[] = []
    for (const id of wanted) {
      let hold = this.#holds.get(id)
      if (hold === undefined) {
        hold = this.#startSharedHold(locks, id)
        this.#holds.set(id, hold)
      }
      acquires.push(hold.acquired)
    }

    if (releases.length > 0) await Promise.all(releases)
    if (acquires.length > 0) await Promise.all(acquires)
  }

  #startSharedHold(locks: WebLockManager, libraryId: string): SharedHold {
    let resolveAcquired: (() => void) | null = null
    let resolveReleased: (() => void) | null = null
    const acquired = new Promise<void>((res) => {
      resolveAcquired = res
    })
    const released = new Promise<void>((res) => {
      resolveReleased = res
    })
    const hold: SharedHold = {
      release: null,
      cancelled: false,
      acquired,
      released,
    }
    void locks
      .request(
        openLibraryLockName(libraryId),
        { mode: 'shared' },
        () =>
          new Promise<void>((releaseLock) => {
            hold.release = releaseLock
            resolveAcquired?.()
            resolveAcquired = null
            if (hold.cancelled) {
              releaseLock()
            }
          }),
      )
      .catch(() => {
        resolveAcquired?.()
        resolveAcquired = null
      })
      .finally(() => {
        resolveAcquired?.()
        resolveAcquired = null
        resolveReleased?.()
        resolveReleased = null
      })
    return hold
  }
}
