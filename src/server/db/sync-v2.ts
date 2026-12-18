import {
  fitsStatements,
  KEYS_PER_UPDATE,
  referencesOf,
  VERSIONS_PER_INSERT,
  V2_BINDS,
  V2_STATEMENTS,
  V2PageSchema,
  V2ReceiptSchema,
  V2VersionSchema,
  V2_TARGET,
  type V2Command,
  type V2Fact,
  type V2Page,
  type V2Push,
  type V2Read,
  type V2Receipt,
  type V2Version,
} from '../../shared/api/sync-v2'
import {
  canonicalJson,
  encodedSize,
  fingerprint,
  parsePortableJson,
} from '../../shared/lossless-json'
import { ApiError } from '../http/errors'
import { foldKey } from '../../shared/fold-key'
import { d1, type Db } from './client'

type Binding = string | number | null
type Statement = [string, ...Binding[]]
type Scope = Pick<V2Push, 'libraryId' | 'deviceId'> & { epoch: string | null; userId: string }
interface Head {
  epoch: string
  head: number
  members: number
  outcomes: number
  expires_at: number
}
interface Stored {
  id: string
  seq: number
  first_seq: number
  op_id: string
  ordinal: number
  size: number
  facts: string
  bytes: number
  body: string | null
}
interface Ledger {
  user_id: string
  device_id: string
  epoch: string
  digest: string
  outcome: string
}

function blocked(): never {
  throw new ApiError('SERVICE_UNAVAILABLE')
}
const marks = (count: number) => Array<string>(count).fill('?').join(',')

/** Keep independent bounds on SQL statements, batches and bind parameters, including
 * race re-reads. Reserve the remaining invocation allowance for auth and routing. */
class Budget {
  private remaining = V2_STATEMENTS
  private readonly client: D1Database
  constructor(db: Db) {
    this.client = db.$client
  }
  async batch(statements: Statement[]) {
    if (
      statements.length > this.remaining ||
      statements.some((entry) => entry.length > V2_BINDS + 1)
    )
      blocked()
    this.remaining -= statements.length
    return d1(() => {
      const primary = this.client.withSession('first-primary')
      return primary.batch(
        statements.map(([sql, ...values]) => primary.prepare(sql).bind(...values)),
      )
    })
  }
}

function rows<T>(batch: D1Result[], index: number): T[] {
  const result = batch[index]
  if (!result?.success) blocked()
  return result.results as T[]
}

// An expired/missing allocation never grants capacity. The operator must reserve a disjoint
// share of the account budget outside HTTP. Nothing in this Worker can create an epoch.
function ready(scope: Scope, now: number | null): Statement {
  return [
    `SELECT c.epoch,h.head,h.members,h.outcomes,c.expires_at FROM sync_v2_control c
    JOIN sync_v2_heads h ON h.library_id=c.library_id
    JOIN libraries l ON l.id=c.library_id AND l.deleted_at IS NULL
    JOIN users u ON u.id=l.owner_user_id AND u.status='active'
    JOIN devices d ON d.user_id=u.id
    WHERE c.library_id=? AND u.id=? AND d.id=? AND c.phase='ready' AND c.assertion=1
      AND (? IS NULL OR c.expires_at>?) AND (? IS NULL OR c.epoch=?)`,
    scope.libraryId,
    scope.userId,
    scope.deviceId,
    now,
    now,
    scope.epoch,
    scope.epoch,
  ]
}

