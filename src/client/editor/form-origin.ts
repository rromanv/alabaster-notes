import type { FormInput } from '@/backup/forms'
import { isReplica, matchesReplica, replicaOwner, type ReplicaOwner } from '@/db/library/commands'
import type { WriteDeps } from '@/db/library/operations'
import { checkIdentity } from '@/db/library/writes'

export interface FormCapture {
  readonly owns: (current: WriteDeps, owner: ReplicaOwner) => Promise<boolean>
  readonly read: () => FormInput | null
}

/** Capture at load, not when the backup dialog opens. A reconnect can preserve the
 * session while replacing its database; a matching name alone isn't authority. */
export function formOrigin(deps: WriteDeps | null): FormCapture['owns'] | null {
  if (!deps) return null
  const { access, session } = deps
  const registry = access.registry()
  const handle = access.library()
  const db = handle?.db
  if (!registry || !handle || !db || !isReplica(db)) return null
  const current = () =>
    access.registry() === registry &&
    access.library() === handle &&
    handle.db === db &&
    db.isOpen() &&
    registry.isOpen()
  const origin = checkIdentity(access, session)
    .then(async (verified) => (verified === db && current() ? replicaOwner(db, session) : null))
    .catch(() => null)
  return async (next, owner) => {
    const saved = await origin
    return (
      !!saved &&
      next.session === session &&
      next.access === access &&
      current() &&
      matchesReplica(saved, owner)
    )
  }
}
