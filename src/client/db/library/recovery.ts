import { canonicalJson, encodedSize } from '../../../shared/lossless-json'
import { shadowVersion, type Shadow } from './shadow'
import { pinState } from './pin-state'
import { readGeneration, sameGeneration, type WriteGeneration } from '../write-generation'
import { ACCOUNT_LOCK } from './access'
import {
  appendCommand,
  isReplica,
  outputIsolation,
  replicaOwner,
  type ReplicaOwner,
  type SurvivorPin,
  type Resolution,
} from './commands'
import {
  copyAvailable,
  decisionCommand,
  decisionPairs,
  decisionPreimages,
  reviewedCut,
  reviewToken,
} from './decisions'
import type { ResolveConflictInput } from './sync-operations'
import type { WriteDeps } from './operations'
import { entityKey, ownsRecord } from './ownership'
import { bodyOf, localRevOf, TABLE_OF, type RecordOfType } from './records'
import { checkIdentity, failureOf, type WriteResult } from './writes'

type Connection = Awaited<ReturnType<typeof checkIdentity>>
interface Binding {
  db: Connection
  registry: Connection
  owner: ReplicaOwner
  generation: WriteGeneration
}

/** Only legacy recovery supports browsers without Web Locks. Inspecting a pin and
 * ordinary offline editing do not require permission to release protection. */
export async function commitRecovery(
  { access, session }: WriteDeps,
  commit: (db: Connection) => Promise<WriteResult<void>>,
): Promise<WriteResult<void>> {
  const locks = access.locks
  const handle = access.library()
  const connection = handle?.db
  const registry = access.registry()
  const work = async (): Promise<WriteResult<void>> => {
    const db = await checkIdentity(access, session)
    if (!locks && isReplica(db)) return { kind: 'failed' }
    if (access.library() !== handle || db !== connection || access.registry() !== registry)
      return { kind: 'changed' }
    return commit(db)
  }
  return locks ? locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work) : work()
}

export function resolveReviewedConflict(
  deps: WriteDeps,
  input: ResolveConflictInput,
  now: number,
  legacy: (db: Connection) => Promise<WriteResult<void>>,
) {
  return commitRecovery(deps, (db) =>
    isReplica(db) ? queueDecision(db, deps, input, now) : legacy(db),
  )
}

/** No side is withdrawn at choice time. The normal journal owns dispatch and uncertain retries. */
async function queueDecision(
  db: Connection,
  deps: WriteDeps,
  input: ResolveConflictInput,
  now: number,
): Promise<WriteResult<void>> {
  const choice = input.choice === 'restore-mine' ? 'save-as-new' : input.choice
  const registry = deps.access.registry()
  const handle = deps.access.library()
  return db.transaction('rw', db.tables, async (): Promise<WriteResult<void>> => {
    const owner = await replicaOwner(db, deps.session)
    if (!input.expectedDependentToken || input.expectedDependentToken !== (await reviewToken(db)))
      return { kind: 'changed' }
    const isolated = await outputIsolation(db, owner)
    const pair = (await decisionPairs(db, owner, isolated)).find(
      (item) => item.conflict.id === input.conflictId,
    )
    if (
      !pair ||
      input.expectedLocalDeleted !== (pair.local.deletedAt !== null) ||
      input.expectedLocalRev !== localRevOf(pair.local) ||
      input.expectedRemoteRevision !== pair.remote.fact.revision ||
      (choice === 'save-as-new' &&
        (!pair.copyAllowed ||
          (input.choice === 'restore-mine') !== (pair.remote.fact.state === 'tombstone')))
    )
      return { kind: 'changed' }
    const { local, remote, original, origin, alternatives } = pair
    const resolution: Resolution = {
      choice,
      local,
      remote,
      original,
      origin,
      ...(pair.saves.length ? { saves: pair.saves } : {}),
      alternatives,
      supersedes: pair.supersedes,
      endpoints: pair.endpoints,
      ...(remote.fact.type === 'arrangement' && choice === 'save-as-new'
        ? {
            copySuffix: input.copySuffix,
            childrenThrough: (await reviewedCut(db, owner)) ?? undefined,
          }
        : {}),
    }
    const copyId = choice === 'save-as-new' ? crypto.randomUUID() : undefined
    const command = decisionCommand(resolution, crypto.randomUUID(), copyId)
    if (
      !command ||
      (copyId && !(await copyAvailable(db, owner, command))) ||
      !registry ||
      deps.access.registry() !== registry ||
      deps.access.library() !== handle ||
      handle?.db !== db
    )
      return { kind: 'changed' }
    await appendCommand(
      db,
      owner,
      command,
      decisionPreimages(resolution, command),
      {},
      now,
      resolution,
    )
    return { kind: 'ok', value: undefined }
  })
}

