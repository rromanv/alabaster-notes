import { Dexie } from 'dexie'

import { LIBRARY_DB_PREFIX } from './names'
import { declareSchema, nativeVersionOf, type SchemaVersion } from './schema/types'
import { trackLibraryWrites } from './write-generation'

/**
 * The only place a Dexie instance is created (PLAN.md §5.3 step 1, §17 A4).
 *
 * Each instance talks to IndexedDB through a guarded factory:
 * - `open(name, version)` first requires the single expected native version, then a
 *   live one-time permit. Dexie's unversioned VersionError retry, its `+1` schema
 *   patch and its InvalidStateError reopen therefore reject without touching storage.
 * - `deleteDatabase` always throws on guarded Dexie handles; explicit user-confirmed removal
 *   of one library database is confined strictly to `src/client/db/delete-library.ts` (C2 AUTH-06).
 * - `databases` and `cmp` pass through.
 */

// The app handles persisted pagehide/pageshow itself (db/page-lifecycle.ts), so
// Dexie must not close and reopen connections around the back/forward cache.
Dexie.disableBfCache = true

export type OpenMode = 'create-or-open' | 'open-existing'

export interface IndexedDbDeps {
  readonly indexedDB: IDBFactory
  readonly IDBKeyRange: typeof IDBKeyRange
}

export class UnpermittedOpen extends Error {
  override readonly name = 'UnpermittedOpen'
}

export class StaleOpenRejected extends Error {
  override readonly name = 'StaleOpenRejected'
}

export class DeletionForbidden extends Error {
  override readonly name = 'DeletionForbidden'
}

export class AbsentOnOpen extends Error {
  override readonly name = 'AbsentOnOpen'
}

/** The installed stores, keys or indexes differ from this build's declaration. */
export class SchemaMismatch extends Error {
  override readonly name = 'SchemaMismatch'
}

/** Create mode was requested for a library database outside a test. */
export class CreationForbidden extends Error {
  override readonly name = 'CreationForbidden'
}

export interface OpenPermit {
  /** Ends the permit whether or not an open consumed it. Safe to call twice. */
  revoke(): void
}

export interface GuardedFactory {
  readonly factory: IDBFactory
  /** Grants one native open. Granting again revokes any earlier permit. */
  grant(): OpenPermit
  /**
   * Abandons this guard's native open, for an attempt that suspend or dispose made
   * stale: any permit is revoked, a pending upgrade is aborted (nothing is created
   * or upgraded), and a connection that opens late is closed at once.
   */
  abandon(): void
  /** True while a granted permit is still unused (diagnostics: none may outlive an attempt). */
  readonly hasActivePermit: boolean
  /** Native opens that reached the real factory (for tests and diagnostics). */
  readonly nativeOpenCount: number
  /**
   * Settles when the issued native open request finishes (success or error), at once
   * if none was issued. Dexie's promise can reject earlier (a close cancels it), while
   * the browser still holds the request in its queue (PR Council Round 2).
   */
  readonly settled: Promise<void>
  /** The issued native open is waiting on another connection to close. */
  readonly blocked: boolean
}

