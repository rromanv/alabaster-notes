import type { Dexie } from 'dexie'

import { readBootstrapRecord } from '../library-status'
import { libraryTables, type PreferenceRecord } from '../records'
import {
  GENERATION,
  readGeneration,
  sameGeneration,
  type WriteGeneration,
} from '../write-generation'
import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { ownsDatabase, ownsRecord } from './ownership'
import { checkIdentity } from './writes'

const DATE = 'backup.lastExportedAt'

// Only stored data values have an unambiguous representation here. In particular, never
// coerce an unrecognized structured clone to {} or string-replace an unpaired surrogate.
function frame(value: unknown, depth = 0): string {
  if (value === null) return 'n'
  if (value === undefined) return 'u'
  if (typeof value === 'boolean') return value ? 't' : 'f'
  if (typeof value === 'string') return `s${value.length}:${value}`
  if (typeof value === 'number' && Number.isFinite(value))
    return `d${Object.is(value, -0) ? '-0' : String(value)};`
  if (typeof value !== 'object' || depth >= 64) throw new TypeError('Unsupported stored value')
  const fields = Object.keys(value).sort()
  const array = Array.isArray(value)
  if (
    array
      ? fields.length !== value.length
      : Object.prototype.toString.call(value) !== '[object Object]'
  )
    throw new TypeError('Unsupported stored record')
  const entries: string[] = []
  for (const field of fields) {
    entries.push(frame(field), frame((value as Record<string, unknown>)[field], depth + 1))
  }
  return `${array ? 'a' : 'o'}${fields.length}:${entries.join('')}`
}

async function extend(previous: string, value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([previous, frame(value)]))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface ConsentCut {
  readonly db: Dexie
  readonly generation: WriteGeneration
  readonly token: string
  readonly contents: string
  readonly date: PreferenceRecord | null
  readonly partial: boolean
}

export async function unchanged(
  db: Dexie,
  owner: LibrarySession,
  cut: ConsentCut,
): Promise<boolean> {
  if (db !== cut.db || !db.isOpen() || !ownsDatabase(db, owner)) return false
  return db.transaction(
    'r',
    libraryTables(db).meta,
    async () =>
      sameGeneration(await readGeneration(db), cut.generation) &&
      !!(await readBootstrapRecord(db, owner)),
  )
}

/** Never hash inside a Dexie transaction. Bound each page and reject concurrent writes,
 * including change-and-revert between pages, by checking the monotone transaction stamp. */
export async function captureCut(
  db: Dexie,
  owner: LibrarySession,
  generation: WriteGeneration,
): Promise<ConsentCut | null> {
  let token = ''
  let partial = false
  try {
    token = await extend('', [owner.userId, owner.libraryId, generation.incarnation])
    for (const name of db.tables.map((table) => table.name).sort()) {
      const table = db.table<Record<string, unknown>, string | number>(name)
      let after: string | number | undefined
      for (;;) {
        const page = await (
          after === undefined ? table.orderBy(':id') : table.where(':id').above(after)
        )
          .filter(
            (record) =>
              !(name === 'preferences' && record.key === DATE) &&
              !(name === 'meta' && record.key === GENERATION),
          )
          .limit(32)
          .toArray()
        if (page.length === 0) break
        const last = page.at(-1)
        const key: unknown = last?.[String(table.schema.primKey.keyPath)]
        if (typeof key !== 'number' && typeof key !== 'string') return null
        after = key
        if (
          name !== 'meta' &&
          name !== 'outbox' &&
          name !== 'conflicts' &&
          page.some(
            (record) =>
              typeof record.libraryId !== 'string' ||
              (name === 'commands' || name === 'intents'
                ? record.userId !== owner.userId || record.libraryId !== owner.libraryId
                : !ownsRecord({ ...record, libraryId: record.libraryId }, owner.libraryId)),
          )
        )
          partial = true
        token = await extend(token, [name, page])
        if (page.length < 32) break
        if (!sameGeneration(await readGeneration(db), generation)) return null
      }
    }
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return null
    throw error
  }
  const date = (await libraryTables(db).preferences.get(DATE)) ?? null
  if (date && !ownsRecord(date, owner.libraryId)) return null
  const cut = {
    db,
    generation,
    contents: token,
    date,
    token: await extend(token, [generation.sequence, date]),
    partial,
  }
  return (await unchanged(db, owner, cut)) ? cut : null
}

/** The only permitted substitution after a successful handoff is this exact date row
 * and one committed generation. A peer's apparently identical write is still drift. */
export async function recordBackupDate(
  access: LibraryAccess,
  owner: LibrarySession,
  cut: ConsentCut,
  valid: () => boolean,
  now: number,
): Promise<ConsentCut | null> {
  const date = { key: DATE, libraryId: owner.libraryId, value: now, updatedAt: now }
  const commit = async () => {
    const db = await checkIdentity(access, owner)
    if (!valid() || db !== cut.db) return false
    const { preferences, meta } = libraryTables(db)
    return db.transaction('rw', preferences, meta, async () => {
      const stamp = await readGeneration(db)
      const previous = (await preferences.get(DATE)) ?? null
      if (
        !sameGeneration(stamp, cut.generation) ||
        frame(previous) !== frame(cut.date) ||
        !(await readBootstrapRecord(db, owner)) ||
        access.library()?.db !== db ||
        !valid()
      )
        return false
      await preferences.put(date)
      if (!valid()) throw new Error('Draft changed')
      return true
    })
  }
  const committed = await (access.locks
    ? access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, commit)
    : commit())
  if (!committed || !valid()) return null
  const expected = { ...cut.generation, sequence: cut.generation.sequence + 1 }
  const after = await captureCut(cut.db, owner, expected)
  if (
    !after ||
    after.contents !== cut.contents ||
    frame(after.date) !== frame(date) ||
    (await checkIdentity(access, owner)) !== cut.db ||
    !valid()
  )
    return null
  return after
}
