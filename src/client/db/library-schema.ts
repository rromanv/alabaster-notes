import type { IndexedDbDeps } from './factory'
import { libraryDbName } from './names'
import { ManagedDatabase, type ManagedDatabaseOptions } from './open'
import { LIBRARY_SCHEMA, FRESH_LIBRARY_SCHEMA } from './schema/library'

export { LIBRARY_SCHEMA }

export type LibraryDatabaseOptions = Omit<
  ManagedDatabaseOptions,
  'name' | 'schema' | 'mode' | 'deps'
>

/**
 * An open-existing handle for one library database (tests in A1; runtime in A3).
 * It can never create the database: a missing library reads `absent`.
 */
export function openExistingLibrary(
  libraryId: string,
  deps: IndexedDbDeps,
  options: LibraryDatabaseOptions = {},
  fresh = false,
): ManagedDatabase {
  return new ManagedDatabase({
    ...options,
    name: libraryDbName(libraryId),
    schema: fresh ? FRESH_LIBRARY_SCHEMA : LIBRARY_SCHEMA,
    mode: 'open-existing',
    deps,
  })
}
