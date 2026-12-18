import { z } from 'zod'

import { ENTITY_BODY_SCHEMAS, EntityTypeSchema, MAX_BODY_BYTES, type EntityType } from '../entities'
import { IdSchema } from '../ids'
import { canonicalJson, encodedSize, portableText } from '../lossless-json'

export const V2_TARGET = 262_144
export const V2_HARD_LIMIT = 512_000
export const V2_KEYS = 25
export const V2_PAGE_ROWS = 100
export const V2_STATEMENTS = 30
export const V2_BINDS = 70
// Three common parameters (library, sequence base, operation), five per version.
export const VERSIONS_PER_INSERT = Math.floor((V2_BINDS - 3) / 5)
export const KEYS_PER_UPDATE = Math.floor((V2_BINDS - 1) / 4)
const positive = z.number().int().positive()
const counter = z.number().int().nonnegative()
const opId = IdSchema.and(z.uuidv4())
const base = { id: IdSchema, type: EntityTypeSchema, base: positive.nullable() }
const body = z.record(z.string(), z.unknown())
const reserved = new Set([
  'userId',
  'deviceId',
  'ownerId',
  'epoch',
  'opId',
  'seq',
  'entityId',
  'entityType',
  'digest',
  'baseRevision',
  'localRev',
  'touchRev',
  'touchedAt',
])

export function validBody(type: EntityType, value: Record<string, unknown>): boolean {
  if (Object.keys(value).some((key) => reserved.has(key))) return false
  if (type === 'arrangement' && (typeof value.source !== 'string' || !portableText(value.source)))
    return false
  try {
    const serialized = canonicalJson(value)
    if (encodedSize(serialized) > MAX_BODY_BYTES) return false
    const result = ENTITY_BODY_SCHEMAS[type].safeParse(value)
    return result.success && canonicalJson(result.data) === serialized
  } catch {
    return false
  }
}

const memberSchema = z
  .discriminatedUnion('op', [
    z.strictObject({ ...base, op: z.literal('put'), body }),
    z.strictObject({ ...base, op: z.literal('delete') }),
    z.strictObject({ ...base, op: z.literal('retain') }),
  ])
  .refine((member) => member.op !== 'put' || validBody(member.type, member.body))

/** A never-attempted local retain can be waiting for a creation receipt. This
 * schema is not a wire contract: no endpoint admits an unbound retain. */
export const JournalCommandSchema = z
  .strictObject({
    opId,
    kind: z.enum(['change', 'check']),
    // A generated sibling name was checked against the complete graph at this cut.
    childrenThrough: positive.optional(),
    order: z
      .strictObject({
        setlistId: IdSchema,
        entries: z
          .array(IdSchema)
          .min(1)
          .max(V2_KEYS - 1),
      })
      .optional(),
    members: z.array(memberSchema).max(V2_KEYS),
    guards: z.array(z.strictObject(base)).max(V2_KEYS),
  })
  .refine((command) => {
    const keys = [...command.members, ...command.guards].map((entry) => entry.id)
    if (command.order) {
      const { setlistId, entries } = command.order
      const targets = [...command.members, ...command.guards]
      const ids = new Set(entries)
      if (
        command.kind !== 'change' ||
        ids.size !== entries.length ||
        !targets.some((item) => item.type === 'setlist' && item.id === setlistId) ||
        targets.filter((item) => item.type === 'setlistEntry').length !== entries.length ||
        targets.some((item) => item.type === 'setlistEntry' && !ids.has(item.id)) ||
        command.members.some(
          (item) =>
            (item.type !== 'setlistEntry' && !(item.id === setlistId && item.op === 'retain')) ||
            (item.op === 'put' && item.body.setlistId !== setlistId),
        )
      )
        return false
    }
    if (command.childrenThrough !== undefined) {
      const copy = command.members[0]
      if (
        command.members.length !== 1 ||
        copy?.type !== 'arrangement' ||
        copy.op !== 'put' ||
        copy.base !== null ||
        command.guards.length !== 2 ||
        !command.guards.some(
          (guard) => guard.type === 'song' && guard.id === copy.body.songId && guard.base !== null,
        ) ||
        !command.guards.some((guard) => guard.type === 'arrangement' && guard.base !== null)
      )
        return false
    }
    return (
      keys.length > 0 &&
      keys.length <= V2_KEYS &&
      new Set(keys).size === keys.length &&
      (command.kind === 'check') === (command.members.length === 0) &&
      command.guards.every(({ id }, index, list) => index === 0 || (list[index - 1]?.id ?? '') < id)
    )
  })