export interface PinReview {
  readonly scope: SurvivorPin['scope']
  readonly createdAt: number
  readonly versions: readonly Pick<SurvivorPin['versions'][number], 'type' | 'body' | 'updatedAt'>[]
  readonly diverged: boolean
  readonly bodyBytes: number
}

const pinReviews = new WeakMap<PinReview, Binding & { pin: SurvivorPin; shown: string }>()

async function readPin(
  db: Connection,
  owner: ReplicaOwner,
  pin: SurvivorPin,
  isolated: Set<string>,
): Promise<PinReview | null> {
  if (pinState(pin, owner) !== 'protected') return null
  const versions: PinReview['versions'][number][] = []
  let bodyBytes = 0
  let diverged = false
  for (const version of pin.versions) {
    const { type, id, body, updatedAt } = version
    if (isolated.has(entityKey(type, id))) return null
    const current = await db.table<RecordOfType[typeof type], string>(TABLE_OF[type]).get(id)
    if (current && !ownsRecord(current, owner.libraryId)) return null
    const shadow = await db.table<Shadow, string>('shadow').get(id)
    if (shadow && shadowVersion(shadow, owner)?.fact.type !== type) return null
    const original = canonicalJson(body)
    bodyBytes += encodedSize(original)
    if (
      !current ||
      current.deletedAt !== null ||
      canonicalJson(bodyOf(type, current)) !== original ||
      (shadow && canonicalJson(shadow.version.body) !== original)
    )
      diverged = true
    versions.push({ type, updatedAt, body: structuredClone(body) })
  }
  return { scope: pin.scope, createdAt: pin.createdAt, versions, bodyBytes, diverged }
}

/** Bind an inspection to the connection and the whole committed generation, not just
 * the displayed label. Release never adopts an incoming version or retires a command. */
export async function inspectPins({ access, session }: WriteDeps): Promise<PinReview[]> {
  const registry = access.registry()
  const db = await checkIdentity(access, session)
  if (!registry || !isReplica(db)) throw new Error('Pin inspection unavailable')
  const reviews = await db.transaction('r', db.tables, async () => {
    const owner = await replicaOwner(db, session)
    const generation = await readGeneration(db)
    if (!generation) throw new Error('Pin inspection unavailable')
    const isolated = await outputIsolation(db, owner)
    const result: PinReview[] = []
    for (const pin of await db.table<SurvivorPin>('pins').toArray()) {
      if (pin.releasedAt !== undefined && pinState(pin, owner) === 'released') continue
      const review = await readPin(db, owner, pin, isolated)
      if (!review) throw new Error('Pin inspection unavailable')
      pinReviews.set(review, { db, registry, owner, generation, pin, shown: canonicalJson(review) })
      result.push(review)
    }
    return result
  })
  if ((await checkIdentity(access, session)) !== db || access.registry() !== registry)
    throw new Error('Pin inspection changed')
  return reviews
}

export async function releasePin(deps: WriteDeps, review: PinReview): Promise<WriteResult<void>> {
  const binding = pinReviews.get(review)
  if (!binding) return { kind: 'changed' }
  const { access, session } = deps
  const locks = access.locks
  if (!locks) return { kind: 'failed' }
  const work = async (): Promise<WriteResult<void>> => {
    const db = await checkIdentity(access, session)
    if (
      db !== binding.db ||
      access.registry() !== binding.registry ||
      canonicalJson(review) !== binding.shown
    )
      return { kind: 'changed' }
    return db.transaction('rw', db.tables, async (): Promise<WriteResult<void>> => {
      const owner = await replicaOwner(db, session)
      if (
        !sameGeneration(await readGeneration(db), binding.generation) ||
        canonicalJson(owner) !== canonicalJson(binding.owner)
      )
        return { kind: 'changed' }
      const pins = db.table<SurvivorPin, string>('pins')
      const pin = await pins.get(binding.pin.id)
      if (
        !pin ||
        canonicalJson(pin) !== canonicalJson(binding.pin) ||
        canonicalJson(await readPin(db, owner, pin, await outputIsolation(db, owner))) !==
          binding.shown ||
        access.registry() !== binding.registry ||
        access.library()?.db !== db
      )
        return { kind: 'changed' }
      const released = { ...pin, releasedAt: (deps.now ?? Date.now)() }
      if (pinState(released, owner) !== 'released') return { kind: 'failed' }
      await pins.put(released)
      return { kind: 'ok', value: undefined }
    })
  }
  try {
    return await locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work)
  } catch (error) {
    return failureOf(error)
  }
}
