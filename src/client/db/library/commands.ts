import type { Dexie } from 'dexie'
import { z } from 'zod'
import { foldKey } from '@/bootstrap/project'

import {
  beforeClaim,
  JournalCommandSchema,
  referencesOf,
  V2CommandSchema,
  V2_KEYS,
  V2_TARGET,
  V2ReceiptSchema,
  V2VersionSchema,
  validBody,
  type V2Command,
  type JournalCommand,
  type V2Fact,
  type V2Push,
  type V2Receipt,
  type V2Version,
} from '../../../shared/api/sync-v2'
import { ENTITY_TYPES, type EntityType } from '../../../shared/entities'
import { canonicalJson, encodedSize, fingerprint } from '../../../shared/lossless-json'
import { readBootstrapRecord } from '../library-status'
import { libraryTables, type OutboxEntry, type ConflictRecord } from '../records'
import type { LibrarySession } from './access'
import { currentResolution, finishResolution, validDecision } from './decisions'
import { pinState } from './pin-state'
import { shadowVersion, type Shadow } from './shadow'
import {
  matchesReplica as matches,
  replicaSchema,
  verifiedReplicaMeta,
  type ReplicaOwner,
} from './replica-meta'
import { entityKey, ownsDatabase, ownsEntry, ownsRecord, readIsolatedKeys } from './ownership'
import { bodyOf, TABLE_OF, type RecordOfType } from './records'

export { matches as matchesReplica, verifiedReplicaMeta, type ReplicaOwner }
type Target = { id: string; type: EntityType }
type Member = JournalCommand['members'][number]
export interface Pending extends ReplicaOwner {
  ordinal?: number
  opId: string
  keys: string[]
  status: 'queued' | 'attempted' | 'blocked'
  command: JournalCommand
  predecessors: string[]
  rows: OutboxEntry[]
  resolution?: Resolution
  rejected?: Intent
}
export interface Resolution {
  choice: 'keep-mine' | 'use-server' | 'save-as-new' | 'keep-deleted'
  origin: 'intent' | 'held'
  original: string
  saves?: string[]
  supersedes: string[]
  local: RecordOfType[EntityType]
  remote: V2Version
  endpoints: (
    | { local: RecordOfType[EntityType]; remote: V2Version }
    | { local: null; remote: { fact: V2Fact; body: null } }
  )[]
  childrenThrough?: number
  copySuffix?: string
  alternatives: Alternative[]
}
export interface Intent extends ReplicaOwner {
  id: string
  keys: string[]
  predecessors: string[]
  parents: Record<string, string>
  createdAt: number
  before: {
    target: Target
    body: Record<string, unknown> | null
    deleted: boolean
    updatedAt: number | null
  }[]
  desired: JournalCommand
  resolution?: Resolution
  outcome?: V2Receipt
  tagSeq?: number
  acceptedSeq?: number[]
  acceptedVersions?: [string, number][]
}

export interface Alternative {
  id: string
  entityId: string
  libraryId: string
  owner: ReplicaOwner
  reason: 'incoming' | NonNullable<V2Receipt['reason']>
  opId?: string
  fact?: V2Fact
  version?: V2Version
  prior?: V2Version | null
}

async function captureRemoteEvidence(db: Dexie, owner: ReplicaOwner, open: Map<string, Pending>) {
  const remote: (
    | { kind: 'held'; id: string; version: V2Version; prior: V2Version | null }
    | { kind: 'staged'; version: V2Version }
  )[] = []
  const facts = new Map<string, V2Fact[]>()
  for (const row of await db.table<Alternative>('alternatives').toArray()) {
    if (!matches(row.owner, owner) || !ownsRecord(row, owner.libraryId)) stop()
    if (row.reason === 'incoming') {
      const version = V2VersionSchema.parse(row.version)
      if (row.entityId !== version.fact.id) stop()
      const prior = row.prior ? V2VersionSchema.parse(row.prior) : null
      if (
        prior &&
        (prior.fact.id !== row.entityId ||
          prior.fact.type !== version.fact.type ||
          (prior.fact.revision ?? 0) + 1 !== version.fact.revision)
      )
        stop()
      remote.push({ kind: 'held', id: row.id, version, prior })
    } else {
      if (
        !row.opId ||
        !row.fact ||
        row.fact.id !== row.entityId ||
        open.get(row.opId)?.status !== 'blocked'
      )
        stop()
      const outcome = (await intents(db).get(row.opId))?.outcome
      if (outcome?.reason !== row.reason) stop()
      const list = facts.get(row.opId) ?? []
      list.push(row.fact)
      facts.set(row.opId, list)
    }
  }
  const staged = await db.table<Alternative & { seq: number }>('staged').orderBy(':id').toArray()
  for (const row of staged) {
    if (!matches(row.owner, owner) || !ownsRecord(row, owner.libraryId)) stop()
    const version = V2VersionSchema.parse(row.version)
    if (
      row.seq !== version.fact.seq ||
      row.entityId !== version.fact.id ||
      row.opId !== version.opId
    )
      stop()
    remote.push({ kind: 'staged', version })
  }
  return { remote, facts }
}

/** Export only the dependency closure of still-open work. Do not treat a historical
 * acceptance, an isolated row or an unverified receipt as portable source authority. */