function headOf(batch: D1Result[]): Head {
  const result = rows<Head>(batch, 0)[0]
  if (
    !result ||
    ![result.head, result.members, result.outcomes].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    blocked()
  return result
}

// INSERT a CHECK-violating row on a false predicate, including zero matched rows. A
// conditional UPDATE alone is not a transaction assertion and may silently affect zero.
function requireChanges(count: number): Statement {
  return [
    `INSERT INTO sync_v2_heads(library_id,head,members,outcomes)
    SELECT '',-1,0,0 WHERE changes()<>?`,
    count,
  ]
}

function debit(
  scope: Scope,
  now: number,
  head: Head,
  writes: number,
  bytes: number,
  reads: number,
): Statement[] {
  const [query, ...args] = ready({ ...scope, epoch: head.epoch }, now)
  return [
    [
      `UPDATE sync_v2_control SET writes_left=writes_left-?, bytes_left=bytes_left-?,
    reads_left=reads_left-?, requests_left=requests_left-2 WHERE library_id=? AND EXISTS
    (${query} AND h.head=? AND h.members=? AND h.outcomes=?)`,
      writes,
      bytes,
      reads,
      scope.libraryId,
      ...args,
      head.head,
      head.members,
      head.outcomes,
    ],
    requireChanges(1),
  ]
}

function version(row: Stored): V2Version {
  const { memberCount, ...fact } = storedFacts(row.facts)
  if (memberCount > row.seq - row.ordinal + row.size - 1) blocked()
  const parsed = V2VersionSchema.parse({
    fact,
    firstSeq: row.first_seq,
    opId: row.op_id,
    ordinal: row.ordinal,
    size: row.size,
    body: row.body === null ? null : parsePortableJson(row.body, 65536),
  })
  if (
    parsed.fact.id !== row.id ||
    parsed.fact.seq !== row.seq ||
    (row.body !== null &&
      (canonicalJson(parsed.body) !== row.body || encodedSize(row.body) !== row.bytes))
  )
    blocked()
  return parsed
}

// Seal the directory cardinality at the end of each command alongside its immutable
// version facts. Historical full-page continuations can verify totals by primary key
// without recounting the library or depending on a newer live head.
function storedFacts(text: string) {
  const raw = parsePortableJson(text, 2048)
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('memberCount' in raw) ||
    typeof raw.memberCount !== 'number' ||
    !Number.isSafeInteger(raw.memberCount) ||
    raw.memberCount < 1
  )
    blocked()
  const { memberCount, ...fact } = raw
  return { memberCount, ...fact }
}

interface Admission extends Head {
  occupied?: number
  saved: string | null
  user_id: string
  device_id: string
  digest: string
  outcome: string
  saved_epoch: string
}

// An expired write allocation does not revoke authority to recover the exact recorded
// result. A paused/unknown epoch, unregistered device or inactive principal still denies.
function lookup(
  scope: Scope,
  opId: string,
  slots: string[] = [],
  replacing: string[] = [],
): Statement {
  const [gate, ...values] = ready(scope, null)
  // Check the final positions and associations, not intermediate reorder states.
  // The head CAS binds this indexed read to the same atomic admission.
  const probe = slots.length
    ? `, EXISTS (SELECT 1 FROM sync_v2_keys INDEXED BY sync_v2_logical
    WHERE library_id=? AND logical_key IS NOT NULL AND logical_key IN (${marks(slots.length)}) AND id NOT IN (${marks(replacing.length)})) AS occupied`
    : ''
  return [
    `SELECT gate.*,l.op_id AS saved,l.user_id,l.device_id,l.epoch AS saved_epoch,l.digest,l.outcome${probe}
    FROM (${gate}) gate LEFT JOIN sync_v2_ledger l ON l.library_id=? AND l.op_id=?`,
    ...(slots.length ? [scope.libraryId, ...slots, ...replacing] : []),
    ...values,
    scope.libraryId,
    opId,
  ]
}

function recovered(batch: D1Result[], index: number, scope: Scope, opId: string, digest: string) {
  const found = rows<Admission>(batch, index)[0]
  if (!found) blocked()
  if (found.saved === null) return null
  return replay(scope, opId, digest, { ...found, epoch: found.saved_epoch })
}

function replay(scope: Scope, opId: string, digest: string, row: Ledger): V2Receipt {
  if (
    row.user_id !== scope.userId ||
    row.device_id !== scope.deviceId ||
    row.epoch !== scope.epoch ||
    row.digest !== digest
  )
    return { opId, digest, status: 'rejected', reason: 'ID_REUSE', members: [], guards: [] }
  const receipt = V2ReceiptSchema.parse(parsePortableJson(row.outcome, 65536))
  if (receipt.digest !== digest || receipt.opId !== opId) blocked()
  return receipt.status === 'accepted' ? { ...receipt, status: 'already-applied' } : receipt
}

