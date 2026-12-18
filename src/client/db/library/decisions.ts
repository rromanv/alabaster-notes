import type { Dexie } from 'dexie'
import { z } from 'zod'

import { foldKey } from '@/bootstrap/project'
import {
  referencesOf,
  V2FactSchema,
  V2CommandSchema,
  V2ReceiptSchema,
  V2VersionSchema,
  validBody,
  type V2Command,
  type JournalCommand,
  type V2Fact,
  type V2Receipt,
  type V2Version,
} from '../../../shared/api/sync-v2'
import { ENTITY_BODY_SCHEMAS, ENTITY_TYPES, type EntityType } from '../../../shared/entities'
import { normalizeArrangementKey } from '../../../shared/charts-manifest'
import { canonicalJson } from '../../../shared/lossless-json'
import { libraryTables, type ConflictRecord } from '../records'
import { readGeneration } from '../write-generation'
import type {
  Alternative,
  Intent,
  Pending,
  ReplicaOwner,
  Resolution,
  SurvivorPin,
} from './commands'
import { entityKey, ownsEntry, ownsRecord } from './ownership'
import { arrangementCopyName } from './fit-name'
import { pinState } from './pin-state'
import { shadowVersion, type Shadow } from './shadow'
import { matchesReplica as belongs, verifiedReplicaMeta } from './replica-meta'
import { bodyOf, localRevOf, recordOf, TABLE_OF, touchRevOf, type RecordOfType } from './records'

const connections = new WeakMap<Dexie, string>()
const equal = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right)

/** A rendered choice cannot be replayed on a reopened connection, even when the
 * current local and remote revisions happen to match. Never send this token. */
export async function reviewToken(db: Dexie) {
  const stamp = await readGeneration(db)
  if (!stamp) return null
  const handle = connections.get(db) ?? crypto.randomUUID()
  connections.set(db, handle)
  return `${handle}:${stamp.incarnation}:${stamp.sequence}`
}

type Local = RecordOfType[EntityType]
interface Pair {
  conflict: ConflictRecord
  original: string
  origin: Resolution['origin']
  local: Local
  remote: V2Version
  alternatives: Alternative[]
  saves: string[]
  supersedes: string[]
  history: V2Version[]
  copyAllowed: boolean
  endpoints: Resolution['endpoints']
}

const choiceSchema = z.enum(['keep-mine', 'use-server', 'save-as-new', 'keep-deleted'])
const decisionShape = z.strictObject({
  origin: z.enum(['intent', 'held']),
  original: z.uuidv4(),
  saves: z.array(z.uuidv4()).nonempty().optional(),
  choice: choiceSchema,
  supersedes: z.array(z.uuidv4()),
  local: z.looseObject({ id: z.uuid(), libraryId: z.uuid() }),
  remote: V2VersionSchema,
  endpoints: z
    .array(
      z.union([
        z.strictObject({
          local: z.looseObject({ id: z.uuid(), libraryId: z.uuid() }),
          remote: V2VersionSchema,
        }),
        z.strictObject({
          local: z.null(),
          remote: z.strictObject({ fact: V2FactSchema, body: z.null() }),
        }),
      ]),
    )
    .max(3),
  copySuffix: z.string().min(1).max(32).optional(),
  childrenThrough: z.number().int().positive().optional(),
  alternatives: z
    .array(
      z.looseObject({
        id: z.uuid(),
        libraryId: z.uuid(),
        entityId: z.uuid(),
        owner: z.looseObject({ userId: z.uuid() }),
      }),
    )
    .min(1),
})

export function decisionPreimages(
  resolution: Resolution,
  command: JournalCommand,
): Intent['before'] {
  const before: Intent['before'] = [resolution, ...resolution.endpoints].map(
    ({ local, remote }) => ({
      target: { id: remote.fact.id, type: remote.fact.type },
      body: local ? bodyOf(remote.fact.type, local) : null,
      deleted: local?.deletedAt != null,
      updatedAt: local?.updatedAt ?? null,
    }),
  )
  const copy = command.members[0]
  if (resolution.choice === 'save-as-new' && copy)
    before.push({
      target: { id: copy.id, type: copy.type },
      body: null,
      deleted: false,
      updatedAt: null,
    })
  return before
}

