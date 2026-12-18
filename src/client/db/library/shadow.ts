import { referencesOf, V2VersionSchema, type V2Version } from '../../../shared/api/sync-v2'
import type { ReplicaOwner } from './replica-meta'

export function shadowRow(owner: ReplicaOwner, version: V2Version) {
  return {
    id: version.fact.id,
    seq: version.fact.seq,
    parents: referencesOf(version.fact.type, version.body).map((link) => link.id),
    version,
    libraryId: owner.libraryId,
    owner: owner.userId,
    epoch: owner.epoch,
    deviceId: owner.deviceId,
    enrolledAt: owner.enrolledAt,
    deviceRegisteredAt: owner.deviceRegisteredAt,
    incarnation: owner.incarnation,
  }
}

export type Shadow = ReturnType<typeof shadowRow>

/** Check the enrollment before inspecting the version, then verify both indexes. */
export function shadowVersion(row: Shadow | undefined, owner: ReplicaOwner) {
  if (
    !row ||
    'userId' in row ||
    row.libraryId !== owner.libraryId ||
    row.owner !== owner.userId ||
    row.epoch !== owner.epoch ||
    row.deviceId !== owner.deviceId ||
    row.enrolledAt !== owner.enrolledAt ||
    row.deviceRegisteredAt !== owner.deviceRegisteredAt ||
    row.incarnation !== owner.incarnation
  )
    return null
  const parsed = V2VersionSchema.safeParse(row.version)
  if (!parsed.success || row.id !== parsed.data.fact.id || row.seq !== parsed.data.fact.seq)
    return null
  const refs = referencesOf(parsed.data.fact.type, parsed.data.body)
  if (
    !Array.isArray(row.parents) ||
    row.parents.length !== refs.length ||
    refs.some(({ id }, index) => row.parents[index] !== id)
  )
    return null
  return parsed.data
}
