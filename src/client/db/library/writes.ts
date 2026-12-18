import type { Dexie, Table } from 'dexie'

import { utf8Bytes } from '@/bootstrap/snapshot'

import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES, type EntityType } from '../../../shared/entities'
import type { Mutation } from '../../../shared/mutations'
import { isQuotaError } from '../bootstrap-commit'
import { readBootstrapRecord, readProfileBootstrap } from '../library-status'
import { libraryDbName } from '../names'
import { readActiveProfile, registryConsistent, readPendingLibraryDeletions } from '../profiles'
import { libraryTables, type SongRecord } from '../records'

import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { isReplica, queueReplica, type ReplicaEdit } from './commands'
import { entityKey, ownsRecord, readEditableWork, readIsolatedKeys } from './ownership'
import { bodyOf, localRevOf, TABLE_OF, touchRevOf, type RecordOfType } from './records'

/**
 * Every library write (B2 PLAN.md §4.2, SYN-01). One call is one transaction: the operation reads
 * the current records it depends on, checks its preconditions and queues changes; then each body
 * is validated and written with its outbox entry. Anything that fails rolls everything back, and
 * nothing is reported as saved unless the transaction completed.
 *
 * Operations await only Dexie calls inside the transaction (§17 AM9): any other await would let
 * IndexedDB commit early. Everything they need from outside is computed before `runWrite`.
 */
export type WriteResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'changed' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'stale'; readonly reason: StaleReason }
  | { readonly kind: 'storage-full' }
  | { readonly kind: 'failed' }

export type WriteFailure = Exclude<WriteResult<unknown>, { kind: 'ok' }>['kind']

/**
 * Why a write found no songbook to write to (B3 PLAN.md §9.1, §18 AM7). `closed`: the songbook is
 * briefly unavailable (a back/forward-cache suspend, a reconnect) while this account is still the
 * active one, so a later attempt can succeed. `switched`: another account's songbook is active now.
 */
export type StaleReason = 'closed' | 'switched'

/** A precondition failed: something changed since the musician last saw it. */
class Changed extends Error {
  override readonly name = 'Changed'
}

/** The operation awaited something outside the transaction (§17 AM9). */
class LeftTransaction extends Error {
  override readonly name = 'LeftTransaction'
}

class Invalid extends Error {
  override readonly name = 'Invalid'
}

class Stale extends Error {
  override readonly name = 'Stale'
  readonly reason: StaleReason
  constructor(reason: StaleReason) {
    super(reason)
    this.reason = reason
  }
}

type Kind = 'put' | 'delete' | 'touch'

interface Queued {
  readonly type: EntityType
  record: RecordOfType[EntityType]
  kind: Kind
  /** Song only: bump the local touch counter (any change to the song or its children). */
  touched: boolean
}

export interface WriteContext {
  readonly now: number
  readonly libraryId: string
  /** Check the original records and their parents before reusing them under new identities. */
  verifySources(sources: readonly { type: EntityType; id: string }[]): Promise<void>
  /** A spelling correction can depend on associations that did not need local writes. */
  protectTagKeeper(id: string): void
  protectEntryOrder(setlistId: string, entries: readonly string[]): void
  /** Raw lookup for existence checks (including tombstones). Check ownership before using data. */
  get<T extends EntityType>(type: T, id: string): Promise<RecordOfType[T] | undefined>
  /** Live records of a type matching an indexed field. */
  liveBy<T extends EntityType>(type: T, index: string, value: unknown): Promise<RecordOfType[T][]>
  /** Every live record of a type, as this write sees it. */
  liveAll<T extends EntityType>(type: T): Promise<RecordOfType[T][]>
  /** The current record if it is live; otherwise the write stops as `changed`. */
  live<T extends EntityType>(type: T, id: string): Promise<RecordOfType[T]>
  put<T extends EntityType>(type: T, record: RecordOfType[T]): void
  remove<T extends EntityType>(type: T, record: RecordOfType[T]): void
  /** Marks a song as changed without changing its synced body. */
  touch(song: SongRecord): void
  /** Stops the write: nothing is saved and the result is `changed`. */
  changed(): never
  /** Stops the write: nothing is saved and the result is `invalid`. */
  invalid(): never
}

export type Operation<T> = (context: WriteContext) => Promise<T>