export function createGuardedFactory(real: IDBFactory, expectedVersion: number): GuardedFactory {
  let current: { active: boolean } | null = null
  let issued: IDBOpenDBRequest | null = null
  let nativeOpens = 0
  let settled: Promise<void> = Promise.resolve()
  let blocked = false

  const factory: IDBFactory = {
    open(name: string, version?: number): IDBOpenDBRequest {
      if (version !== expectedVersion) {
        throw new StaleOpenRejected(
          `Refused to open "${name}" at native version ${String(version)}; this build opens only ${expectedVersion}.`,
        )
      }
      const permit = current
      if (permit === null || !permit.active) {
        throw new UnpermittedOpen(`Refused to open "${name}" outside the opening protocol.`)
      }
      permit.active = false
      nativeOpens += 1
      const request = real.open(name, version)
      issued = request
      settled = new Promise((resolve) => {
        const done = (): void => {
          blocked = false
          resolve()
        }
        request.addEventListener('success', done)
        request.addEventListener('error', done)
        request.addEventListener('blocked', () => {
          blocked = true
        })
      })
      return request
    },
    deleteDatabase(name: string): IDBOpenDBRequest {
      throw new DeletionForbidden(`Refused to delete "${name}"; databases are never deleted.`)
    },
    databases(): Promise<IDBDatabaseInfo[]> {
      return real.databases()
    },
    cmp(first: unknown, second: unknown): number {
      return real.cmp(first, second)
    },
  }

  return {
    factory,
    grant(): OpenPermit {
      if (current !== null) current.active = false
      const permit = { active: true }
      current = permit
      return {
        revoke(): void {
          permit.active = false
          if (current === permit) current = null
        },
      }
    },
    abandon(): void {
      if (current !== null) current.active = false
      const request = issued
      if (request === null) return
      if (request.readyState === 'pending') {
        // Listeners added now run after Dexie's own handlers, so an upgrade it starts
        // is rolled back (a new database is never created) and a late connection closes.
        request.addEventListener('upgradeneeded', () => {
          try {
            request.transaction?.abort()
          } catch {
            // Already finished.
          }
        })
        request.addEventListener('success', () => {
          request.result.close()
        })
        return
      }
      // Done: an upgrade may still be running, or the open has finished.
      try {
        request.transaction?.abort()
      } catch {
        // No upgrade in progress.
      }
      try {
        if (request.error === null) request.result.close()
      } catch {
        // The open failed; there is no connection to close.
      }
    },
    get hasActivePermit(): boolean {
      return current?.active === true
    },
    get nativeOpenCount(): number {
      return nativeOpens
    },
    get settled(): Promise<void> {
      return settled
    },
    get blocked(): boolean {
      return blocked
    },
  }
}

export interface DexieHandle {
  readonly db: Dexie
  readonly nativeVersion: number
  readonly guard: GuardedFactory
}

/**
 * Test-only capability: library databases are created by the enrollment commit, or by
 * tests (A1 PLAN.md §17 A5). Lint bans this name anywhere else in `src/`.
 */
export const TEST_LIBRARY_CREATION: unique symbol = Symbol('alabaster.test-library-creation')

/**
 * Runtime capability: only the enrollment commit (db/bootstrap-commit.ts) creates a library
 * database, after the whole snapshot validated (A3 PLAN.md §4.2). Lint confines this name to
 * src/client/db/{factory,open,bootstrap-commit}.ts.
 */
export const BOOTSTRAP_LIBRARY_CREATION: unique symbol = Symbol(
  'alabaster.bootstrap-library-creation',
)

export type LibraryCreationCapability =
  typeof TEST_LIBRARY_CREATION | typeof BOOTSTRAP_LIBRARY_CREATION

/** Refuses create mode for library databases unless the caller holds a creation capability. */
export function assertCreationAllowed(
  name: string,
  mode: OpenMode,
  capability?: LibraryCreationCapability,
): void {
  if (
    mode === 'create-or-open' &&
    name.startsWith(LIBRARY_DB_PREFIX) &&
    capability !== TEST_LIBRARY_CREATION &&
    capability !== BOOTSTRAP_LIBRARY_CREATION
  ) {
    throw new CreationForbidden(
      `"${name}" is a library database; only the enrollment commit creates one.`,
    )
  }
}

/**
 * Creates an unopened Dexie handle (`autoOpen: false`). In `open-existing` mode a
 * throwing `populate` aborts any creation inside the native version-change
 * transaction, so neither an explicit open nor a retry can create the database.
 */
export function createDexie(
  name: string,
  schema: readonly SchemaVersion[],
  mode: OpenMode,
  deps: IndexedDbDeps,
  capability?: LibraryCreationCapability,
): DexieHandle {
  assertCreationAllowed(name, mode, capability)
  const nativeVersion = nativeVersionOf(schema)
  const guard = createGuardedFactory(deps.indexedDB, nativeVersion)
  const db = new Dexie(name, {
    indexedDB: guard.factory,
    IDBKeyRange: deps.IDBKeyRange,
    autoOpen: false,
  })
  declareSchema(db, schema)
  trackLibraryWrites(db)
  // Taken before any open: Dexie adapts its runtime schema to the native one while
  // opening (for example, an index's name), so the check compares against this.
  const declared = declaredTables(db)

  if (mode === 'open-existing') {
    db.on('populate', () => {
      throw new AbsentOnOpen(`"${name}" does not exist, and open-existing never creates it.`)
    })
  }

  // Sticky: re-checked on every open, before any app query runs. Dexie verifies an
  // installed schema only when it has stores, so an empty or mismatched database at
  // the right version would otherwise be published as open.
  db.on(
    'ready',
    (vipDb) => {
      const installed = vipDb.backendDB().version
      if (installed !== nativeVersion) {
        throw new StaleOpenRejected(
          `"${name}" opened at native version ${installed}; expected ${nativeVersion}.`,
        )
      }
      verifyNativeSchema(vipDb, declared)
    },
    true,
  )

  return { db, nativeVersion, guard }
}

