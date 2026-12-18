import type { Dexie } from 'dexie'
import { z } from 'zod'
import { IdSchema } from '../../../shared/ids'
import { foldKey } from '../../../shared/fold-key'

import {
  referencesOf,
  V2PageSchema,
  V2ReadSchema,
  V2VersionSchema,
  V2_TARGET,
  type V2Page,
  type V2Read,
  type V2Version,
} from '../../../shared/api/sync-v2'
import { ENTITY_BODY_SCHEMAS, type EntityType } from '../../../shared/entities'
import { canonicalJson, encodedSize, fingerprint } from '../../../shared/lossless-json'
import type { BootstrapPayload } from '../bootstrap-commit'
import { libraryTables } from '../records'
import type { Profile } from '../profiles'
import {
  acceptedEcho,
  collidingKeys,
  receiptFloor,
  replicaOwner,
  verifyAcknowledgments,
  type ReplicaOwner,
  type SurvivorPin,
} from './commands'
import { ownsRecord, readIsolatedKeys } from './ownership'
import { pinState } from './pin-state'
import { shadowRow, shadowVersion, type Shadow } from './shadow'
import {
  bodyOf,
  localRevOf,
  recordOf,
  TABLE_OF,
  touchedAtOf,
  touchRevOf,
  type RecordOfType,
} from './records'
import { readSyncMetaInTx } from './sync-operations'

function invalid(): never {
  throw new Error('Invalid replica cut')
}
const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right)
const scopeOf = ({ userId, libraryId, deviceId, enrolledAt, deviceRegisteredAt }: Profile) => ({
  userId,
  libraryId,
  deviceId,
  enrolledAt,
  deviceRegisteredAt,
})

/** A server cursor is always a sequence, never an ID selected from a local row. */
export function nextRead(request: V2Read, page: V2Page, received: number): V2Read | null {
  V2PageSchema.parse(page)
  if (
    request.mode !== page.mode ||
    request.libraryId !== page.libraryId ||
    request.deviceId !== page.deviceId ||
    (request.epoch !== null && page.epoch !== request.epoch) ||
    request.after !== page.after ||
    (request.high !== null && (page.high !== request.high || page.total !== request.total)) ||
    page.high < page.after ||
    (page.mode === 'changes' && page.high - page.after + received !== page.total) ||
    page.total > page.high ||
    received + page.items.length > page.total
  )
    invalid()
  let position = page.after
  let bytes = 0
  for (const item of page.items) {
    const seq = item.fact.seq ?? invalid()
    if (
      seq > page.high ||
      item.firstSeq > seq ||
      seq <= item.ordinal ||
      seq - item.ordinal + item.size - 1 > page.high ||
      (item.fact.editSeq ?? 0) < item.firstSeq ||
      (item.fact.revision === 1) !== (item.firstSeq === seq) ||
      (item.fact.revision ?? 0) > seq - item.firstSeq + 1 ||
      (item.fact.state === 'tombstone' && (item.fact.revision === 1 || item.fact.editSeq !== seq))
    )
      invalid()
    if (request.mode === 'full' ? item.firstSeq <= position : seq !== position + 1) invalid()
    position = request.mode === 'full' ? item.firstSeq : seq
    if (item.body) bytes += encodedSize(canonicalJson(item.body))
  }
  if (bytes > V2_TARGET) invalid()
  const done = received + page.items.length === page.total
  if (
    done !== (page.next === null) ||
    (!done && (!page.items.length || page.next !== position)) ||
    (request.mode === 'changes' && done !== (position === page.high))
  )
    invalid()
  return done
    ? null
    : { ...request, epoch: page.epoch, high: page.high, total: page.total, after: position }
}

function project(item: V2Version, libraryId: string) {
  const { fact, body } = item
  const { type, id, revision, updatedAt, deletedAt } = fact
  if (!body || updatedAt === null || !revision) invalid()
  const parsed = ENTITY_BODY_SCHEMAS[type].parse(body)
  return recordOf(type, parsed, { id, libraryId, revision, updatedAt, deletedAt })
}

