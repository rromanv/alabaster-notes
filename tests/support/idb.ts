import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

import type { IndexedDbDeps } from '@/db/factory'
import type { Timers } from '@/db/open'

/**
 * Every database test gets a fresh fake-indexeddb factory (PLAN.md §12), wrapped
 * by the real guarded factory inside the code under test.
 */
export interface TestIndexedDb {
  readonly deps: IndexedDbDeps
  /** The unguarded factory, for raw fixture setup and inspection. */
  readonly raw: IDBFactory
  /** Every deleteDatabase call that reached the real factory. */
  readonly deleteCalls: string[]
  /** Every native open that reached the real factory: [name, version]. */
  readonly openCalls: (readonly [string, number | undefined])[]
}

export type FactoryOverrides = Partial<Pick<IDBFactory, 'open' | 'databases'>> & {
  /** Simulates a browser without `indexedDB.databases()`. */
  readonly withoutDatabases?: boolean
}

export function freshIndexedDb(
  overrides: (raw: IDBFactory) => FactoryOverrides = () => ({}),
): TestIndexedDb {
  const raw = new IDBFactory()
  const deleteCalls: string[] = []
  const openCalls: (readonly [string, number | undefined])[] = []
  const custom = overrides(raw)
  const counted: IDBFactory = {
    open(name: string, version?: number): IDBOpenDBRequest {
      openCalls.push([name, version])
      return (custom.open ?? ((n: string, v?: number) => raw.open(n, v)))(name, version)
    },
    deleteDatabase(name: string): IDBOpenDBRequest {
      deleteCalls.push(name)
      return raw.deleteDatabase(name)
    },
    databases(): Promise<IDBDatabaseInfo[]> {
      return (custom.databases ?? (() => raw.databases()))()
    },
    cmp(first: unknown, second: unknown): number {
      return raw.cmp(first, second)
    },
  }
  if (custom.withoutDatabases === true) {
    Object.defineProperty(counted, 'databases', { value: undefined })
  }
  return { deps: { indexedDB: counted, IDBKeyRange }, raw, deleteCalls, openCalls }
}

/** Opens a raw connection (no Dexie, no guard) for fixture setup. */
export function rawOpen(
  factory: IDBFactory,
  name: string,
  version?: number,
  upgrade?: (db: IDBDatabase, tx: IDBTransaction) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, version)
    request.onupgradeneeded = () => {
      const { transaction } = request
      if (upgrade !== undefined && transaction !== null) upgrade(request.result, transaction)
    }
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error('raw open failed'))
    }
  })
}

export function rawDelete(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name)
    request.onsuccess = () => {
      resolve()
    }
    request.onerror = () => {
      reject(request.error ?? new Error('raw delete failed'))
    }
  })
}

export interface NativeSnapshot {
  readonly version: number
  readonly stores: Record<string, { keyPath: string | string[] | null; indexes: string[] }>
}

/** Reads a database's native version and schema through a raw connection. */
export async function nativeSnapshot(factory: IDBFactory, name: string): Promise<NativeSnapshot> {
  const db = await rawOpen(factory, name)
  try {
    const stores: NativeSnapshot['stores'] = {}
    const storeNames = [...db.objectStoreNames]
    if (storeNames.length > 0) {
      const tx = db.transaction(storeNames, 'readonly')
      for (const storeName of storeNames) {
        const store = tx.objectStore(storeName)
        stores[storeName] = { keyPath: store.keyPath, indexes: [...store.indexNames].sort() }
      }
    }
    return { version: db.version, stores }
  } finally {
    db.close()
  }
}

export async function databaseNames(factory: IDBFactory): Promise<string[]> {
  return (await factory.databases()).map((info) => info.name ?? '').sort()
}

/** A manual scheduler for the bounded automatic re-run. */
export interface ManualTimers extends Timers {
  readonly pending: { readonly ms: number; readonly run: () => void }[]
  /** Runs the oldest pending callback; returns its delay. */
  runNext(): number
}

export function manualTimers(): ManualTimers {
  const pending: { id: number; ms: number; run: () => void }[] = []
  let nextId = 1
  return {
    pending,
    setTimeout(callback: () => void, ms: number): unknown {
      const id = nextId++
      pending.push({ id, ms, run: callback })
      return id
    },
    clearTimeout(handle: unknown): void {
      const index = pending.findIndex((entry) => entry.id === handle)
      if (index !== -1) pending.splice(index, 1)
    },
    runNext(): number {
      const next = pending.shift()
      if (next === undefined) throw new Error('No timer is pending.')
      next.run()
      return next.ms
    },
  }
}

/** Resolves once `read()` returns a value accepted by `done`, polling briefly. */
export async function eventually<T>(
  read: () => T,
  done: (value: T) => boolean,
  timeoutMs = 2_000,
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = read()
    if (done(value)) return value
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out; last value: ${JSON.stringify(value)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(reason: unknown): void
}

/** `Promise.withResolvers` for the ES2023 test target. */
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}