export async function captureIntents(db: Dexie, session: LibrarySession) {
  const owner = await replicaOwner(db, session)
  const pending = await commands(db).toArray()
  const stored = await libraryTables(db).outbox.toArray()
  const bySeq = new Map(stored.map((row) => [row.seq, row]))
  const required = new Set<string>()
  const open = new Map(pending.map((row) => [row.opId, row]))
  for (const row of pending) {
    if (!matches(row, owner) || !['queued', 'attempted', 'blocked'].includes(row.status)) stop()
    const command = (
      row.status === 'queued' && row.predecessors.length ? JournalCommandSchema : V2CommandSchema
    ).parse(row.command)
    if (row.opId !== command.opId || row.rows.length !== command.members.length) stop()
    for (const [index, expected] of row.rows.entries()) {
      const member = command.members[index] ?? stop()
      if (
        !expected.seq ||
        !ownsEntry(expected, owner) ||
        !exact(bySeq.get(expected.seq), expected) ||
        expected.entityId !== member.id ||
        expected.entityType !== member.type ||
        expected.baseRevision !== member.base ||
        !exact(
          expected.mutation,
          member.op === 'put' ? { op: 'put', body: member.body } : { op: member.op },
        ) ||
        (row.status === 'queued'
          ? expected.attempts !== 0 || expected.status !== 'pending'
          : expected.attempts < 1 || expected.status !== 'in-flight')
      )
        stop()
      bySeq.delete(expected.seq)
    }
    required.add(row.opId)
  }
  if (bySeq.size) stop()
  const { remote, facts } = await captureRemoteEvidence(db, owner, open)
  const result: Intent[] = []
  for (const id of required) {
    const intent = await intents(db).get(id)
    if (!intent || !matches(intent, owner) || intent.desired.opId !== id) stop()
    const row = open.get(id)
    const bound = await boundCommand(db, owner, intent, row?.predecessors ?? [])
    if (
      row &&
      (!exact(row.command, bound) ||
        !exact(row.keys, intent.keys) ||
        !exact(row.resolution ?? null, intent.resolution ?? null))
    )
      stop()
    if (intent.resolution) {
      const decision = intent.resolution
      if (
        !validDecision(owner, decision, bound, intent.before) ||
        (decision.origin === 'intent'
          ? open.get(decision.original)?.status !== 'blocked'
          : open.has(decision.original)) ||
        decision.supersedes.some(
          (previous) =>
            open.get(previous)?.resolution?.original !== decision.original ||
            open.get(previous)?.resolution?.origin !== decision.origin,
        )
      )
        stop()
      const held = await db
        .table<Alternative, string>('alternatives')
        .bulkGet(decision.alternatives.map((item) => item.id))
      if (!exact(held, decision.alternatives)) stop()
    }
    if ((!row || row.status === 'blocked') !== !!intent.outcome) stop()
    if (intent.outcome) {
      const receipt = V2ReceiptSchema.parse(intent.outcome)
      if (receipt.opId !== id || !!receipt.reason !== !!row) stop()
      if (row) {
        if (!row.rejected || !exact(row.rejected, intent)) stop()
        const observed = facts.get(id) ?? []
        const expected = [...receipt.members, ...receipt.guards]
        if (
          observed.length !== expected.length ||
          expected.some((fact) => !observed.some((item) => exact(item, fact)))
        )
          stop()
      }
    }
    if (!exact(intent.before.map((item) => item.target.id).sort(), intent.keys.slice().sort()))
      stop()
    for (const predecessor of intent.predecessors) required.add(predecessor)
    result.push(intent)
  }
  const extra = await db
    .table<{ libraryId: string; owner: ReplicaOwner; records: unknown[] }>('archiveEvidence')
    .toArray()
  if (extra.some((row) => !ownsRecord(row, owner.libraryId) || !matches(row.owner, owner))) stop()
  const attempted = new Set(
    pending.filter((row) => row.status === 'attempted').map((row) => row.opId),
  )
  const pins = await db.table<SurvivorPin>('pins').toArray()
  for (const pin of pins) if (pinState(pin, owner) === 'unknown') stop()
  return {
    owner,
    intents: result,
    attempted,
    remote,
    pins,
    retained: extra.flatMap((row) => row.records),
  }
}
export interface ReplicaEdit extends Target {
  prior: RecordOfType[EntityType] | undefined
  desired: RecordOfType[EntityType]
  kind: 'put' | 'delete'
}

export interface SurvivorPin {
  id: string
  libraryId: string
  owner: ReplicaOwner
  keys: string[]
  scope: 'merge' | 'replace'
  releasedAt?: number
  createdAt: number
  versions: (Target & {
    body: Record<string, unknown>
    revision: number | null
    updatedAt: number
  })[]
}

/** These are immutable local copies, not protective writes to the server. Pin only
 * selected, unwritten survivors and the endpoints their saved versions depend on. */
export async function pinSurvivors(
  db: Dexie,
  session: LibrarySession,
  targets: readonly Target[],
  edits: readonly ReplicaEdit[],
  now: number,
  scope: SurvivorPin['scope'],
) {
  const owner = await replicaOwner(db, session)
  const changed = new Set(edits.map((edit) => edit.id))
  const selected = targets.filter((target) => !changed.has(target.id))
  if ((await collidingKeys(db, selected)).size) stop()
  const pins = db.table<SurvivorPin>('pins')
  for (const target of selected) {
    const versions: SurvivorPin['versions'] = []
    const needed = [target]
    for (const { id, type } of needed) {
      const row = await db.table<RecordOfType[EntityType], string>(TABLE_OF[type]).get(id)
      if (
        !row ||
        row.deletedAt !== null ||
        !ownsRecord(row, session.libraryId) ||
        (await db.table('alternatives').where('entityId').equals(id).count())
      )
        stop()
      const body = bodyOf(type, row)
      if (!validBody(type, body)) stop()
      versions.push({ id, type, body, revision: row.revision, updatedAt: row.updatedAt })
      for (const ref of referencesOf(type, body)) {
        if (needed.some((item) => item.id === ref.id)) continue
        if (ref.optional) {
          const linked = await db
            .table<RecordOfType[EntityType], string>(TABLE_OF[ref.type])
            .get(ref.id)
          if (!linked || linked.deletedAt !== null) continue
        }
        needed.push({ type: ref.type, id: ref.id })
      }
    }
    await pins.add({
      id: crypto.randomUUID(),
      libraryId: session.libraryId,
      owner,
      scope,
      keys: versions.map((row) => row.id),
      createdAt: now,
      versions,
    })
  }
}

class EvidenceHold extends Error {}
function stop(): never {
  throw new EvidenceHold('Replica evidence unavailable')
}
export const isReplica = (db: Dexie) => db.tables.some((table) => table.name === 'commands')
const commands = (db: Dexie) => db.table<Pending, number>('commands')
const intents = (db: Dexie) => db.table<Intent, string>('intents')

// A push may settle while a paginated pull is still pinned to an earlier cut.
// Persist the minimum acceptable final cursor in the settlement transaction.
const RECEIPT_FLOOR = 'replica-receipt-floor'
const floorSchema = z.strictObject({ owner: replicaSchema, seq: z.number().int().positive() })

export async function receiptFloor(db: Dexie, owner: ReplicaOwner) {
  const row = await libraryTables(db).meta.get(RECEIPT_FLOOR)
  if (!row) return 0
  if (!ownsRecord(row, owner.libraryId)) return null
  const parsed = floorSchema.safeParse(row.value)
  return parsed.success && matches(parsed.data.owner, owner) ? parsed.data.seq : null
}

// Checking only by incoming opId misses an entirely substituted command at the
// same sequence. Walk the indexed acknowledgments for this cut in reverse too.
export async function verifyAcknowledgments(
  db: Dexie,
  owner: ReplicaOwner,
  start: number,
  rows: readonly { version: V2Version }[],
) {
  const high = start + rows.length
  if (high === start) return
  const accepted = await intents(db)
    .where('acceptedSeq')
    .between(start, high, false, true)
    .distinct()
    .toArray()
  for (const intent of accepted) {
    if (!matches(intent, owner) || !intent.outcome) stop()
    const outcome = V2ReceiptSchema.parse(intent.outcome)
    if (
      outcome.reason ||
      outcome.opId !== intent.id ||
      outcome.members.length !== intent.desired.members.length
    )
      stop()
    for (const [index, fact] of [...outcome.members, ...outcome.guards].entries()) {
      const seq = fact.seq
      if (seq === null || seq <= start || seq > high) continue
      const row = rows[seq - start - 1]?.version ?? stop()
      if (!exact(row.fact, fact)) stop()
      const member = intent.desired.members[index]
      // Guards and repeated deletes attest facts that a different command wrote.
      if (!member || member.op === 'delete') continue
      if (row.opId !== intent.id) stop()
    }
  }
}

/** An already settled command may appear on a later pull while its successor
 * is still queued. An ID or equal content alone never establishes an echo. */
