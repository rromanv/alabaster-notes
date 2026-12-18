import type { SchemaVersion } from './types'

/**
 * Device registry `alabaster-device` (PLAN.md §5.1). Opened at runtime in A1 in
 * create-or-open mode; A3 writes its records. Never stores tokens or credentials.
 */
export const DEVICE_SCHEMA: readonly SchemaVersion[] = [
  {
    version: 1,
    stores: {
      profiles: 'userId, &libraryId, lastActiveAt',
      deviceState: 'key',
    },
  },
]

export const FRESH_DEVICE_SCHEMA: readonly SchemaVersion[] = [
  ...DEVICE_SCHEMA,
  {
    version: 2,
    stores: { ...DEVICE_SCHEMA[0]?.stores, enrollmentPages: 'id, libraryId, [libraryId+after]' },
    upgrade() {
      throw new Error('Existing registry cannot enter a fresh installation')
    },
  },
]
