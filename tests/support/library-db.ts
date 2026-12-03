import type { Dexie } from 'dexie'

import { createDexie, TEST_LIBRARY_CREATION, type IndexedDbDeps } from '@/db/factory'
import { libraryDbName } from '@/db/names'
import { LIBRARY_SCHEMA } from '@/db/schema/library'
import type { SchemaVersion } from '@/db/schema/types'

/**
 * Test-only creation of library databases (PLAN.md §17 A5). Uses the factory's
 * create mode with the library declaration and the test-only creation capability;
 * `src/` holds neither (runtime-guarded and lint-enforced), because creation
 * belongs to A3.
 */
export async function createLibraryDbForTest(
  libraryId: string,
  deps: IndexedDbDeps,
  schema: readonly SchemaVersion[] = LIBRARY_SCHEMA,
): Promise<Dexie> {
  return openWithSchemaForTest(libraryDbName(libraryId), schema, deps)
}

/** Opens (creating if needed) any database at a test-only schema, through the guard. */
export async function openWithSchemaForTest(
  name: string,
  schema: readonly SchemaVersion[],
  deps: IndexedDbDeps,
): Promise<Dexie> {
  const handle = createDexie(name, schema, 'create-or-open', deps, TEST_LIBRARY_CREATION)
  const permit = handle.guard.grant()
  try {
    await handle.db.open()
  } finally {
    permit.revoke()
  }
  return handle.db
}
