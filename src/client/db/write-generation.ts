import type { DBCoreTransaction, Dexie } from 'dexie'
import { z } from 'zod'

import { LIBRARY_DB_PREFIX } from './names'
import { libraryTables } from './records'

export const GENERATION = 'writeGeneration'
const generation = z.strictObject({
  key: z.literal(GENERATION),
  libraryId: z.string(),
  value: z.strictObject({ incarnation: z.uuid(), sequence: z.number().int().nonnegative() }),
})
export type WriteGeneration = z.infer<typeof generation>['value']

export async function readGeneration(db: Dexie): Promise<WriteGeneration | null> {
  const row = generation.safeParse(await libraryTables(db).meta.get(GENERATION))
  return row.success && LIBRARY_DB_PREFIX + row.data.libraryId === db.name ? row.data.value : null
}

export function sameGeneration(left: WriteGeneration | null, right: WriteGeneration): boolean {
  return left?.incarnation === right.incarnation && left.sequence === right.sequence
}

/** Include the stamp in every library write transaction, even a single-table preference write.
 * Bump once on first mutation, never on a read-only visit to a read/write transaction. Native
 * transaction rollback also rolls back the stamp. Only fresh enrollment initializes it. */
export function trackLibraryWrites(db: Dexie): void {
  if (!db.name.startsWith(LIBRARY_DB_PREFIX) || !db.tables.some((table) => table.name === 'meta'))
    return
  db.use({
    stack: 'dbcore',
    name: 'library-generation',
    level: 0,
    create(core) {
      const started = new WeakMap<DBCoreTransaction, Promise<void>>()
      const bump = (trans: DBCoreTransaction) => {
        const meta = core.table('meta')
        // Stay in Dexie's promise zone, including for modify()/update() cursor callbacks.
        return meta.get({ trans, key: GENERATION }).then((raw: unknown) => {
          if (raw === undefined) return
          const row = generation.parse(raw)
          if (
            LIBRARY_DB_PREFIX + row.libraryId !== db.name ||
            row.value.sequence >= Number.MAX_SAFE_INTEGER
          )
            throw new Error('Invalid write generation')
          row.value.sequence++
          return meta.mutate({ trans, type: 'put', values: [row] }).then((result) => {
            if (result.numFailures) throw new Error('Write generation unavailable')
          })
        })
      }
      return {
        ...core,
        transaction(stores, mode, options) {
          return core.transaction(
            mode === 'readwrite' && !stores.includes('meta') ? [...stores, 'meta'] : stores,
            mode,
            options,
          )
        },
        table(name) {
          const table = core.table(name)
          return {
            ...table,
            mutate(request) {
              const { trans } = request
              let change = started.get(trans)
              if (!change) {
                change = bump(trans)
                started.set(trans, change)
              }
              return change.then(
                () => table.mutate(request),
                (error: unknown) => {
                  trans.abort()
                  throw error
                },
              )
            },
          }
        },
      }
    },
  })
}
