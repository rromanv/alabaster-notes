import { describe, expect, it } from 'vitest'

import {
  addArrangement,
  addTagToSongs,
  createSong,
  deleteSong,
  deleteSongs,
  renameArrangement,
  setFlag,
  setSongsFlag,
  updateSong,
  type WriteDeps,
} from '@/db/library/operations'
import { localRevOf, touchRevOf } from '@/db/library/records'
import {
  addSetlistEntry,
  addSongsToSetlist,
  createSetlist,
  MAX_SETLIST_ENTRIES,
} from '@/db/library/setlist-operations'
import { libraryTables } from '@/db/records'

import { LIMITS } from '../../../src/shared/limits'
import { enrolledLibrary, type EnrolledLibrary } from '../../support/library-session'

const BASE_FIELDS = {
  title: 'Morning Mercy',
  alternateTitle: null,
  language: 'en',
  notes: null,
  sourceReference: null,
}

let counter = 0
const nextId = () => `91000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('unexpected missing value')
  return value
}

async function setup(): Promise<{
  library: EnrolledLibrary
  deps: WriteDeps
  tables: ReturnType<typeof libraryTables>
}> {
  const library = await enrolledLibrary([])
  const { access, handle } = await library.connection()
  const db = handle.db
  if (db === null) throw new Error('db closed')
  let clock = 10_000
  return {
    library,
    deps: { access, session: library.session, now: () => (clock += 10), newId: nextId },
    tables: libraryTables(db),
  }
}

async function makeSong(
  deps: WriteDeps,
  title: string,
  tags: readonly string[] = [],
): Promise<string> {
  const res = await createSong(deps, {
    fields: { ...BASE_FIELDS, title },
    draft: false,
    tags,
    arrangementName: 'Original',
    source: `{title: ${title}}\n[G]Sing`,
  })
  if (res.kind !== 'ok') throw new Error(res.kind)
  return res.value
}

describe('deleteSong & deleteSongs (E0-05, SET-04)', () => {
  it('snapshots updated song and arrangement names onto live setlist entries on single and bulk delete without removing entries', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Old Title One', ['Worship'])
    const s2 = await makeSong(deps, 'Old Title Two', ['Hymn'])

    const arr1 = must((await tables.arrangements.where('songId').equals(s1).toArray())[0])
    const arr2 = must((await tables.arrangements.where('songId').equals(s2).toArray())[0])

    const setlistRes = await createSetlist(deps, { name: 'Sunday AM' })
    if (setlistRes.kind !== 'ok') throw new Error(setlistRes.kind)
    const setlistId = setlistRes.value

    const e1Res = await addSetlistEntry(deps, { setlistId, arrangementId: arr1.id })
    const e2Res = await addSetlistEntry(deps, { setlistId, arrangementId: arr2.id })
    if (e1Res.kind !== 'ok' || e2Res.kind !== 'ok') throw new Error('entry failed')

    const song1 = must(await tables.songs.get(s1))
    const song2 = must(await tables.songs.get(s2))
    await updateSong(deps, {
      songId: s1,
      songRev: localRevOf(song1),
      patch: { title: 'Renamed One' },
    })
    await renameArrangement(deps, arr1.id, localRevOf(arr1), 'Acoustic')
    await updateSong(deps, {
      songId: s2,
      songRev: localRevOf(song2),
      patch: { title: 'Renamed Two' },
    })
    await renameArrangement(deps, arr2.id, localRevOf(arr2), 'Band')

    const singleDel = await deleteSong(deps, s1)
    expect(singleDel).toEqual({ kind: 'ok', value: undefined })
    const entry1After = must(await tables.setlistEntries.get(e1Res.value))
    expect(entry1After.deletedAt).toBeNull()
    expect(entry1After.songTitle).toBe('Renamed One')
    expect(entry1After.arrangementName).toBe('Acoustic')

    await tables.outbox.clear()
    const bulkDel = await deleteSongs(deps, [s2, s2, s1, 'missing-id'])
    expect(bulkDel).toEqual({ kind: 'ok', value: { deletedCount: 1, skippedCount: 2 } })

    const entry2After = must(await tables.setlistEntries.get(e2Res.value))
    expect(entry2After.deletedAt).toBeNull()
    expect(entry2After.songTitle).toBe('Renamed Two')
    expect(entry2After.arrangementName).toBe('Band')

    const outbox = await tables.outbox.orderBy('seq').toArray()
    expect(outbox.map((o) => `${o.entityType}:${(o.mutation as { op: string }).op}`)).toEqual([
      'setlistEntry:put',
      'arrangement:delete',
      'songTag:delete',
      'song:delete',
    ])

    library.close()
  })

  it('skips foreign-library songs and marks open conflicts localDeleted on bulk delete', async () => {
    const { deps, tables, library } = await setup()
    const ownId = await makeSong(deps, 'Own Song')
    const foreignId = nextId()
    await tables.songs.put({
      ...must(await tables.songs.get(ownId)),
      id: foreignId,
      libraryId: 'foreign-library',
    })
    await tables.conflicts.put({
      id: nextId(),
      libraryId: library.session.libraryId,
      entityType: 'song',
      entityId: ownId,
      baseRevision: 1,
      status: 'open',
      local: {
        title: 'Own Song',
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
        alternateTitle: null,
        notes: null,
        sourceReference: null,
      },
      localDeleted: false,
      localUpdatedAt: 9000,
      remote: null,
      remoteRevision: 3,
      remoteDeleted: false,
      remoteUpdatedAt: 9500,
      createdAt: 9600,
    })

    const res = await deleteSongs(deps, [ownId, foreignId])
    expect(res).toEqual({ kind: 'ok', value: { deletedCount: 1, skippedCount: 1 } })
    expect(must(await tables.songs.get(foreignId)).deletedAt).toBeNull()
    expect(must(await tables.songs.get(ownId)).deletedAt).not.toBeNull()
    const conflict = must(
      await tables.conflicts.where('[entityType+entityId]').equals(['song', ownId]).first(),
    )
    expect(conflict.localDeleted).toBe(true)

    library.close()
  })

  it('atomically deletes 250+ songs in one transaction', async () => {
    const { deps, tables, library } = await setup()
    const songIds: string[] = []
    for (let i = 0; i < 252; i += 1) {
      songIds.push(await makeSong(deps, `Scale Song ${i + 1}`))
    }
    const res = await deleteSongs(deps, songIds)
    expect(res).toEqual({ kind: 'ok', value: { deletedCount: 252, skippedCount: 0 } })
    const remainingLive = (await tables.songs.toArray()).filter((s) => s.deletedAt === null)
    expect(remainingLive).toHaveLength(0)
    library.close()
  })
})

describe('setSongsFlag (E0-05)', () => {
  it('updates matching live songs and skips already-set, deleted, duplicate, and foreign rows without extra outbox writes', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Already Fav')
    const s2 = await makeSong(deps, 'Needs Fav')
    const s3 = await makeSong(deps, 'Deleted Song')
    const foreignId = nextId()
    await tables.songs.put({
      ...must(await tables.songs.get(s2)),
      id: foreignId,
      libraryId: 'foreign-library',
    })

    await setFlag(deps, s1, 'isFavorite', true)
    await deleteSong(deps, s3)
    await tables.outbox.clear()

    const res = await setSongsFlag(deps, [s1, s2, s2, s3, foreignId, 'missing'], 'isFavorite', true)
    expect(res).toEqual({ kind: 'ok', value: { updatedCount: 1, skippedCount: 4 } })
    expect(must(await tables.songs.get(foreignId)).isFavorite).toBe(0)

    const outbox = await tables.outbox.toArray()
    expect(outbox).toHaveLength(1)
    expect(outbox[0]?.entityId).toBe(s2)

    await tables.outbox.clear()
    const archiveRes = await setSongsFlag(deps, [s1, s2], 'isArchived', true)
    expect(archiveRes).toEqual({ kind: 'ok', value: { updatedCount: 2, skippedCount: 0 } })
    expect(must(await tables.songs.get(s1)).isArchived).toBe(1)
    expect(must(await tables.songs.get(s2)).isArchived).toBe(1)
    expect(await tables.outbox.count()).toBe(2)

    await tables.outbox.clear()
    const noopRes = await setSongsFlag(deps, [s1, s2], 'isArchived', true)
    expect(noopRes).toEqual({ kind: 'ok', value: { updatedCount: 0, skippedCount: 2 } })
    expect(await tables.outbox.count()).toBe(0)

    library.close()
  })
})

describe('addTagToSongs (E0-05)', () => {
  it('rejects empty or over-limit tag labels as invalid', async () => {
    const { deps, library } = await setup()
    const s1 = await makeSong(deps, 'Tagged Song')
    expect(await addTagToSongs(deps, [s1], '   ')).toEqual({ kind: 'invalid' })
    expect(await addTagToSongs(deps, [s1], 'a'.repeat(LIMITS.tag + 1))).toEqual({ kind: 'invalid' })
    library.close()
  })

  it('creates zero orphan tags when no live songs match', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Gone Song')
    await deleteSong(deps, s1)
    await tables.outbox.clear()

    const res = await addTagToSongs(deps, [s1, 'missing-id'], 'Easter')
    expect(res).toEqual({
      kind: 'ok',
      value: { taggedCount: 0, alreadyTaggedCount: 0, missingCount: 2, skippedCount: 2 },
    })
    expect(await tables.tags.count()).toBe(0)
    expect(await tables.outbox.count()).toBe(0)
    library.close()
  })

  it('creates one shared tag, skips already-linked songs without touching them, and touches newly linked songs', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Song One', ['Adoración'])
    const s2 = await makeSong(deps, 'Song Two')
    const s3 = await makeSong(deps, 'Song Three')

    const s1TouchBefore = touchRevOf(must(await tables.songs.get(s1)))
    const s2TouchBefore = touchRevOf(must(await tables.songs.get(s2)))
    await tables.outbox.clear()

    const res = await addTagToSongs(deps, [s1, s2, s3, s2], '  adoracion  ')
    expect(res).toEqual({
      kind: 'ok',
      value: { taggedCount: 2, alreadyTaggedCount: 1, missingCount: 0, skippedCount: 1 },
    })
    expect(await tables.tags.count()).toBe(1)
    expect(touchRevOf(must(await tables.songs.get(s1)))).toBe(s1TouchBefore)
    expect(touchRevOf(must(await tables.songs.get(s2)))).toBe(s2TouchBefore + 1)

    await tables.outbox.clear()
    const newTagRes = await addTagToSongs(deps, [s1, s2], 'Acoustic')
    expect(newTagRes).toEqual({
      kind: 'ok',
      value: { taggedCount: 2, alreadyTaggedCount: 0, missingCount: 0, skippedCount: 0 },
    })
    const outbox = await tables.outbox.orderBy('seq').toArray()
    expect(outbox.map((o) => o.entityType)).toEqual(['tag', 'songTag', 'songTag'])

    library.close()
  })
})

describe('addSongsToSetlist (E0-05, SET-02, SET-03)', () => {
  it('adds songs with primary or explicit arrangement in order and supports inline new setlist creation atomically', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'First Song')
    const s2 = await makeSong(deps, 'Second Song')

    const s1Primary = must((await tables.arrangements.where('songId').equals(s1).toArray())[0])
    const altRes = await addArrangement(deps, s1Primary.id, 'Acoustic Key of D')
    if (altRes.kind !== 'ok') throw new Error(altRes.kind)
    const s1AltId = altRes.value

    await tables.outbox.clear()
    const res = await addSongsToSetlist(deps, {
      target: { kind: 'new', name: '  Easter Morning  ', date: '2026-04-05' },
      items: [
        { songId: s1, arrangementId: s1AltId },
        { songId: s2 },
        { songId: s1 },
        { songId: 'missing' },
      ],
    })
    expect(res.kind).toBe('ok')
    if (res.kind !== 'ok' || res.value.kind !== 'added') throw new Error('expected added')
    expect(res.value.addedCount).toBe(3)
    expect(res.value.skippedCount).toBe(1)

    const entries = (
      await tables.setlistEntries.where('setlistId').equals(res.value.setlistId).toArray()
    ).sort((a, b) => a.position - b.position)
    expect(
      entries.map((e) => [e.position, e.arrangementId, e.arrangementName, e.songTitle]),
    ).toEqual([
      [0, s1AltId, 'Acoustic Key of D', 'First Song'],
      [
        1,
        must((await tables.arrangements.where('songId').equals(s2).toArray())[0]).id,
        'Original',
        'Second Song',
      ],
      [2, s1Primary.id, 'Original', 'First Song'],
    ])

    const outbox = await tables.outbox.orderBy('seq').toArray()
    expect(outbox.map((o) => o.entityType)).toEqual([
      'setlist',
      'setlistEntry',
      'setlistEntry',
      'setlistEntry',
    ])

    library.close()
  })

  it('returns empty without creating an orphan setlist when no items resolve', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Deleted')
    await deleteSong(deps, s1)
    await tables.outbox.clear()

    const res = await addSongsToSetlist(deps, {
      target: { kind: 'new', name: 'Should Not Exist' },
      items: [{ songId: s1 }, { songId: 'missing' }],
    })
    expect(res).toEqual({ kind: 'ok', value: { kind: 'empty', skippedCount: 2 } })
    expect(await tables.setlists.count()).toBe(0)
    expect(await tables.outbox.count()).toBe(0)
    library.close()
  })

  it('validates new setlist inputs and rejects missing existing setlists as changed', async () => {
    const { deps, library } = await setup()
    const s1 = await makeSong(deps, 'Song')

    expect(
      await addSongsToSetlist(deps, {
        target: { kind: 'new', name: '   ' },
        items: [{ songId: s1 }],
      }),
    ).toEqual({ kind: 'invalid' })

    expect(
      await addSongsToSetlist(deps, {
        target: { kind: 'new', name: 'Good', date: '2026-02-30' },
        items: [{ songId: s1 }],
      }),
    ).toEqual({ kind: 'invalid' })

    expect(
      await addSongsToSetlist(deps, {
        target: { kind: 'existing', setlistId: 'nonexistent' },
        items: [{ songId: s1 }],
      }),
    ).toEqual({ kind: 'changed' })

    library.close()
  })

  it('enforces MAX_SETLIST_ENTRIES (249) cleanly with zero partial writes', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await makeSong(deps, 'Repeatable Song')

    const exactItems = Array.from({ length: MAX_SETLIST_ENTRIES }, () => ({ songId: s1 }))
    const okRes = await addSongsToSetlist(deps, {
      target: { kind: 'new', name: 'Full Service' },
      items: exactItems,
    })
    expect(okRes.kind).toBe('ok')
    if (okRes.kind !== 'ok' || okRes.value.kind !== 'added') throw new Error('expected added')
    expect(okRes.value.addedCount).toBe(249)

    await tables.outbox.clear()
    const overRes = await addSongsToSetlist(deps, {
      target: { kind: 'existing', setlistId: okRes.value.setlistId },
      items: [{ songId: s1 }],
    })
    expect(overRes).toEqual({
      kind: 'ok',
      value: { kind: 'limit-exceeded', max: MAX_SETLIST_ENTRIES },
    })
    expect(await tables.outbox.count()).toBe(0)
    expect(
      await tables.setlistEntries.where('setlistId').equals(okRes.value.setlistId).count(),
    ).toBe(249)

    library.close()
  })
})