/** IndexedDB data is untrusted on every path, including the inert backup writer. */
export function validDecision(
  owner: ReplicaOwner,
  resolution: Resolution,
  command: JournalCommand,
  before: Intent['before'],
) {
  if (!decisionShape.safeParse(resolution).success || !V2CommandSchema.safeParse(command).success)
    return false
  const { original, local, remote, alternatives, supersedes } = resolution
  if (
    (remote.fact.type === 'arrangement' && resolution.choice === 'save-as-new') !==
      (resolution.copySuffix !== undefined) ||
    (resolution.childrenThrough !== undefined) !== (resolution.copySuffix !== undefined)
  )
    return false
  for (const endpoint of resolution.endpoints) {
    const { fact, body } = endpoint.remote
    if (!endpoint.local) {
      if (
        fact.type !== 'arrangement' ||
        fact.state !== 'absent' ||
        resolution.origin !== 'intent' ||
        !alternatives.some(
          (item) =>
            item.opId === original &&
            item.entityId === fact.id &&
            item.fact &&
            equal(item.fact, fact),
        )
      )
        return false
      continue
    }
    if (
      !ownsRecord(endpoint.local, owner.libraryId) ||
      endpoint.local.deletedAt !== null ||
      fact.state !== 'live' ||
      fact.id !== endpoint.local.id ||
      fact.revision !== endpoint.local.revision ||
      !equal(body, bodyOf(fact.type, endpoint.local))
    )
      return false
  }
  if (
    original === command.opId ||
    new Set(supersedes).size !== supersedes.length ||
    supersedes.some((id) => id === original || id === command.opId) ||
    !ownsRecord(local, owner.libraryId) ||
    alternatives.some(
      (item) => !belongs(item.owner, owner) || !ownsRecord(item, owner.libraryId),
    ) ||
    !alternatives.some((item) =>
      resolution.origin === 'intent'
        ? item.opId === original && item.entityId === local.id && item.reason === 'REVISION'
        : item.id === original &&
          item.reason === 'incoming' &&
          item.entityId === local.id &&
          item.prior?.fact.id === local.id &&
          item.prior.fact.revision === local.revision &&
          equal(item.prior.body, bodyOf(remote.fact.type, local)),
    ) ||
    !alternatives.some(
      (item) =>
        (item.fact && equal(item.fact, remote.fact)) ||
        (item.version && equal(item.version, remote)),
    )
  )
    return false
  return (
    Array.isArray(before) &&
    equal(decisionPreimages(resolution, command), before) &&
    equal(decisionCommand(resolution, command.opId, command.members[0]?.id), command)
  )
}

async function unoccupied(db: Dexie, id: string, opId?: string) {
  if (
    (await db.table('shadow').get(id)) ||
    (await db.table('pins').where('keys').equals(id).count()) ||
    (await db
      .table<Pending>('commands')
      .where('keys')
      .equals(id)
      .filter((row) => row.opId !== opId)
      .count())
  )
    return false
  for (const name of Object.values(TABLE_OF)) if (await db.table(name).get(id)) return false
  return true
}

export async function reviewedCut(db: Dexie, owner: ReplicaOwner) {
  const { meta } = libraryTables(db)
  const row = await meta.get('sync')
  if (!row || !ownsRecord(row, owner.libraryId) || (await meta.get('replica-progress'))) return null
  const sync = verifiedReplicaMeta(row.value, owner)
  return sync ? Number(sync.cursor) : null
}

/** A held sibling can have a different name in the materialized server graph.
 * Neither that name nor a local sibling's name is free for a generated copy. */
export async function copyAvailable(
  db: Dexie,
  owner: ReplicaOwner,
  command: JournalCommand,
  queued = false,
) {
  const member = command.members[0]
  if (
    member?.op !== 'put' ||
    member.base !== null ||
    !(await unoccupied(db, member.id, queued ? command.opId : undefined))
  )
    return false
  if (member.type !== 'arrangement') return true
  const { songId, name } = member.body
  const cursor = await reviewedCut(db, owner)
  if (
    typeof songId !== 'string' ||
    typeof name !== 'string' ||
    !command.childrenThrough ||
    !cursor ||
    cursor < command.childrenThrough
  )
    return false
  const ahead = await db
    .table<Intent>('intents')
    .where('acceptedSeq')
    .above(cursor)
    .distinct()
    .toArray()
  for (const intent of ahead) if (intent.keys.includes(songId)) return false
  const key = normalizeArrangementKey(name)
  const siblings = await libraryTables(db).arrangements.where('songId').equals(songId).toArray()
  for (const row of siblings) {
    if (
      !ownsRecord(row, owner.libraryId) ||
      typeof row.name !== 'string' ||
      (row.deletedAt === null && normalizeArrangementKey(row.name) === key)
    )
      return false
  }
  const reserved = (version: V2Version) =>
    version.fact.type === 'arrangement' &&
    version.body?.songId === songId &&
    (typeof version.body.name !== 'string' || normalizeArrangementKey(version.body.name) === key)
  const shadow = await db.table<Shadow>('shadow').where('parents').equals(songId).toArray()
  for (const row of shadow) {
    const version = shadowVersion(row, owner)
    if (!version || version.body?.songId !== songId || reserved(version)) return false
  }
  // Moves and deletions can remove the only indexed shadow reference. Held
  // preimages still own their names until a separate explicit disposition.
  const alternatives = await db
    .table<Alternative>('alternatives')
    .where('version.body.songId')
    .equals(songId)
    .or('prior.body.songId')
    .equals(songId)
    .distinct()
    .toArray()
  for (const item of alternatives) {
    if (
      !ownsRecord(item, owner.libraryId) ||
      !belongs(item.owner, owner) ||
      item.reason !== 'incoming'
    )
      return false
    for (const stored of [item.version, item.prior]) {
      if (!stored) continue
      const version = V2VersionSchema.safeParse(stored)
      if (!version.success || version.data.fact.id !== item.entityId || reserved(version.data))
        return false
    }
  }
  return true
}

/** Rejected choices remain immutable. Only a new, conditionally accepted choice
 * may retire them, and only after the whole rejection chain has been reviewed. */
type Source = { origin: 'intent'; row: Pending } | { origin: 'held'; row: Alternative }