function plan(
  command: V2Command,
  head: Head,
  prior: Map<string, V2Version>,
  songActivity: number | undefined,
  outside: Set<string>,
  duplicate: boolean,
  digest: string,
  now: number,
) {
  const { members, guards, opId } = command
  const known = new Map<string, V2Command['members'][number] | V2Command['guards'][number]>(
    [...members, ...guards].map((item) => [item.id, item]),
  )
  const fact = ({ id, type }: Pick<V2Fact, 'id' | 'type'>): V2Fact =>
    prior.get(id)?.fact ?? {
      id,
      type,
      state: 'absent',
      revision: null,
      seq: null,
      editSeq: null,
      updatedAt: null,
      deletedAt: null,
    }
  const receipt: V2Receipt = {
    opId,
    digest,
    status: 'accepted',
    reason: null,
    members: members.map(fact),
    guards: guards.map(fact),
  }
  const reject = (reason: NonNullable<V2Receipt['reason']>) => ({
    receipt: {
      ...receipt,
      status: reason === 'INVALID_GUARD' ? ('rejected' as const) : ('conflict' as const),
      reason,
    },
    versions: [] as V2Version[],
  })
  // Child edits do not advance the song's content revision. The pre-read and
  // the head CAS together protect the reviewed name set, including child moves.
  if (
    command.childrenThrough !== undefined &&
    (command.childrenThrough > head.head ||
      songActivity === undefined ||
      songActivity > command.childrenThrough)
  )
    return reject('REVISION')
  if (command.order) {
    const { setlistId, entries } = command.order
    if (outside.has(setlistId)) return reject('LIVE_CHILDREN')
    const list = prior.get(setlistId)
    if (list?.fact.state !== 'live' || list.fact.type !== 'setlist') return reject('REFERENCE')
    let last = -1,
      previous = ''
    for (const id of entries) {
      const entry = prior.get(id)
      const position = entry?.body?.position
      if (
        entry?.fact.type !== 'setlistEntry' ||
        entry.body?.setlistId !== setlistId ||
        typeof position !== 'number' ||
        position < last ||
        (position === last && id <= previous)
      )
        return reject('REVISION')
      last = position
      previous = id
    }
  }
  if (duplicate) return reject('REVISION')
  const updates = new Map<string, V2Version>()
  for (const entry of known.values()) {
    const current = fact(entry)
    if (current.type !== entry.type) return reject('TYPE')
    if ('op' in entry && entry.op === 'delete' && current.state === 'tombstone') continue
    if (entry.base !== current.revision) return reject('REVISION')
    if (!('op' in entry)) continue
    if (current.state === 'tombstone') return reject('REVISION')
    if (entry.op === 'delete' && current.state === 'absent') continue
    if (entry.op === 'delete' && outside.has(entry.id)) return reject('LIVE_CHILDREN')
    const seq = head.head + updates.size + 1
    const body =
      entry.op === 'put'
        ? entry.body
        : entry.op === 'retain'
          ? (prior.get(entry.id)?.body ?? null)
          : null
    const next: V2Fact = {
      ...current,
      seq,
      revision: (current.revision ?? 0) + 1,
      state: body === null ? 'tombstone' : 'live',
      deletedAt: body === null ? now : null,
      editSeq: entry.op === 'retain' ? current.editSeq : seq,
      updatedAt: entry.op === 'retain' ? current.updatedAt : now,
    }
    updates.set(entry.id, {
      fact: next,
      body,
      firstSeq: prior.get(entry.id)?.firstSeq ?? seq,
      opId,
      ordinal: updates.size,
      size: 1,
    })
  }
  const versions = [...updates.values()]
  for (const change of versions) {
    change.size = versions.length
    const { id, type } = change.fact
    const old = prior.get(id)?.body ?? null
    for (const ref of referencesOf(type, old)) {
      if (known.get(ref.id)?.type !== ref.type) return reject('INVALID_GUARD')
    }
    for (const ref of referencesOf(type, change.body)) {
      if (known.get(ref.id)?.type !== ref.type) return reject('INVALID_GUARD')
      if (!ref.optional && (updates.get(ref.id) ?? prior.get(ref.id))?.fact.state !== 'live')
        return reject('REFERENCE')
    }
    V2VersionSchema.parse(change)
  }
  receipt.members = members.map((entry) => updates.get(entry.id)?.fact ?? fact(entry))
  return { receipt, versions }
}

function appendVersions(
  lib: string,
  head: number,
  opId: string,
  records: Binding[][],
): Statement[] {
  const statements: Statement[] = []
  for (let offset = 0; offset < records.length; offset += VERSIONS_PER_INSERT) {
    const chunk = records.slice(offset, offset + VERSIONS_PER_INSERT)
    // Ordinals and size are generated here, never taken from a client SQL fragment.
    const values = chunk.map((_, index) => {
      const ordinal = offset + index
      const slot = 4 + index * 5
      return `(?1,?2+${ordinal + 1},?${slot},?${slot + 1},?3,${ordinal},${records.length},?${slot + 2},?${slot + 3},?${slot + 4})`
    })
    statements.push(
      [`INSERT INTO sync_v2_versions VALUES ${values.join(',')}`, lib, head, opId, ...chunk.flat()],
      requireChanges(chunk.length),
    )
  }
  return statements
}

