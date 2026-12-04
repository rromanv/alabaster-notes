import type { IndexedDbDeps } from './factory'
import { DEVICE_DB_NAME } from './names'
import { ManagedDatabase, type ManagedDatabaseOptions } from './open'
import { DEVICE_SCHEMA } from './schema/device'

export type DeviceRegistryOptions = Omit<
  ManagedDatabaseOptions,
  'name' | 'schema' | 'mode' | 'deps'
>

/**
 * The device registry, opened create-or-open at launch. Profiles and the active pointer are read
 * and written through db/profiles.ts (A3 PLAN.md §4.2).
 */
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
