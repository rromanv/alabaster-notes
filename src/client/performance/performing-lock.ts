import { PERFORMING_LOCK } from '@/pwa/protocol'

interface LockManagerLike {
  request<T>(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>
}

export interface PerformingLockDeps {
  readonly locks?: LockManagerLike | null
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

/**
 * Holds a shared Web Lock (`alabaster-performing`) while a tab is in Performance Mode (C1 PLAN.md
 * §5, AM1). Resolves `acquire()` only once the shared lock is actually granted (waiting behind any
 * in-flight exclusive Refresh lock), releases on `pagehide` for BFCache eligibility, and reacquires
 * on `pageshow` while still active.
 */
export class PerformingLock {
  readonly #locks: LockManagerLike | null
  readonly #win: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
  readonly #waiters: Array<(granted: boolean) => void> = []

  #active = false
  #generation = 0
  #locksFailed = false
  #releaseHold: (() => void) | null = null

  readonly #onPageHide = (): void => {
    if (!this.#active) return
    // Invalidate any still-pending grant so it releases immediately instead of holding across bfcache.
    this.#generation += 1
    this.#releaseCurrent()
  }

  readonly #onPageShow = (): void => {
    if (!this.#active || this.#releaseHold !== null) return
    this.#requestShared()
  }

  constructor(deps: PerformingLockDeps = {}) {
    if ('locks' in deps) {
      this.#locks = deps.locks ?? null
    } else if (typeof navigator !== 'undefined' && 'locks' in navigator) {
      const candidate = (navigator as { locks?: unknown }).locks as
        Partial<LockManagerLike> | undefined
      this.#locks =
        candidate !== undefined && typeof candidate.request === 'function'
          ? (candidate as LockManagerLike)
          : null
    } else {
      this.#locks = null
    }
    this.#win = deps.win ?? (typeof window !== 'undefined' ? window : null)
  }

  get active(): boolean {
    return this.#active
  }

  /** True only while performing AND the current shared Web Lock is actually held (or Web Locks unavailable). */
  get held(): boolean {
    return this.#active && (this.#locks === null || this.#locksFailed || this.#releaseHold !== null)
  }

  /**
   * Enters performing state and resolves `true` only once a live shared Web Lock is actually granted
   * (or immediately if Web Locks are unsupported). Resolves `false` if released before grant.
   */
  acquire(): Promise<boolean> {
    if (this.held) return Promise.resolve(true)
    const start = !this.#active
    if (start) {
      this.#active = true
      this.#locksFailed = false
      this.#win?.addEventListener('pagehide', this.#onPageHide)
      this.#win?.addEventListener('pageshow', this.#onPageShow)
      if (this.#locks === null) return Promise.resolve(true)
    }
    const promise = new Promise<boolean>((resolve) => {
      this.#waiters.push(resolve)
    })
    if (start) this.#requestShared()
    return promise
  }

  release(): void {
    if (!this.#active) return
    this.#active = false
    this.#locksFailed = false
    this.#generation += 1
    this.#win?.removeEventListener('pagehide', this.#onPageHide)
    this.#win?.removeEventListener('pageshow', this.#onPageShow)
    this.#releaseCurrent()
    this.#flushWaiters(false)
  }

  #requestShared(): void {
    const gen = ++this.#generation
    if (this.#locks === null) {
      this.#flushWaiters(true)
      return
    }
    void this.#locks
      .request(PERFORMING_LOCK, { mode: 'shared' }, async () => {
        if (!this.#active || gen !== this.#generation) return
        this.#locksFailed = false
        await new Promise<void>((resolveRelease) => {
          this.#releaseHold = resolveRelease
          this.#flushWaiters(true)
        })
      })
      .catch(() => {
        // Degrade to window-message fallback rather than blanking the chart if Web Locks fail.
        if (this.#active && gen === this.#generation) {
          this.#locksFailed = true
          this.#flushWaiters(true)
        }
      })
  }

  #releaseCurrent(): void {
    const release = this.#releaseHold
    this.#releaseHold = null
    release?.()
  }

  #flushWaiters(granted: boolean): void {
    const pending = this.#waiters.splice(0, this.#waiters.length)
    for (const resolve of pending) resolve(granted)
  }
}