function sameKeyPath(
  native: string | string[] | null,
  declared: string | readonly string[] | undefined,
): boolean {
  const expected = declared ?? null
  if (Array.isArray(native) || Array.isArray(expected)) {
    return (
      Array.isArray(native) &&
      Array.isArray(expected) &&
      native.length === expected.length &&
      native.every((part, index) => part === expected[index])
    )
  }
  return native === expected
}

/**
 * The native schema must be exactly the declared one: the same stores, primary keys
 * and indexes, and nothing more. An undeclared store or index (for example, an extra
 * unique index) would add a constraint this build does not know about (PR Council
 * Round 2). A future additive version has a higher native version, and the probe
 * reports it as `newer-version` before any open.
 */
interface DeclaredIndex {
  readonly name: string
  readonly keyPath: string | readonly string[] | undefined
  readonly unique: boolean
  readonly multi: boolean
}

interface DeclaredTable {
  readonly name: string
  readonly keyPath: string | readonly string[] | undefined
  readonly auto: boolean
  readonly indexes: readonly DeclaredIndex[]
}

function copyKeyPath(
  keyPath: string | string[] | undefined,
): string | readonly string[] | undefined {
  return Array.isArray(keyPath) ? [...keyPath] : keyPath
}

/** A copy of the declared stores, keys and indexes, immune to Dexie's later changes. */
function declaredTables(db: Dexie): readonly DeclaredTable[] {
  return db.tables.map((table) => ({
    name: table.name,
    keyPath: copyKeyPath(table.schema.primKey.keyPath),
    auto: Boolean(table.schema.primKey.auto),
    indexes: table.schema.indexes.map((index) => ({
      name: index.name,
      keyPath: copyKeyPath(index.keyPath),
      unique: Boolean(index.unique),
      multi: Boolean(index.multi),
    })),
  }))
}

function verifyNativeSchema(db: Dexie, declared: readonly DeclaredTable[]): void {
  const native = db.backendDB()
  const names = declared.map((table) => table.name)
  for (const name of names) {
    if (!native.objectStoreNames.contains(name)) {
      throw new SchemaMismatch(`"${db.name}" has no "${name}" store.`)
    }
  }
  if (native.objectStoreNames.length !== names.length) {
    throw new SchemaMismatch(`"${db.name}" has stores this build does not declare.`)
  }
  if (names.length === 0) return
  const tx = native.transaction(names, 'readonly')
  for (const table of declared) {
    const store = tx.objectStore(table.name)
    const { indexes } = table
    if (!sameKeyPath(store.keyPath, table.keyPath) || store.autoIncrement !== table.auto) {
      throw new SchemaMismatch(`"${db.name}.${table.name}" has a different primary key.`)
    }
    if (store.indexNames.length !== indexes.length) {
      throw new SchemaMismatch(
        `"${db.name}.${table.name}" has indexes this build does not declare.`,
      )
    }
    for (const index of indexes) {
      if (!store.indexNames.contains(index.name)) {
        throw new SchemaMismatch(`"${db.name}.${table.name}" has no "${index.name}" index.`)
      }
      const nativeIndex = store.index(index.name)
      if (
        !sameKeyPath(nativeIndex.keyPath, index.keyPath) ||
        nativeIndex.unique !== index.unique ||
        nativeIndex.multiEntry !== index.multi
      ) {
        throw new SchemaMismatch(`"${db.name}.${table.name}" index "${index.name}" differs.`)
      }
    }
  }
}
