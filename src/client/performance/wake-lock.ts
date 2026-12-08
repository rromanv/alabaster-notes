/**
 * Screen Wake Lock controller (C1 PLAN.md §4, PERF-06). Requests screen wake lock while
 * performing, reacquires after `visibilitychange` returns to visible, releases cleanly on exit
 * (including late-resolving requests), and reports `unavailable` when unsupported or denied.
 */
export interface WakeLockSentinelLike {
  readonly released?: boolean
  release(): Promise<void>
  addEventListener(type: 'release', listener: () => void, options?: { once?: boolean }): void
  removeEventListener?(type: 'release', listener: () => void): void
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>
}

export type WakeLockState = 'idle' | 'active' | 'unavailable'

export interface WakeLockDeps {
  readonly wakeLock?: WakeLockApiLike | null
  readonly doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>
}

export class WakeLockController {
  readonly #wakeLock: WakeLockApiLike | null
  readonly #doc: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null
  readonly #listeners = new Set<(state: WakeLockState) => void>()

  #active = false
  #generation = 0
  #state: WakeLockState = 'idle'
  #sentinel: WakeLockSentinelLike | null = null
  #sentinelReleaseListener: (() => void) | null = null

  readonly #onVisibilityChange = (): void => {
    if (!this.#active) return
    if (
      this.#doc?.visibilityState === 'visible' &&
      (this.#sentinel === null || this.#sentinel.released === true)
    ) {
      void this.#acquire(this.#generation)
    }
  }

  constructor(deps: WakeLockDeps = {}) {
    if ('wakeLock' in deps) {
      this.#wakeLock = deps.wakeLock ?? null
    } else if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      const candidate = (navigator as { wakeLock?: unknown }).wakeLock as
        Partial<WakeLockApiLike> | undefined
      this.#wakeLock =
        candidate !== undefined && typeof candidate.request === 'function'
          ? (candidate as WakeLockApiLike)
          : null
    } else {
      this.#wakeLock = null
    }
    this.#doc = deps.doc ?? (typeof document !== 'undefined' ? document : null)
  }

  get state(): WakeLockState {
    return this.#state
  }

  subscribe(listener: (state: WakeLockState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async start(): Promise<void> {
    if (this.#active) return
    this.#active = true
    const gen = ++this.#generation
    this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange)
    if (this.#wakeLock === null) {
      this.#set('unavailable')
      return
    }
    if (this.#doc === null || this.#doc.visibilityState === 'visible') {
      await this.#acquire(gen)
    }
  }

  async stop(): Promise<void> {
    if (!this.#active) return
    this.#active = false
    this.#generation += 1
    this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange)
    const sentinel = this.#detachSentinel()
    this.#set('idle')
    if (sentinel !== null) {
      await sentinel.release().catch(() => undefined)
    }
  }

  #isCurrent(gen: number): boolean {
    return this.#active && gen === this.#generation
  }

  async #acquire(gen: number): Promise<void> {
    if (this.#wakeLock === null || !this.#isCurrent(gen)) return
    try {
      const sentinel = await this.#wakeLock.request('screen')
      // Guard against stop() or a newer start() completing while request() was pending.
      if (!this.#isCurrent(gen)) {
        await sentinel.release().catch(() => undefined)
        return
      }
      this.#detachSentinel()
      const onRelease = (): void => {
        if (this.#sentinel === sentinel) {
          this.#sentinel = null
          this.#sentinelReleaseListener = null
          if (this.#active && this.#doc?.visibilityState === 'visible') {
            this.#set('unavailable')
          }
        }
      }
      this.#sentinel = sentinel
      this.#sentinelReleaseListener = onRelease
      sentinel.addEventListener('release', onRelease, { once: true })
      this.#set('active')
    } catch {
      if (this.#isCurrent(gen)) {
        this.#set('unavailable')
      }
    }
  }

  #detachSentinel(): WakeLockSentinelLike | null {
    const sentinel = this.#sentinel
    const listener = this.#sentinelReleaseListener
    this.#sentinel = null
    this.#sentinelReleaseListener = null
    if (sentinel !== null && listener !== null) {
      sentinel.removeEventListener?.('release', listener)
    }
    return sentinel
  }

  #set(next: WakeLockState): void {
    if (this.#state === next) return
    this.#state = next
    for (const listener of this.#listeners) listener(next)
  }
}