export async function acceptedEcho(db: Dexie, owner: ReplicaOwner, group: readonly V2Version[]) {
  const first = group[0] ?? stop()
  const source = await intents(db).get(first.opId)
  if (!source || !matches(source, owner) || !source.outcome) return false
  const outcome = V2ReceiptSchema.parse(source.outcome)
  const command = JournalCommandSchema.parse(source.desired)
  if (
    outcome.reason !== null ||
    outcome.opId !== first.opId ||
    command.opId !== first.opId ||
    outcome.members.length !== command.members.length
  )
    stop()
  let ordinal = 0
  for (const [index, member] of command.members.entries()) {
    const fact = outcome.members[index] ?? stop()
    if (member.type !== fact.type || member.id !== fact.id) stop()
    // A repeated delete can report an existing tombstone without appending it.
    if (
      member.op === 'delete' &&
      (fact.state === 'absent' ||
        (fact.state === 'tombstone' && (fact.seq ?? 0) < (first.fact.seq ?? 0)))
    )
      continue
    const version = group[ordinal++] ?? stop()
    if (!exact(fact, version.fact)) stop()
    const body =
      member.op === 'put'
        ? member.body
        : member.op === 'delete'
          ? null
          : (source.before.find((row) => row.target.id === member.id)?.body ?? stop())
    if (!exact(body, version.body)) stop()
  }
  if (ordinal !== group.length) stop()
  return true
}

/** A command, its immutable intent and its outbox mirrors form one ownership unit.
 * Quarantine via physical metadata only; never inspect a disputed mutation's body.
 * Counts for a failed member, its incoming versions and its pin refer to one case. */
export async function replicaWork(
  db: Dexie,
  session: LibrarySession,
  isolated: Set<string>,
  rows: readonly OutboxEntry[],
  comparisons: readonly ConflictRecord[],
) {
  if (!isReplica(db))
    return {
      extra: 0,
      physical: 0,
      partial: false,
      pendingCount: 0,
      pendingResolutions: [] as string[],
    }
  const owner = await replicaOwner(db, session)
  const disputed = new Set([...isolated].map((key) => key.slice(key.indexOf(':') + 1)))
  const represented = new Set(rows.map((row) => row.entityId))
  for (const pair of comparisons) if (pair.status === 'open') represented.add(pair.entityId)
  const bySeq = new Map(rows.map((row) => [row.seq, row]))
  const opIds = new Set(rows.map((row) => row.opId))
  const pending = await commands(db).toArray()
  const sources = await intents(db).bulkGet(pending.map((row) => row.opId))
  const extra = new Set<string>()
  const edges = new Map<string, Set<string>>()
  const connect = (keys: string[]) => {
    const first = keys[0]
    if (!first) return
    for (const id of keys.slice(1)) {
      const from = edges.get(first) ?? new Set<string>()
      const to = edges.get(id) ?? new Set<string>()
      from.add(id)
      to.add(first)
      edges.set(first, from)
      edges.set(id, to)
    }
  }
  for (const [index, row] of pending.entries()) {
    const source = sources[index]
    if (
      !matches(row, owner) ||
      !source ||
      !matches(source, owner) ||
      opIds.has(row.opId) ||
      !exact(row.resolution ?? null, source.resolution ?? null) ||
      (row.resolution && !validDecision(owner, row.resolution, row.command, source.before)) ||
      (row.status === 'blocked' && (!row.rejected || !exact(row.rejected, source))) ||
      !exact(row.keys, source.keys) ||
      row.command.opId !== row.opId ||
      row.rows.length !== row.command.members.length
    ) {
      for (const key of row.keys) disputed.add(key)
      for (const key of source?.keys ?? []) disputed.add(key)
      continue
    }
    if (row.resolution?.origin === 'held') extra.add(row.resolution.local.id)
    connect(row.keys)
    for (const expected of row.rows) {
      const actual = bySeq.get(expected.seq)
      if (
        !actual ||
        !ownsEntry(actual, owner) ||
        !ownsEntry(expected, owner) ||
        !exact(actual, expected)
      ) {
        for (const key of row.keys) disputed.add(key)
        continue
      }
      bySeq.delete(expected.seq)
    }
  }
  for (const row of bySeq.values()) disputed.add(row.entityId)
  for (const row of await db.table<Alternative>('alternatives').toArray()) {
    if (!matches(row.owner, owner) || !ownsRecord(row, owner.libraryId)) disputed.add(row.entityId)
    if (!represented.has(row.entityId)) extra.add(row.entityId)
  }
  for (const pin of await db.table<SurvivorPin>('pins').toArray()) {
    const state = pinState(pin, owner)
    if (state === 'released') continue
    const id = pin.keys[0] ?? stop()
    if (state === 'unknown') {
      for (const key of pin.keys) disputed.add(key)
    } else connect(pin.keys)
    if (!represented.has(id)) extra.add(id)
  }
  for (const id of disputed) for (const peer of edges.get(id) ?? []) disputed.add(peer)
  for (const id of disputed) for (const type of ENTITY_TYPES) isolated.add(entityKey(type, id))
  const owned = pending.filter(
    (row) => matches(row, owner) && !row.keys.some((id) => disputed.has(id)),
  )
  const active = owned.filter((row) => row.status === 'queued' || row.status === 'attempted')
  // Guard-only decisions have no member mirror. They are distinct work for
  // destructive consent, while a rejected original is no longer pending upload.
  return {
    extra:
      [...extra].filter((id) => !disputed.has(id)).length +
      owned.filter((row) => !row.rows.length).length,
    physical: extra.size + pending.filter((row) => !row.rows.length).length,
    pendingCount: active.reduce((sum, row) => sum + Math.max(1, row.rows.length), 0),
    pendingResolutions: active.filter((row) => row.resolution).map((row) => row.opId),
    partial: disputed.size > 0,
  }
}

export async function outputIsolation(db: Dexie, owner: LibrarySession) {
  const { outbox, conflicts } = libraryTables(db)
  const rows = await outbox.toArray()
  const comparisons = await conflicts.where('status').equals('open').toArray()
  const isolated = await readIsolatedKeys(db, owner, rows, comparisons)
  await replicaWork(db, owner, isolated, rows, comparisons)
  return isolated
}

export async function replicaOwner(db: Dexie, session: LibrarySession): Promise<ReplicaOwner> {
  if (!ownsDatabase(db, session)) stop()
  const replica = (await readBootstrapRecord(db, session))?.value.replica
  if (!replica) stop()
  return {
    userId: session.userId,
    libraryId: session.libraryId,
    ...replica,
  }
}

const byId = (left: Target, right: Target) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

/** Reserve both sides of a rename or association change until the committed pull
 * reaches its receipt. The current live label alone cannot prove independence. */