// Only an unattempted, linear chain of source edits on this exact chart can
// join its rejected head. The original wire command and every intent stay intact.
async function chartSaves(db: Dexie, owner: ReplicaOwner, head: Pending, related: Pending[]) {
  const first = head.command.members[0]
  if (first?.type !== 'arrangement' || first.op !== 'put') return null
  let body = first.body
  let previous = head
  const saves: string[] = []
  for (const row of related.slice(1)) {
    if (row.resolution) break
    const command = V2CommandSchema.safeParse(row.command).data
    const member = command?.members[0]
    const intent = await db.table<Intent, string>('intents').get(row.opId)
    const mirror = row.rows[0]
    const prior = intent?.before[0]
    if (
      !command ||
      !intent ||
      !belongs(row, owner) ||
      !belongs(intent, owner) ||
      !row.ordinal ||
      row.status !== 'queued' ||
      row.rejected ||
      intent.outcome ||
      intent.resolution ||
      command.opId !== row.opId ||
      !equal(intent.desired, command) ||
      !equal(row.command, command) ||
      !equal(row.keys, head.keys) ||
      !equal(intent.keys, head.keys) ||
      !equal(command.guards, head.command.guards) ||
      !equal(row.predecessors, [previous.opId]) ||
      !equal(intent.predecessors, row.predecessors) ||
      !equal(intent.parents, Object.fromEntries(head.keys.map((key) => [key, previous.opId]))) ||
      command.members.length !== 1 ||
      member?.op !== 'put' ||
      member.type !== first.type ||
      member.id !== first.id ||
      member.base !== first.base ||
      !equal({ ...body, source: member.body.source }, member.body) ||
      intent.before.length !== 2 ||
      prior?.target.id !== first.id ||
      prior.target.type !== first.type ||
      prior.deleted ||
      !equal(prior.body, body) ||
      prior.updatedAt !== previous.rows[0]?.createdAt ||
      row.rows.length !== 1 ||
      !mirror?.seq ||
      !ownsEntry(mirror, owner) ||
      mirror.entityId !== first.id ||
      mirror.entityType !== first.type ||
      mirror.baseRevision !== first.base ||
      mirror.status !== 'pending' ||
      mirror.attempts !== 0 ||
      mirror.createdAt !== intent.createdAt ||
      !equal(mirror.mutation, { op: 'put', body: member.body })
    )
      return null
    saves.push(row.opId)
    previous = row
    body = member.body
  }
  return { saves, body }
}

async function rejectedAttempts(
  db: Dexie,
  owner: ReplicaOwner,
  source: Source,
  id: string,
  related: Pending[],
  endpoints: Resolution['endpoints'],
  decision?: Pending,
) {
  const original = source.origin === 'intent' ? source.row : null
  const sourceId = source.origin === 'intent' ? source.row.opId : source.row.id
  if (
    (original && related[0]?.opId !== original.opId) ||
    (decision && related.at(-1)?.opId !== decision.opId)
  )
    return null
  const tail =
    original && related[1] && !related[1].resolution
      ? await chartSaves(db, owner, original, related)
      : null
  const saves = tail?.saves ?? []
  const attempts = related.slice((original ? 1 : 0) + saves.length, decision ? -1 : undefined)
  const supersedes: string[] = []
  const expected = new Map<string, V2Fact[]>()
  const keys = new Set([id, ...endpoints.map((item) => item.remote.fact.id)])
  for (const attempt of original ? [original, ...attempts] : attempts) {
    if (
      !belongs(attempt, owner) ||
      attempt.status !== 'blocked' ||
      !attempt.ordinal ||
      attempt.predecessors.length ||
      !attempt.rejected
    )
      return null
    const intent = await db.table<Intent, string>('intents').get(attempt.opId)
    if (
      !intent ||
      !belongs(intent, owner) ||
      !equal(intent, attempt.rejected) ||
      !equal(intent.keys, attempt.keys) ||
      !equal(intent.resolution ?? null, attempt.resolution ?? null) ||
      intent.desired.opId !== attempt.opId
    )
      return null
    const outcome = V2ReceiptSchema.safeParse(intent.outcome)
    if (
      !outcome.success ||
      outcome.data.status !== 'conflict' ||
      outcome.data.reason !== 'REVISION' ||
      outcome.data.opId !== attempt.opId
    )
      return null
    const { members, guards } = attempt.command
    if (
      members.length !== attempt.rows.length ||
      members.length !== outcome.data.members.length ||
      guards.length !== outcome.data.guards.length ||
      !equal(
        [...members, ...guards].map((item) => item.id),
        attempt.keys,
      )
    )
      return null
    const facts = [...outcome.data.members, ...outcome.data.guards]
    if (
      [...members, ...guards].some(
        (entry, index) => entry.id !== facts[index]?.id || entry.type !== facts[index].type,
      )
    )
      return null
    expected.set(attempt.opId, facts)
    if (attempt.opId === original?.opId) {
      if (
        endpoints.length &&
        (!equal(intent.desired, attempt.command) || intent.predecessors.length)
      )
        return null
      continue
    }
    const previous = attempt.resolution
    if (
      !previous ||
      previous.original !== sourceId ||
      previous.origin !== source.origin ||
      !equal(previous.saves ?? [], saves) ||
      !equal(previous.supersedes, supersedes) ||
      !validDecision(owner, previous, attempt.command, intent.before) ||
      !equal(intent.desired, attempt.command) ||
      id !== previous.local.id
    )
      return null
    const member = members[0]
    // A sibling edit can reject a copy without advancing either guarded
    // revision. Require a newer complete cut before offering another choice.
    if (
      previous.childrenThrough !== undefined &&
      ((await reviewedCut(db, owner)) ?? 0) <= previous.childrenThrough
    )
      return null
    if (member && member.id !== previous.local.id) {
      if (
        outcome.data.members[0]?.state !== 'absent' ||
        !(await unoccupied(db, member.id, attempt.opId))
      )
        return null
      keys.add(member.id)
    }
    supersedes.push(attempt.opId)
  }
  const physical = [...keys].flatMap((key) => ENTITY_TYPES.map((kind) => [kind, key]))
  const { outbox, conflicts } = libraryTables(db)
  if (
    await conflicts
      .where('[entityType+entityId]')
      .anyOf(physical)
      .filter((row) => row.status === 'open')
      .count()
  )
    return null
  const rows = await outbox.where('[entityType+entityId]').anyOf(physical).toArray()
  const mirrors = related.flatMap((row) => row.rows).filter((row) => keys.has(row.entityId))
  if (
    rows.length !== mirrors.length ||
    rows.some((row) => !ownsEntry(row, owner)) ||
    mirrors.some(
      (row) => !row.seq || !ownsEntry(row, owner) || !rows.some((actual) => equal(actual, row)),
    )
  )
    return null
  for (const attempt of attempts) {
    const member = attempt.command.members[0]
    const row = attempt.rows[0]
    if (
      member &&
      (!row ||
        row.entityId !== member.id ||
        row.entityType !== member.type ||
        row.baseRevision !== member.base ||
        row.status !== 'in-flight' ||
        row.attempts < 1 ||
        !equal(
          row.mutation,
          member.op === 'put' ? { op: 'put', body: member.body } : { op: member.op },
        ))
    )
      return null
  }
  const alternatives = await db
    .table<Alternative>('alternatives')
    .where('entityId')
    .anyOf([...keys])
    .toArray()
  const versions: V2Version[] = []
  const facts: V2Fact[] = []
  for (const item of alternatives) {
    if (!ownsRecord(item, owner.libraryId) || !belongs(item.owner, owner)) return null
    if (item.reason === 'incoming') {
      const parsed = V2VersionSchema.safeParse(item.version)
      if (
        !parsed.success ||
        parsed.data.size !== 1 ||
        item.entityId !== id ||
        parsed.data.fact.id !== item.entityId
      )
        return null
      versions.push(parsed.data)
    } else {
      if (item.reason !== 'REVISION' || !item.opId || !item.fact || item.fact.id !== item.entityId)
        return null
      const list = expected.get(item.opId)
      const index = list?.findIndex((fact) => equal(fact, item.fact)) ?? -1
      if (!list || index < 0) return null
      list.splice(index, 1)
      if (item.entityId === id) facts.push(item.fact)
    }
  }
  if ([...expected.values()].some((list) => list.length)) return null
  for (const attempt of attempts) {
    const previous = attempt.resolution
    if (
      !previous ||
      previous.alternatives.some((item) => !alternatives.some((stored) => equal(item, stored)))
    )
      return null
  }
  return { alternatives, supersedes, versions, facts, saves, latest: tail?.body }
}

