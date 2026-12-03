import {
  checkPrecacheMessage,
  parsePrecacheStatus,
  repairPrecacheMessage,
  type PrecacheStatusMessage,
  type WorkerRequest,
} from '@/pwa/protocol'

import type { ShellState } from './derive'

/**
 * Tracks the shell signal from the registration (PLAN.md §6.1). It never changes
 * the worker lifecycle: no skipWaiting, no reloads, no update scheduling.
 */
export interface ShellTimers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface ShellTrackerOptions {
  /** `undefined` when the browser has no Service Worker API. */
  readonly container: ServiceWorkerContainer | undefined
  /** False in dev builds, where no worker is built. */
  readonly enabled: boolean
  /** This page's BUILD_ID. */
  readonly buildId: string
  readonly register: (container: ServiceWorkerContainer) => Promise<ServiceWorkerRegistration>
  readonly timeoutMs?: number
  /** A repair re-fetches missing files, so it may take longer than a check. */
  readonly repairTimeoutMs?: number
  readonly createChannel?: () => MessageChannel
  readonly createNonce?: () => string
  readonly timers?: ShellTimers
}

const defaultTimers: ShellTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>)
  },
}

export class ShellTracker {
  readonly #options: ShellTrackerOptions
  readonly #timers: ShellTimers
  readonly #timeoutMs: number
  readonly #repairTimeoutMs: number
  readonly #listeners = new Set<(state: ShellState) => void>()
  #state: ShellState = 'checking'
  #registration: ServiceWorkerRegistration | null = null
  /** Bumped by Try again and by controllerchange; older work is discarded. */
  #generation = 0
  #retrying: Promise<void> | null = null
  #controllerListener: (() => void) | null = null
  /** Workers whose statechange is already tracked, so re-checks never add listeners. */
  readonly #watched = new WeakSet<ServiceWorker>()

  constructor(options: ShellTrackerOptions) {
    this.#options = options
    this.#timers = options.timers ?? defaultTimers
    this.#timeoutMs = options.timeoutMs ?? 5_000
    this.#repairTimeoutMs = options.repairTimeoutMs ?? 60_000
  }

  get state(): ShellState {
    return this.#state
  }

  subscribe(listener: (state: ShellState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  start(): Promise<void> {
    const { container } = this.#options
    if (container !== undefined && this.#controllerListener === null) {
      this.#controllerListener = () => {
        void this.#evaluate(++this.#generation)
      }
      container.addEventListener('controllerchange', this.#controllerListener)
    }
    return this.#track(this.#generation)
  }

  /**
   * Try Again. When the app is incomplete, the worker repairs each missing file
   * (integrity-checked) and reports again; otherwise the page registers again and
   * tracking resets. Repeated taps share one run.
   */
  retry(): Promise<void> {
    if (this.#retrying !== null) return this.#retrying
    const generation = ++this.#generation
    const work = this.#state === 'incomplete' ? this.#repair(generation) : this.#track(generation)
    const run = work.finally(() => {
      this.#retrying = null
    })
    this.#retrying = run
    return run
  }

  /**
   * Re-runs the check without registering again: when Settings opens, and after a
   * screen file failed to load, so the app line never outlives the evidence. It
   * yields to a Try Again in progress, whose reply must not be discarded.
   */
  recheck(): Promise<void> {
    if (this.#retrying !== null) return this.#retrying
    if (this.#registration === null) return Promise.resolve()
    return this.#evaluate(++this.#generation)
  }

  stop(): void {
    this.#generation += 1
    if (this.#controllerListener !== null) {
      this.#options.container?.removeEventListener('controllerchange', this.#controllerListener)
      this.#controllerListener = null
    }
    this.#listeners.clear()
  }

  async #track(generation: number): Promise<void> {
    const { container, enabled } = this.#options
    if (!enabled || container === undefined) {
      this.#set('unsupported', generation)
      return
    }
    this.#set('checking', generation)
    let registration: ServiceWorkerRegistration
    try {
      registration = await this.#options.register(container)
    } catch {
      this.#set('error', generation)
      return
    }
    if (generation !== this.#generation) return
    if (this.#registration !== registration) {
      this.#registration = registration
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        if (installing !== null) this.#watch(installing, registration)
      })
    }
    await this.#evaluate(generation)
  }

  async #evaluate(generation: number): Promise<void> {
    const registration = this.#registration
    if (registration === null || generation !== this.#generation) return
    const target = this.#options.container?.controller ?? registration.active
    if (target !== null) {
      await this.#check(target, generation)
      return
    }
    const pending = registration.installing ?? registration.waiting
    if (pending !== null) {
      this.#set('installing', generation)
      this.#watch(pending, registration)
      return
    }
    // Resolved with no worker at all: an install failed before listeners attached.
    this.#set('error', generation)
  }

  #watch(worker: ServiceWorker, registration: ServiceWorkerRegistration): void {
    if (this.#watched.has(worker)) return
    this.#watched.add(worker)
    const onStateChange = (): void => {
      if (worker.state === 'activated') {
        worker.removeEventListener('statechange', onStateChange)
        void this.#evaluate(this.#generation)
      } else if (worker.state === 'redundant') {
        worker.removeEventListener('statechange', onStateChange)
        if (registration.active === null) this.#set('error', this.#generation)
      }
    }
    worker.addEventListener('statechange', onStateChange)
  }

  async #repair(generation: number): Promise<void> {
    const registration = this.#registration
    const target = this.#options.container?.controller ?? registration?.active ?? null
    if (target === null) {
      await this.#track(generation)
      return
    }
    this.#set('checking', generation)
    await this.#check(target, generation, repairPrecacheMessage, this.#repairTimeoutMs)
  }

  async #check(
    target: ServiceWorker,
    generation: number,
    request: (nonce: string) => WorkerRequest = checkPrecacheMessage,
    timeoutMs = this.#timeoutMs,
  ): Promise<void> {
    const nonce = this.#options.createNonce?.() ?? crypto.randomUUID()
    const channel = this.#options.createChannel?.() ?? new MessageChannel()
    const reply = await new Promise<PrecacheStatusMessage | null>((resolve) => {
      const timer = this.#timers.setTimeout(() => {
        resolve(null)
      }, timeoutMs)
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        this.#timers.clearTimeout(timer)
        resolve(parsePrecacheStatus(event.data, nonce))
      }
      try {
        target.postMessage(request(nonce), [channel.port2])
      } catch {
        this.#timers.clearTimeout(timer)
        resolve(null)
      }
    })
    channel.port1.onmessage = null
    channel.port1.close()
    if (generation !== this.#generation) return // stale: a newer target or a retry

    if (reply === null) {
      this.#set('error', generation)
    } else if (reply.buildId !== this.#options.buildId) {
      // This page is a different build from the worker holding the cache.
      this.#set('outdated', generation)
    } else if (reply.total > 0 && reply.missing === 0) {
      this.#set('verified', generation)
    } else if (reply.missing > 0) {
      this.#set('incomplete', generation)
    } else {
      this.#set('error', generation)
    }
  }

  #set(state: ShellState, generation: number): void {
    if (generation !== this.#generation || this.#state === state) return
    this.#state = state
    for (const listener of this.#listeners) listener(state)
  }
}