export async function restoreTagReservations(
  db: Dexie,
  owner: ReplicaOwner,
  cursor: number,
  comparisons: readonly ConflictRecord[],
) {
  if (!Number.isSafeInteger(cursor) || cursor < 0) stop()
  const labels = new Set<string>()
  const ids = new Set<string>()
  const reserve = (type: string, id: string, body: unknown) => {
    if (type === 'tag') {
      ids.add(id)
      if (body && typeof body === 'object' && 'label' in body && typeof body.label === 'string')
        labels.add(foldKey(body.label))
    }
    if (
      type === 'songTag' &&
      body &&
      typeof body === 'object' &&
      'tagId' in body &&
      typeof body.tagId === 'string'
    )
      ids.add(body.tagId)
  }
  const reserveIntent = (intent: Intent) => {
    if (!matches(intent, owner)) stop()
    for (const { target, body } of intent.before) reserve(target.type, target.id, body)
    for (const member of intent.desired.members)
      if (member.op === 'put') reserve(member.type, member.id, member.body)
  }
  const pending = await commands(db).toArray()
  const relevant = pending.filter((row) => {
    if (!matches(row, owner)) stop()
    return [...row.command.members, ...row.command.guards].some(
      (item) => item.type === 'tag' || item.type === 'songTag',
    )
  })
  for (const intent of await intents(db).bulkGet(relevant.map((row) => row.opId)))
    reserveIntent(intent ?? stop())
  await intents(db).where('tagSeq').above(cursor).each(reserveIntent)
  for (const item of comparisons)
    if (item.status === 'open') {
      reserve(item.entityType, item.entityId, item.local)
      reserve(item.entityType, item.entityId, item.remote)
    }
  for (const name of ['alternatives', 'staged'])
    await db.table<Alternative>(name).each((item) => {
      if (!matches(item.owner, owner) || !ownsRecord(item, owner.libraryId)) stop()
      if (item.fact) reserve(item.fact.type, item.entityId, null)
      for (const version of [item.version, item.prior])
        if (version) reserve(version.fact.type, item.entityId, version.body)
    })
  return { ids, labels }
}

/** Restore already orders new parents before associations and setlist entries. Plan
 * independent additive steps before making commands; never split a destructive unit.
 * Each flush still participates in the caller's one local transaction. */
export async function queueRestore(
  db: Dexie,
  session: LibrarySession,
  edits: ReplicaEdit[],
  now: number,
) {
  if (edits.some((edit) => edit.prior || edit.kind !== 'put')) {
    await queueReplica(db, session, edits, [], now)
    return
  }
  const targets = new Map<string, Target>()
  const chunks: ReplicaEdit[][] = []
  let batch: ReplicaEdit[] = []
  let keys = new Set<string>()
  let bytes = 0
  for (const edit of edits) {
    const body = bodyOf(edit.type, edit.desired)
    const cost = encodedSize(canonicalJson(body)) + 512
    const refs = [{ id: edit.id, type: edit.type }, ...referencesOf(edit.type, body)]
    for (const ref of refs) {
      if (targets.has(ref.id) && targets.get(ref.id)?.type !== ref.type) stop()
      targets.set(ref.id, { id: ref.id, type: ref.type })
    }
    const ids = refs.map((item) => item.id)
    if (
      batch.length &&
      (new Set([...keys, ...ids]).size > V2_KEYS || bytes + cost > V2_TARGET - 4096)
    ) {
      chunks.push(batch)
      batch = []
      keys = new Set()
      bytes = 0
    }
    batch.push(edit)
    bytes += cost
    for (const id of ids) keys.add(id)
  }
  if (batch.length) chunks.push(batch)
  const isolated = await readIsolatedKeys(db, session, undefined, undefined, [...targets.values()])
  for (const chunk of chunks) await queueReplica(db, session, chunk, [], now, isolated)
}

/** Freeze original bases and both endpoint sets in the same transaction as the entity
 * writes. A later edit cannot change an attempted command or absorb a referenced tail. */
export async function queueReplica(
  db: Dexie,
  session: LibrarySession,
  edits: ReplicaEdit[],
  sources: Target[],
  now: number,
  checked?: ReadonlySet<string>,
  tagKeeper?: string,
  order?: JournalCommand['order'],
) {
  if (!edits.length) return
  const owner = await replicaOwner(db, session)
  const keys = new Map<string, EntityType>()
  const include = ({ type, id }: Target) => {
    if (keys.has(id) && keys.get(id) !== type) stop()
    keys.set(id, type)
  }
  sources.forEach(include)
  const members: Member[] = []
  const before: Intent['before'] = []
  const writes = new Set<string>()
  for (const { type, id, prior, desired, kind } of edits) {
    if (
      writes.has(id) ||
      (prior && !ownsRecord(prior, session.libraryId)) ||
      !ownsRecord(desired, session.libraryId)
    )
      stop()
    writes.add(id)
    include({ id, type })
    const body = prior ? bodyOf(type, prior) : null
    before.push({
      target: { type, id },
      body,
      deleted: prior?.deletedAt != null,
      updatedAt: prior?.updatedAt ?? null,
    })
    referencesOf(type, body).forEach(include)
    const base = prior?.revision ?? null
    if (kind === 'delete') members.push({ id, type, base, op: 'delete' })
    else {
      const next = bodyOf(type, desired)
      referencesOf(type, next).forEach(include)
      members.push({ id, type, base, op: 'put', body: next })
    }
  }
  const selected = new Set(sources.map((item) => item.id))
  const destructive = edits.some((edit) => edit.kind === 'delete')
  const protect = destructive || !!tagKeeper
  if (protect) {
    // A retain is a versioned write. The Worker verifies both endpoint sets on
    // it just as on a put, even when the link itself has not changed locally.
    for (const { id, type } of sources) {
      if (writes.has(id) || type === 'tag' || type === 'song' || type === 'setlist') continue
      const current = await db.table<RecordOfType[typeof type], string>(TABLE_OF[type]).get(id)
      if (!current || !ownsRecord(current, owner.libraryId) || current.deletedAt !== null) stop()
      referencesOf(type, bodyOf(type, current)).forEach(include)
    }
  }
  const targets = Array.from(keys, ([id, type]) => ({ id, type }))
  const isolated = checked ?? (await readIsolatedKeys(db, session, undefined, undefined, targets))
  if ((await collidingKeys(db, targets)).size) stop()
  const guards: V2Command['guards'] = []
  const parents: Record<string, string> = {}
  for (const target of targets) {
    const { id, type } = target
    if (isolated.has(entityKey(type, id))) stop()
    const previous = await commands(db).where('keys').equals(id).reverse().first()
    if (previous) {
      if (
        !matches(previous, owner) ||
        previous.resolution ||
        ![...previous.command.members, ...previous.command.guards].some(
          (target) => target.id === id && target.type === type,
        )
      )
        stop()
      parents[id] = previous.opId
    }
    if (writes.has(id)) continue
    const record = await db.table<RecordOfType[EntityType], string>(TABLE_OF[type]).get(id)
    if (record && !ownsRecord(record, owner.libraryId)) stop()
    // A full enrollment keeps deleted optional targets only in the verified shadow.
    if (!record && type === 'arrangement' && !selected.has(id)) {
      const stored = await db.table<Shadow, string>('shadow').get(id)
      if (stored) {
        const { fact } = shadowVersion(stored, owner) ?? stop()
        if (fact.type !== type || fact.state !== 'tombstone' || !fact.revision) stop()
        guards.push({ ...target, base: fact.revision })
        before.push({ target, body: null, deleted: true, updatedAt: fact.updatedAt })
        continue
      }
    }
    if (
      tagKeeper &&
      (!record || record.deletedAt !== null || (record.revision === null && !previous))
    )
      stop()
    before.push({
      target,
      body: record ? bodyOf(type, record) : null,
      deleted: record?.deletedAt != null,
      updatedAt: record?.updatedAt ?? null,
    })
    if (protect && record && record.deletedAt === null && selected.has(id)) {
      if (record.revision === null && !previous) stop()
      members.push({ id, type, op: 'retain', base: record.revision })
    } else guards.push({ ...target, base: record?.revision ?? null })
  }
  if (tagKeeper && targets.length > V2_KEYS) {
    await queueTagSteps(db, owner, tagKeeper, members, guards, before, parents, now)
    return
  }
  const opId = crypto.randomUUID()
  const command = JournalCommandSchema.parse({
    opId,
    kind: 'change',
    ...(order ? { order } : {}),
    members,
    guards: guards.sort(byId),
  })
  await appendCommand(db, owner, command, before, parents, now)
}