async function hasChildren(db: Dexie, type: EntityType, id: string) {
  const tables = libraryTables(db)
  if (await db.table('shadow').where('parents').equals(id).count()) return true
  if (type === 'setlist')
    return !!(await tables.setlistEntries.where('setlistId').equals(id).count())
  if (type === 'song')
    return !!(
      (await tables.arrangements.where('songId').equals(id).count()) ||
      (await tables.songTags.where('songId').equals(id).count())
    )
  if (type === 'tag') return !!(await tables.songTags.where('tagId').equals(id).count())
  if (type === 'arrangement')
    return !!(await tables.setlistEntries.where('arrangementId').equals(id).count())
  if (type === 'setlistEntry') return false
  return true
}

/** Only the note may differ. Moving an entry or changing its target requires
 * reviewing the whole ordered component rather than a single note. */
function sameEntryBasis(left: Record<string, unknown>, right: Record<string, unknown>) {
  return equal({ ...left, notes: null }, { ...right, notes: null })
}

async function reviewedEndpoint(
  db: Dexie,
  owner: ReplicaOwner,
  target: { type: EntityType; id: string; optional: boolean },
  related: Pending[],
  indirect: boolean,
  source: Source,
) {
  const { id, type } = target
  const local = await db.table<Local, string>(TABLE_OF[type]).get(id)
  const stored = await db.table<Shadow, string>('shadow').get(id)
  let endpoint: Resolution['endpoints'][number]
  if (
    !local &&
    !stored &&
    target.optional &&
    type === 'arrangement' &&
    source.origin === 'intent'
  ) {
    // Only a server fact for this exact guard establishes absence. Neither an
    // empty store nor an absent preimage alone can authorize a missing link.
    const fact = source.row.rejected?.outcome?.guards.find((item) => item.id === id)
    if (fact?.type !== type || fact.state !== 'absent' || !V2FactSchema.safeParse(fact).success)
      return null
    endpoint = { local: null, remote: { fact, body: null } }
  } else {
    if (
      !local ||
      !ownsRecord(local, owner.libraryId) ||
      local.deletedAt !== null ||
      !local.revision
    )
      return null
    const remote = shadowVersion(stored, owner)
    if (
      !remote ||
      remote.fact.type !== type ||
      remote.fact.id !== id ||
      remote.fact.state !== 'live' ||
      remote.fact.revision !== local.revision ||
      !equal(bodyOf(type, local), remote.body)
    )
      return null
    endpoint = { local, remote }
  }
  const guard = { id, type, base: endpoint.remote.fact.revision }
  // The original notes edit guards only direct references. The review also
  // guards the arrangement's song, including every subsequent correction.
  const expected = indirect ? related.filter((row) => row.resolution) : related
  const linked = await db.table<Pending>('commands').where('keys').equals(id).toArray()
  if (
    !equal(
      linked.map((row) => row.opId),
      expected.map((row) => row.opId),
    )
  )
    return null
  for (const kind of ENTITY_TYPES)
    if (kind !== type && (await db.table(TABLE_OF[kind]).get(id))) return null
  if (
    await db
      .table<SurvivorPin>('pins')
      .where('keys')
      .equals(id)
      .filter((pin) => pinState(pin, owner) !== 'released')
      .count()
  )
    return null
  for (const item of expected) {
    if (!belongs(item, owner) || !item.command.guards.some((check) => equal(check, guard)))
      return null
    const intent = await db.table<Intent, string>('intents').get(item.opId)
    if (!intent || !belongs(intent, owner)) return null
    const before = intent.before.find((row) => row.target.id === id)
    if (
      !before ||
      before.target.type !== type ||
      before.deleted ||
      (!endpoint.local && before.updatedAt !== null) ||
      !equal(before.body, endpoint.remote.body)
    )
      return null
  }
  return endpoint
}

