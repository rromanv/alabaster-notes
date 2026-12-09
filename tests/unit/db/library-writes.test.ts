import { describe, expect, it } from 'vitest'

import { titleKey } from '@/bootstrap/project'
import type { LockRequester } from '@/db/library/access'
import {
  addArrangement,
  createSong,
  deleteArrangement,
  deleteSong,
  duplicateSong,
  importBatch,
  setFlag,
  updateSong,
  type WriteDeps,
} from '@/db/library/operations'
import { bodyOf, localRevOf, recordOf, touchRevOf } from '@/db/library/records'
import { runWrite } from '@/db/library/writes'
import { libraryTables } from '@/db/records'

import { BOB, CAROL, sampleItems } from '../../support/fake-api'
import { enrolledLibrary, profileFor, type EnrolledLibrary } from '../../support/library-session'

/** B2 local writes (PLAN.md §4): atomic, checked inside the transaction, never stale. */
const FIELDS = {
  title: 'Luz del Alba',
  alternateTitle: null,
  language: 'es',
  notes: null,
  sourceReference: null,
}

/** The value, or a failed test (no non-null assertions). */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

let counter = 0
const ids = () => `90000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

async function setup(items = sampleItems(2)): Promise<{
  library: EnrolledLibrary
  deps: WriteDeps
  tables: ReturnType<typeof libraryTables>
}> {
  const library = await enrolledLibrary(items)
  const { access, handle } = await library.connection()
  const db = handle.db
  if (db === null) throw new Error('closed')
  return {
    library,
    deps: { access, session: library.session, now: () => 5000, newId: ids },
    tables: libraryTables(db),
  }
}

async function create(deps: WriteDeps, tags: string[] = []): Promise<string> {
  const result = await createSong(deps, {
    fields: FIELDS,
    draft: true,
    tags,
    arrangementName: 'Original',
    source: '{title: Luz del Alba}\n',
  })
  if (result.kind !== 'ok') throw new Error(result.kind)
  return result.value
}

describe('runWrite', () => {
  it('writes a new song, its chart, its tags and one outbox entry each, together', async () => {
    const { deps, tables, library } = await setup()
    const songId = await create(deps, ['Adoración', 'adoracion'])
    const song = await tables.songs.get(songId)
    expect(song).toMatchObject({
      title: 'Luz del Alba',
      isDraft: 1,
      deletedAt: null,
      revision: null,
    })
    expect(touchRevOf(must(song))).toBe(1)
    expect(await tables.arrangements.where('songId').equals(songId).count()).toBe(1)
    // "Adoración" and "adoracion" fold to the same tag.
    expect(await tables.tags.count()).toBe(1)
    const outbox = await tables.outbox.toArray()
    expect(outbox.map((entry) => entry.entityType).sort()).toEqual([
      'arrangement',
      'song',
      'songTag',
      'tag',
    ])
    expect(outbox.every((entry) => entry.status === 'pending' && entry.baseRevision === null)).toBe(
      true,
    )
    expect(outbox.every((entry) => entry.userId === library.session.userId)).toBe(true)
    library.close()
  })

  it('rolls back the entity when the outbox write fails, and the outbox when the entity fails', async () => {
    const { deps, tables, library } = await setup()
    const fixed = () => '99999999-0000-4000-8000-000000000001'
    const first = await runWrite(
      deps.access,
      deps.session,
      async (context) => {
        const song = await context.live('song', '50000000-0000-4000-8000-000000000001')
        context.put('song', { ...song, title: 'First' })
      },
      5000,
      fixed,
    )
    expect(first.kind).toBe('ok')
    // The same opId again: the outbox insert hits its unique index after the entity was put.
    const failOutbox = await runWrite(
      deps.access,
      deps.session,
      async (context) => {
        const song = await context.live('song', '50000000-0000-4000-8000-000000000002')
        context.put('song', { ...song, title: 'Changed' })
      },
      5000,
      fixed,
    )
    expect(failOutbox.kind).toBe('failed')
    expect((await tables.songs.get('50000000-0000-4000-8000-000000000002'))?.title).not.toBe(
      'Changed',
    )
    expect(await tables.outbox.count()).toBe(1)

    const invalid = await runWrite(
      deps.access,
      deps.session,
      async (context) => {
        const song = await context.live('song', '50000000-0000-4000-8000-000000000001')
        context.put('song', { ...song, title: '' })
      },
      5000,
      ids,
    )
    expect(invalid.kind).toBe('invalid')
    expect(await tables.outbox.count()).toBe(1)
    library.close()
  })

  it('keeps one unsent outbox entry per entity, with the first base revision', async () => {
    const { deps, tables, library } = await setup()
    const id = '50000000-0000-4000-8000-000000000001'
    expect((await setFlag(deps, id, 'isFavorite', true)).kind).toBe('ok')
    expect((await setFlag(deps, id, 'isFavorite', false)).kind).toBe('ok')
    const entries = await tables.outbox
      .where('[entityType+entityId]')
      .equals(['song', id])
      .toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ baseRevision: 1, mutation: { op: 'put' } })
    expect((entries[0]?.mutation as { body: { isFavorite: boolean } }).body.isFavorite).toBe(false)
    library.close()
  })

  it('refuses a stale form even when the clock has not moved (AM3)', async () => {
    const { library } = await setup()
    const tabA = await library.connection()
    const tabB = await library.connection()
    const frozen = () => 7000
    const a: WriteDeps = { access: tabA.access, session: library.session, now: frozen, newId: ids }
    const b: WriteDeps = { access: tabB.access, session: library.session, now: frozen, newId: ids }
    const id = '50000000-0000-4000-8000-000000000001'
    const loaded = localRevOf(must(await libraryTables(must(tabA.handle.db)).songs.get(id)))
    // Tab B toggles a flag at the same millisecond; tab A's form was loaded before that.
    expect((await setFlag(b, id, 'isFavorite', true)).kind).toBe('ok')
    const saved = await updateSong(a, { songId: id, songRev: loaded, patch: { title: 'Stale' } })
    expect(saved.kind).toBe('changed')
    const song = await libraryTables(must(tabA.handle.db)).songs.get(id)
    expect(song).toMatchObject({ isFavorite: 1 })
    expect(song?.title).not.toBe('Stale')
    library.close()
  })

  it('never brings back a song another tab deleted', async () => {
    const { library } = await setup()
    const tabA = await library.connection()
    const tabB = await library.connection()
    const a: WriteDeps = { access: tabA.access, session: library.session, now: () => 1, newId: ids }
    const b: WriteDeps = { access: tabB.access, session: library.session, now: () => 1, newId: ids }
    const id = '50000000-0000-4000-8000-000000000001'
    const rev = localRevOf(must(await libraryTables(must(tabA.handle.db)).songs.get(id)))
    expect((await deleteSong(b, id)).kind).toBe('ok')
    expect((await updateSong(a, { songId: id, songRev: rev, patch: { title: 'Back' } })).kind).toBe(
      'changed',
    )
    expect((await setFlag(a, id, 'isFavorite', true)).kind).toBe('changed')
    expect(
      (
        await importBatch(
          a,
          [{ kind: 'arrangement', songId: id, name: 'Late', source: 'x' }],
          false,
        )
      ).kind,
    ).toBe('changed')
    expect((await libraryTables(must(tabA.handle.db)).songs.get(id))?.deletedAt).not.toBeNull()
    library.close()
  })

  it('deletes a song as tombstones for it, its charts and its tag links', async () => {
    const { deps, tables, library } = await setup()
    const songId = await create(deps, ['Coro'])
    expect((await deleteSong(deps, songId)).kind).toBe('ok')
    const song = await tables.songs.get(songId)
    expect(song?.deletedAt).toBe(5000)
    expect(
      (await tables.arrangements.where('songId').equals(songId).toArray()).every(
        (row) => row.deletedAt !== null,
      ),
    ).toBe(true)
    expect(
      (await tables.songTags.where('songId').equals(songId).toArray()).every(
        (row) => row.deletedAt !== null,
      ),
    ).toBe(true)
    const deletes = (await tables.outbox.toArray()).filter(
      (entry) => (entry.mutation as { op: string }).op === 'delete',
    )
    expect(deletes.map((entry) => entry.entityType).sort()).toEqual([
      'arrangement',
      'song',
      'songTag',
    ])
    library.close()
  })

  it('duplicates with new ids, and refuses to delete a song’s last chart', async () => {
    const { deps, tables, library } = await setup()
    const songId = await create(deps, ['Coro'])
    const copy = await duplicateSong(deps, songId, 'Luz del Alba (copy)')
    expect(copy.kind).toBe('ok')
    const copyId = copy.kind === 'ok' ? copy.value : ''
    expect(copyId).not.toBe(songId)
    expect(await tables.arrangements.where('songId').equals(copyId).count()).toBe(1)
    expect(await tables.songTags.where('songId').equals(copyId).count()).toBe(1)
    const [only] = await tables.arrangements.where('songId').equals(songId).toArray()
    expect((await deleteArrangement(deps, must(only).id)).kind).toBe('changed')
    const added = await addArrangement(deps, must(only).id, 'Original (copy)')
    expect(added.kind).toBe('ok')
    expect((await deleteArrangement(deps, must(only).id)).kind).toBe('ok')
    library.close()
  })

  it('creates a first chart only if the song still has none (AM12)', async () => {
    // Bob's A3 seed songs have no chart; drop the sample arrangements to match.
    const { deps, tables, library } = await setup(
      sampleItems(2).filter((item) => item.type !== 'arrangement'),
    )
    const songId = '50000000-0000-4000-8000-000000000002'
    const rev = localRevOf(must(await tables.songs.get(songId)))
    const chart = { kind: 'first', name: 'Original', source: '{key: G}\n' } as const
    expect((await updateSong(deps, { songId, songRev: rev, patch: {}, chart })).kind).toBe('ok')
    expect(await tables.arrangements.where('songId').equals(songId).count()).toBe(1)
    // A second "first chart" from a form loaded before that save is refused.
    const now = localRevOf(must(await tables.songs.get(songId)))
    expect((await updateSong(deps, { songId, songRev: now, patch: {}, chart })).kind).toBe(
      'changed',
    )
    expect(await tables.arrangements.where('songId').equals(songId).count()).toBe(1)
    library.close()
  })

  it('refuses a write when another account became active (AUTH-10)', async () => {
    const { deps, library } = await setup()
    await profileFor(library.registry, CAROL)
    expect(
      (await setFlag(deps, '50000000-0000-4000-8000-000000000001', 'isFavorite', true)).kind,
    ).toBe('stale')
    library.close()
  })

  it('waits for an exclusive account lock before writing (AM5)', async () => {
    const { library } = await setup()
    const order: string[] = []
    let release: () => void = () => undefined
    let held = Promise.resolve()
    const locks: LockRequester = {
      async request(_name, options, work) {
        if (options.mode === 'shared') await held
        return work()
      },
    }
    held = new Promise<void>((resolve) => {
      release = () => {
        order.push('switch done')
        resolve()
      }
    })
    const tab = await library.connection(locks)
    const deps: WriteDeps = {
      access: tab.access,
      session: library.session,
      now: () => 1,
      newId: ids,
    }
    const write = setFlag(deps, '50000000-0000-4000-8000-000000000001', 'isFavorite', true).then(
      (result) => {
        order.push(`write ${result.kind}`)
      },
    )
    await Promise.resolve()
    await profileFor(library.registry, BOB)
    release()
    await write
    // The write ran after the switch, saw it, and refused.
    expect(order).toEqual(['switch done', 'write stale'])
    library.close()
  })
})

describe('records', () => {
  it('round-trips bodies, keeping fields this build does not know', () => {
    const body = {
      title: 'Ñandú',
      language: 'es',
      isFavorite: true,
      isDraft: false,
      isArchived: false,
      futureField: { a: 1 },
    }
    const record = recordOf('song', body, {
      id: '1',
      libraryId: 'l',
      revision: 3,
      updatedAt: 1,
      deletedAt: null,
    })
    expect(record).toMatchObject({ titleSort: 'nandu', isFavorite: 1 })
    expect(bodyOf('song', { ...record, localRev: 4, touchRev: 2, touchedAt: 9 })).toEqual(body)
  })
})

describe('runWrite guards', () => {
  const FIRST = '50000000-0000-4000-8000-000000000001'
  const SECOND = '50000000-0000-4000-8000-000000000002'

  it('fails and writes nothing when an operation awaits non-Dexie work inside the transaction (AM9)', async () => {
    const { deps, tables, library } = await setup()
    const before = await tables.songs.toArray()
    const result = await runWrite(
      deps.access,
      deps.session,
      async (context) => {
        const song = await context.live('song', FIRST)
        context.put('song', { ...song, title: 'Before the pause' })
        // Real non-Dexie work: a timer. fake-indexeddb commits through a chain of setImmediate
        // tasks, which a 0 ms timer can overtake under load; 25 ms always lands after the commit.
        await new Promise((resolve) => setTimeout(resolve, 25))
        const other = await context.live('song', SECOND)
        context.put('song', { ...other, title: 'After the pause' })
      },
      5000,
      ids,
    )
    expect(result.kind).toBe('failed')
    expect(await tables.songs.toArray()).toEqual(before)
    expect(await tables.outbox.count()).toBe(0)
    library.close()
  })

  it('reports storage-full when the browser refuses the write, and keeps nothing (§4.2)', async () => {
    const { deps, tables, library } = await setup()
    const db = must(deps.access.library()?.db)
    const refuse = (): never => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    }
    db.table('outbox').hook('creating', refuse)
    const result = await setFlag(deps, FIRST, 'isFavorite', true)
    db.table('outbox').hook('creating').unsubscribe(refuse)
    expect(result.kind).toBe('storage-full')
    expect((await tables.songs.get(FIRST))?.isFavorite).toBe(0)
    expect(await tables.outbox.count()).toBe(0)
    library.close()
  })

  it('shows a queued removal to later reads in the same write', async () => {
    const { deps, library } = await setup()
    const result = await runWrite(
      deps.access,
      deps.session,
      async (context) => {
        const song = await context.live('song', FIRST)
        context.remove('song', song)
        return (await context.get('song', FIRST))?.deletedAt
      },
      5000,
      ids,
    )
    expect(result).toEqual({ kind: 'ok', value: 5000 })
    library.close()
  })

  it('reports a refused directive edit as invalid, not as a change elsewhere', async () => {
    const { deps, tables, library } = await setup()
    const song = must(await tables.songs.get(FIRST))
    const arrangement = must(await tables.arrangements.where('songId').equals(FIRST).first())
    const result = await updateSong(deps, {
      songId: FIRST,
      songRev: localRevOf(song),
      patch: {},
      chart: {
        kind: 'arrangement',
        id: arrangement.id,
        rev: localRevOf(arrangement),
        changes: [{ field: 'artist', op: { removeAt: 7 } }],
      },
    })
    expect(result.kind).toBe('invalid')
    library.close()
  })

  it('importBatch preserves pass-ordered monotonic createdAt with reverse UUIDs, validates batch keys, rolls back child failures, and rechecks multiset counts', async () => {
    const { deps, tables, library } = await setup()

    // 1. Reverse-ordered fake UUIDs + child item placed BEFORE parent item:
    //    Pass 1 (Original) still gets an earlier createdAt than Pass 2 (Original (copy))!
    const reverseIds = [
      'ffffffff-0000-4000-8000-000000000009',
      'eeeeeeee-0000-4000-8000-000000000008',
      '00000000-0000-4000-8000-000000000001',
    ]
    let idCursor = 0
    const created = await importBatch(
      { ...deps, now: () => 5000, newId: () => reverseIds[idCursor++] ?? crypto.randomUUID() },
      [
        {
          kind: 'batch-arrangement',
          parentBatchKey: 'c1',
          name: 'Original (copy)',
          source: '{title: Battle Belongs}\n[G]Same bytes',
        },
        {
          kind: 'song',
          batchKey: 'c1',
          fields: {
            title: 'Battle Belongs',
            alternateTitle: null,
            language: 'en',
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: '{title: Battle Belongs}\n[G]Same bytes',
        },
      ],
      false,
    )
    expect(created.kind).toBe('ok')
    if (created.kind === 'ok') {
      expect(created.value).toHaveLength(2)
      expect(created.value[0]).toBe(created.value[1])
      const songId = must(created.value[0])
      const arrs = (await tables.arrangements.where('songId').equals(songId).toArray()).sort(
        (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
      )
      expect(arrs.map((a) => a.name)).toEqual(['Original', 'Original (copy)'])
      expect(must(arrs[0]?.createdAt)).toBeLessThan(must(arrs[1]?.createdAt))
    }

    // 2. Duplicate batchKey and dangling parentBatchKey are rejected as invalid with zero writes.
    const outboxBefore = await tables.outbox.count()
    const dupKey = await importBatch(
      deps,
      [
        {
          kind: 'song',
          batchKey: 'dup',
          fields: {
            title: 'A',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: '[G]A',
        },
        {
          kind: 'song',
          batchKey: 'dup',
          fields: {
            title: 'B',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: '[G]B',
        },
      ],
      false,
    )
    expect(dupKey.kind).toBe('invalid')
    const dangling = await importBatch(
      deps,
      [
        {
          kind: 'batch-arrangement',
          parentBatchKey: 'missing',
          name: 'Acoustic',
          source: '[G]Orphan',
        },
      ],
      false,
    )
    expect(dangling.kind).toBe('invalid')
    expect(await tables.outbox.count()).toBe(outboxBefore)

    // 3. Child validation failure (empty arrangement name) rolls back parent song + outbox atomically.
    const songsBefore = await tables.songs.count()
    const badChild = await importBatch(
      deps,
      [
        {
          kind: 'song',
          batchKey: 'p1',
          fields: {
            title: 'Should Roll Back',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: '[G]Parent',
        },
        {
          kind: 'batch-arrangement',
          parentBatchKey: 'p1',
          name: '',
          source: '[G]Bad child',
        },
      ],
      false,
    )
    expect(badChild.kind).toBe('invalid')
    expect(await tables.songs.count()).toBe(songsBefore)
    expect(await tables.outbox.count()).toBe(outboxBefore)

    // 4. AM1/AM2 transaction rechecks on a song with unique charts: happy path passes (`ok`), while
    //    multiset count mismatch, concurrent rename (expectedTitleKey), missing/deleted match source,
    //    previously unmatched skipped source appearing, and concurrent second-song ambiguity all return `changed`.
    const uniqueSong = await createSong(deps, {
      fields: {
        title: 'Unique Anthem',
        alternateTitle: null,
        language: 'en',
        notes: null,
        sourceReference: null,
      },
      draft: false,
      tags: [],
      arrangementName: 'Original',
      source: '{title: Unique Anthem}\n[G]Exclusive chart 1',
    })
    expect(uniqueSong.kind).toBe('ok')
    const targetSongId = uniqueSong.kind === 'ok' ? uniqueSong.value : ''
    const uniqueMatch1 = '{title: Unique Anthem}\n[G]Exclusive chart 1'
    const uniqueMatch2 = '{title: Unique Anthem}\n[C]Exclusive chart 2'
    const secondOnTarget = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Second Stored',
          source: uniqueMatch2,
        },
      ],
      false,
    )
    expect(secondOnTarget.kind).toBe('ok')

    // (a) Happy path: both matched sources exclusively on targetSongId + absent unmatched sources + matching title/counts -> ok!
    const happyAutoLink = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Acoustic',
          source: '[D]Brand new acoustic',
          expectedTitleKey: titleKey('Unique Anthem'),
          expectedMatchSources: [uniqueMatch1, uniqueMatch2],
          expectedUnmatchedSources: ['[D]Brand new acoustic', '[F]Still absent skipped chart'],
          expectedCounts: [
            { arrangementKey: 'original', source: uniqueMatch1, count: 1 },
            { arrangementKey: 'acoustic', source: '[D]Brand new acoustic', count: 0 },
          ],
        },
      ],
      false,
    )
    expect(happyAutoLink.kind).toBe('ok')

    // (b) Multiset count mismatch (reviewed saw 0 copies of Original, but 1 is stored) -> changed.
    const staleCount = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Original',
          source: uniqueMatch1,
          expectedTitleKey: titleKey('Unique Anthem'),
          expectedMatchSources: [uniqueMatch1],
          expectedCounts: [{ arrangementKey: 'original', source: uniqueMatch1, count: 0 }],
        },
      ],
      false,
    )
    expect(staleCount.kind).toBe('changed')

    // (c) Concurrent rename (expectedTitleKey mismatch) -> changed.
    const renamedTitle = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Bridge',
          source: '[D]New bridge',
          expectedMatchSources: [uniqueMatch1],
          expectedTitleKey: titleKey('Different Title After Rename'),
        },
      ],
      false,
    )
    expect(renamedTitle.kind).toBe('changed')

    // (d) Missing match source & deleting 1 of 2 matched sources (per-source check!) -> changed.
    const missingSource = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Bridge',
          source: '[D]New bridge',
          expectedMatchSources: ['[G]No longer stored'],
        },
      ],
      false,
    )
    expect(missingSource.kind).toBe('changed')

    const oneOfTwoDeleted = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Bridge',
          source: '[D]New bridge',
          expectedMatchSources: [uniqueMatch1, '[G]Deleted second match'],
        },
      ],
      false,
    )
    expect(oneOfTwoDeleted.kind).toBe('changed')

    // (e) Previously unmatched group source (e.g. skipped card) added to another song -> changed.
    const skippedSourceNowStored = '[E]Skipped card chart'
    const otherWithSkipped = await importBatch(
      deps,
      [
        {
          kind: 'song',
          fields: {
            title: 'Unrelated Song',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: skippedSourceNowStored,
        },
      ],
      false,
    )
    expect(otherWithSkipped.kind).toBe('ok')
    const skippedBecameAmbiguous = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Bridge',
          source: '[D]New bridge',
          expectedTitleKey: titleKey('Unique Anthem'),
          expectedMatchSources: [uniqueMatch1],
          expectedUnmatchedSources: [skippedSourceNowStored],
        },
      ],
      false,
    )
    expect(skippedBecameAmbiguous.kind).toBe('changed')

    // (f) Concurrent second song storing uniqueMatch1 makes destination ambiguous -> changed.
    const secondSong = await importBatch(
      deps,
      [
        {
          kind: 'song',
          fields: {
            title: 'Other Song',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          arrangementName: 'Original',
          source: uniqueMatch1,
        },
      ],
      false,
    )
    expect(secondSong.kind).toBe('ok')
    const outboxAfterSecond = await tables.outbox.count()
    const nowAmbiguous = await importBatch(
      deps,
      [
        {
          kind: 'arrangement',
          songId: targetSongId,
          name: 'Bridge',
          source: '[D]New bridge',
          expectedTitleKey: titleKey('Unique Anthem'),
          expectedMatchSources: [uniqueMatch1],
        },
      ],
      false,
    )
    expect(nowAmbiguous.kind).toBe('changed')
    expect(await tables.outbox.count()).toBe(outboxAfterSecond)
    library.close()
  })
})