/** Ordinary edits and restores must preserve the same isolated rows and conflict versions. */
export async function writeQueuedEdit(
  tables: ReturnType<typeof libraryTables>,
  session: LibrarySession,
  editable: Awaited<ReturnType<typeof readEditableWork>>,
  type: EntityType,
  record: RecordOfType[EntityType],
  kind: 'put' | 'delete',
  now: number,
  newId: () => string,
): Promise<void> {
  const key = entityKey(type, record.id)
  const body = bodyOf(type, record as never)
  const mutation: Mutation = kind === 'delete' ? { op: 'delete' } : { op: 'put', body }
  const seq = editable.pending.get(key)
  if (seq !== undefined) {
    await tables.outbox.update(seq, { opId: newId(), mutation })
  } else {
    await tables.outbox.add({
      opId: newId(),
      userId: session.userId,
      libraryId: session.libraryId,
      entityType: type,
      entityId: record.id,
      baseRevision: record.revision,
      mutation,
      status: 'pending',
      attempts: 0,
      createdAt: now,
    })
  }
  const conflict = editable.open.get(key)
  if (conflict !== undefined) {
    await tables.conflicts.put({
      ...conflict,
      local: body,
      localDeleted: kind === 'delete',
      localUpdatedAt: now,
    })
  }
}

/**
 * The songbook this write may touch. The active profile is checked first (§18 AM7): during a
 * switch the library handle closes, and that must read as `switched`, not as a brief closure.
 */
export async function checkIdentity(
  access: LibraryAccess,
  session: LibrarySession,
): Promise<Dexie> {
  const registry = access.registry()
  if (registry === null) throw new Stale('closed')
  // A registry that can't be read now is a brief closure, not a switch (§18 AM7).
  const active = await readActiveProfile(registry).catch(() => {
    throw new Stale('closed')
  })
  if (active?.userId !== session.userId || active.libraryId !== session.libraryId) {
    throw new Stale('switched')
  }
  const handle = access.library()
  const db = handle?.db ?? null
  if (handle === null || handle.state !== 'open' || db === null) throw new Stale('closed')
  if (db.name !== libraryDbName(session.libraryId)) throw new Stale('switched')
  if (isReplica(db)) {
    if (
      !registry.tables.some((table) => table.name === 'enrollmentPages') ||
      !(await registryConsistent(registry)) ||
      (await readPendingLibraryDeletions(registry)).includes(session.libraryId) ||
      !(await readProfileBootstrap(db, active)) ||
      access.registry() !== registry ||
      access.library() !== handle ||
      handle.db !== db
    )
      throw new Stale('switched')
  }
  return db
}