function localSource(source: Source, owner: ReplicaOwner) {
  if (source.origin === 'held') {
    const item = source.row
    if (
      !belongs(item.owner, owner) ||
      !ownsRecord(item, owner.libraryId) ||
      item.reason !== 'incoming'
    )
      return null
    const prior = V2VersionSchema.safeParse(item.prior)
    if (!prior.success || !prior.data.body || item.entityId !== prior.data.fact.id) return null
    const { id, type, revision: base, updatedAt } = prior.data.fact
    return {
      id,
      type,
      base,
      body: prior.data.body,
      deleted: false,
      createdAt: updatedAt,
      original: item.id,
    }
  }
  const original = source.row
  if (
    !belongs(original, owner) ||
    original.status !== 'blocked' ||
    original.resolution ||
    !original.ordinal
  )
    return null
  const command = V2CommandSchema.safeParse(original.command)
  const member = command.data?.members[0]
  if (
    !command.success ||
    !member ||
    member.op === 'retain' ||
    command.data.opId !== original.opId ||
    command.data.guards.length !==
      (member.type === 'arrangement' ? 1 : member.type === 'setlistEntry' ? 2 : 0) ||
    original.keys.length !== 1 + command.data.guards.length ||
    command.data.members.length !== 1 ||
    original.keys[0] !== member.id
  )
    return null
  const { id, type, base } = member
  const row = original.rows[0]
  if (
    original.rows.length !== 1 ||
    !row?.seq ||
    !ownsEntry(row, owner) ||
    row.entityId !== id ||
    row.entityType !== type ||
    row.baseRevision !== member.base ||
    !equal(
      row.mutation,
      member.op === 'put' ? { op: 'put', body: member.body } : { op: 'delete' },
    ) ||
    row.attempts < 1 ||
    row.status !== 'in-flight'
  )
    return null
  const intent = original.rejected
  if (!intent || !belongs(intent, owner)) return null
  const body =
    member.op === 'put'
      ? member.body
      : intent.before.find(
          (before) => before.target.id === id && before.target.type === type && !before.deleted,
        )?.body
  return {
    id,
    type,
    base,
    body,
    deleted: member.op === 'delete',
    createdAt: intent.createdAt,
    original: original.opId,
  }
}

/** A held version without a rejected command can only be compared against the
 * exact live preimage from the first held change, never an inferred local edit. */
