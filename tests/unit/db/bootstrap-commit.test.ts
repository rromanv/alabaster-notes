import { IDBObjectStore } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'

import { projectItems, type ValidatedItem } from '@/bootstrap/project'
import { commitBootstrap, type BootstrapPayload } from '@/db/bootstrap-commit'
import { CreationForbidden } from '@/db/factory'
import { openExistingLibrary } from '@/db/library-schema'
import { readBootstrapRecord } from '@/db/library-status'
import { libraryDbName } from '@/db/names'
import { ManagedDatabase } from '@/db/open'
import { libraryTables } from '@/db/records'
import { LIBRARY_SCHEMA } from '@/db/schema/library'

import { ENTITY_BODY_SCHEMAS } from '../../../src/shared/entities'
import { ALICE, sampleItems, totalsOf } from '../../support/fake-api'
import { databaseNames, freshIndexedDb } from '../../support/idb'

/** The enrollment commit (A3 PLAN.md §4.4): all or nothing, into a fresh database only. */
function payload(): BootstrapPayload {
  const items = sampleItems()
  const validated = items.map(
    (item) =>
      ({
        type: item.type,
        id: item.id,
        revision: item.revision,
        updatedAt: item.updatedAt,
        body: ENTITY_BODY_SCHEMAS[item.type].parse(JSON.parse(item.data)),
      }) as ValidatedItem,
  )
  return {
    libraryId: ALICE.library,
    userId: ALICE.id,
    cursor: '7',
    totals: totalsOf(items),
    records: projectItems(validated, ALICE.library),
  }
}

async function contents(deps: ReturnType<typeof freshIndexedDb>['deps']) {
  const handle = openExistingLibrary(ALICE.library, deps)
  const state = await handle.open()
  if (state !== 'open' || handle.db === null) {
    handle.dispose()
    return { state, songs: 0, meta: null }
  }
  const tables = libraryTables(handle.db)
  const result = {
    state,
    songs: await tables.songs.count(),
    arrangements: await tables.arrangements.count(),
    meta: await readBootstrapRecord(handle.db, { userId: ALICE.id, libraryId: ALICE.library }),
  }
  handle.dispose()
  return result
}

describe('commitBootstrap', () => {
  it('creates the library and writes everything plus the completion record', async () => {
    const idb = freshIndexedDb()
    const result = await commitBootstrap(payload(), idb.deps, 42)
    expect(result.kind).toBe('committed')
    const stored = await contents(idb.deps)
    expect(stored).toMatchObject({ state: 'open', songs: 5, arrangements: 5 })
    expect(stored.meta?.value).toMatchObject({ status: 'complete', cursor: '7', completedAt: 42 })
    expect(await databaseNames(idb.raw)).toEqual([libraryDbName(ALICE.library)])
  })

  it('a failure mid-transaction leaves no records and no completion record', async () => {
    const idb = freshIndexedDb()
    const bad = payload()
    // A duplicate ID in the last store makes bulkAdd fail after earlier stores were written.
    const tag = bad.records.setlistEntries[0]
    const broken = {
      ...bad,
      records: { ...bad.records, setlistEntries: tag === undefined ? [] : [tag, tag] },
      totals: { ...bad.totals, setlistEntry: 2 },
    }
    expect((await commitBootstrap(broken, idb.deps, 1)).kind).toBe('failed')
    expect(await contents(idb.deps)).toMatchObject({ songs: 0, meta: null })
  })

  it('a count that does not match totals rolls everything back', async () => {
    const idb = freshIndexedDb()
    const wrong = { ...payload(), totals: { ...payload().totals, song: 6 } }
    expect((await commitBootstrap(wrong, idb.deps, 1)).kind).toBe('failed')
    expect(await contents(idb.deps)).toMatchObject({ songs: 0, meta: null })
  })

  it('never writes into a database that already holds records', async () => {
    const idb = freshIndexedDb()
    expect((await commitBootstrap(payload(), idb.deps, 1)).kind).toBe('committed')
    // A second, different snapshot for the same library: already complete, nothing changes.
    const again = await commitBootstrap({ ...payload(), cursor: '9' }, idb.deps, 2)
    expect(again.kind).toBe('already-complete')
    expect((await contents(idb.deps)).meta?.value.cursor).toBe('7')
  })

  it('records for another library are refused', async () => {
    const idb = freshIndexedDb()
    const base = payload()
    const song = base.records.songs[0]
    const foreign = {
      ...base,
      records: {
        ...base.records,
        songs: song === undefined ? [] : [{ ...song, libraryId: 'someone-else' }],
      },
      totals: { ...base.totals, song: 1 },
    }
    expect((await commitBootstrap(foreign, idb.deps, 1)).kind).toBe('failed')
    expect(await contents(idb.deps)).toMatchObject({ songs: 0 })
  })

  it('two commits racing without a lock: one commits, the other is already-complete', async () => {
    const idb = freshIndexedDb()
    const results = await Promise.all([
      commitBootstrap(payload(), idb.deps, 1),
      commitBootstrap(payload(), idb.deps, 2),
    ])
    expect(results.map((result) => result.kind).sort()).toEqual(['already-complete', 'committed'])
    expect((await contents(idb.deps)).songs).toBe(5)
  })

  it('a full disk is storage-full, and nothing is kept', async () => {
    const idb = freshIndexedDb()
    const add = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'add')
    Object.defineProperty(IDBObjectStore.prototype, 'add', {
      configurable: true,
      value: () => {
        throw new DOMException('full', 'QuotaExceededError')
      },
    })
    try {
      expect((await commitBootstrap(payload(), idb.deps, 1)).kind).toBe('storage-full')
    } finally {
      if (add !== undefined) Object.defineProperty(IDBObjectStore.prototype, 'add', add)
    }
    expect(await contents(idb.deps)).toMatchObject({ songs: 0, meta: null })
  })

  it('without the capability, create mode is still refused for a library', () => {
    const idb = freshIndexedDb()
    expect(
      () =>
        new ManagedDatabase({
          name: libraryDbName(ALICE.library),
          schema: LIBRARY_SCHEMA,
          mode: 'create-or-open',
          deps: idb.deps,
        }),
    ).toThrow(CreationForbidden)
  })
})