function graph(versions: Map<string, V2Version>) {
  for (const { fact, body } of versions.values()) {
    for (const link of referencesOf(fact.type, body)) {
      const parent = versions.get(link.id)
      if (
        (parent && parent.fact.type !== link.type) ||
        (!link.optional && parent?.fact.state !== 'live')
      )
        invalid()
    }
  }
}

export function fullPayload(profile: Profile, pages: V2Page[]): BootstrapPayload {
  const { libraryId, deviceId, userId, enrolledAt, deviceRegisteredAt } = profile
  if (deviceRegisteredAt === null) invalid()
  let request: V2Read | null = {
    libraryId,
    deviceId,
    epoch: null,
    mode: 'full',
    high: null,
    total: null,
    after: 0,
  }
  const versions = new Map<string, V2Version>()
  const activity = new Map<string, { seq: number; at: number }>()
  for (const page of pages) {
    if (!request) invalid()
    request = nextRead(request, page, versions.size)
    for (const row of page.activity ?? []) activity.set(row.id, row)
    for (const item of page.items) {
      if (versions.has(item.fact.id)) invalid()
      versions.set(item.fact.id, item)
    }
  }
  const first = pages[0]
  if (!first || request || first.total !== versions.size) invalid()
  graph(versions)
  for (const { fact, body } of versions.values()) {
    for (const ref of referencesOf(fact.type, body)) {
      if (ref.type !== 'song') continue
      const latest = activity.get(ref.id) ?? invalid()
      if (
        latest.seq < (fact.editSeq ?? invalid()) ||
        (latest.seq === fact.editSeq && latest.at !== fact.updatedAt)
      )
        invalid()
    }
  }
  const records: BootstrapPayload['records'] = {
    songs: [],
    arrangements: [],
    setlists: [],
    setlistEntries: [],
    tags: [],
    songTags: [],
  }
  const totals = { song: 0, arrangement: 0, setlist: 0, setlistEntry: 0, tag: 0, songTag: 0 }
  for (const entry of versions.values()) {
    if (entry.fact.state !== 'live') continue
    const type = entry.fact.type
    const list = records[TABLE_OF[type]] as RecordOfType[EntityType][]
    const record = project(entry, libraryId)
    if (type === 'song') {
      const latest = activity.get(record.id) ?? invalid()
      Object.assign(record, { touchedAt: latest.at, touchRev: 1 })
    }
    list.push(record)
    totals[type]++
  }
  return {
    libraryId,
    userId,
    records,
    totals,
    cursor: String(first.high),
    replica: {
      epoch: first.epoch,
      deviceId,
      enrolledAt,
      deviceRegisteredAt,
      versions: [...versions.values()],
    },
  }
}

interface EnrollmentPage {
  id: string
  libraryId: string
  after: number
  principal: ReturnType<typeof scopeOf>
  page: V2Page
  digest: string
  received: number
  request: V2Read
}
const enrollment = (db: Dexie) => db.table<EnrollmentPage, string>('enrollmentPages')