function advanceKeys(lib: string, updates: Binding[][]): Statement[] {
  const statements: Statement[] = []
  for (let start = 0; start < updates.length; start += KEYS_PER_UPDATE) {
    const chunk = updates.slice(start, start + KEYS_PER_UPDATE)
    statements.push(
      [
        `WITH patch(id,prior,seq,edited,slot) AS (VALUES ${chunk.map(() => '(?,?,?,?,?)').join(',')})
      UPDATE sync_v2_keys AS k SET latest=p.seq, logical_key=p.slot, activity=CASE WHEN p.edited=1 THEN p.seq ELSE k.activity END
      FROM patch AS p WHERE k.library_id=? AND k.id=p.id AND k.latest=p.prior`,
        ...chunk.flat(),
        lib,
      ],
      requireChanges(chunk.length),
    )
  }
  return statements
}

function logicalKey(type: V2Fact['type'], body: V2Version['body']) {
  if (!body) return null
  if (type === 'tag' && typeof body.label === 'string')
    return canonicalJson([type, foldKey(body.label)])
  if (type === 'songTag') return canonicalJson([type, body.songId, body.tagId])
  if (type === 'setlistEntry') return canonicalJson([type, body.setlistId, body.position])
  return null
}

async function admit(
  budget: Budget,
  scope: Scope,
  command: V2Command,
  now: number,
): Promise<V2Receipt> {
  const { libraryId: lib, userId, deviceId, epoch } = scope
  const { opId, members, guards } = command
  const digest = await fingerprint({ libraryId: lib, deviceId, epoch, command }, (text) =>
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  )
  const keys = [...members, ...guards].map(({ id }) => id)
  const changing = members.map(({ id }) => id)
  const slots = members.flatMap((member) => {
    const slot = member.op === 'put' ? logicalKey(member.type, member.body) : null
    return slot ? [slot] : []
  })
  const replacing = members.filter((member) => member.op !== 'retain').map((member) => member.id)
  const checks: Statement[] = [
    lookup(scope, opId, slots, replacing),
    [
      `SELECT k.id AS expected_id,k.type AS expected_type,k.activity,v.* FROM sync_v2_keys k LEFT JOIN sync_v2_versions v
      ON v.library_id=k.library_id AND v.seq=k.latest WHERE k.library_id=? AND k.id IN (${marks(keys.length)})`,
      lib,
      ...keys,
    ],
  ]
  const displaced = members
    .filter(
      ({ op, type, base }) =>
        op === 'delete' &&
        base !== null &&
        (type === 'song' || type === 'tag' || type === 'setlist'),
    )
    .map(({ id }) => id)
  if (command.order) {
    // At most 24 reviewed children: the parent index can stop at the first
    // unreviewed child, without loading or returning any of its identifiers.
    checks.push([
      `SELECT ? AS id WHERE EXISTS (SELECT 1 FROM sync_v2_edges WHERE library_id=? AND parent=? AND child NOT IN (${marks(command.order.entries.length)}) LIMIT 1)`,
      command.order.setlistId,
      lib,
      command.order.setlistId,
      ...command.order.entries,
    ])
  } else if (displaced.length)
    checks.push([
      `SELECT k.id FROM sync_v2_keys k WHERE k.library_id=? AND k.id IN (${marks(displaced.length)}) AND EXISTS (
    SELECT 1 FROM sync_v2_edges e WHERE e.library_id=k.library_id AND e.parent=k.id AND e.child NOT IN (${marks(changing.length)}) LIMIT 1)`,
      lib,
      ...displaced,
      ...changing,
    ])
  const initial = await budget.batch(checks)
  const head = headOf(initial)
  const existing = recovered(initial, 0, scope, opId, digest)
  if (existing) return existing
  if (!Number.isSafeInteger(head.expires_at) || head.expires_at <= now) blocked()
  const prior = new Map<string, V2Version>()
  let songActivity: number | undefined
  for (const row of rows<Stored & { expected_id: string; expected_type: string; activity: number }>(
    initial,
    1,
  )) {
    const value = version(row)
    if (row.id !== row.expected_id || row.expected_type !== value.fact.type || row.seq > head.head)
      blocked()
    if (
      command.childrenThrough !== undefined &&
      row.expected_type === 'song' &&
      guards.some((guard) => guard.id === row.id && guard.type === 'song')
    ) {
      if (
        !Number.isSafeInteger(row.activity) ||
        row.activity < (value.fact.editSeq ?? blocked()) ||
        row.activity > head.head
      )
        blocked()
      songActivity = row.activity
    }
    prior.set(row.id, value)
  }
  const outside = new Set(
    command.order || displaced.length ? rows<{ id: string }>(initial, 2).map(({ id }) => id) : [],
  )
  const duplicate =
    new Set(slots).size !== slots.length || rows<Admission>(initial, 0)[0]?.occupied === 1
  const { versions, receipt } = plan(
    command,
    head,
    prior,
    songActivity,
    outside,
    duplicate,
    digest,
    now,
  )
  const bodyRows: Binding[][] = [],
    updates: Binding[][] = [],
    edges: Binding[][] = []
  const writes: Statement[] = []
  const songs = new Map<string, number>()
  let bytes = 0,
    removed = 0
  const edited: string[] = []
  const creates = versions.filter(({ firstSeq, fact }) => firstSeq === fact.seq)
  const memberCount = head.members + creates.length
  for (const change of versions) {
    const { fact, firstSeq, body } = change
    const { seq, id, type } = fact
    if (seq === null) blocked()
    const text = body === null ? null : canonicalJson(body)
    const length = text === null ? 0 : encodedSize(text)
    bytes += length
    bodyRows.push([id, firstSeq, canonicalJson({ ...fact, memberCount }), length, text])
    const original = prior.get(id)
    if (original)
      updates.push([
        id,
        original.fact.seq,
        seq,
        seq === fact.editSeq ? 1 : 0,
        logicalKey(type, body),
      ])
    if (seq !== fact.editSeq) continue
    const old = referencesOf(type, original?.body ?? null)
    const next = referencesOf(type, body)
    for (const ref of [...old, ...next]) if (ref.type === 'song') songs.set(ref.id, seq)
    if (canonicalJson(old) === canonicalJson(next)) continue
    if (old.length) {
      edited.push(id)
      removed += old.length
    }
    for (const ref of next) edges.push([id, ref.id, ref.type])
  }
  writes.push(...appendVersions(lib, head.head, opId, bodyRows), ...advanceKeys(lib, updates))
  // Only schema-checked UUIDs, entity kinds and counters use JSON tuple transport.
  // Bodies and user metadata always stay opaque bound text, including lone surrogates.
  if (creates.length)
    writes.push(
      [
        `INSERT INTO sync_v2_keys SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),
       json_extract(value,'$[2]'),json_extract(value,'$[2]'),json_extract(value,'$[2]'),json_extract(value,'$[3]') FROM json_each(?)`,
        lib,
        canonicalJson(
          creates.map(({ fact, body }) => [
            fact.id,
            fact.type,
            fact.seq,
            logicalKey(fact.type, body),
          ]),
        ),
      ],
      requireChanges(creates.length),
    )
  if (edited.length)
    writes.push(
      [
        `DELETE FROM sync_v2_edges WHERE library_id=? AND child IN (${marks(edited.length)})`,
        lib,
        ...edited,
      ],
      requireChanges(removed),
    )
  if (edges.length)
    writes.push(
      [
        `INSERT INTO sync_v2_edges SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),
       json_extract(value,'$[2]') FROM json_each(?)`,
        lib,
        canonicalJson(edges),
      ],
      requireChanges(edges.length),
    )
  if (songs.size) {
    // VALUES keeps both directory key columns in the lookup. An UPDATE FROM
    // json_each can instead scan the entire library for each small edit.
    const activity = [...songs]
    writes.push(
      [
        `INSERT INTO sync_v2_activity SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)`,
        lib,
        now,
        canonicalJson(activity),
      ],
      requireChanges(songs.size),
      [
        `WITH edits(id,seq) AS (VALUES ${activity.map(() => '(?,?)').join(',')})
         UPDATE sync_v2_keys AS k SET activity=max(k.activity,edits.seq) FROM edits
         WHERE k.library_id=? AND k.id=edits.id AND k.type='song'`,
        ...activity.flat(),
        lib,
      ],
      requireChanges(songs.size),
    )
  }
  if (versions.length)
    writes.push(
      [
        'UPDATE devices SET last_sync_at=max(coalesce(last_sync_at,0),?) WHERE user_id=? AND id=?',
        now,
        userId,
        deviceId,
      ],
      requireChanges(1),
    )
  const outcome = canonicalJson(V2ReceiptSchema.parse(receipt))
  writes.push(
    [
      'UPDATE sync_v2_heads SET head=?,members=?,outcomes=outcomes+1 WHERE library_id=?',
      head.head + versions.length,
      head.members + creates.length,
      lib,
    ],
    requireChanges(1),
    [
      'INSERT INTO sync_v2_ledger VALUES (?,?,?,?,?,?,?,?)',
      lib,
      opId,
      userId,
      deviceId,
      epoch,
      digest,
      outcome,
      now,
    ],
    requireChanges(1),
  )
  const indexed = versions.filter(({ fact }) =>
    ['tag', 'songTag', 'setlistEntry'].includes(fact.type),
  ).length
  const cost =
    6 +
    4 * versions.length +
    2 * creates.length +
    3 * (removed + edges.length) +
    3 * songs.size +
    2 * indexed
  const growth =
    8192 * (1 + versions.length + creates.length + edges.length + songs.size + indexed) +
    bytes +
    encodedSize(outcome)
  try {
    await budget.batch([
      ...debit(scope, now, head, cost, growth, 100 + 24 * keys.length),
      ...writes,
    ])
    return receipt
  } catch {
    // Transport failure is not rollback evidence. Only an exact ledger hit can settle it.
    const reread = await budget.batch([lookup(scope, opId)])
    headOf(reread)
    return recovered(reread, 0, scope, opId, digest) ?? blocked()
  }
}

