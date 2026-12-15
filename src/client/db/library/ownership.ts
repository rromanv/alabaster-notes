import type { Dexie, Transaction } from 'dexie'

import { EntityTypeSchema, RESERVED_BODY_KEYS, type EntityType } from '../../../shared/entities'
import { readBootstrapRecord } from '../library-status'
import { isValidLibraryId, libraryDbName } from '../names'
import { libraryTables, type ConflictRecord, type OutboxEntry } from '../records'
import type { LibrarySession } from './access'
import { TABLE_OF, type RecordOfType } from './records'

export function sameOwner(current: LibrarySession | null, owner: LibrarySession): boolean {
  return current?.userId === owner.userId && current.libraryId === owner.libraryId
}

export function ownsDatabase(db: Dexie, owner: Pick<LibrarySession, 'libraryId'>): boolean {
  return isValidLibraryId(owner.libraryId) && db.name === libraryDbName(owner.libraryId)
}

/** Unlike an outbox row, an entity carries a library stamp but never an account stamp. */
export function ownsRecord(record: { readonly libraryId: string }, libraryId: string): boolean {
  return record.libraryId === libraryId && !('userId' in record)
}

/** Local recovery and export require enrollment, but do not consume sync metadata. */
export async function requireEnrollment(db: Dexie, owner: LibrarySession): Promise<void> {
  if (!ownsDatabase(db, owner) || (await readBootstrapRecord(db, owner)) === null) {
    throw new Error('Library ownership unavailable')
  }
}

/** Unknown body fields are portable, but an extra identity stamp is ambiguous. */
export function portableBody(body: unknown): boolean {
  return (
    typeof body !== 'object' ||
    body === null ||
    (!('userId' in body) && !RESERVED_BODY_KEYS.some((key) => Object.hasOwn(body, key)))
  )
}

export function ownsEntry(row: OutboxEntry, owner: LibrarySession): boolean {
  if (!sameOwner(row, owner)) return false
  const mutation = row.mutation
  if (typeof mutation !== 'object' || mutation === null) return true
  if ('userId' in mutation || 'libraryId' in mutation) return false
  return !('body' in mutation) || portableBody(mutation.body)
}

export function ownsConflict(conflict: ConflictRecord, owner: LibrarySession): boolean {
  return (
    ownsRecord(conflict, owner.libraryId) &&
    portableBody(conflict.local) &&
    portableBody(conflict.remote)
  )
}

export const entityKey = (type: string, id: string): string => `${type}:${id}`

export function ownershipTables(db: Dexie) {
  const { meta, outbox, conflicts } = libraryTables(db)
  return [meta, outbox, conflicts, ...Object.values(TABLE_OF).map((name) => db.table(name))]
}

const references = {
  arrangement: [['song', 'songId']],
  setlistEntry: [
    ['setlist', 'setlistId'],
    ['arrangement', 'arrangementId'],
  ],
  songTag: [
    ['song', 'songId'],
    ['tag', 'tagId'],
  ],
  song: [],
  setlist: [],
  tag: [],
} as const satisfies Record<EntityType, readonly (readonly [EntityType, string])[]>

/** Resolve contradictory stamps in the same transaction as the decision. Never read links from
 * an isolated payload. A missing local row alone is not evidence of another owner. */
