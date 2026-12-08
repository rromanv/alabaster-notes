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

  #active = false
  #generation = 0
  #releaseHold: (() => void) | null = null
  #grantedPromise: Promise<void> | null = null

  readonly #onPageHide = (): void => {
    if (!this.#active) return
    // Invalidate any still-pending grant so it releases immediately instead of holding across bfcache.
    this.#generation += 1
    this.#releaseCurrent()
  }

  readonly #onPageShow = (): void => {
    if (!this.#active || this.#releaseHold !== null) return
    void this.#requestShared()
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

  /** Enters performing state and resolves once the shared Web Lock is granted (or immediately if unsupported). */
  acquire(): Promise<void> {
    if (this.#active && this.#grantedPromise !== null) return this.#grantedPromise
    this.#active = true
    this.#win?.addEventListener('pagehide', this.#onPageHide)
    this.#win?.addEventListener('pageshow', this.#onPageShow)
    return this.#requestShared()
  }

  release(): void {
    if (!this.#active) return
    this.#active = false
    this.#generation += 1
    this.#win?.removeEventListener('pagehide', this.#onPageHide)
    this.#win?.removeEventListener('pageshow', this.#onPageShow)
    this.#releaseCurrent()
  }

  #requestShared(): Promise<void> {
    const gen = ++this.#generation
    if (this.#locks === null) {
      this.#grantedPromise = Promise.resolve()
      return this.#grantedPromise
    }
    let resolveGranted!: () => void
    const granted = new Promise<void>((resolve) => {
      resolveGranted = resolve
    })
    this.#grantedPromise = granted

    void this.#locks
      .request(PERFORMING_LOCK, { mode: 'shared' }, async () => {
        if (!this.#active || gen !== this.#generation) {
          resolveGranted()
          return
        }
        await new Promise<void>((resolveRelease) => {
          this.#releaseHold = resolveRelease
          resolveGranted()
        })
      })
      .catch(() => {
        resolveGranted()
      })

    return granted
  }

  #releaseCurrent(): void {
    const release = this.#releaseHold
    this.#releaseHold = null
    this.#grantedPromise = null
    release?.()
  }
}