export async function pushV2(db: Db, userId: string, push: V2Push, now: number) {
  const { libraryId, deviceId, epoch, commands } = push
  if (!fitsStatements(commands)) throw new ApiError('UNPROCESSABLE_ENTITY')
  const budget = new Budget(db)
  const receipts: V2Receipt[] = []
  for (const command of commands)
    receipts.push(await admit(budget, { libraryId, deviceId, epoch, userId }, command, now))
  return { libraryId, deviceId, epoch, receipts }
}

export async function statusV2(db: Db, userId: string, push: V2Push) {
  const { libraryId, deviceId, epoch, commands } = push
  const scope = { libraryId, deviceId, epoch, userId }
  const digests = await Promise.all(
    commands.map((command) =>
      fingerprint({ libraryId, deviceId, epoch, command }, (text) =>
        crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
      ),
    ),
  )
  const batch = await new Budget(db).batch(commands.map((command) => lookup(scope, command.opId)))
  headOf(batch)
  const outcomes = commands.map((command, index) =>
    recovered(batch, index, scope, command.opId, digests[index] ?? blocked()),
  )
  return { libraryId, deviceId, epoch, outcomes }
}

/** Read only indexed candidates through a fixed high water mark. Charge and check the live
 * epoch in the same batch as each page; later commands cannot alter the chosen versions. */
