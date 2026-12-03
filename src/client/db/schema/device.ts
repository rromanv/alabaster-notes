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
