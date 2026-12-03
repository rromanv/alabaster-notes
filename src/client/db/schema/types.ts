import type { Dexie, Transaction } from 'dexie'

/**
 * One schema version: its complete store map plus an optional data transform
 * (PLAN.md §5.2). Store maps use Dexie's syntax: the first entry is the primary key.
 */
export interface SchemaVersion {
  readonly version: number
  readonly stores: Readonly<Record<string, string>>
  readonly upgrade?: (tx: Transaction) => Promise<void> | void
}

export class SchemaHistoryError extends Error {
  override readonly name = 'SchemaHistoryError'
}

export function latestVersion(schema: readonly SchemaVersion[]): number {
  const last = schema.at(-1)
  if (last === undefined) throw new SchemaHistoryError('A schema needs at least one version.')
  return last.version
}

/** Dexie opens version N as native IndexedDB version N × 10. */
export function nativeVersionOf(schema: readonly SchemaVersion[]): number {
  return Math.round(latestVersion(schema) * 10)
}

/** Splits a Dexie store spec into its primary key and its index specs. */
export function parseStoreSpec(spec: string): { primaryKey: string; indexes: string[] } {
  const parts = spec
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  const [primaryKey, ...indexes] = parts
  if (primaryKey === undefined) throw new SchemaHistoryError('A store needs a primary key.')
  return { primaryKey, indexes }
}

/**
 * Enforces the forward-only, strictly additive rule: versions start at 1 and are
 * contiguous, no store is null or empty, and every version keeps every store,
 * primary key and index of the version before it.
 */
export function assertAdditiveHistory(schema: readonly SchemaVersion[]): void {
  schema.forEach((entry, index) => {
    if (entry.version !== index + 1) {
      throw new SchemaHistoryError(
        `Version ${entry.version} is out of sequence; expected ${index + 1}.`,
      )
    }
    for (const [store, spec] of Object.entries(entry.stores)) {
      // Dexie retires a store when it is declared as null; retirements are prohibited.
      if ((spec as string | null) === null || spec.trim().length === 0) {
        throw new SchemaHistoryError(`v${entry.version} removes store "${store}".`)
      }
    }
    const previous = index > 0 ? schema[index - 1] : undefined
    if (previous === undefined) return
    for (const [store, spec] of Object.entries(previous.stores)) {
      const next = entry.stores[store]
      if (next === undefined) {
        throw new SchemaHistoryError(`v${entry.version} drops store "${store}".`)
      }
      const before = parseStoreSpec(spec)
      const after = parseStoreSpec(next)
      if (before.primaryKey !== after.primaryKey) {
        throw new SchemaHistoryError(`v${entry.version} changes the primary key of "${store}".`)
      }
      for (const index of before.indexes) {
        if (!after.indexes.includes(index)) {
          throw new SchemaHistoryError(`v${entry.version} drops index "${index}" of "${store}".`)
        }
      }
    }
  })
}

/** Declares every version on a Dexie instance, in order. */
export function declareSchema(db: Dexie, schema: readonly SchemaVersion[]): void {
  assertAdditiveHistory(schema)
  for (const entry of schema) {
    const version = db.version(entry.version).stores({ ...entry.stores })
    if (entry.upgrade !== undefined) version.upgrade(entry.upgrade)
  }
}
