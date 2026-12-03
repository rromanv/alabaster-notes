import type { Dexie } from 'dexie'

import { createDexie, type DexieHandle, type IndexedDbDeps, type OpenMode } from './factory'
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
}

type AttemptOrigin = 'explicit' | 'auto'

interface HandleFlags {
  /** The next close event was started by the app. Consumed by one close. */
  closingByApp: boolean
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

  #state: DatabaseState = 'opening'
  #handle: DexieHandle | null = null
  #openInFlight: DexieHandle | null = null
  #attempt: Promise<DatabaseState> | null = null
  #rerunTimer: unknown = null
  #autoReruns = 0
  #suspended = false
  #disposed = false
  readonly #flags = new WeakMap<DexieHandle, HandleFlags>()
  readonly #listeners = new Set<(state: DatabaseState) => void>()
  readonly #handles: DexieHandle[] = []

  constructor(options: ManagedDatabaseOptions) {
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

  subscribe(listener: (state: DatabaseState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Runs the protocol (launch, Try again). Concurrent calls share one attempt. */
  open(): Promise<DatabaseState> {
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
    this.#cancelRerun()
    this.#discardPublished()
    this.#setState('suspended')
  }

  /** Persisted pageshow: re-run the protocol. */
  resume(): void {
    if (!this.#suspended || this.#disposed) return
    this.#suspended = false
    void this.open()
  }

  /** App-initiated close; nothing reopens afterwards. */
  dispose(): void {
    this.#disposed = true
    this.#cancelRerun()
    this.#discardPublished()
    this.#listeners.clear()
  }

  #run(origin: AttemptOrigin): Promise<DatabaseState> {
    const attempt = this.#protocol(origin).finally(() => {
      if (this.#attempt === attempt) this.#attempt = null
    })
    this.#attempt = attempt
    return attempt
  }

  async #protocol(origin: AttemptOrigin): Promise<DatabaseState> {
    if (this.#state !== 'reconnecting') this.#setState('opening')
    this.#discardPublished()

    const probe = await probeDatabase(this.#deps.indexedDB, this.name)
    if (probe.kind === 'unavailable') return this.#settle('unavailable', origin)
    if (probe.kind === 'present' && probe.nativeVersion > this.nativeVersion) {
      return this.#settle('newer-version', origin)
    }
    if (probe.kind === 'missing' && this.#mode === 'open-existing') {
      return this.#settle('absent', origin)
    }

    const handle = createDexie(this.name, this.#schema, this.#mode, this.#deps)
    this.#handles.push(handle)
    this.#attach(handle)
    const permit = handle.guard.grant()
    this.#openInFlight = handle
    try {
      await handle.db.open()
    } catch (error: unknown) {
      this.#closeOnPurpose(handle)
      return this.#settle(await this.#classifyFailure(error), origin)
    } finally {
      permit.revoke()
      this.#openInFlight = null
    }

    if (this.#suspended || this.#disposed) {
      this.#closeOnPurpose(handle)
      return this.#state
    }
    this.#handle = handle
    this.#autoReruns = 0
    return this.#settle('open', origin)
  }

  async #classifyFailure(error: unknown): Promise<DatabaseState> {
    // Re-probe instead of trusting the error: a rejected same-version schema patch
    // and a genuinely newer database both surface as a refused native open.
    const probe = await probeDatabase(this.#deps.indexedDB, this.name)
    if (probe.kind === 'present' && probe.nativeVersion > this.nativeVersion) {
      return 'newer-version'
    }
    if (probe.kind === 'missing' && this.#mode === 'open-existing') return 'absent'
    if (errorNames(error).has('AbsentOnOpen')) return 'absent'
    return 'unavailable'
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

  #attach(handle: DexieHandle): void {
    const flags: HandleFlags = { closingByApp: false }
    this.#flags.set(handle, flags)
    const { db } = handle

    db.on('blocked', () => {
      if (this.#openInFlight === handle) this.#setState('blocked')
    })

    db.on('versionchange', (event: IDBVersionChangeEvent) => {
      this.#closeOnPurpose(handle)
      if (this.#handle === handle) this.#handle = null
      if (event.newVersion === null) {
        // Deleted elsewhere (for example, site data cleared): re-run once.
        void this.open()
      } else {
        this.#setState('closed-by-newer-version')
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
      if (this.#handle !== handle || this.#suspended || this.#disposed) return
      this.#handle = null
      this.#setState('reconnecting')
      this.#scheduleRerun()
    })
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
