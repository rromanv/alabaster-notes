import { z } from 'zod'
import { CursorSchema } from '../../../shared/api/snapshot'
import { IdSchema } from '../../../shared/ids'
import { enrollmentSchema } from '../library-status'
import { sameOwner } from './ownership'

export const replicaSchema = enrollmentSchema.extend({
  userId: IdSchema,
  libraryId: IdSchema,
})
export type ReplicaOwner = z.infer<typeof replicaSchema>

export function matchesReplica(saved: ReplicaOwner, owner: ReplicaOwner) {
  return (
    sameOwner(saved, owner) &&
    saved.epoch === owner.epoch &&
    saved.deviceId === owner.deviceId &&
    saved.enrolledAt === owner.enrolledAt &&
    saved.deviceRegisteredAt === owner.deviceRegisteredAt &&
    saved.incarnation === owner.incarnation
  )
}

const time = z.number().int().nonnegative()
const syncSchema = z.strictObject({
  replica: replicaSchema,
  cursor: CursorSchema,
  lastSyncedAt: time.nullable(),
  lastAttemptAt: time.nullable(),
  nextRetryAt: time.nullable(),
  consecutiveFailures: time,
  resyncRequired: z.literal(false),
  discardedKeys: z.tuple([]),
  pullIncomplete: z.boolean(),
})

export function verifiedReplicaMeta(value: unknown, owner: ReplicaOwner) {
  const parsed = syncSchema.safeParse(value)
  if (!parsed.success || !matchesReplica(parsed.data.replica, owner)) return null
  return parsed.data
}
