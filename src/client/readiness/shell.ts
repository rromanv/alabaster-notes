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
 *
 * Ordering (PR Council Round 1):
 * - Registration and requests have separate generations: only Try Again (which
 *   registers again) and `stop()` invalidate a pending registration; a
 *   `controllerchange` never strands it.
 * - Every CHECK/REPAIR request gets a sequence number, and only the newest request's
 *   reply sets the state, so an older reply can never overwrite newer evidence. A
 *   reply also counts only if the same worker still serves the page, with the same
 *   control, as when it was asked (PR Council Round 2).
 * - While a repair runs, lifecycle events from its own worker wait, and one re-check
 *   follows it. A different worker taking over voids the repair's reply at once.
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

export interface WaitingUpdate {
  readonly worker: ServiceWorker
  readonly buildId: string
}

export interface UpdateReadyInfo {
  readonly ready: boolean
  readonly buildId: string | null
}

export class ShellTracker {
  readonly #options: ShellTrackerOptions
  readonly #timers: ShellTimers
  readonly #timeoutMs: number
  readonly #repairTimeoutMs: number
  readonly #listeners = new Set<(state: ShellState) => void>()
  readonly #updateListeners = new Set<(info: UpdateReadyInfo) => void>()
  #state: ShellState = 'checking'
  #waiting: WaitingUpdate | null = null
  #registration: ServiceWorkerRegistration | null = null
  /** Bumped by Try Again (register again) and by stop(). */
  #registrationGeneration = 0
  /** Bumped by every CHECK/REPAIR request; only the newest request's reply applies. */
  #requestSequence = 0
  #retrying: Promise<void> | null = null
  /** The worker a running repair asked; a different one serving the page voids it. */
  #repairTarget: ServiceWorker | null = null
  /** Ends a running repair's wait at once when a takeover voids it. */
  #cancelRepair: (() => void) | null = null
  #recheckAfterRepair = false
  #stopped = false
  /** This page watched the first install, so the worker will claim it shortly. */
  #sawFirstInstall = false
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

  get updateReady(): boolean {
    return this.#waiting !== null
  }

  get waitingBuildId(): string | null {
    return this.#waiting?.buildId ?? null
  }

  /** The currently verified waiting worker (for explicit user Refresh outside performance mode). */
  waitingWorker(): WaitingUpdate | null {
    const waiting = this.#waiting
    if (waiting === null) return null
    if (this.#registration?.waiting !== waiting.worker || waiting.worker.state !== 'installed') {
      return null
    }
    return waiting
  }