export async function runWrite<T>(
  access: LibraryAccess,
  session: LibrarySession,
  operation: Operation<T>,
  now: number,
  newId: () => string = () => crypto.randomUUID(),
): Promise<WriteResult<T>> {
  const work = async (): Promise<WriteResult<T>> => {
    const db = await checkIdentity(access, session)
    const tables = libraryTables(db)
    const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))
    const fresh = isReplica(db)
    const edits: ReplicaEdit[] = []
    const verified: { type: EntityType; id: string }[] = []
    let tagKeeper: string | undefined
    let order: { setlistId: string; entries: string[] } | undefined
    let value: T | undefined
    await db.transaction(
      'rw',
      fresh ? db.tables : [...entityTables, tables.outbox, tables.conflicts, tables.meta],
      async (transaction) => {
        // Every write is queued and only flushed at the end, so an operation that awaits anything
        // but this transaction (AM9) can only fail the whole write, never save part of it. This
        // check makes that failure immediate and explicit.
        const inside = (): void => {
          if (!transaction.active) throw new LeftTransaction()
        }
        const queue = new Map<string, Queued>()
        const table = <K extends EntityType>(type: K): Table<RecordOfType[K], string> =>
          db.table(TABLE_OF[type])
        const pending = <K extends EntityType>(type: K, id: string): RecordOfType[K] | undefined =>
          queue.get(entityKey(type, id))?.record as RecordOfType[K] | undefined
        const enqueue = (type: EntityType, record: RecordOfType[EntityType], kind: Kind): void => {
          const key = entityKey(type, record.id)
          const existing = queue.get(key)
          // A put or delete wins over a touch; a touch on a queued song just marks it touched.
          const nextKind = kind === 'touch' && existing !== undefined ? existing.kind : kind
          queue.set(key, {
            type,
            record,
            kind: nextKind,
            touched: (existing?.touched ?? false) || type === 'song',
          })
        }
        const context: WriteContext = {
          now,
          libraryId: session.libraryId,
          protectEntryOrder(setlistId, entries) {
            inside()
            if (order) throw new Invalid('Multiple entry orders')
            order = { setlistId, entries: [...entries] }
          },
          protectTagKeeper(id) {
            inside()
            if (tagKeeper !== undefined) throw new Invalid('Multiple tag keepers')
            tagKeeper = id
          },
          async verifySources(sources) {
            inside()
            if (!(await readBootstrapRecord(db, session))) throw new Changed('Enrollment changed')
            const isolated = await readIsolatedKeys(
              transaction,
              session,
              undefined,
              undefined,
              sources.map((source) => ({ ...source, checkSourceLinks: true })),
            )
            if (sources.some(({ type, id }) => isolated.has(entityKey(type, id)))) {
              throw new Changed('Source unavailable')
            }
            if (fresh) verified.push(...sources)
          },
          async get(type, id) {
            inside()
            return pending(type, id) ?? (await table(type).get(id))
          },
          async liveBy(type, index, value) {
            inside()
            const rows = await table(type)
              .where(index)
              .equals(value as string)
              .toArray()
            return rows
              .map((row) => pending(type, row.id) ?? row)
              .filter((row) => row.deletedAt === null && ownsRecord(row, session.libraryId))
          },
          async liveAll(type) {
            inside()
            const rows = await table(type).toArray()
            return rows
              .map((row) => pending(type, row.id) ?? row)
              .filter((row) => row.deletedAt === null && ownsRecord(row, session.libraryId))
          },
          async live(type, id) {
            inside()
            const record = await context.get(type, id)
            if (record?.deletedAt !== null || !ownsRecord(record, session.libraryId)) {
              throw new Changed('record unavailable')
            }
            return record
          },
          put(type, record) {
            inside()
            enqueue(type, record, 'put')
          },
          remove(type, record) {
            inside()
            // Queued as deleted, so later reads in this write already see the deletion.
            enqueue(type, { ...record, deletedAt: now }, 'delete')
          },
          touch(song) {
            inside()
            enqueue('song', pending('song', song.id) ?? song, 'touch')
          },
          changed() {
            throw new Changed('precondition')
          },
          invalid() {
            throw new Invalid('refused')
          },
        }
        value = await operation(context)
        inside()
        const targets: [EntityType, string][] = []
        const deleting = new Set<string>()
        for (const [key, entry] of queue) {
          if (entry.kind !== 'touch') targets.push([entry.type, entry.record.id])
          if (entry.kind === 'delete') deleting.add(key)
        }
        const editable = await readEditableWork(transaction, session, targets, deleting)
        if (!fresh && editable.losesPrerequisite) throw new Changed('Pending child work')
        for (const entry of queue.values()) await flush(entry)
        if (fresh)
          await queueReplica(db, session, edits, verified, now, undefined, tagKeeper, order)

        async function flush(entry: Queued): Promise<void> {
          const { type, kind } = entry
          let record = {
            ...entry.record,
            localRev: localRevOf(entry.record) + 1,
            ...(kind === 'touch' ? {} : { updatedAt: now }),
            ...(kind === 'delete' ? { deletedAt: now } : {}),
          } as RecordOfType[EntityType]
          if (!ownsRecord(record, session.libraryId)) throw new Invalid('library mismatch')
          if (type === 'song' && entry.touched) {
            const song = record as SongRecord
            record = { ...song, touchRev: touchRevOf(song) + 1, touchedAt: now }
          }
          if (kind !== 'touch') {
            const body = bodyOf(type, record as never)
            const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(body)
            if (!parsed.success || utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES) {
              throw new Invalid(`${type} body`)
            }
          }
          if (fresh && kind !== 'touch')
            edits.push({
              id: record.id,
              type,
              prior: await table(type).get(record.id),
              desired: record,
              kind,
            })
          await table(type).put(record)
          if (fresh) return
          if (kind === 'touch') return
          await writeQueuedEdit(tables, session, editable, type, record, kind, now, newId)
        }
      },
    )
    return { kind: 'ok', value: value as T }
  }

  try {
    const locks = access.locks
    return await (locks === undefined
      ? work()
      : locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work))
  } catch (error: unknown) {
    return failureOf(error)
  }
}

/** The result a failed write reports, for `runWrite` and the preference writes (B3 §6.4). */
export function failureOf(error: unknown): Exclude<WriteResult<never>, { kind: 'ok' }> {
  if (error instanceof Changed) return { kind: 'changed' }
  if (error instanceof Invalid) return { kind: 'invalid' }
  if (error instanceof Stale) return { kind: 'stale', reason: error.reason }
  if (isQuotaError(error)) return { kind: 'storage-full' }
  // Dexie wraps errors thrown inside the transaction callback; unwrap one level.
  const inner = (error as { inner?: unknown } | null)?.inner
  if (inner instanceof Changed) return { kind: 'changed' }
  if (inner instanceof Invalid) return { kind: 'invalid' }
  return { kind: 'failed' }
}