/** Only the tag unifier can supply this plan. A keeper revision serializes the
 * steps. A failed retain, new association or loss leaves every descendant waiting
 * on that exact operation, including across restart and partial acceptance. */
async function queueTagSteps(
  db: Dexie,
  owner: ReplicaOwner,
  keeper: string,
  members: Member[],
  guards: V2Command['guards'],
  before: Intent['before'],
  parents: Record<string, string>,
  now: number,
) {
  const targets = new Map<string, Member | V2Command['guards'][number]>(
    [...members, ...guards].map((target) => [target.id, target]),
  )
  const prior = new Map(before.map((row) => [row.target.id, row]))
  const root = members.find((member) => member.id === keeper)
  if (
    !root ||
    root.type !== 'tag' ||
    root.op === 'delete' ||
    guards.some((guard) => guard.type !== 'song')
  )
    stop()
  const kept = new Map<string, Member>()
  const removed: Member[] = []
  const empty: Member[] = []
  const songOf = (member: Member) => {
    const body = member.op === 'put' ? member.body : prior.get(member.id)?.body
    if (!body || typeof body.songId !== 'string' || typeof body.tagId !== 'string') stop()
    if (member.op === 'delete') {
      const tag = targets.get(body.tagId)
      if (!tag || tag.type !== 'tag' || !('op' in tag) || tag.op !== 'delete') stop()
    } else if (body.tagId !== keeper) stop()
    return body.songId
  }
  for (const member of members) {
    if (member.id === keeper) continue
    if (member.type === 'tag' && member.op === 'delete') empty.push(member)
    else if (member.type !== 'songTag') stop()
    else if (member.op === 'delete') removed.push(member)
    else {
      const song = songOf(member)
      if (kept.has(song)) stop()
      kept.set(song, member)
    }
  }
  const step = async (member: Member, dependencies: string[]) => {
    const keys = [member.id, ...dependencies]
    const checks = dependencies
      .map((key) => {
        const { id, type, base } = targets.get(key) ?? stop()
        return { id, type, base }
      })
      .sort(byId)
    const command = JournalCommandSchema.parse({
      opId: crypto.randomUUID(),
      kind: 'change',
      members: [member],
      guards: checks,
    })
    const bindings: Record<string, string> = {}
    for (const key of keys) {
      const predecessor = parents[key]
      if (predecessor) bindings[key] = predecessor
    }
    await appendCommand(
      db,
      owner,
      command,
      keys.map((key) => {
        const snapshot = prior.get(key) ?? stop()
        const target = targets.get(key)
        // The guard refers to the positive created earlier, not the absence that
        // preceded it. Its actual revision comes only from that step's receipt.
        if (key !== member.id && target && 'op' in target && target.op === 'put')
          return { ...snapshot, body: target.body, deleted: false, updatedAt: now }
        return snapshot
      }),
      bindings,
      now,
    )
    for (const key of keys) parents[key] = command.opId
  }
  await step(root, [])
  for (const [song, link] of kept) await step(link, [keeper, song])
  for (const link of removed) {
    const song = songOf(link)
    const positive = kept.get(song) ?? stop()
    const tag = prior.get(link.id)?.body?.tagId
    if (typeof tag !== 'string') stop()
    await step(link, [keeper, positive.id, song, tag])
  }
  for (const loser of empty) await step(loser, [keeper])
}

export async function appendCommand(
  db: Dexie,
  owner: ReplicaOwner,
  command: JournalCommand,
  before: Intent['before'],
  parents: Record<string, string>,
  now: number,
  resolution?: Resolution,
) {
  const { members, opId } = command
  // Reserve the widest possible bound revision for admission only. Persist the
  // real unbound base and require an exact live predecessor before dispatch.
  const capacity = (target: V2Command['guards'][number]) =>
    parents[target.id] ? Number.MAX_SAFE_INTEGER : target.base
  if (
    !beforeClaim(owner, [
      {
        ...command,
        members: members.map((item) => ({ ...item, base: capacity(item) })),
        guards: command.guards.map((item) => ({ ...item, base: capacity(item) })),
      },
    ])
  )
    stop()
  const rows: OutboxEntry[] = []
  for (const member of members) {
    const row: OutboxEntry = {
      userId: owner.userId,
      libraryId: owner.libraryId,
      opId: crypto.randomUUID(),
      entityId: member.id,
      entityType: member.type,
      baseRevision: member.base,
      createdAt: now,
      attempts: 0,
      status: 'pending',
      mutation: member.op === 'put' ? { op: 'put', body: member.body } : { op: member.op },
    }
    const seq = await libraryTables(db).outbox.add(row)
    rows.push({ ...row, seq })
  }
  const dependency = {
    ...owner,
    keys: [...members, ...command.guards].map((item) => item.id),
    predecessors: [...new Set(Object.values(parents))],
    ...(resolution ? { resolution } : {}),
  }
  await intents(db).add({
    ...dependency,
    id: opId,
    before,
    desired: command,
    parents,
    createdAt: now,
  })
  await commands(db).add({ ...dependency, opId, rows, command, status: 'queued' })
}

function exact(left: unknown, right: unknown) {
  return canonicalJson(left) === canonicalJson(right)
}
async function verifyOwner(db: Dexie, owner: ReplicaOwner) {
  const { meta } = libraryTables(db)
  const sync = await meta.get('sync')
  if (
    (sync && (!ownsRecord(sync, owner.libraryId) || !verifiedReplicaMeta(sync.value, owner))) ||
    !matches(await replicaOwner(db, owner), owner)
  )
    stop()
  if ((await receiptFloor(db, owner)) === null) stop()
}

/** Reconstruct only the bases authorized by accepted predecessors. A guard can itself
 * inherit a base; carry its observed fact through a chain of guard-only dependencies. */
