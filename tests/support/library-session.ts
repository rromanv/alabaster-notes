import type { ValidatedItem } from '@/bootstrap/project'
import { projectItems } from '@/bootstrap/project'
import { commitBootstrap } from '@/db/bootstrap-commit'
import { createDeviceRegistry } from '@/db/device-db'
import type { LibraryAccess, LibrarySession, LockRequester } from '@/db/library/access'
import { openExistingLibrary } from '@/db/library-schema'
import type { ManagedDatabase } from '@/db/open'
import { activateProfile } from '@/db/profiles'

import type { SnapshotItem } from '../../src/shared/api/snapshot'
import { ENTITY_BODY_SCHEMAS } from '../../src/shared/entities'
import { ALICE, BOB, totalsOf, type Account } from './fake-api'
import { freshIndexedDb, type TestIndexedDb } from './idb'

/**
 * An enrolled library for B2 write tests: A3's real enrollment commit, a real device registry
 * with the profile active, and a `LibraryAccess` over both. Each `connection()` opens its own
 * handle, so two "tabs" can race on the same database.
 */
export interface EnrolledLibrary {
  readonly idb: TestIndexedDb
  readonly registry: ManagedDatabase
  readonly session: LibrarySession
  connection(locks?: LockRequester): Promise<{ access: LibraryAccess; handle: ManagedDatabase }>
  close(): void
}

function validated(items: readonly SnapshotItem[]): ValidatedItem[] {
  return items.map(
    (item) =>
      ({
        type: item.type,
        id: item.id,
        revision: item.revision,
        updatedAt: item.updatedAt,
        body: ENTITY_BODY_SCHEMAS[item.type].parse(JSON.parse(item.data)),
      }) as ValidatedItem,
  )
}

export async function profileFor(registry: ManagedDatabase, account: Account): Promise<void> {
  const db = registry.db
  if (db === null) throw new Error('registry closed')
  await activateProfile(db, {
    userId: account.id,
    libraryId: account.library,
    email: account.email,
    libraryName: 'Songbook',
    deviceId: '30000000-0000-4000-8000-000000000001',
    enrolledAt: 1,
    deviceRegisteredAt: 1,
    lastActiveAt: 1,
  })
}

export async function enrolledLibrary(
  items: readonly SnapshotItem[] = [],
  account: Account = ALICE,
  idb: TestIndexedDb = freshIndexedDb(),
): Promise<EnrolledLibrary> {
  const committed = await commitBootstrap(
    {
      libraryId: account.library,
      userId: account.id,
      cursor: '1',
      totals: totalsOf(items),
      records: projectItems(validated(items), account.library),
    },
    idb.deps,
    1,
  )
  if (committed.kind !== 'committed') throw new Error(`commit: ${committed.kind}`)
  const registry = createDeviceRegistry(idb.deps)
  if ((await registry.open()) !== 'open') throw new Error('registry')
  await profileFor(registry, account)
  const handles: ManagedDatabase[] = []
  return {
    idb,
    registry,
    session: { userId: account.id, libraryId: account.library },
    async connection(locks) {
      const handle = openExistingLibrary(account.library, idb.deps)
      handles.push(handle)
      if ((await handle.open()) !== 'open') throw new Error('library')
      return {
        handle,
        access: {
          library: () => handle,
          registry: () => registry.db,
          registryHandle: () => registry,
          ...(locks === undefined ? {} : { locks }),
        },
      }
    },
    close() {
      for (const handle of handles) handle.dispose()
      registry.dispose()
    },
  }
}

export { ALICE, BOB }
