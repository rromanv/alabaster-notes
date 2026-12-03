import type { Dexie } from 'dexie'

import type { IndexedDbDeps } from './factory'
import { DEVICE_DB_NAME } from './names'
import { ManagedDatabase, type ManagedDatabaseOptions } from './open'
import { activeUserIdRecord, deviceTables } from './records'
import { DEVICE_SCHEMA } from './schema/device'

export type DeviceRegistryOptions = Omit<
  ManagedDatabaseOptions,
  'name' | 'schema' | 'mode' | 'deps'
>

/** The device registry is the only database A1 opens at runtime (create-or-open). */
export function createDeviceRegistry(
  deps: IndexedDbDeps,
  options: DeviceRegistryOptions = {},
): ManagedDatabase {
  return new ManagedDatabase({
    ...options,
    name: DEVICE_DB_NAME,
    schema: DEVICE_SCHEMA,
    mode: 'create-or-open',
    deps,
  })
}

/**
 * A1 cannot verify a library, so a recorded active user only means "incomplete";
 * A3 replaces this with the verified owner, profile and bootstrap read.
 * Invalid stored state counts as absent and is never rewritten.
 */
export async function readLibraryStatus(db: Dexie): Promise<'absent' | 'incomplete'> {
  const raw: unknown = await deviceTables(db).deviceState.get('activeUserId')
  const parsed = activeUserIdRecord.safeParse(raw)
  if (!parsed.success || parsed.data.userId === null) return 'absent'
  return 'incomplete'
}
