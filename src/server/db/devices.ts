import { and, eq, sql } from 'drizzle-orm'

import type { DeviceRegisterRequest } from '../../shared/api/devices'
import { d1, type Db } from './client'
import { devices } from './schema'

export interface RegisteredDevice {
  readonly id: string
  readonly label: string
  readonly registeredAt: number
}

/**
 * Registers or updates one of the user's devices (A3 PLAN.md §3.2). Idempotent: a repeat with the
 * same label writes nothing, so a device costs one write at enrollment. The user ID always comes
 * from authentication.
 */
export async function registerDevice(
  db: Db,
  userId: string,
  request: DeviceRegisterRequest,
  now: number,
): Promise<RegisteredDevice> {
  await d1(() =>
    db.run(sql`
      INSERT INTO devices (user_id, id, label, created_at, updated_at)
      VALUES (${userId}, ${request.deviceId}, ${request.label}, ${now}, ${now})
      ON CONFLICT (user_id, id) DO UPDATE
        SET label = excluded.label, updated_at = excluded.updated_at
        WHERE devices.label <> excluded.label
    `),
  )
  const rows = await d1(() =>
    db
      .select({ id: devices.id, label: devices.label, registeredAt: devices.createdAt })
      .from(devices)
      .where(and(eq(devices.userId, userId), eq(devices.id, request.deviceId)))
      .limit(1),
  )
  const row = rows[0]
  // The row was just written in this request; its absence means the database misbehaved.
  if (row === undefined) throw new Error('Device row missing after registration.')
  return row
}