async function boundCommand(
  db: Dexie,
  owner: ReplicaOwner,
  intent: Intent,
  waiting: readonly string[],
) {
  const desired = JournalCommandSchema.safeParse(intent.desired)
  if (
    !desired.success ||
    desired.data.opId !== intent.id ||
    !Object.hasOwn(intent, 'parents') ||
    !exact(
      [...new Set(Object.values(intent.parents))].sort(),
      intent.predecessors.slice().sort(),
    ) ||
    waiting.some((id) => !intent.predecessors.includes(id))
  )
    stop()
  const result = desired.data
  if (result.order) {
    const { setlistId, entries } = result.order
    const prior = intent.before.filter((row) => row.target.type === 'setlistEntry')
    const ordered = prior
      .map(({ target, body, deleted }) => {
        if (
          deleted ||
          !body ||
          body.setlistId !== setlistId ||
          typeof body.position !== 'number' ||
          !validBody('setlistEntry', body)
        )
          stop()
        return { target, position: body.position }
      })
      .sort((left, right) => left.position - right.position || byId(left.target, right.target))
    if (
      !exact(
        ordered.map((row) => row.target.id),
        entries,
      )
    )
      stop()
  }
  for (const member of result.members) {
    if (member.op === 'retain' && member.base === null && !intent.parents[member.id]) stop()
  }
  const targets = [...result.members, ...result.guards]
  if (
    !exact(intent.keys.slice().sort(), targets.map((target) => target.id).sort()) ||
    Object.keys(intent.parents).some((id) => !intent.keys.includes(id))
  )
    stop()
  for (const target of targets) {
    const predecessor = intent.parents[target.id]
    if (!predecessor || waiting.includes(predecessor)) continue
    const prior = await intents(db).get(predecessor)
    if (
      !prior ||
      !matches(prior, owner) ||
      prior.id === intent.id ||
      prior.outcome?.reason !== null ||
      prior.outcome.opId !== predecessor ||
      !V2ReceiptSchema.safeParse(prior.outcome).success
    )
      stop()
    const fact = [...prior.outcome.members, ...prior.outcome.guards].find(
      (item) => item.id === target.id,
    )
    if (!fact || fact.type !== target.type || fact.state === 'unknown') stop()
    const reliedOn = intent.before.find((item) => item.target.id === target.id)
    if (reliedOn?.body && !reliedOn.deleted && fact.state !== 'live') stop()
    target.base = fact.revision
  }
  if (!waiting.length && !V2CommandSchema.safeParse(result).success) stop()
  return result
}

export async function collidingKeys(db: Dexie, targets: readonly Target[]) {
  const collisions = new Set<string>()
  if (!targets.length) return collisions
  for (const type of ENTITY_TYPES) {
    const other = targets.filter((target) => target.type !== type).map((target) => target.id)
    if (!other.length) continue
    for (const id of await db
      .table<RecordOfType[EntityType], string>(TABLE_OF[type])
      .where(':id')
      .anyOf(other)
      .primaryKeys())
      collisions.add(id)
  }
  return collisions
}

async function verify(
  db: Dexie,
  owner: ReplicaOwner,
  pending: Pending,
  disputed: ReadonlySet<string>,
) {
  if (!matches(pending, owner) || !pending.ordinal || pending.opId !== pending.command.opId) stop()
  const intent = await intents(db).get(pending.opId)
  if (
    !intent ||
    !matches(intent, owner) ||
    intent.outcome ||
    pending.rejected ||
    !exact(intent.resolution ?? null, pending.resolution ?? null) ||
    !exact(intent.keys, pending.keys) ||
    pending.predecessors.length ||
    (pending.status !== 'queued' && pending.status !== 'attempted') ||
    !exact(await boundCommand(db, owner, intent, []), pending.command)
  )
    stop()
  if (
    pending.resolution &&
    (!validDecision(owner, pending.resolution, pending.command, intent.before) ||
      !(await currentResolution(db, owner, pending)))
  )
    stop()
  const { outbox, conflicts } = libraryTables(db)
  const { members, guards } = V2CommandSchema.parse(pending.command)
  const targets = [...members, ...guards]
  if (
    pending.rows.length !== members.length ||
    !exact(pending.keys.slice().sort(), targets.map((row) => row.id).sort())
  )
    stop()
  const byId = new Map(targets.map((target) => [target.id, target.type]))
  const physical = pending.keys.flatMap((id) => ENTITY_TYPES.map((type) => [type, id]))
  const active = await conflicts
    .where('[entityType+entityId]')
    .anyOf(physical)
    .filter((row) => row.status === 'open')
    .toArray()
  const rows = await outbox.where('[entityType+entityId]').anyOf(physical).toArray()
  if (
    active.length ||
    (await collidingKeys(db, targets)).size ||
    (await outbox.where('opId').equals(pending.opId).count())
  )
    stop()
  const earliest = Math.min(...pending.rows.map((row) => row.seq ?? stop()))
  for (const row of rows) {
    if (!ownsEntry(row, owner) || byId.get(row.entityId) !== row.entityType || !row.seq) stop()
    if (pending.rows.some((entry) => entry.seq === row.seq)) continue
    if (pending.resolution && row.entityId === pending.resolution.remote.fact.id) continue
    if (row.seq <= earliest) stop()
    const later = await commands(db)
      .where('keys')
      .equals(row.entityId)
      .filter(
        (cmd) =>
          matches(cmd, owner) &&
          (cmd.ordinal ?? 0) > (pending.ordinal ?? 0) &&
          cmd.rows.some((entry) => entry.seq === row.seq && exact(entry, row)),
      )
      .first()
    if (!later) stop()
  }
  const isolated = await readIsolatedKeys(
    db,
    owner,
    undefined,
    undefined,
    targets.map(({ id, type }) => ({ id, type, checkSourceLinks: true })),
  )
  for (const target of targets) {
    const key = entityKey(target.type, target.id)
    if (isolated.has(key) || disputed.has(key)) stop()
    // currentResolution verified every rejection mirror and the exact command
    // chain on the reviewed item and each guarded endpoint.
    if (
      pending.resolution &&
      (target.id === pending.resolution.remote.fact.id ||
        pending.resolution.endpoints.some((endpoint) => endpoint.remote.fact.id === target.id))
    )
      continue
    const first = await commands(db).where('keys').equals(target.id).first()
    if (
      first?.ordinal !== pending.ordinal ||
      (await db.table('alternatives').where('entityId').equals(target.id).count())
    )
      stop()
  }
  for (const [index, member] of members.entries()) {
    const row = pending.rows[index]
    if (
      !row?.seq ||
      !ownsEntry(row, owner) ||
      (pending.status === 'queued'
        ? row.status !== 'pending' || row.attempts !== 0
        : row.status !== 'in-flight' || !Number.isSafeInteger(row.attempts) || row.attempts < 1) ||
      (await intents(db).get(row.opId)) ||
      row.entityId !== member.id ||
      row.entityType !== member.type ||
      row.baseRevision !== member.base ||
      !exact(
        row.mutation,
        member.op === 'put' ? { op: 'put', body: member.body } : { op: member.op },
      ) ||
      !exact(await outbox.get(row.seq), row)
    )
      stop()
  }
}

export interface Claim {
  push: V2Push
  pending: Pending[]
  uncertain: boolean
}