async function readPair(
  db: Dexie,
  owner: ReplicaOwner,
  source: Source,
  decision?: Pending,
): Promise<Pair | null> {
  const basis = localSource(source, owner)
  if (!basis || basis.createdAt === null) return null
  const { id, type, base, body, deleted: localDeleted, original } = basis
  let localBody = body
  if (type === 'songTag' || !localBody || !validBody(type, localBody)) return null
  if (
    (await db.table('staged').count()) ||
    (await db
      .table<SurvivorPin>('pins')
      .where('keys')
      .equals(id)
      .filter((pin) => pinState(pin, owner) !== 'released')
      .count())
  )
    return null
  const related = await db.table<Pending>('commands').where('keys').equals(id).toArray()
  const endpoints: Resolution['endpoints'] = []
  const refs = referencesOf(type, localBody)
  const direct = refs.length
  for (const [index, ref] of refs.entries()) {
    if (ref.id === id || endpoints.some((item) => item.remote.fact.id === ref.id)) return null
    const endpoint = await reviewedEndpoint(db, owner, ref, related, index >= direct, source)
    if (!endpoint) return null
    endpoints.push(endpoint)
    refs.push(...referencesOf(ref.type, endpoint.remote.body))
  }
  const chain = await rejectedAttempts(db, owner, source, id, related, endpoints, decision)
  if (!chain) return null
  const { alternatives, supersedes, versions, facts } = chain
  localBody = chain.latest ?? localBody
  for (const endpoint of endpoints)
    if (
      alternatives.some(
        (item) =>
          item.entityId === endpoint.remote.fact.id &&
          (!item.fact || !equal(item.fact, endpoint.remote.fact)),
      )
    )
      return null
  const evidence = alternatives.find((item) =>
    source.origin === 'intent'
      ? item.opId === original && item.entityId === id && item.reason === 'REVISION'
      : item.id === original && item.reason === 'incoming',
  )
  if (!evidence) return null
  const remote = shadowVersion(await db.table<Shadow, string>('shadow').get(id), owner)
  if (!remote) return null
  versions.sort((left, right) => (left.fact.seq ?? 0) - (right.fact.seq ?? 0))
  if (
    source.origin === 'held' &&
    (!versions[0] ||
      !equal(evidence.version ?? null, versions[0]) ||
      !evidence.prior ||
      evidence.prior.fact.type !== type ||
      evidence.prior.firstSeq !== remote.firstSeq ||
      (base ?? 0) + 1 !== versions[0].fact.revision ||
      (evidence.prior.fact.seq ?? 0) >= (versions[0].fact.seq ?? 0))
  )
    return null
  if (
    (versions.length && !equal(versions.at(-1), remote)) ||
    facts.some(
      (fact) => !equal(fact, remote.fact) && !versions.some((version) => equal(version.fact, fact)),
    )
  )
    return null
  for (const [index, version] of versions.entries()) {
    const prior = versions[index - 1]
    if (
      version.fact.type !== type ||
      version.firstSeq !== remote.firstSeq ||
      (prior &&
        ((prior.fact.revision ?? 0) + 1 !== version.fact.revision ||
          !equal(
            alternatives.find((item) => item.version?.fact.seq === version.fact.seq)?.prior ?? null,
            prior,
          )))
    )
      return null
  }
  if (remote.fact.type !== type || remote.fact.id !== id) return null
  const remoteDeleted = remote.fact.state === 'tombstone'
  const children = await hasChildren(db, type, id)
  if ((localDeleted || remoteDeleted) && children) return null
  if (type === 'arrangement' || type === 'setlistEntry') {
    const prior = alternatives.find(
      (item) => item.version?.fact.seq === versions[0]?.fact.seq && item.reason === 'incoming',
    )?.prior
    const before =
      source.origin === 'intent'
        ? source.row.rejected?.before.find((row) => row.target.id === id)
        : null
    if (
      localDeleted ||
      children ||
      !prior ||
      !V2VersionSchema.safeParse(prior).success ||
      prior.fact.id !== id ||
      prior.fact.type !== type ||
      prior.firstSeq !== remote.firstSeq ||
      prior.fact.revision !== base ||
      !prior.body ||
      (prior.fact.seq ?? Infinity) >= (versions[0]?.fact.seq ?? 0) ||
      (source.origin === 'intent' &&
        (!before ||
          before.deleted ||
          before.target.type !== type ||
          !equal(before.body, prior.body))) ||
      (base ?? 0) + 1 !== versions[0]?.fact.revision
    )
      return null
    for (const item of [prior, ...versions]) {
      if (!item.body) {
        if (type !== 'arrangement' || item !== versions.at(-1)) return null
      } else if (
        type === 'setlistEntry'
          ? !sameEntryBasis(item.body, localBody)
          : item.body.songId !== localBody.songId || item.body.createdAt !== localBody.createdAt
      )
        return null
    }
  }
  const local = await db.table<RecordOfType[typeof type], string>(TABLE_OF[type]).get(id)
  if (
    !local ||
    !ownsRecord(local, owner.libraryId) ||
    ((source.origin === 'held' || endpoints.length > 0) && local.revision !== base) ||
    (local.deletedAt !== null) !== localDeleted ||
    !equal(bodyOf(type, local), localBody)
  )
    return null
  for (const kind of ENTITY_TYPES)
    if (kind !== type && (await db.table(TABLE_OF[kind]).get(id))) return null
  if (type === 'tag') {
    if (typeof localBody.label !== 'string') return null
    const labels = [foldKey(localBody.label)]
    if (typeof remote.body?.label === 'string') labels.push(foldKey(remote.body.label))
    if (
      await libraryTables(db)
        .tags.where('normalizedLabel')
        .anyOf(labels)
        .filter((tag) => tag.id !== id && tag.deletedAt === null)
        .count()
    )
      return null
  }
  return {
    original,
    origin: source.origin,
    endpoints,
    local,
    remote,
    alternatives,
    saves: chain.saves,
    supersedes,
    history: versions.slice(0, -1),
    copyAllowed: !children && !localDeleted && type !== 'tag' && type !== 'setlistEntry',
    conflict: {
      id: evidence.id,
      libraryId: owner.libraryId,
      entityId: id,
      entityType: type,
      status: 'open',
      baseRevision: base,
      local: localBody,
      localDeleted,
      remoteDeleted,
      remoteDeletedAt: remote.fact.deletedAt,
      remote: remote.body,
      createdAt: basis.createdAt,
      localUpdatedAt: local.updatedAt,
      remoteRevision: remote.fact.revision,
      remoteUpdatedAt: remote.fact.updatedAt ?? undefined,
      conflictReason: remoteDeleted ? 'deleted' : 'revision-mismatch',
    },
  }
}