export async function readV2(db: Db, userId: string, query: V2Read, now: number): Promise<V2Page> {
  const budget = new Budget(db)
  const scope = { ...query, userId }
  const head = headOf(await budget.batch([ready(scope, now)]))
  const { libraryId, deviceId, mode, after } = query
  const high = query.high ?? head.head
  if (high > head.head || after > high) throw new ApiError('CURSOR_EXPIRED')
  const start = mode === 'changes' && query.total !== null ? high - query.total : after
  if (start < 0 || start > after) throw new ApiError('CURSOR_EXPIRED')
  const boundaries = await budget.batch([
    [
      'SELECT facts FROM sync_v2_versions WHERE library_id=? AND seq=? AND ordinal=size-1',
      libraryId,
      high,
    ],
    mode === 'full'
      ? ['SELECT 1 FROM sync_v2_keys WHERE library_id=? AND first_seq=?', libraryId, start]
      : [
          'SELECT 1 FROM sync_v2_versions WHERE library_id=? AND seq=? AND ordinal=size-1',
          libraryId,
          start,
        ],
  ])
  const last = rows<{ facts: string }>(boundaries, 0)[0]
  if ((high > 0 && !last) || (start > 0 && rows(boundaries, 1).length !== 1))
    throw new ApiError('CURSOR_EXPIRED')
  const members = last ? storedFacts(last.facts).memberCount : 0
  if (members > high || (high === head.head && members !== head.members)) blocked()
  const total = mode === 'full' ? members : high - start
  if (query.total !== null && query.total !== total) throw new ApiError('CURSOR_EXPIRED')
  const candidates: Statement =
    mode === 'full'
      ? [
          `SELECT k.first_seq AS position,v.seq,v.bytes FROM sync_v2_keys k
        CROSS JOIN sync_v2_versions v ON v.library_id=k.library_id AND v.seq=(
          SELECT x.seq FROM sync_v2_versions x WHERE x.library_id=k.library_id AND x.id=k.id
          AND x.seq<=? ORDER BY x.seq DESC LIMIT 1)
        WHERE k.library_id=? AND k.first_seq>? AND k.first_seq<=? ORDER BY k.first_seq LIMIT 101`,
          high,
          libraryId,
          after,
          high,
        ]
      : [
          `SELECT seq AS position,seq,bytes FROM sync_v2_versions WHERE library_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT 101`,
          libraryId,
          after,
          high,
        ]
  const check = ready({ ...scope, epoch: head.epoch }, now)
  const [predicate, ...values] = check
  const page = await budget.batch([
    [
      `UPDATE sync_v2_control SET requests_left=requests_left-2,writes_left=writes_left-1,reads_left=reads_left-?
      WHERE library_id=? AND EXISTS (${predicate})`,
      mode === 'full' ? 1500 : 1000,
      libraryId,
      ...values,
    ],
    requireChanges(1),
    candidates,
  ])
  const positions = rows<{ position: number; seq: number; bytes: number }>(page, 2)
  const selected: number[] = []
  let used = 0
  for (const row of positions) {
    if (selected.length === 100 || used + row.bytes > V2_TARGET) break
    used += row.bytes
    selected.push(row.seq)
  }
  if (positions.length && !selected.length) blocked()
  const fetch: Statement[] = [check]
  for (let index = 0; index < selected.length; index += 69) {
    const chunk = selected.slice(index, index + 69)
    fetch.push([
      `SELECT * FROM sync_v2_versions WHERE library_id=? AND seq IN (${marks(chunk.length)})`,
      libraryId,
      ...chunk,
    ])
  }
  const batch = await budget.batch(fetch)
  headOf(batch)
  const bySeq = new Map<number, V2Version>()
  for (let index = 1; index < batch.length; index++) {
    for (const row of rows<Stored>(batch, index)) bySeq.set(row.seq, version(row))
  }
  const items = selected.map((seq) => bySeq.get(seq) ?? blocked())
  const songs = items.filter(
    (item) => mode === 'full' && item.fact.type === 'song' && item.fact.state === 'live',
  )
  const activity: NonNullable<V2Page['activity']> = []
  if (songs.length) {
    // One bounded primary-key seek per selected song, including child moves and
    // tombstones the latest-version directory can no longer associate with it.
    const queryActivity = await budget.batch([
      check,
      [
        `SELECT a.song_id,a.seq,a.edited_at FROM json_each(?) ids CROSS JOIN sync_v2_activity a
       WHERE a.library_id=? AND a.song_id=ids.value AND a.seq=(SELECT x.seq FROM sync_v2_activity x
       WHERE x.library_id=a.library_id AND x.song_id=ids.value AND x.seq<=? ORDER BY x.seq DESC LIMIT 1)`,
        canonicalJson(songs.map((item) => item.fact.id)),
        libraryId,
        high,
      ],
    ])
    headOf(queryActivity)
    const events = rows<{ song_id: string; seq: number; edited_at: number }>(queryActivity, 1)
    const latest = new Map(events.map((event) => [event.song_id, event]))
    for (const { fact } of songs) {
      const child = latest.get(fact.id)
      const seq = fact.editSeq ?? blocked()
      activity.push(
        child && child.seq > seq
          ? { id: fact.id, seq: child.seq, at: child.edited_at }
          : { id: fact.id, seq, at: fact.updatedAt ?? blocked() },
      )
    }
  }
  const next = positions.length > items.length ? positions[items.length - 1]?.position : null
  return V2PageSchema.parse({
    libraryId,
    deviceId,
    epoch: head.epoch,
    mode,
    after,
    high,
    total,
    items,
    ...(activity.length ? { activity } : {}),
    next,
  })
}