/** Never send a previously attempted command until its status has been checked. */
export async function claimCommands(
  db: Dexie,
  owner: ReplicaOwner,
  now: number,
): Promise<Claim | null> {
  return db.transaction('rw', db.tables, async () => {
    await verifyOwner(db, owner)
    const disputed = await outputIsolation(db, owner)
    const candidates: Pending[] = []
    let after = 0
    // FIFO is per physical key, including guard keys. Never parse a foreign command
    // to decide what to send, and never turn a storage exception into a queue skip.
    while (candidates.length < 2) {
      const batch = await commands(db).where(':id').above(after).limit(16).toArray()
      for (const row of batch) {
        after = row.ordinal ?? stop()
        if (
          !matches(row, owner) ||
          row.status === 'blocked' ||
          row.predecessors.length ||
          (candidates[0] && candidates[0].status !== row.status)
        )
          continue
        try {
          await verify(db, owner, row, disputed)
          if (!beforeClaim(owner, [row.command])) continue
          candidates.push(row)
          if (candidates.length === 2) break
        } catch (error) {
          if (!(error instanceof EvidenceHold)) throw error
        }
      }
      if (batch.length < 16) break
    }
    if (!candidates.length) return null
    const uncertain = candidates[0]?.status === 'attempted'
    const push = beforeClaim(
      owner,
      candidates.map((row) => row.command),
    )
    if (!push) stop()
    const pending = candidates.slice(0, push.commands.length)
    for (const row of pending) {
      if (!uncertain) {
        row.status = 'attempted'
        for (const entry of row.rows) {
          entry.status = 'in-flight'
          entry.attempts++
          entry.lastAttemptAt = now
        }
        if (row.rows.length) await libraryTables(db).outbox.bulkPut(row.rows)
        await commands(db).put(row)
      }
    }
    return { push, pending, uncertain }
  })
}

export async function recheckClaim(db: Dexie, owner: ReplicaOwner, claim: Claim) {
  await verifyOwner(db, owner)
  if (
    !exact(
      beforeClaim(
        owner,
        claim.pending.map((row) => row.command),
      ),
      claim.push,
    )
  )
    stop()
  const disputed = await outputIsolation(db, owner)
  for (const pending of claim.pending) {
    if (!pending.ordinal || !exact(await commands(db).get(pending.ordinal), pending)) stop()
    await verify(db, owner, pending, disputed)
  }
}

/** All digest work finishes before opening the settlement transaction. A status miss is
 * uncertainty, not a rejection, permission to rebase, or evidence of a successful send. */
export async function validateOutcomes(
  requested: Claim,
  response: Pick<V2Push, 'deviceId' | 'libraryId' | 'epoch'>,
  received: (V2Receipt | null)[],
) {
  const { claim, outcomes } = structuredClone({ claim: requested, outcomes: received })
  const { libraryId, deviceId, epoch, commands } = claim.push
  if (
    response.libraryId !== libraryId ||
    response.deviceId !== deviceId ||
    response.epoch !== epoch ||
    outcomes.length !== commands.length
  )
    stop()
  const sequences = new Set<number>()
  for (const [index, command] of commands.entries()) {
    const result = outcomes[index]
    if (result === null && claim.uncertain) continue
    const receipt = V2ReceiptSchema.parse(result)
    // The batch has distinct physical keys. Even old facts returned for
    // guards or repeated deletes cannot share a sequence with another key.
    for (const fact of [...receipt.members, ...receipt.guards]) {
      if (fact.seq === null) continue
      if (sequences.has(fact.seq)) stop()
      sequences.add(fact.seq)
    }
    const digest = await fingerprint({ libraryId, deviceId, epoch, command }, (text) =>
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
    )
    if (
      receipt.opId !== command.opId ||
      receipt.digest !== digest ||
      receipt.reason === 'ID_REUSE' ||
      receipt.members.length !== command.members.length ||
      receipt.guards.length !== command.guards.length
    )
      stop()
    for (const [position, entry] of [...command.members, ...command.guards].entries()) {
      const fact =
        position < command.members.length
          ? receipt.members[position]
          : receipt.guards[position - command.members.length]
      if (
        !fact ||
        fact.id !== entry.id ||
        (fact.type !== entry.type && receipt.reason !== 'TYPE') ||
        fact.state === 'unknown' ||
        (fact.revision !== null && fact.revision > (fact.seq ?? 0)) ||
        (fact.state === 'tombstone' &&
          (fact.editSeq !== fact.seq || fact.updatedAt !== fact.deletedAt))
      )
        stop()
      if (receipt.reason !== null) continue
      if (!('op' in entry)) {
        if (fact.revision !== entry.base) stop()
      } else if (entry.op === 'delete') {
        if (fact.state !== 'tombstone' && !(fact.state === 'absent' && entry.base === null)) stop()
        if (fact.state === 'tombstone' && (fact.revision ?? 0) < Math.max(2, entry.base ?? 0))
          stop()
      } else if (
        fact.state !== 'live' ||
        fact.revision !== (entry.base ?? 0) + 1 ||
        (entry.op === 'put') !== (fact.editSeq === fact.seq)
      )
        stop()
    }
    if (!receipt.reason) checkMemberOrder(command, receipt)
  }
  // The commit closure captures the exact inputs validated before taking short locks.
  return (db: Dexie, owner: ReplicaOwner) => settleVerified(db, owner, claim, outcomes)
}

function checkMemberOrder(command: V2Command, receipt: V2Receipt) {
  // A delete may report a prior tombstone instead of appending a version.
  // The first put/retain anchors the contiguous suffix of newly written facts.
  const anchor = command.members.findIndex((item) => item.op !== 'delete')
  if (anchor < 0) return
  let first = receipt.members[anchor]?.seq ?? stop()
  let next = first + 1
  for (let index = anchor + 1; index < receipt.members.length; index++) {
    const seq = receipt.members[index]?.seq
    if (command.members[index]?.op === 'delete' && (seq ?? 0) < first) continue
    if (seq !== next++) stop()
  }
  for (let index = anchor - 1; index >= 0; index--) {
    const seq = receipt.members[index]?.seq
    if (seq === first - 1) first--
    else if ((seq ?? 0) >= first) stop()
  }
  if (receipt.guards.some((item) => (item.seq ?? 0) >= first)) stop()
}

async function verifyPriorFact(
  db: Dexie,
  owner: ReplicaOwner,
  intent: Intent,
  base: number | null,
  fact: V2Fact,
  mode: 'guard' | 'retain' | 'delete',
) {
  const parent = intent.parents[fact.id]
  let prior: V2Fact | undefined
  if (parent) {
    const predecessor = (await intents(db).get(parent))?.outcome ?? stop()
    prior =
      [...predecessor.members, ...predecessor.guards].find((item) => item.id === fact.id) ?? stop()
  } else {
    const stored = await db.table<Shadow, string>('shadow').get(fact.id)
    if (stored) {
      const version = shadowVersion(stored, owner) ?? stop()
      if (version.fact.type !== fact.type) stop()
      if (version.fact.revision === base) prior = version.fact
    }
  }
  // A command may already have drained while its version is still beyond
  // the pull cursor. Index members, not guards which can repeat indefinitely.
  if (!prior && base !== null) {
    const records = await intents(db).where('acceptedVersions').equals([fact.id, base]).toArray()
    if (!records.length) stop()
    for (const accepted of records) {
      if (!matches(accepted, owner)) stop()
      const outcome = V2ReceiptSchema.parse(accepted.outcome)
      if (outcome.reason || outcome.opId !== accepted.id || accepted.desired.opId !== accepted.id)
        stop()
      const index = outcome.members.findIndex(
        (item) => item.id === fact.id && item.type === fact.type && item.revision === base,
      )
      const member = accepted.desired.members[index],
        observed = outcome.members[index]
      if (!observed || member?.id !== fact.id || member.type !== fact.type) stop()
      // Several independent deletes may confirm the same immutable tombstone.
      if (prior && (observed.state !== 'tombstone' || !exact(prior, observed))) stop()
      prior = observed
    }
  }
  if (!prior) {
    if (mode === 'retain' || fact.state !== 'absent') stop()
    return
  }
  if (mode === 'delete' && prior.state === 'live') {
    if (
      prior.revision !== base ||
      fact.revision !== (base ?? 0) + 1 ||
      (fact.seq ?? 0) <= (prior.seq ?? 0)
    )
      stop()
    return
  }
  if (mode !== 'retain') {
    if (!exact(prior, fact)) stop()
    return
  }
  if (
    prior.state !== 'live' ||
    prior.revision !== base ||
    prior.editSeq !== fact.editSeq ||
    prior.updatedAt !== fact.updatedAt ||
    (prior.seq ?? 0) >= (fact.seq ?? 0)
  )
    stop()
}