  subscribe(listener: (state: ShellState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  subscribeUpdateReady(listener: (info: UpdateReadyInfo) => void): () => void {
    this.#updateListeners.add(listener)
    return () => this.#updateListeners.delete(listener)
  }

  start(): Promise<void> {
    const { container } = this.#options
    if (container !== undefined && this.#controllerListener === null) {
      this.#controllerListener = () => {
        this.#onLifecycleEvent()
      }
      container.addEventListener('controllerchange', this.#controllerListener)
    }
    return this.#track(this.#registrationGeneration)
  }

  /**
   * Try Again. When the app is incomplete, the worker repairs each missing file
   * (integrity-checked) and reports again; otherwise the page registers again and
   * tracking resets. Repeated taps share one run.
   */
  retry(): Promise<void> {
    if (this.#retrying !== null) return this.#retrying
    const work =
      this.#state === 'incomplete' ? this.#repair() : this.#track(++this.#registrationGeneration)
    const run = work.finally(() => {
      // A takeover may already have released this run and started a newer one.
      if (this.#retrying === run) this.#retrying = null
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
    return this.#evaluate()
  }

  stop(): void {
    this.#stopped = true
    this.#registrationGeneration += 1
    this.#requestSequence += 1
    this.#waiting = null
    if (this.#controllerListener !== null) {
      this.#options.container?.removeEventListener('controllerchange', this.#controllerListener)
      this.#controllerListener = null
    }
    this.#listeners.clear()
    this.#updateListeners.clear()
  }

  /** controllerchange, a tracked worker reaching `activated`, or an update waiting. */
  #onLifecycleEvent(): void {
    if (this.#repairTarget !== null) {
      if (this.#currentTarget() === this.#repairTarget) {
        this.#recheckAfterRepair = true
        return
      }
      // A different worker serves this page now: the repair's reply describes the old
      // one, so it is discarded and the new worker is checked at once (PR Council R2).
      // The repair ends now, and Try Again belongs to the new worker (Round 3).
      this.#requestSequence += 1
      this.#recheckAfterRepair = false
      this.#repairTarget = null
      this.#retrying = null
      this.#cancelRepair?.()
      this.#cancelRepair = null
    }
    void this.#evaluate()
  }

  /** The worker that answers for this page: its controller, else the active worker. */
  #currentTarget(): ServiceWorker | null {
    return this.#options.container?.controller ?? this.#registration?.active ?? null
  }

  async #track(generation: number): Promise<void> {
    const { container, enabled } = this.#options
    if (!enabled || container === undefined) {
      this.#set('unsupported')
      return
    }
    this.#set('checking')
    let registration: ServiceWorkerRegistration
    try {
      registration = await this.#options.register(container)
    } catch {
      if (generation === this.#registrationGeneration) this.#set('error')
      return
    }
    if (generation !== this.#registrationGeneration || this.#stopped) return
    if (this.#registration !== registration) {
      this.#registration = registration
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        if (installing !== null) this.#watch(installing, registration)
      })
    }
    await this.#evaluate()
  }

  async #evaluate(): Promise<void> {
    const registration = this.#registration
    if (registration === null || this.#stopped) return
    // An update may have started before `updatefound` was observed: watch it too
    // (PR Council Round 3; this line was lost once, and a test now pins it).
    for (const update of [registration.installing, registration.waiting]) {
      if (update !== null) this.#watch(update, registration)
    }
    const controller = this.#options.container?.controller ?? null
    const target = controller ?? registration.active
    if (target !== null) {
      await this.#request(target, checkPrecacheMessage, this.#timeoutMs, controller !== null)
      return
    }
    const pending = registration.installing ?? registration.waiting
    if (pending !== null) {
      this.#sawFirstInstall = true
      this.#requestSequence += 1 // any pending reply is now stale
      this.#set('installing')
      this.#watch(pending, registration)
      return
    }
    // Resolved with no worker at all: an install failed before listeners attached.
    this.#requestSequence += 1
    this.#set('error')
  }

  /**
   * One listener per worker, valid for as long as its registration is the tracked
   * one: Try Again may register again and get the same registration and installing
   * worker back, whose `redundant` must still count (PR Council R2).
   */
  #watch(worker: ServiceWorker, registration: ServiceWorkerRegistration): void {
    if (this.#watched.has(worker)) return
    this.#watched.add(worker)
    const onStateChange = (): void => {
      const terminal = worker.state === 'activated' || worker.state === 'redundant'
      if (terminal) worker.removeEventListener('statechange', onStateChange)
      if (registration !== this.#registration || this.#stopped) return
      if (worker.state === 'installed') {
        // An update finished saving and waits for this build's windows to close.
        if (registration.active !== null) this.#onLifecycleEvent()
      } else if (worker.state === 'activated') {
        // A controlled page already re-checked on controllerchange; this event is a
        // late echo of the same activation and must not trigger a second check.
        if ((this.#options.container?.controller ?? null) === null) this.#onLifecycleEvent()
      } else if (worker.state === 'redundant') {
        if (registration.active === null && this.#repairTarget === null) {
          this.#requestSequence += 1
          this.#setWaiting(null)
          this.#set('error')
        } else if (this.#waiting?.worker === worker) {
          this.#setWaiting(null)
          this.#onLifecycleEvent()
        }
      }
    }
    worker.addEventListener('statechange', onStateChange)
  }

  async #repair(): Promise<void> {
    const controller = this.#options.container?.controller ?? null
    const target = controller ?? this.#registration?.active ?? null
    if (target === null) {
      await this.#track(++this.#registrationGeneration)
      return
    }
    this.#set('checking')
    this.#repairTarget = target
    let current = false
    try {
      await this.#request(
        target,
        repairPrecacheMessage,
        this.#repairTimeoutMs,
        controller !== null,
        (cancel) => {
          this.#cancelRepair = cancel
        },
      )
    } finally {
      // Voided by a takeover: the new worker already owns the state and Try Again.
      current = this.#repairTarget === target
      if (current) {
        this.#repairTarget = null
        this.#cancelRepair = null
      }
    }
    if (!current) return
    if (this.#recheckAfterRepair) {
      this.#recheckAfterRepair = false
      await this.#evaluate()
    }
  }

  /** Sends one CHECK/REPAIR on its own port; null on timeout, error or cancellation. */
  async #ask(
    target: ServiceWorker,
    request: (nonce: string) => WorkerRequest,
    timeoutMs: number,
    onCancel?: (cancel: () => void) => void,
  ): Promise<PrecacheStatusMessage | null> {
    const nonce = this.#options.createNonce?.() ?? crypto.randomUUID()
    const channel = this.#options.createChannel?.() ?? new MessageChannel()
    const reply = await new Promise<PrecacheStatusMessage | null>((resolve) => {
      const timer = this.#timers.setTimeout(() => {
        resolve(null)
      }, timeoutMs)
      onCancel?.(() => {
        this.#timers.clearTimeout(timer)
        resolve(null)
      })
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
    return reply
  }

  /** True while `sequence` is the newest request and the tracker is running. */
  #ownsState(sequence: number): boolean {
    return sequence === this.#requestSequence && !this.#stopped
  }

  /** True while `sequence` owns the state and `target` still serves the page as asked. */
  #stillCurrent(sequence: number, target: ServiceWorker, controlled: boolean): boolean {
    if (!this.#ownsState(sequence)) return false
    const controller = this.#options.container?.controller ?? null
    return this.#currentTarget() === target && (controller !== null) === controlled
  }

  async #request(
    target: ServiceWorker,
    request: (nonce: string) => WorkerRequest,
    timeoutMs: number,
    controlled: boolean,
    onCancel?: (cancel: () => void) => void,
  ): Promise<void> {
    const sequence = ++this.#requestSequence
    const reply = await this.#ask(target, request, timeoutMs, onCancel)
    // A newer request (or stop) owns the state now.
    if (!this.#ownsState(sequence)) return
    if (!this.#stillCurrent(sequence, target, controlled)) {
      // The worker serving this page changed while the request ran (PR Council R2).
      await this.#evaluate()
      return
    }
    const waiting = await this.#probeWaiting()
    if (!this.#stillCurrent(sequence, target, controlled)) {
      if (this.#ownsState(sequence)) await this.#evaluate()
      return
    }
    const superseded =
      reply !== null &&
      reply.total > 0 &&
      reply.missing > 0 &&
      waiting !== null &&
      waiting.buildId !== reply.buildId
    this.#setWaiting(waiting)
    this.#set(this.#classify(reply, controlled, superseded))
  }

  /**
   * Verifies a waiting worker (`installed`) has a complete copy of a different build than this
   * page's `buildId`. Feeds both `superseded` (when current cache has missing files) and
   * `updateReady` (for the non-disruptive Update Ready banner outside performance mode).
   */
  async #probeWaiting(): Promise<WaitingUpdate | null> {
    const waiting = this.#registration?.waiting ?? null
    if (waiting?.state !== 'installed') return null
    const other = await this.#ask(waiting, checkPrecacheMessage, this.#timeoutMs)
    if (
      other === null ||
      other.total === 0 ||
      other.missing > 0 ||
      other.buildId === this.#options.buildId
    ) {
      return null
    }
    return { worker: waiting, buildId: other.buildId }
  }

  /**
   * Missing files come first: Reload can only load the saved version if it is
   * complete, so `outdated` and `detached` (which offer Reload) require nothing
   * missing. A page the worker does not control cannot use the saved files for its
   * next screen, so it is never `verified` (PLAN.md §17 A9).
   *
   * `superseded`: files are missing, and the waiting worker confirmed a complete
   * copy of another build. Repairing this build cannot work once the server serves
   * another one, and only closing this build's windows lets the browser switch (PR
   * Council Rounds 2–3).
   */
  #classify(
    reply: PrecacheStatusMessage | null,
    controlled: boolean,
    superseded: boolean,
  ): ShellState {
    if (reply === null || reply.total === 0) return 'error'
    if (reply.missing > 0) return superseded ? 'superseded' : 'incomplete'
    if (reply.buildId !== this.#options.buildId) return 'outdated'
    if (!controlled) return this.#sawFirstInstall ? 'installing' : 'detached'
    return 'verified'
  }

  #set(state: ShellState): void {
    if (this.#stopped || this.#state === state) return
    this.#state = state
    for (const listener of this.#listeners) listener(state)
  }

  #setWaiting(next: WaitingUpdate | null): void {
    if (this.#stopped) return
    const prev = this.#waiting
    if (prev?.worker === next?.worker && prev?.buildId === next?.buildId) return
    this.#waiting = next
    const info: UpdateReadyInfo = { ready: next !== null, buildId: next?.buildId ?? null }
    for (const listener of this.#updateListeners) listener(info)
  }
}