export type JournalCommand = z.infer<typeof JournalCommandSchema>
type JournalMember = JournalCommand['members'][number]
type BoundMember =
  | Exclude<JournalMember, { op: 'retain' }>
  | (Extract<JournalMember, { op: 'retain' }> & { base: number })
export const V2CommandSchema = JournalCommandSchema.refine(
  (command): command is Omit<JournalCommand, 'members'> & { members: BoundMember[] } =>
    command.members.every((member) => member.op !== 'retain' || member.base !== null),
)
export type V2Command = z.infer<typeof V2CommandSchema>

/** Before claiming, fit whole commands (including guards) or defer the independent
 * second one. Never split a command. Each DML has a separate affected-row assertion.
 * Includes reserves for existing references being removed, not just new references. */
export function statementCost(command: V2Command): number {
  const { members } = command
  let inserts = 0,
    updates = 0,
    edges = 0
  let removeEdges = false,
    children = false,
    activity = false
  for (const member of members) {
    const { type, op, base } = member
    if (op === 'delete' && base === null) continue
    if (base === null) inserts++
    else updates++
    if (op === 'retain') continue
    if (op === 'delete' && (type === 'song' || type === 'tag' || type === 'setlist'))
      children = true
    const links = type === 'arrangement' ? 1 : type === 'songTag' || type === 'setlistEntry' ? 2 : 0
    if (links && base !== null) removeEdges = true
    if (op === 'put') edges += links
    if (type === 'arrangement' || type === 'songTag') activity = true
  }
  const changes = inserts + updates
  // Authenticated head + ledger, keys, optional child probe; then debit, head and ledger.
  const dml =
    3 +
    Number(changes > 0) +
    Math.ceil(changes / VERSIONS_PER_INSERT) +
    Math.ceil(updates / KEYS_PER_UPDATE) +
    Number(inserts > 0) +
    Number(removeEdges) +
    Number(edges > 0) +
    2 * Number(activity)
  return 2 + Number(children || !!command.order) + 2 * dml
}

export function fitsStatements(commands: readonly V2Command[]): boolean {
  // A failed batch can require one primary ledger read before returning. On failure we
  // stop, except when a concurrent exact replay proves this command already settled.
  return commands.reduce((sum, command) => sum + statementCost(command) + 1, 0) <= V2_STATEMENTS
}

const scope = { libraryId: IdSchema, deviceId: IdSchema, epoch: IdSchema }
export const V2PushSchema = z
  .strictObject({ ...scope, commands: z.array(V2CommandSchema).min(1).max(2) })
  .refine((push) => {
    const keys = push.commands.flatMap((command) =>
      [...command.members, ...command.guards].map(({ id }) => id),
    )
    return (
      new Set(push.commands.map((cmd) => cmd.opId)).size === push.commands.length &&
      keys.length <= V2_KEYS &&
      new Set(keys).size === keys.length &&
      fitsStatements(push.commands) &&
      encodedSize(canonicalJson(push)) <= V2_HARD_LIMIT
    )
  })
export type V2Push = z.infer<typeof V2PushSchema>

/** The caller may mark only the returned prefix in flight. A null result is a local
 * refusal, not a reason to retry the head forever or split its members. */
export function beforeClaim(
  owner: Pick<V2Push, 'libraryId' | 'deviceId' | 'epoch'>,
  candidates: readonly JournalCommand[],
): V2Push | null {
  const { libraryId, deviceId, epoch } = owner
  let selected: V2Push | null = null
  for (const candidate of candidates.slice(0, 2)) {
    const attempt = V2PushSchema.safeParse({
      libraryId,
      deviceId,
      epoch,
      commands: [...(selected?.commands ?? []), candidate],
    })
    if (!attempt.success || (selected && encodedSize(canonicalJson(attempt.data)) > V2_TARGET))
      break
    selected = attempt.data
  }
  return selected
}

export const V2FactSchema = z
  .strictObject({
    id: IdSchema,
    type: EntityTypeSchema,
    state: z.enum(['live', 'tombstone', 'absent', 'unknown']),
    revision: positive.nullable(),
    seq: positive.nullable(),
    editSeq: positive.nullable(),
    updatedAt: counter.nullable(),
    deletedAt: counter.nullable(),
  })
  .refine((fact) => {
    const missing = fact.state === 'absent' || fact.state === 'unknown'
    return (
      [fact.revision, fact.seq, fact.editSeq, fact.updatedAt].every(
        (value) => (value === null) === missing,
      ) &&
      (fact.deletedAt !== null) === (fact.state === 'tombstone') &&
      (fact.editSeq === null || (fact.seq !== null && fact.editSeq <= fact.seq))
    )
  })