const cooldownKey = (profile: Profile | null) => `enroll-retry:${profile?.libraryId ?? 'initial'}`
const cooldownSchema = z.strictObject({
  key: z.string(),
  principal: z
    .strictObject({
      userId: IdSchema,
      libraryId: IdSchema,
      deviceId: IdSchema,
      enrolledAt: z.number().int().nonnegative(),
      deviceRegisteredAt: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  until: z.number().int().nonnegative(),
  failures: z.number().int().positive(),
})
export async function enrollmentCooldown(db: Dexie, profile: Profile | null) {
  const raw: unknown = await db.table('deviceState').get(cooldownKey(profile))
  if (raw === undefined) return null
  const saved = cooldownSchema.parse(raw)
  if (!same(saved.principal, profile ? scopeOf(profile) : null)) invalid()
  return saved
}

export async function recordEnrollmentCooldown(
  db: Dexie,
  profile: Profile | null,
  until: number | null,
) {
  const state = db.table('deviceState')
  return db.transaction('rw', state, async () => {
    const saved = await enrollmentCooldown(db, profile)
    const key = cooldownKey(profile)
    if (until === null) {
      if (saved) await state.delete(key)
      return
    }
    await state.put(
      cooldownSchema.parse({
        key,
        principal: profile ? scopeOf(profile) : null,
        until: Math.max(until, saved?.until ?? 0),
        failures: (saved?.failures ?? 0) + 1,
      }),
    )
  })
}

export function enrollmentDigest(
  profile: Profile,
  request: V2Read,
  page: V2Page,
  received: number,
) {
  return fingerprint({ principal: scopeOf(profile), request, page, received }, (text) =>
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  )
}

// Final membership is a network wait. Never publish a stale in-memory page, nor
// clear a different attempt's staging records after a successful publication.
export async function checkEnrollmentPages(
  db: Dexie,
  profile: Profile,
  expected: readonly EnrollmentPage[],
) {
  const pages = await enrollment(db).where('libraryId').equals(profile.libraryId).sortBy('after')
  if (!expected.length || pages.length !== expected.length) invalid()
  for (const [index, row] of pages.entries()) {
    if (
      row.id !== `${profile.libraryId}:${row.after}` ||
      !same(row.principal, scopeOf(profile)) ||
      row.after !== expected[index]?.after ||
      !same(row, expected[index])
    )
      invalid()
  }
  return pages
}

export function finishEnrollment(db: Dexie, profile: Profile, expected: readonly EnrollmentPage[]) {
  return db.transaction('rw', enrollment(db), async () => {
    const pages = await checkEnrollmentPages(db, profile, expected)
    await enrollment(db).bulkDelete(pages.map((page) => page.id))
  })
}

function initialEnrollment(profile: Profile): V2Read {
  const { libraryId, deviceId } = profile
  return {
    libraryId,
    deviceId,
    epoch: null,
    mode: 'full',
    high: null,
    total: null,
    after: 0,
  }
}

async function verifyEnrollmentPage(profile: Profile, row: EnrollmentPage) {
  const { libraryId, deviceId } = profile
  const request = V2ReadSchema.parse(row.request)
  if (
    !same(row.principal, scopeOf(profile)) ||
    row.libraryId !== libraryId ||
    row.id !== `${libraryId}:${row.after}` ||
    request.libraryId !== libraryId ||
    request.deviceId !== deviceId ||
    request.mode !== 'full' ||
    request.after !== row.after ||
    !Number.isSafeInteger(row.received) ||
    row.received < 0 ||
    row.digest !== (await enrollmentDigest(profile, request, row.page, row.received))
  )
    invalid()
  return nextRead(request, row.page, row.received)
}

/** A resumed turn needs only the last verified page. Recheck the complete chain
 * once before publication, outside account and performance locks. */
export async function pendingEnrollment(db: Dexie, profile: Profile) {
  const last = await enrollment(db)
    .where('[libraryId+after]')
    .between([profile.libraryId, 0], [profile.libraryId, Number.MAX_SAFE_INTEGER], true, true)
    .last()
  if (!last) return { request: initialEnrollment(profile), received: 0 }
  return {
    request: await verifyEnrollmentPage(profile, last),
    received: last.received + last.page.items.length,
  }
}

export async function verifiedEnrollment(db: Dexie, profile: Profile) {
  const saved = await enrollment(db).where('libraryId').equals(profile.libraryId).sortBy('after')
  let request: V2Read | null = initialEnrollment(profile)
  let received = 0
  for (const row of saved) {
    if (!request || !same(row.request, request) || row.received !== received) invalid()
    request = await verifyEnrollmentPage(profile, row)
    received += row.page.items.length
  }
  if (request) invalid()
  return {
    saved,
    payload: fullPayload(
      profile,
      saved.map((row) => row.page),
    ),
  }
}

export async function stageEnrollment(
  db: Dexie,
  profile: Profile,
  request: V2Read,
  page: V2Page,
  received: number,
  digest: string,
) {
  const next = nextRead(request, page, received)
  const { libraryId } = profile
  const principal = scopeOf(profile)
  await db.transaction('rw', enrollment(db), db.table('deviceState'), async () => {
    await enrollment(db).add({
      id: `${libraryId}:${page.after}`,
      libraryId,
      after: page.after,
      principal,
      page,
      digest,
      request,
      received,
    })
    await recordEnrollmentCooldown(db, profile, null)
  })
  return next
}

interface Progress {
  owner: ReplicaOwner
  request: V2Read
  received: number
  start: number
}
interface Staged {
  seq: number
  entityId: string
  opId: string
  libraryId: string
  owner: ReplicaOwner
  version: V2Version
}
const stage = (db: Dexie) => db.table<Staged, number>('staged')

async function progress(db: Dexie, owner: ReplicaOwner): Promise<Progress> {
  const actual = await replicaOwner(db, owner)
  if (!same(actual, owner)) invalid()
  const meta = await readSyncMetaInTx(db, owner)
  if (!meta) invalid()
  const { libraryId, deviceId, epoch } = owner
  const start = Number(meta.cursor)
  const row = await libraryTables(db).meta.get('replica-progress')
  if (!row)
    return {
      owner,
      start,
      received: 0,
      request: {
        libraryId,
        deviceId,
        epoch,
        mode: 'changes',
        after: start,
        high: null,
        total: null,
      },
    }
  if (!ownsRecord(row, libraryId)) invalid()
  const value = row.value as Progress
  const request = V2ReadSchema.parse(value.request)
  if (
    !same(value.owner, owner) ||
    !Number.isSafeInteger(value.received) ||
    value.received <= 0 ||
    request.high === null ||
    request.total === null ||
    request.high - start !== request.total ||
    request.total <= value.received ||
    value.start !== start ||
    request.libraryId !== libraryId ||
    request.deviceId !== deviceId ||
    request.epoch !== epoch ||
    request.mode !== 'changes' ||
    request.after !== start + value.received
  )
    invalid()
  return { ...value, request }
}

export function nextChanges(db: Dexie, owner: ReplicaOwner) {
  return db.transaction('r', libraryTables(db).meta, async () => progress(db, owner))
}

const STOP = 'replica-manual-stop'

export function markReplicaStop(db: Dexie, owner: ReplicaOwner) {
  const { meta } = libraryTables(db)
  return db.transaction('rw', meta, async () => {
    if (!same(owner, await replicaOwner(db, owner))) invalid()
    const previous = await meta.get(STOP)
    if (previous) {
      if (!ownsRecord(previous, owner.libraryId) || !same(previous.value, owner)) invalid()
      return
    }
    await meta.add({ key: STOP, libraryId: owner.libraryId, value: owner })
  })
}

/** Recheck the final cut and every queue in the same transaction as the stamp.
 * A peer can save between applying the last page and finishing a turn. */
export function completeReplicaTurn(
  db: Dexie,
  owner: ReplicaOwner,
  high: number,
  finished: number,
  manual: boolean,
) {
  return db.transaction('rw', db.tables, async () => {
    const { outbox, conflicts, meta } = libraryTables(db)
    const sync = await readSyncMetaInTx(db, owner)
    if (
      !same(owner, await replicaOwner(db, owner)) ||
      !sync ||
      sync.cursor !== String(high) ||
      ((await receiptFloor(db, owner)) ?? invalid()) > high ||
      sync.pullIncomplete ||
      sync.resyncRequired ||
      sync.discardedKeys.length ||
      (await outbox.count()) ||
      (await conflicts.where('status').equals('open').count()) ||
      (await meta.get('replica-progress')) ||
      (await stage(db).count()) ||
      (await db.table('commands').count()) ||
      (await db.table('alternatives').count())
    )
      return false
    const stop = await meta.get(STOP)
    if (stop) {
      if (!manual || !ownsRecord(stop, owner.libraryId) || !same(stop.value, owner)) return false
      await meta.delete(STOP)
    }
    await meta.put({
      key: 'sync',
      libraryId: owner.libraryId,
      value: {
        ...sync,
        replica: owner,
        lastSyncedAt: finished,
        lastAttemptAt: finished,
        nextRetryAt: null,
        consecutiveFailures: 0,
      },
    })
    return true
  })
}

export async function replicaStopped(db: Dexie) {
  return !!(
    (await libraryTables(db).meta.get(STOP)) ||
    (await db.table('alternatives').count()) ||
    (await db.table('commands').where('status').equals('blocked').count())
  )
}

/** Only changed keys, their old/new endpoints and siblings of the same command
 * participate. Propagate in both directions, including links removed by this cut. */
function components() {
  const links = new Map<string, Set<string>>()
  function connect(left: string, right: string) {
    if (left === right) return
    for (const [from, to] of [
      [left, right],
      [right, left],
    ] as const) {
      const peers = links.get(from) ?? new Set<string>()
      peers.add(to)
      links.set(from, peers)
    }
  }
  function propagate(held: Set<string>) {
    for (const id of held) for (const peer of links.get(id) ?? []) held.add(peer)
  }
  return { connect, propagate }
}

function shadowReader(db: Dexie, owner: ReplicaOwner) {
  const shadow = db.table<Shadow, string>('shadow')
  async function read(id: string) {
    const row = await shadow.get(id)
    if (!row) return undefined
    return shadowVersion(row, owner) ?? invalid()
  }
  // The caller's single transaction rolls this back with the cursor on any failure.
  async function apply(group: V2Version[]) {
    const updated = new Map(group.map((item) => [item.fact.id, item]))
    if (updated.size !== group.length) invalid()
    for (const { fact, body } of group) {
      for (const link of referencesOf(fact.type, body)) {
        const parent = updated.get(link.id) ?? (await read(link.id))
        if (
          (parent && parent.fact.type !== link.type) ||
          (!link.optional && parent?.fact.state !== 'live')
        )
          invalid()
      }
      if (
        fact.state === 'tombstone' &&
        (fact.type === 'song' || fact.type === 'setlist' || fact.type === 'tag')
      ) {
        // All remaining children must be removed or moved by this very command.
        // Stop after one more than the largest possible set of changed children.
        const children = await shadow
          .where('parents')
          .equals(fact.id)
          .limit(group.length + 1)
          .primaryKeys()
        if (children.some((id) => !updated.has(id))) invalid()
      }
    }
    await shadow.bulkPut(group.map((version) => shadowRow(owner, version)))
  }
  return { read, apply }
}

/** Never publish a prefix of a remote command. All materialized divergent versions remain
 * separate from the live graph, including changes on either side of a page boundary. */
export async function stageChanges(db: Dexie, expected: Progress, page: V2Page) {
  const { owner, request, received, start } = expected
  const next = nextRead(request, page, received)
  const { libraryId } = owner
  return db.transaction('rw', db.tables, async () => {
    if (!same(expected, await progress(db, owner))) invalid()
    const { outbox, conflicts, meta } = libraryTables(db)
    const staged = stage(db)
    const behind = page.high < ((await receiptFloor(db, owner)) ?? invalid())
    if (behind && request.high === null) invalid()
    if ((await staged.count()) !== received) invalid()
    await staged.bulkAdd(
      page.items.map((version) => ({
        seq: version.fact.seq ?? invalid(),
        entityId: version.fact.id,
        opId: version.opId,
        libraryId,
        owner,
        version,
      })),
    )
    if (next) {
      await meta.put({
        key: 'replica-progress',
        libraryId,
        value: { owner, start, received: received + page.items.length, request: next },
      })
      return 'more' as const
    }
    const buffered = await staged.orderBy('seq').toArray()
    if (buffered.length !== page.total) invalid()
    await verifyAcknowledgments(db, owner, start, buffered)
    const shadow = shadowReader(db, owner)
    const holds = db.table('alternatives')
    const changes = new Map<string, V2Version>()
    const previous = new Map<string, V2Version | undefined>()
    const preimages = new Map<number, V2Version>()
    const graphOfCut = components()
    const echoes = new Set<string>()
    const ownVersions = new Map<string, V2Version>()
    const held = new Set<string>()
    await holds.orderBy('entityId').eachUniqueKey((id) => {
      if (typeof id === 'string') held.add(id)
    })
    const pending = await outbox.toArray()
    const comparisons = await conflicts.toArray()
    const isolated = await readIsolatedKeys(db, owner, pending, comparisons)
    for (const key of isolated) held.add(key.slice(key.indexOf(':') + 1))
    await db.table<SurvivorPin>('pins').each((pin) => {
      if (pinState(pin, owner) !== 'released') for (const id of pin.keys) held.add(id)
    })
    for (const row of comparisons) if (row.status === 'open') held.add(row.entityId)
    const protectedKeys = new Set(held)
    await db
      .table('commands')
      .orderBy('keys')
      .eachUniqueKey((id) => {
        if (typeof id === 'string') held.add(id)
      })
    for (const row of pending) held.add(row.entityId)
    const group: V2Version[] = []
    const seen = new Set<string>()
    let current = '',
      ordinal = 0,
      size = 0
    for (const [index, row] of buffered.entries()) {
      const version = V2VersionSchema.parse(row.version)
      const { fact } = version
      if (
        !same(row.owner, owner) ||
        row.libraryId !== libraryId ||
        row.opId !== version.opId ||
        row.entityId !== fact.id ||
        row.seq !== start + index + 1 ||
        fact.seq !== row.seq
      )
        invalid()
      if (ordinal === size) {
        if (seen.has(version.opId)) invalid()
        seen.add(version.opId)
        current = version.opId
        size = version.size
        ordinal = 0
      }
      if (version.opId !== current || version.ordinal !== ordinal++ || version.size !== size)
        invalid()
      const prior = await shadow.read(fact.id)
      if (prior) preimages.set(row.seq, prior)
      if (!previous.has(fact.id)) previous.set(fact.id, prior)
      if (
        prior &&
        (prior.fact.type !== fact.type ||
          prior.fact.state === 'tombstone' ||
          prior.firstSeq !== version.firstSeq)
      )
        invalid()
      if (!prior && version.firstSeq !== row.seq) invalid()
      if (fact.revision !== (prior?.fact.revision ?? 0) + 1) invalid()
      if (
        fact.editSeq !== row.seq &&
        (!prior ||
          prior.fact.editSeq !== fact.editSeq ||
          prior.fact.updatedAt !== fact.updatedAt ||
          !same(prior.body, version.body))
      )
        invalid()
      changes.set(fact.id, version)
      graphOfCut.connect(fact.id, group[0]?.fact.id ?? fact.id)
      for (const body of [prior?.body ?? null, version.body]) {
        for (const ref of referencesOf(fact.type, body)) graphOfCut.connect(fact.id, ref.id)
      }
      group.push(version)
      if (ordinal === size) {
        if (
          group.every((item) => !protectedKeys.has(item.fact.id)) &&
          (await acceptedEcho(db, owner, group))
        ) {
          echoes.add(current)
          for (const item of group) ownVersions.set(item.fact.id, item)
        }
        await shadow.apply(group)
        group.length = 0
      }
    }
    if (ordinal !== size) invalid()
    if (changes.size) {
      const targets = Array.from(changes.values(), (item) => item.fact)
      for (const id of await collidingKeys(db, targets)) held.add(id)
      for (const [id, version] of changes) {
        const { fact } = version
        // Unlike entries and links, two tags may share no physical endpoint.
        // Do not project a remote spelling over a pending local reservation.
        if (fact.type === 'tag' && typeof version.body?.label === 'string') {
          const siblings = await libraryTables(db)
            .tags.where('normalizedLabel')
            .equals(foldKey(version.body.label))
            .toArray()
          for (const sibling of siblings) {
            if (sibling.id === id || sibling.deletedAt !== null) continue
            if (!changes.has(sibling.id)) held.add(id)
            else graphOfCut.connect(id, sibling.id)
          }
        }
        const local = await db.table<RecordOfType[EntityType], string>(TABLE_OF[fact.type]).get(id)
        const old = ownVersions.get(id) ?? previous.get(id)
        if (!local) {
          if (old?.fact.state === 'live') held.add(id)
          continue
        }
        if (!ownsRecord(local, libraryId) || local.revision === null || held.has(id)) {
          held.add(id)
          continue
        }
        const basis = local.revision === fact.revision ? version : old
        if (
          !basis ||
          local.revision !== basis.fact.revision ||
          (local.deletedAt !== null) !== (basis.fact.state === 'tombstone') ||
          (basis.body && !same(bodyOf(fact.type, local), basis.body))
        )
          held.add(id)
      }
      graphOfCut.propagate(held)
      // The final revision may only protect an earlier real edit. Use the edit
      // itself, and both sides of a move, so deletes and earlier parents count.
      const activity = new Map<string, number>()
      for (const {
        seq,
        version: { fact, body },
        opId,
      } of buffered) {
        if (held.has(fact.id) || echoes.has(opId) || seq !== fact.editSeq) continue
        const at = fact.updatedAt ?? invalid()
        if (fact.type === 'song') activity.set(fact.id, at)
        for (const value of [preimages.get(seq)?.body ?? null, body]) {
          for (const ref of referencesOf(fact.type, value))
            if (ref.type === 'song') activity.set(ref.id, at)
        }
      }
      for (const [id, version] of changes) {
        const { fact } = version
        if (held.has(id)) continue
        const table = db.table<RecordOfType[EntityType], string>(TABLE_OF[fact.type])
        const local = await table.get(id)
        if (local && (local.revision ?? 0) >= (fact.revision ?? invalid())) continue
        if (fact.state === 'tombstone') {
          if (local)
            await table.put({
              ...local,
              revision: fact.revision,
              updatedAt: fact.updatedAt ?? invalid(),
              deletedAt: fact.deletedAt,
              localRev: localRevOf(local) + 1,
            })
        } else {
          const changed =
            fact.editSeq !== (ownVersions.get(id) ?? previous.get(id))?.fact.editSeq || !local
          const record = changed
            ? project(version, libraryId)
            : { ...local, revision: fact.revision }
          if (fact.type === 'song' && changed && local) {
            const prior = local as RecordOfType['song']
            Object.assign(record, { touchRev: touchRevOf(prior), touchedAt: touchedAtOf(prior) })
          }
          await table.put({
            ...record,
            localRev: (local ? localRevOf(local) : 0) + Number(changed),
          })
        }
      }
      const { songs } = libraryTables(db)
      for (const [id, at] of activity) {
        if (held.has(id)) continue
        const song = await songs.get(id)
        if (!song || song.deletedAt !== null) continue
        if (!ownsRecord(song, libraryId)) invalid()
        await songs.put({
          ...song,
          touchRev: touchRevOf(song) + 1,
          touchedAt: Math.max(touchedAtOf(song), at),
        })
      }
      if (held.size)
        await holds.bulkAdd(
          buffered
            .filter((row) => held.has(row.entityId) && !echoes.has(row.opId))
            .map((row) => ({
              id: crypto.randomUUID(),
              libraryId,
              owner,
              entityId: row.entityId,
              version: row.version,
              prior: preimages.get(row.seq) ?? null,
              reason: 'incoming',
            })),
        )
    }
    const blocked = !!(
      pending.length ||
      isolated.size ||
      comparisons.some((row) => row.status === 'open') ||
      (await holds.count()) ||
      (await db.table('commands').count())
    )
    const sync = (await readSyncMetaInTx(db, owner)) ?? invalid()
    await meta.put({
      key: 'sync',
      libraryId,
      value: {
        ...sync,
        replica: owner,
        cursor: String(page.high),
        pullIncomplete: blocked || behind,
      },
    })
    await meta.delete('replica-progress')
    await staged.clear()
    return blocked ? ('held' as const) : behind ? ('behind' as const) : ('complete' as const)
  })
}