export async function decisionPairs(db: Dexie, owner: ReplicaOwner, isolated: Set<string>) {
  const blocked = await db.table<Pending>('commands').where('status').equals('blocked').toArray()
  const pairs: Pair[] = []
  for (const original of blocked) {
    if (
      !belongs(original, owner) ||
      original.keys.some((id) => ENTITY_TYPES.some((type) => isolated.has(entityKey(type, id))))
    )
      continue
    const pair = await readPair(db, owner, { origin: 'intent', row: original })
    if (pair) pairs.push(pair)
  }
  const first = new Map<string, Alternative>()
  const queued = new Set(
    blocked.filter((row) => !belongs(row, owner) || !row.resolution).flatMap((row) => row.keys),
  )
  await db
    .table<Alternative>('alternatives')
    .where('reason')
    .equals('incoming')
    .each((item) => {
      if (
        queued.has(item.entityId) ||
        !belongs(item.owner, owner) ||
        !ownsRecord(item, owner.libraryId) ||
        ENTITY_TYPES.some((type) => isolated.has(entityKey(type, item.entityId)))
      )
        return
      const row = first.get(item.entityId)
      if (!row || (item.version?.fact.seq ?? 0) < (row.version?.fact.seq ?? 0))
        first.set(item.entityId, item)
    })
  for (const row of first.values()) {
    const pair = await readPair(db, owner, { origin: 'held', row })
    if (pair) pairs.push(pair)
  }
  return pairs.filter(
    (pair) =>
      !pair.endpoints.some((endpoint) =>
        ENTITY_TYPES.some((type) => isolated.has(entityKey(type, endpoint.remote.fact.id))),
      ),
  )
}

export function decisionCommand(
  resolution: Resolution,
  opId: string,
  copyId?: string,
): V2Command | null {
  const { local, remote, choice } = resolution
  const { id, type, revision: base } = remote.fact
  if (base === null || local.id !== id || !choiceSchema.safeParse(choice).success) return null
  const body = bodyOf(type, local)
  if (!validBody(type, body)) return null
  const guard = { id, type, base }
  const guards: V2Command['guards'] = []
  if (
    type === 'songTag' ||
    (type === 'setlistEntry' &&
      (!remote.body || !sameEntryBasis(body, remote.body) || choice === 'save-as-new'))
  )
    return null
  const refs = referencesOf(type, body)
  if (
    refs.length &&
    (local.deletedAt !== null || (remote.body && !equal(referencesOf(type, remote.body), refs)))
  )
    return null
  for (const [index, ref] of refs.entries()) {
    const endpoint = resolution.endpoints[index]?.remote
    if (
      !endpoint ||
      endpoint.fact.type !== ref.type ||
      (endpoint.fact.state !== 'live' && !(ref.optional && endpoint.fact.state === 'absent')) ||
      endpoint.fact.id !== ref.id
    )
      return null
    guards.push({ id: ref.id, type: ref.type, base: endpoint.fact.revision })
    refs.push(...referencesOf(ref.type, endpoint.body))
  }
  if (guards.length !== resolution.endpoints.length) return null
  guards.sort((left, right) => (left.id < right.id ? -1 : 1))
  const checks = [guard, ...guards].sort((left, right) => (left.id < right.id ? -1 : 1))
  if (choice === 'use-server') return { opId, kind: 'check', members: [], guards: checks }
  if (choice === 'keep-deleted') {
    if (local.deletedAt === null || !remote.body) return null
    return { opId, kind: 'change', members: [{ ...guard, op: 'delete' }], guards: [] }
  }
  if (local.deletedAt !== null) return null
  if (choice === 'save-as-new') {
    if (!copyId || copyId === id) return null
    if (type === 'arrangement') {
      const suffix = resolution.copySuffix
      if (
        !suffix ||
        suffix.length > 32 ||
        typeof body.name !== 'string' ||
        !resolution.childrenThrough ||
        resolution.childrenThrough <
          Math.max(
            remote.fact.seq ?? Infinity,
            resolution.endpoints[0]?.remote.fact.seq ?? Infinity,
          )
      )
        return null
      body.name = arrangementCopyName(body.name, suffix)
      if (!validBody(type, body)) return null
    }
    return {
      opId,
      kind: 'change',
      members: [{ id: copyId, type, base: null, op: 'put', body }],
      guards: checks,
      ...(resolution.childrenThrough !== undefined
        ? { childrenThrough: resolution.childrenThrough }
        : {}),
    }
  }
  if (!remote.body) return null
  const member = equal(body, remote.body)
    ? { ...guard, op: 'retain' as const }
    : { ...guard, op: 'put' as const, body }
  return { opId, kind: 'change', members: [member], guards }
}

export async function currentResolution(db: Dexie, owner: ReplicaOwner, pending: Pending) {
  const resolution = pending.resolution
  if (!resolution) return false
  let source: Source
  if (resolution.origin === 'held') {
    const row = await db.table<Alternative, string>('alternatives').get(resolution.original)
    if (!row) return false
    source = { origin: 'held', row }
  } else {
    const row = await db
      .table<Pending>('commands')
      .where('opId')
      .equals(resolution.original)
      .first()
    if (!row) return false
    source = { origin: 'intent', row }
  }
  const pair = await readPair(db, owner, source, pending)
  if (
    !pair ||
    !equal(pair.saves, resolution.saves ?? []) ||
    !equal(pair.supersedes, resolution.supersedes) ||
    !equal(pair.alternatives, resolution.alternatives) ||
    !equal(pair.local, resolution.local) ||
    !equal(pair.endpoints, resolution.endpoints) ||
    !equal(pair.remote, resolution.remote)
  )
    return false
  const copyId = pending.command.members[0]?.id
  if (!equal(decisionCommand(resolution, pending.opId, copyId), pending.command)) return false
  if (resolution.choice === 'save-as-new') {
    if (!pair.copyAllowed || !copyId || !(await copyAvailable(db, owner, pending.command, true)))
      return false
  }
  return true
}