export async function readIsolatedKeys(
  db: Pick<Dexie, 'table'>,
  owner: LibrarySession,
  rows?: readonly OutboxEntry[],
  conflicts?: readonly ConflictRecord[],
  targets: readonly { type: EntityType; id: string; checkSourceLinks?: boolean }[] = [],
): Promise<Set<string>> {
  const outbox = rows ?? (await db.table<OutboxEntry, number>('outbox').toArray())
  const conflictRows = conflicts ?? (await db.table<ConflictRecord, string>('conflicts').toArray())
  const isolated = new Set<string>()
  const pending = new Map<EntityType, Set<string>>()
  const records = new Map<string, RecordOfType[EntityType]>()
  const request = (type: EntityType, id: string) => {
    const ids = pending.get(type) ?? new Set<string>()
    ids.add(id)
    pending.set(type, ids)
  }
  const readRequested = async () => {
    for (const [type, ids] of pending) {
      const table = db.table<RecordOfType[EntityType], string>(TABLE_OF[type])
      for (const record of await table.bulkGet([...ids])) {
        if (record === undefined) continue
        const key = entityKey(type, record.id)
        if (!ownsRecord(record, owner.libraryId)) isolated.add(key)
        else records.set(key, record)
      }
    }
    pending.clear()
  }

  const subjects: {
    subject: OutboxEntry | ConflictRecord | null
    type: EntityType
    key: string
  }[] = []
  const include = (subject: OutboxEntry | ConflictRecord) => {
    const type = EntityTypeSchema.safeParse(subject.entityType)
    const key = entityKey(subject.entityType, subject.entityId)
    if (!type.success || typeof subject.entityId !== 'string') {
      isolated.add(key)
      return
    }
    request(type.data, subject.entityId)
    subjects.push({ subject, type: type.data, key })
  }
  for (const row of outbox) {
    if (!ownsEntry(row, owner)) isolated.add(entityKey(row.entityType, row.entityId))
    else include(row)
  }
  for (const conflict of conflictRows) {
    if (conflict.status !== 'open') continue
    if (!ownsConflict(conflict, owner))
      isolated.add(entityKey(conflict.entityType, conflict.entityId))
    else include(conflict)
  }
  for (const { type, id, checkSourceLinks } of targets) {
    request(type, id)
    // A new ID will sever the link to the original key. Validate the stored source graph
    // before copying, even when the source itself has no queued operation.
    if (checkSourceLinks) subjects.push({ subject: null, type, key: entityKey(type, id) })
  }
  if (pending.size > 0) await readRequested()

  const links: { key: string; type: EntityType; id: string | null }[] = []
  const referencedArrangements = new Set<string>()
  for (const { subject, type, key } of subjects) {
    if (isolated.has(key) || references[type].length === 0) continue
    const bodies: unknown[] = []
    if (subject === null) {
      const source = records.get(key)
      if (source !== undefined) bodies.push(source)
    } else if ('mutation' in subject) {
      const mutation = subject.mutation
      if (typeof mutation !== 'object' || mutation === null) continue
      // Deletes carry no body. Only a same-library tombstone can establish their parent links.
      const local = records.get(key)
      if ('op' in mutation && mutation.op === 'delete')
        bodies.push(local?.deletedAt != null ? local : null)
      else if ('body' in mutation) bodies.push(mutation.body)
    } else {
      bodies.push(subject.local, subject.remote)
      // An edit made during isolation intentionally leaves the stored comparison untouched.
      // Check the links on the current version too, before showing it or accepting a decision.
      const local = records.get(key)
      if (local !== undefined) bodies.push(local)
    }
    for (const body of bodies) {
      for (const [parent, field] of references[type]) {
        const value =
          typeof body === 'object' && body !== null
            ? (body as Record<string, unknown>)[field]
            : null
        const id = typeof value === 'string' && value !== '' ? value : null
        if (id === null && subject !== null && !('mutation' in subject)) continue
        links.push({ key, type: parent, id })
        if (parent === 'arrangement' && id !== null) referencedArrangements.add(id)
        if (id !== null && !records.has(entityKey(parent, id))) request(parent, id)
      }
    }
  }
  if (pending.size > 0) await readRequested()
  // Entries carry a cached song title even when the referenced arrangement has no queued edit.
  for (const id of referencedArrangements) {
    const key = entityKey('arrangement', id)
    if (isolated.has(key)) continue
    const record = records.get(key)
    const songId =
      record !== undefined &&
      'songId' in record &&
      typeof record.songId === 'string' &&
      record.songId !== ''
        ? record.songId
        : null
    links.push({ key, type: 'song', id: songId })
    if (songId !== null && !records.has(entityKey('song', songId))) request('song', songId)
  }
  if (pending.size > 0) await readRequested()
  // Apply song barriers before propagating arrangement barriers to entries.
  for (const parent of ['song', 'tag', 'setlist', 'arrangement'] as const) {
    if (isolated.size === 0) break
    const ambiguous = [...isolated].some((key) => key.startsWith(`${parent}:`))
    for (const link of links) {
      if (link.type !== parent) continue
      if (link.id === null ? ambiguous : isolated.has(entityKey(parent, link.id)))
        isolated.add(link.key)
    }
  }
  return isolated
}

/** Capture the original queue before a write can change a reference or tombstone. */
export async function readEditableWork(
  transaction: Transaction,
  owner: LibrarySession,
  targets?: readonly [EntityType, string][],
) {
  const pending = new Map<string, number>()
  const open = new Map<string, ConflictRecord>()
  if (targets?.length === 0) return { pending, open, partialBackup: false }
  const outbox = transaction.table<OutboxEntry, number>('outbox')
  const conflicts = transaction.table<ConflictRecord, string>('conflicts')
  const index = '[entityType+entityId]'
  const [rows, active] = await Promise.all([
    targets === undefined
      ? outbox.toArray()
      : outbox
          .where(index)
          .anyOf([...targets])
          .toArray(),
    (targets === undefined
      ? conflicts.where('status').equals('open')
      : conflicts
          .where(index)
          .anyOf([...targets])
          .filter((row) => row.status === 'open')
    ).toArray(),
  ])
  if (rows.length === 0 && active.length === 0) return { pending, open, partialBackup: false }

  // A child can inherit isolation from work outside the write set. Root entities cannot.
  const isolated = targets?.some(([type]) => references[type].length > 0)
    ? await readIsolatedKeys(transaction, owner)
    : await readIsolatedKeys(transaction, owner, rows, active)
  // A retried head may also be unsent. Only the physical tail can absorb another edit.
  for (const row of rows) {
    const key = entityKey(row.entityType, row.entityId)
    if (isolated.has(key)) continue
    if (row.status === 'pending' && row.attempts === 0 && row.seq !== undefined)
      pending.set(key, row.seq)
    else pending.delete(key)
  }
  for (const conflict of active) {
    const key = entityKey(conflict.entityType, conflict.entityId)
    if (!isolated.has(key) && !open.has(key)) open.set(key, conflict)
  }
  return { pending, open, partialBackup: isolated.size > 0 }
}