async function bindSuccessor(db: Dexie, owner: ReplicaOwner, success: V2Receipt, next: Pending) {
  if (!matches(next, owner) || next.status !== 'queued') stop()
  const source = await intents(db).get(next.opId)
  if (
    !source ||
    !matches(source, owner) ||
    source.outcome ||
    !exact(await boundCommand(db, owner, source, next.predecessors), next.command)
  )
    stop()
  next.predecessors = next.predecessors.filter((id) => id !== success.opId)
  next.command = await boundCommand(db, owner, source, next.predecessors)
  for (const [index, entry] of next.rows.entries()) {
    if (
      !entry.seq ||
      !ownsEntry(entry, owner) ||
      entry.attempts !== 0 ||
      entry.status !== 'pending' ||
      !exact(await libraryTables(db).outbox.get(entry.seq), entry)
    )
      stop()
    const member = next.command.members[index] ?? stop()
    next.rows[index] = { ...entry, baseRevision: member.base }
  }
  await libraryTables(db).outbox.bulkPut(next.rows)
  await commands(db).put(next)
}

export async function settleCommands(
  db: Dexie,
  owner: ReplicaOwner,
  claim: Claim,
  outcomes: (V2Receipt | null)[],
) {
  const commit = await validateOutcomes(claim, owner, outcomes)
  return commit(db, owner)
}

function settleVerified(
  db: Dexie,
  owner: ReplicaOwner,
  claim: Claim,
  outcomes: (V2Receipt | null)[],
) {
  return db.transaction('rw', db.tables, async () => {
    await recheckClaim(db, owner, claim)
    let settled = 0
    const previousFloor = (await receiptFloor(db, owner)) ?? stop()
    let floor = previousFloor
    for (const [index, pending] of claim.pending.entries()) {
      const receipt = outcomes[index]
      if (!receipt) continue
      if (!pending.ordinal || receipt.opId !== pending.opId) stop()
      const intent = (await intents(db).get(pending.opId)) ?? stop()
      if (!receipt.reason && !pending.resolution) {
        for (const guard of receipt.guards) {
          const expected = intent.before.find((item) => item.target.id === guard.id) ?? stop()
          if (
            expected.target.type !== guard.type ||
            (expected.body && !expected.deleted && guard.state !== 'live')
          )
            stop()
          await verifyPriorFact(db, owner, intent, guard.revision, guard, 'guard')
        }
        for (const [position, member] of pending.command.members.entries())
          if (member.op === 'retain' || member.op === 'delete')
            await verifyPriorFact(
              db,
              owner,
              intent,
              member.base,
              receipt.members[position] ?? stop(),
              member.op,
            )
      }
      const tagSeq = receipt.reason
        ? 0
        : Math.max(
            0,
            ...receipt.members.map((fact) =>
              fact.type === 'tag' || fact.type === 'songTag' ? (fact.seq ?? 0) : 0,
            ),
          )
      const acceptedSeq = receipt.reason
        ? []
        : [...receipt.members, ...receipt.guards].flatMap((fact) =>
            fact.seq === null ? [] : [fact.seq],
          )
      const acceptedVersions: [string, number][] = []
      if (!receipt.reason)
        for (const fact of receipt.members)
          if (fact.revision !== null) acceptedVersions.push([fact.id, fact.revision])
      const resulting = {
        ...intent,
        outcome: receipt,
        ...(tagSeq ? { tagSeq } : {}),
        ...(acceptedSeq.length ? { acceptedSeq } : {}),
        ...(acceptedVersions.length ? { acceptedVersions } : {}),
      }
      // Validate reservations against the pre-settlement cut. Publishing this
      // receipt first would make a copy look like a competing unpulled sibling.
      if (!receipt.reason && pending.resolution) await finishResolution(db, owner, pending, receipt)
      await intents(db).put(resulting)
      if (receipt.reason !== null) {
        await commands(db).put({
          ...pending,
          status: 'blocked',
          rejected: resulting,
        })
        for (const fact of [...receipt.members, ...receipt.guards])
          await db.table('alternatives').add({
            id: crypto.randomUUID(),
            entityId: fact.id,
            libraryId: owner.libraryId,
            owner,
            opId: pending.opId,
            reason: receipt.reason,
            fact,
          })
        continue
      }
      if (!pending.resolution)
        for (const fact of receipt.members) await recordAccepted(db, owner, fact)
      for (const fact of [...receipt.members, ...receipt.guards])
        floor = Math.max(floor, fact.seq ?? 0)
      const successors = await intents(db).where('predecessors').equals(pending.opId).primaryKeys()
      if (successors.length) {
        const waiting = await commands(db).where('opId').anyOf(successors).toArray()
        for (const next of waiting)
          if (next.predecessors.includes(pending.opId))
            await bindSuccessor(db, owner, receipt, next)
      }
      await libraryTables(db).outbox.bulkDelete(pending.rows.map((entry) => entry.seq ?? stop()))
      await commands(db).delete(pending.ordinal)
      settled++
    }
    if (floor > previousFloor)
      await libraryTables(db).meta.put({
        key: RECEIPT_FLOOR,
        libraryId: owner.libraryId,
        value: { owner, seq: floor },
      })
    return settled
  })
}

/** A missing status can authorize only another exact attempt after a new /me. */
export function replayClaim(db: Dexie, owner: ReplicaOwner, claim: Claim, now: number) {
  return db.transaction('rw', db.tables, async () => {
    if (!claim.uncertain) stop()
    await recheckClaim(db, owner, claim)
    for (const pending of claim.pending) {
      for (const row of pending.rows) {
        row.attempts++
        row.lastAttemptAt = now
      }
      if (pending.rows.length) await libraryTables(db).outbox.bulkPut(pending.rows)
      await commands(db).put(pending)
    }
    return { ...claim, uncertain: false }
  })
}

async function recordAccepted(db: Dexie, owner: ReplicaOwner, fact: V2Fact) {
  const table = db.table<RecordOfType[EntityType], string>(TABLE_OF[fact.type])
  const local = await table.get(fact.id)
  if (local && !ownsRecord(local, owner.libraryId)) stop()
  if (local && fact.revision !== null && (local.revision ?? 0) < fact.revision)
    await table.put({ ...local, revision: fact.revision })
}
