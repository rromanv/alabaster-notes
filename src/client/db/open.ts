import type { Dexie } from 'dexie'

import {
  assertCreationAllowed,
  createDexie,
  type DexieHandle,
  type IndexedDbDeps,
  type LibraryCreationCapability,
  type OpenMode,
} from './factory'
import { probeDatabase } from './probe'
import { nativeVersionOf, type SchemaVersion } from './schema/types'

/**
 * The opening protocol (PLAN.md §5.3, §17 A4). Reopening only ever happens here:
 * an explicit `open()` (launch, Try again), `resume()` after a persisted pageshow,
 * a deletion seen through `versionchange`, or the bounded automatic re-run.
 */
export type DatabaseState =
  | 'opening'
  | 'open'
  | 'reconnecting'
  | 'suspended'
  | 'blocked'
  | 'newer-version'
  | 'closed-by-newer-version'
  | 'unavailable'
  | 'absent'

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>)
  },
}

export interface ManagedDatabaseOptions {
  readonly name: string
  readonly schema: readonly SchemaVersion[]
  readonly mode: OpenMode
  readonly deps: IndexedDbDeps
  readonly timers?: Timers
  /** Minimum gap between automatic re-runs after the first (immediate) one. */
  readonly rerunIntervalMs?: number
  /** Automatic re-runs allowed before the state settles on `unavailable`. */
  readonly maxAutoReruns?: number
  /** Lets create mode open a library database (enrollment commit and tests only). */
  readonly capability?: LibraryCreationCapability
}

type AttemptOrigin = 'explicit' | 'auto'

interface HandleFlags {
  /** The next close event was started by the app. Consumed by one close. */
  closingByApp: boolean
  /** The connection closed or was asked to close before it was published. */
  lost: boolean
}

/**
 * Attempts for one database name on one IndexedDB factory run strictly one at a
 * time, across every manager (PR Council Round 1): two probes can never race. A
 * browser without IndexedDB has no factory to queue on; its probe reports
 * `unavailable` at once (PR Council Round 2).
 */
const attemptQueues = new WeakMap<IDBFactory, Map<string, Promise<unknown>>>()

function serialized<T>(factory: IDBFactory, name: string, run: () => Promise<T>): Promise<T> {
  if (typeof factory !== 'object' || (factory as IDBFactory | null) === null) return run()
  let byName = attemptQueues.get(factory)
  if (byName === undefined) {
    byName = new Map()
    attemptQueues.set(factory, byName)
  }
  const queues = byName
  const previous = queues.get(name)
  // Idle: start now, so the probe is issued synchronously (as before serialization).
  const result = previous === undefined ? run() : previous.then(run, run)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  queues.set(name, tail)
  void tail.then(() => {
    if (queues.get(name) === tail) queues.delete(name)
  })
  return result
}

/**
 * How an open failure maps to a state, after a fresh probe (PLAN.md §5.3 step 4):
 * - a database now above this build's version → `newer-version` (Reload);
 * - a library that does not exist, or whose creation was refused → `absent`;
 * - everything else is a storage failure with Try again → `unavailable`. That
 *   includes `UnpermittedOpen` (a Dexie retry refused for lack of a permit),
 *   `StaleOpenRejected` at this build's version (a refused schema patch),
 *   `SchemaMismatch`, `CreationForbidden`, quota, unknown, aborted and blocked-then-
 *   failed opens.
 */
export function classifyOpenFailure(
  errors: ReadonlySet<string>,
  probe: Awaited<ReturnType<typeof probeDatabase>>,
  nativeVersion: number,
  mode: OpenMode,
): DatabaseState {
  if (probe.kind === 'present' && probe.nativeVersion > nativeVersion) return 'newer-version'
  if (mode === 'open-existing' && (probe.kind === 'missing' || errors.has('AbsentOnOpen'))) {
    return 'absent'
  }
  return 'unavailable'
}

export class ManagedDatabase {
  readonly name: string
  readonly nativeVersion: number

  readonly #schema: readonly SchemaVersion[]
  readonly #mode: OpenMode
  readonly #deps: IndexedDbDeps
  readonly #timers: Timers
  readonly #rerunIntervalMs: number
  readonly #maxAutoReruns: number
  readonly #capability: LibraryCreationCapability | undefined

  #state: DatabaseState = 'opening'
  #handle: DexieHandle | null = null
  #openInFlight: DexieHandle | null = null
  #attempt: Promise<DatabaseState> | null = null
  /** Bumped by suspend, dispose and markUnavailable: older attempts become stale. */
  #epoch = 0
  #rerunTimer: unknown = null
  #autoReruns = 0
  #suspended = false
  #disposed = false
  readonly #flags = new WeakMap<DexieHandle, HandleFlags>()
  readonly #listeners = new Set<(state: DatabaseState) => void>()
  readonly #handles: DexieHandle[] = []
  /** Abandoned handles whose native open request has not finished yet. */
  readonly #abandoned = new Set<DexieHandle>()