export type V2Fact = z.infer<typeof V2FactSchema>
export const V2ReceiptSchema = z
  .strictObject({
    opId,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(['accepted', 'already-applied', 'conflict', 'rejected']),
    reason: z
      .enum([
        'REVISION',
        'REFERENCE',
        'LIVE_CHILDREN',
        'TYPE',
        'ID_REUSE',
        'INVALID_GUARD',
        'CAPACITY',
      ])
      .nullable(),
    members: z.array(V2FactSchema).max(V2_KEYS),
    guards: z.array(V2FactSchema).max(V2_KEYS),
  })
  .refine(
    (receipt) =>
      (receipt.reason === null) ===
      (receipt.status === 'accepted' || receipt.status === 'already-applied'),
  )
export type V2Receipt = z.infer<typeof V2ReceiptSchema>
export const V2ResponseSchema = z.strictObject({
  ...scope,
  receipts: z.array(V2ReceiptSchema).min(1).max(2),
})
export const V2StatusSchema = z.strictObject({
  ...scope,
  outcomes: z.array(V2ReceiptSchema.nullable()).min(1).max(2),
})
export const V2VersionSchema = z
  .strictObject({
    fact: V2FactSchema,
    firstSeq: positive,
    body: body.nullable(),
    opId,
    ordinal: counter,
    size: positive.max(V2_KEYS),
  })
  .refine(
    ({ fact, firstSeq, body, ordinal, size }) =>
      fact.seq !== null &&
      firstSeq <= fact.seq &&
      ordinal < size &&
      (fact.state === 'live'
        ? body !== null && validBody(fact.type, body)
        : fact.state === 'tombstone' && body === null),
  )
export type V2Version = z.infer<typeof V2VersionSchema>

export const V2ReadSchema = z
  .strictObject({
    libraryId: IdSchema,
    deviceId: IdSchema,
    epoch: IdSchema.nullable(),
    mode: z.enum(['full', 'changes']),
    after: counter,
    high: counter.nullable(),
    total: counter.nullable(),
  })
  .refine(
    (query) =>
      (query.epoch !== null || (query.mode === 'full' && query.high === null)) &&
      (query.total === null) === (query.high === null) &&
      (query.high !== null
        ? query.after <= query.high
        : query.mode === 'changes' || query.after === 0),
  )
export type V2Read = z.infer<typeof V2ReadSchema>
export const V2PageSchema = z
  .strictObject({
    ...scope,
    mode: z.enum(['full', 'changes']),
    high: counter,
    total: counter,
    after: counter,
    next: counter.nullable(),
    items: z.array(V2VersionSchema).max(V2_PAGE_ROWS),
    activity: z
      .array(z.strictObject({ id: IdSchema, seq: positive, at: counter }))
      .max(V2_PAGE_ROWS)
      .optional(),
  })
  .refine((page) => {
    if (page.mode === 'changes') return page.activity === undefined
    const songs = page.items.filter(
      (item) => item.fact.type === 'song' && item.fact.state === 'live',
    )
    const activity = page.activity ?? []
    return (
      songs.length === activity.length &&
      songs.every(({ fact }, index) => {
        const row = activity[index]
        return (
          row?.id === fact.id &&
          row.seq <= page.high &&
          row.seq >= (fact.editSeq ?? Infinity) &&
          (row.seq !== fact.editSeq || row.at === fact.updatedAt)
        )
      })
    )
  })
export type V2Page = z.infer<typeof V2PageSchema>

export function referencesOf(type: EntityType, body: Record<string, unknown> | null) {
  const edges: { id: string; type: EntityType; optional: boolean }[] = []
  function add(parent: EntityType, optional = false) {
    edges.push({ id: IdSchema.parse(body?.[`${parent}Id`]), type: parent, optional })
  }
  if (body) {
    if (type === 'arrangement' || type === 'songTag') add('song')
    if (type === 'songTag') add('tag')
    if (type === 'setlistEntry') {
      add('setlist')
      add('arrangement', true)
    }
  }
  return edges
}
