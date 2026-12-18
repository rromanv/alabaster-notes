import { referencesOf, validBody } from '../../../shared/api/sync-v2'
import { EntityTypeSchema } from '../../../shared/entities'
import { IdSchema } from '../../../shared/ids'
import { canonicalJson } from '../../../shared/lossless-json'
import type { ReplicaOwner, SurvivorPin } from './commands'
import { ownsRecord, sameOwner } from './ownership'

function timestamp(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
}

/** A populated release field by itself is never permission to drop a hold. Check
 * scope before inspecting version contents, then verify the saved endpoint set. */
export function pinState(
  pin: SurvivorPin,
  owner: ReplicaOwner,
): 'protected' | 'released' | 'unknown' {
  if (
    !ownsRecord(pin, owner.libraryId) ||
    !sameOwner(pin.owner, owner) ||
    canonicalJson(pin.owner) !== canonicalJson(owner) ||
    !IdSchema.safeParse(pin.id).success ||
    !['merge', 'replace'].includes(pin.scope) ||
    !timestamp(pin.createdAt) ||
    (pin.releasedAt !== undefined && !timestamp(pin.releasedAt)) ||
    !Array.isArray(pin.versions) ||
    !Array.isArray(pin.keys) ||
    pin.keys.length !== pin.versions.length ||
    new Set(pin.keys).size !== pin.keys.length
  )
    return 'unknown'
  const root = pin.versions[0]
  if (!root) return 'unknown'
  const needed = new Map([[root.id, root.type]])
  for (const [index, version] of pin.versions.entries()) {
    const { id, type, body, revision, updatedAt } = version
    if (
      !IdSchema.safeParse(id).success ||
      id !== pin.keys[index] ||
      needed.get(id) !== type ||
      !EntityTypeSchema.safeParse(type).success ||
      !timestamp(updatedAt) ||
      (revision !== null && (!Number.isSafeInteger(revision) || revision < 1)) ||
      !validBody(type, body)
    )
      return 'unknown'
    for (const ref of referencesOf(type, body)) {
      if (ref.optional && !pin.keys.includes(ref.id)) continue
      if (needed.has(ref.id) && needed.get(ref.id) !== ref.type) return 'unknown'
      needed.set(ref.id, ref.type)
    }
  }
  if (needed.size !== pin.versions.length) return 'unknown'
  return pin.releasedAt === undefined ? 'protected' : 'released'
}