  constructor(options: ManagedDatabaseOptions) {
    // Library databases are created only with a capability (A3 PLAN.md §4.2).
    assertCreationAllowed(options.name, options.mode, options.capability)
    this.#capability = options.capability
    this.name = options.name
    this.#schema = options.schema
    this.#mode = options.mode
    this.#deps = options.deps
    this.#timers = options.timers ?? defaultTimers
    this.#rerunIntervalMs = options.rerunIntervalMs ?? 10_000
    this.#maxAutoReruns = options.maxAutoReruns ?? 3
    this.nativeVersion = nativeVersionOf(options.schema)
  }

  get state(): DatabaseState {
    return this.#state
  }

  /** The published Dexie instance, only while the state is `open`. */
  get db(): Dexie | null {
    return this.#state === 'open' ? (this.#handle?.db ?? null) : null
  }

  /** Native opens across every handle this database has created (for tests). */
  get nativeOpenCount(): number {
    return this.#handles.reduce((sum, handle) => sum + handle.guard.nativeOpenCount, 0)
  }

  /** Unused permits still alive (diagnostics: always 0 once an attempt settles). */
  get activePermitCount(): number {
    return this.#handles.filter((handle) => handle.guard.hasActivePermit).length
  }

  subscribe(listener: (state: DatabaseState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Runs the protocol (launch, Try again). Concurrent and re-entrant calls share one attempt. */
  open(): Promise<DatabaseState> {
    // Suspended pages stay closed until `resume()` (PR Council Round 2).
    if (this.#disposed || this.#suspended) return Promise.resolve(this.#state)
    if (this.#attempt !== null) return this.#attempt
    if (this.#state === 'open' && this.#handle !== null) return Promise.resolve(this.#state)
    this.#cancelRerun()
    this.#autoReruns = 0
    return this.#run('explicit')
  }

  /** Persisted pagehide: close on purpose and stay closed until `resume()`. */
  suspend(): void {
    if (this.#disposed) return
    this.#suspended = true
    this.#invalidate()
    this.#setState('suspended')
  }

  /** Persisted pageshow: re-run the protocol from a fresh probe. */
  resume(): void {
    if (!this.#suspended || this.#disposed) return
    this.#suspended = false
    void this.open()
  }

  /** App-initiated close; nothing reopens afterwards. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#invalidate()
    this.#listeners.clear()
  }

  /**
   * A reader found the published database unusable (for example, a read failed while
   * it was open). Close it and report a storage error with Try again, rather than
   * leaving the app on "checking".
   */
  markUnavailable(): void {
    if (this.#disposed || this.#suspended) return
    this.#invalidate()
    this.#setState('unavailable')
  }

  /** Stales every in-flight attempt: its late results are closed, never published. */
  #invalidate(): void {
    this.#epoch += 1
    this.#attempt = null
    this.#cancelRerun()
    const inFlight = this.#openInFlight
    this.#openInFlight = null
    if (inFlight !== null) {
      inFlight.guard.abandon()
      this.#closeOnPurpose(inFlight)
      this.#holdUntilSettled(inFlight)
    }
    this.#discardPublished()
  }

  /**
   * An abandoned native open stays in the browser's queue until it finishes. While it
   * waits on another connection, a newer attempt (queued behind it) reports `blocked`
   * rather than `opening` (PR Council Round 2).
   */
  #holdUntilSettled(handle: DexieHandle): void {
    this.#abandoned.add(handle)
    void handle.guard.settled.then(() => {
      this.#abandoned.delete(handle)
    })
  }

  #waitingOnBlockedOpen(): boolean {
    for (const handle of this.#abandoned) if (handle.guard.blocked) return true
    return false
  }

  #run(origin: AttemptOrigin): Promise<DatabaseState> {
    const epoch = this.#epoch
    const attempt: Promise<DatabaseState> = serialized(this.#deps.indexedDB, this.name, () =>
      this.#protocol(origin, epoch),
    ).finally(() => {
      if (this.#attempt === attempt) this.#attempt = null
    })
    this.#attempt = attempt
    if (this.#waitingOnBlockedOpen()) this.#setState('blocked')
    return attempt
  }

  async #protocol(origin: AttemptOrigin, epoch: number): Promise<DatabaseState> {
    if (epoch !== this.#epoch) return this.#state
    // The probe is issued now, but listeners hear about it only after a yield, when
    // `#attempt` is set: a subscriber that calls `open()` joins this attempt.
    const probing = probeDatabase(this.#deps.indexedDB, this.name)
    await Promise.resolve()
    if (epoch !== this.#epoch) return this.#state
    if (this.#state !== 'reconnecting') this.#setState('opening')
    this.#discardPublished()

    const probe = await probing
    if (epoch !== this.#epoch) return this.#state
    if (probe.kind === 'unavailable') return this.#settle('unavailable', origin)
    if (probe.kind === 'present' && probe.nativeVersion > this.nativeVersion) {
      return this.#settle('newer-version', origin)
    }
    if (probe.kind === 'missing' && this.#mode === 'open-existing') {
      return this.#settle('absent', origin)
    }

    const handle = createDexie(this.name, this.#schema, this.#mode, this.#deps, this.#capability)
    this.#handles.push(handle)
    const flags = this.#attach(handle, epoch)
    const permit = handle.guard.grant()
    this.#openInFlight = handle
    let failure: { readonly error: unknown } | null = null
    try {
      await handle.db.open()
    } catch (error: unknown) {
      failure = { error }
    } finally {
      permit.revoke()
      if (this.#openInFlight === handle) this.#openInFlight = null
    }

    if (epoch !== this.#epoch) {
      // Suspended, disposed or superseded while opening: never publish late results,
      // and keep this database's queue until the browser has finished the request.
      handle.guard.abandon()
      this.#closeOnPurpose(handle)
      await handle.guard.settled
      return this.#state
    }
    if (failure === null && flags.lost) failure = { error: new Error('closed before publication') }
    if (failure !== null) {
      this.#closeOnPurpose(handle)
      const recheck = await probeDatabase(this.#deps.indexedDB, this.name)
      if (epoch !== this.#epoch) return this.#state
      const state = classifyOpenFailure(
        errorNames(failure.error),
        recheck,
        this.nativeVersion,
        this.#mode,
      )
      return this.#settle(state, origin)
    }
    this.#handle = handle
    this.#autoReruns = 0
    return this.#settle('open', origin)
  }

  #settle(state: DatabaseState, origin: AttemptOrigin): DatabaseState {
    if (this.#disposed) return state
    if (state === 'unavailable' && origin === 'auto' && this.#autoReruns < this.#maxAutoReruns) {
      this.#setState('reconnecting')
      this.#scheduleRerun()
      return 'reconnecting'
    }
    this.#setState(state)
    return state
  }

  #attach(handle: DexieHandle, epoch: number): HandleFlags {
    const flags: HandleFlags = { closingByApp: false, lost: false }
    this.#flags.set(handle, flags)
    const { db } = handle
    const current = (): boolean => epoch === this.#epoch && !this.#disposed

    db.on('blocked', () => {
      if (this.#disposed || this.#suspended) return
      const ownAttempt = current() && this.#openInFlight === handle
      // An abandoned open that blocks a newer, queued attempt (PR Council Round 2).
      const blocksNewer = this.#abandoned.has(handle) && this.#attempt !== null
      if (ownAttempt || blocksNewer) this.#setState('blocked')
    })

    db.on('versionchange', (event: IDBVersionChangeEvent) => {
      this.#closeOnPurpose(handle)
      if (this.#handle !== handle) {
        // Not published (still opening, or already replaced): the protocol decides.
        flags.lost = true
      } else if (current()) {
        this.#handle = null
        if (event.newVersion === null) {
          // Deleted elsewhere (for example, site data cleared): re-run once.
          void this.open()
        } else {
          this.#setState('closed-by-newer-version')
        }
      }
      // Returning false stops Dexie's default handler, which would allow a reopen.
      return false
    })

    db.on('close', () => {
      if (this.#openInFlight === handle) return // cleanup after a failing open
      if (flags.closingByApp) {
        flags.closingByApp = false
        return
      }
      if (this.#handle !== handle) {
        flags.lost = true
        return
      }
      if (!current() || this.#suspended) return
      this.#handle = null
      this.#setState('reconnecting')
      this.#scheduleRerun()
    })

    return flags
  }

  #scheduleRerun(): void {
    if (this.#rerunTimer !== null) return // recovery triggers coalesce
    if (this.#autoReruns >= this.#maxAutoReruns) {
      this.#setState('unavailable')
      return
    }
    const delay = this.#autoReruns === 0 ? 0 : this.#rerunIntervalMs
    this.#autoReruns += 1
    this.#rerunTimer = this.#timers.setTimeout(() => {
      this.#rerunTimer = null
      if (this.#disposed || this.#suspended) return
      if (this.#attempt !== null) return
      void this.#run('auto')
    }, delay)
  }

  #cancelRerun(): void {
    if (this.#rerunTimer !== null) {
      this.#timers.clearTimeout(this.#rerunTimer)
      this.#rerunTimer = null
    }
  }

  #discardPublished(): void {
    const published = this.#handle
    this.#handle = null
    if (published !== null) this.#closeOnPurpose(published)
  }

  #closeOnPurpose(handle: DexieHandle): void {
    const flags = this.#flags.get(handle)
    if (flags !== undefined) flags.closingByApp = true
    handle.db.close({ disableAutoOpen: true })
    if (flags !== undefined) flags.closingByApp = false
  }

  #setState(state: DatabaseState): void {
    if (this.#state === state) return
    this.#state = state
    for (const listener of this.#listeners) listener(state)
  }
}

/** Collects error names along Dexie's `inner` chain and the standard `cause` chain. */
export function errorNames(error: unknown): Set<string> {
  const names = new Set<string>()
  let current: unknown = error
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const { name, inner, cause } = current as { name?: unknown; inner?: unknown; cause?: unknown }
    if (typeof name === 'string') names.add(name)
    current = inner ?? cause
  }
  return names
}
