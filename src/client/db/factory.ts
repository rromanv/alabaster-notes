import { Dexie } from 'dexie'

import { declareSchema, nativeVersionOf, type SchemaVersion } from './schema/types'

/**
 * The only place a Dexie instance is created (PLAN.md §5.3 step 1, §17 A4).
 *
 * Each instance talks to IndexedDB through a guarded factory:
 * - `open(name, version)` first requires the single expected native version, then a
 *   live one-time permit. Dexie's unversioned VersionError retry, its `+1` schema
 *   patch and its InvalidStateError reopen therefore reject without touching storage.
 * - `deleteDatabase` always throws.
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

export interface OpenPermit {
  /** Ends the permit whether or not an open consumed it. Safe to call twice. */
  revoke(): void
}

export interface GuardedFactory {
  readonly factory: IDBFactory
  /** Grants one native open. Granting again revokes any earlier permit. */
  grant(): OpenPermit
  /** Native opens that reached the real factory (for tests and diagnostics). */
  readonly nativeOpenCount: number
}

export function createGuardedFactory(real: IDBFactory, expectedVersion: number): GuardedFactory {
  let current: { active: boolean } | null = null
  let nativeOpens = 0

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
      return real.open(name, version)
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
    get nativeOpenCount(): number {
      return nativeOpens
    },
  }
}

export interface DexieHandle {
  readonly db: Dexie
  readonly nativeVersion: number
  readonly guard: GuardedFactory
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
): DexieHandle {
  const nativeVersion = nativeVersionOf(schema)
  const guard = createGuardedFactory(deps.indexedDB, nativeVersion)
  const db = new Dexie(name, {
    indexedDB: guard.factory,
    IDBKeyRange: deps.IDBKeyRange,
    autoOpen: false,
  })
  declareSchema(db, schema)

  if (mode === 'open-existing') {
    db.on('populate', () => {
      throw new AbsentOnOpen(`"${name}" does not exist, and open-existing never creates it.`)
    })
  }

  // Sticky: re-checked on every open, before any app query runs.
  db.on(
    'ready',
    (vipDb) => {
      const installed = vipDb.backendDB().version
      if (installed !== nativeVersion) {
        throw new StaleOpenRejected(
          `"${name}" opened at native version ${installed}; expected ${nativeVersion}.`,
        )
      }
    },
    true,
  )

  return { db, nativeVersion, guard }
}