/** Called only after whole-response digest validation and a full local recheck in
 * the same transaction. A check-only acknowledgment must repeat the observed fact. */
export async function finishResolution(
  db: Dexie,
  owner: ReplicaOwner,
  pending: Pending,
  receipt: V2Receipt,
) {
  const resolution = pending.resolution
  if (!resolution || !(await currentResolution(db, owner, pending)))
    throw new Error('Stale decision')
  const { local, remote, choice } = resolution
  const { id, type, updatedAt, revision } = remote.fact
  if (updatedAt === null || !revision) throw new Error('Incomplete remote version')
  const table = db.table<Local, string>(TABLE_OF[type])
  const libraryId = owner.libraryId
  const accepted = receipt.members[0]
  for (const parent of resolution.endpoints) {
    if (
      !equal(
        receipt.guards.find((item) => item.id === parent.remote.fact.id) ?? null,
        parent.remote.fact,
      ) ||
      (accepted &&
        (accepted.seq ?? 0) <=
          Math.max(parent.remote.fact.seq ?? 0, resolution.childrenThrough ?? 0))
    )
      throw new Error('Parent guard changed')
  }
  if (choice === 'keep-deleted') {
    if (
      !accepted?.seq ||
      accepted.seq <= (remote.fact.seq ?? 0) ||
      (accepted.revision ?? 0) <= revision ||
      accepted.state !== 'tombstone' ||
      accepted.deletedAt === null
    )
      throw new Error('Invalid deletion receipt')
    await table.put({
      ...local,
      revision: accepted.revision,
      updatedAt: accepted.deletedAt,
      deletedAt: accepted.deletedAt,
    })
  } else if (choice === 'keep-mine') {
    if (
      !accepted?.seq ||
      accepted.seq <= (remote.fact.seq ?? 0) ||
      (pending.command.members[0]?.op === 'retain' &&
        (accepted.updatedAt !== updatedAt || accepted.editSeq !== remote.fact.editSeq))
    )
      throw new Error('Unexpected protective revision')
    await table.put({ ...local, revision: accepted.revision })
  } else {
    if (!equal(receipt.guards.find((item) => item.id === id) ?? null, remote.fact))
      throw new Error('Remote version changed')
    const next = remote.body
      ? recordOf(type, ENTITY_BODY_SCHEMAS[type].parse(remote.body), {
          id,
          libraryId,
          revision,
          updatedAt,
          deletedAt: null,
        })
      : { ...local, revision, updatedAt, deletedAt: remote.fact.deletedAt }
    const changed = remote.body
      ? local.deletedAt !== null || !equal(bodyOf(type, local), remote.body)
      : local.deletedAt === null
    await table.put({
      ...next,
      localRev: localRevOf(local) + Number(changed),
      ...(type === 'song'
        ? {
            touchRev: touchRevOf(local as RecordOfType['song']) + Number(changed),
            touchedAt: updatedAt,
          }
        : {}),
    })
    if (choice === 'save-as-new') {
      if (!accepted?.seq || accepted.seq <= (remote.fact.seq ?? 0) || accepted.updatedAt === null)
        throw new Error('Invalid copy receipt')
      const member = pending.command.members[0]
      if (member?.op !== 'put' || member.id !== accepted.id) throw new Error('Missing copy body')
      const copy = recordOf(type, ENTITY_BODY_SCHEMAS[type].parse(member.body), {
        id: accepted.id,
        libraryId,
        revision: accepted.revision,
        updatedAt: accepted.updatedAt,
        deletedAt: null,
      })
      await table.add({ ...copy, localRev: 1 })
    }
    if (type === 'arrangement' && (changed || choice === 'save-as-new')) {
      const song = resolution.endpoints[0]?.local
      if (!song || !('titleSort' in song)) throw new Error('Missing arrangement song')
      await libraryTables(db).songs.put({
        ...song,
        touchRev: touchRevOf(song) + 1,
        touchedAt: Math.max(song.touchedAt ?? song.updatedAt, updatedAt, accepted?.updatedAt ?? 0),
      })
    }
  }
  const { meta, outbox } = libraryTables(db)
  const retired =
    resolution.origin === 'intent'
      ? [resolution.original, ...(resolution.saves ?? []), ...resolution.supersedes]
      : resolution.supersedes
  for (const opId of retired) {
    const previous = await db.table<Pending>('commands').where('opId').equals(opId).first()
    if (!previous?.ordinal) throw new Error('Missing previous decision')
    for (const entry of previous.rows) {
      if (!entry.seq) throw new Error('Missing decision mirror')
      await outbox.delete(entry.seq)
    }
    await db.table('commands').delete(previous.ordinal)
  }
  await db.table('alternatives').bulkDelete(resolution.alternatives.map((item) => item.id))
  await meta.put({ key: 'verified-resolution', libraryId, value: { owner, opId: receipt.opId } })
}
