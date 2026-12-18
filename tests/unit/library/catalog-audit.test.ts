import { describe, expect, it, onTestFinished } from 'vitest'

import { readCatalogAuditSnapshot } from '@/db/library/live'
import {
  addTagToSongs,
  createSong,
  unifyArtistSpelling,
  unifyTagSpelling,
  type WriteDeps,
} from '@/db/library/operations'
import { localRevOf, recordOf, touchRevOf } from '@/db/library/records'
import { applyPullPage, claimPushBatch } from '@/db/library/sync-operations'
import { libraryTables } from '@/db/records'
import { auditCatalog, spellingAuditKey } from '@/library/catalog-audit'

import { enrolledLibrary, type EnrolledLibrary } from '../../support/library-session'

const BASE_FIELDS = {
  title: 'Song',
  alternateTitle: null,
  language: 'en',
  notes: null,
  sourceReference: null,
}

let counter = 0
const nextId = () => `e7000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

async function setup(): Promise<{
  library: EnrolledLibrary
  deps: WriteDeps
  tables: ReturnType<typeof libraryTables>
  db: NonNullable<Awaited<ReturnType<EnrolledLibrary['connection']>>['handle']['db']>
}> {
  const library = await enrolledLibrary([])
  const { access, handle } = await library.connection()
  const db = handle.db
  if (db === null) throw new Error('db closed')
  let clock = 50_000
  return {
    library,
    deps: { access, session: library.session, now: () => (clock += 10), newId: nextId },
    tables: libraryTables(db),
    db,
  }
}

async function seedSong(
  deps: WriteDeps,
  title: string,
  source: string,
  tags: readonly string[] = [],
  draft = false,
): Promise<string> {
  const res = await createSong(deps, {
    fields: { ...BASE_FIELDS, title },
    draft,
    tags,
    arrangementName: 'Original',
    source,
  })
  if (res.kind !== 'ok') throw new Error(`seedSong failed: ${res.kind}`)
  return res.value
}

describe('catalog-audit & atomic unifier (E7)', () => {
  it.each(['artist', 'tag'])(
    'rejects disputed catalog %s participants in suggestions and writes',
    async (kind) => {
      const { deps, tables, db, library } = await setup()
      try {
        const first = await seedSong(deps, 'First', '{artist: Example Group}')
        const second = await seedSong(deps, 'Second', '{artist: EXAMPLE GROUP}')
        const arr = await tables.arrangements.where('songId').equals(first).first()
        const other = await tables.arrangements.where('songId').equals(second).first()
        if (!arr || !other) throw new Error('Expected metadata records')
        const base = {
          libraryId: deps.session.libraryId,
          revision: 1,
          updatedAt: 1,
          deletedAt: null,
        }
        const keeper = nextId(),
          loser = nextId(),
          link = nextId()
        await tables.tags.bulkAdd([
          { ...base, id: keeper, label: 'Example Group', normalizedLabel: 'example group' },
          { ...base, id: loser, label: 'Example-Group', normalizedLabel: 'example-group' },
        ])
        await tables.songTags.add({ ...base, id: link, tagId: loser, songId: first })
        const read = () => readCatalogAuditSnapshot(db, deps.session)
        const initial = auditCatalog(await read())
        expect(initial.artistGroups[0]?.suggested).toBe('Example Group')
        const unify = () =>
          kind === 'artist'
            ? unifyArtistSpelling(deps, ['Example Group', 'EXAMPLE GROUP'], 'Example Group')
            : unifyTagSpelling(deps, [keeper, loser], 'Example Group')
        const seq = await tables.outbox.add({
          ...deps.session,
          userId: nextId(),
          entityId: kind === 'artist' ? arr.id : link,
          entityType: kind === 'artist' ? 'arrangement' : 'songTag',
          opId: nextId(),
          createdAt: 1,
          mutation: { op: 'delete' },
          status: 'pending',
          attempts: 0,
          baseRevision: 1,
        })
        const before = await tables.outbox.toArray()
        const snapshot = await read()
        const result = await unify()
        expect(result.kind).not.toBe('ok')
        if (kind === 'artist') expect(auditCatalog(snapshot).artistGroups).toEqual([])
        else expect(snapshot.songTags.some((row) => row.id === link)).toBe(false)
        expect(await tables.outbox.toArray()).toEqual(before)
        expect(await tables.arrangements.get(other.id)).toEqual(other)
        expect(await tables.songTags.count()).toBe(1)
        await tables.outbox.update(seq, { userId: deps.session.userId })
        expect((await unify()).kind).toBe('ok')
        if (kind === 'artist')
          expect((await tables.arrangements.get(other.id))?.source).toContain('Example Group')
        else expect(await tables.songTags.where('tagId').equals(keeper).count()).toBe(1)
      } finally {
        library.close()
      }
    },
  )

  it('groups artist/tag casing, spacing, punctuation, and accent variants and lists missing details', async () => {
    const { deps, tables, db, library } = await setup()
    await seedSong(deps, 'Grace Song', '{title: Grace Song}\n{artist: Hillsong}\n{key: G}\n[G]La')
    await seedSong(deps, 'Shout Song', '{title: Shout Song}\n{artist: HILLSONG}\n{key: C}\n[C]La')
    await seedSong(
      deps,
      'United A',
      '{title: United A}\n{artist: Hillsong  United}\n{key: D}\n[D]La',
    )
    await seedSong(
      deps,
      'United B',
      '{title: United B}\n{artist: Hillsong-United}\n{key: D}\n[D]La',
    )
    await seedSong(deps, 'Spanish A', '{title: Spanish A}\n{artist: Canción}\n{key: A}\n[A]La')
    await seedSong(deps, 'Spanish B', '{title: Spanish B}\n{artist: Cancion}\n{key: A}\n[A]La')
    const missingId = await seedSong(deps, 'No Meta Yet', '{title: No Meta Yet}\n[G]Sing')

    // Seed two colliding tag rows directly to mirror multi-device sync duplicates.
    const t1 = nextId()
    const t2 = nextId()
    await tables.tags.bulkPut([
      {
        id: t1,
        libraryId: library.session.libraryId,
        revision: 1,
        updatedAt: 100,
        deletedAt: null,
        label: 'Worship',
        normalizedLabel: 'worship',
      },
      {
        id: t2,
        libraryId: library.session.libraryId,
        revision: 1,
        updatedAt: 101,
        deletedAt: null,
        label: 'WORSHIP',
        normalizedLabel: 'worship',
      },
    ])
    await tables.songTags.put({
      id: nextId(),
      libraryId: library.session.libraryId,
      revision: 1,
      updatedAt: 102,
      deletedAt: null,
      songId: missingId,
      tagId: t1,
    })

    expect(spellingAuditKey('Miel San-Marcos')).toBe(spellingAuditKey('Miel  San Marcos'))
    expect(spellingAuditKey('---')).toBe('---')

    const snapshot = await readCatalogAuditSnapshot(db, library.session)
    const report = auditCatalog(snapshot)

    expect(report.artistGroups.map((g) => g.suggested)).toEqual([
      'Canción',
      'Hillsong',
      'Hillsong-United',
    ])
    expect(report.tagGroups).toHaveLength(1)
    expect(report.tagGroups[0]?.suggested).toBe('Worship')
    expect(report.missingKey.map((s) => s.id)).toEqual([missingId])
    expect(report.missingArtist.map((s) => s.id)).toEqual([missingId])
  })

  it('unifyArtistSpelling updates atomically, deduplicates, preserves conflicts, and skips oversized charts', async () => {
    const { deps, tables, library } = await setup()
    const s1 = await seedSong(deps, 'One', '{title: One}\n{artist: HILLSONG}\n[G]A')
    const s2 = await seedSong(
      deps,
      'Dup Both',
      '{title: Dup Both}\n{artist: Hillsong United Worship Team}\n{artist: HILLSONG}\n[G]B',
    )
    const bigPad = 'x'.repeat(59_960)
    const s3 = await seedSong(deps, 'Near Max', `{title: Near Max}\n{artist: H}\n${bigPad}`)

    const arr1Before = (await tables.arrangements.where('songId').equals(s1).toArray())[0]
    const song1Before = await tables.songs.get(s1)
    if (arr1Before === undefined || song1Before === undefined)
      throw new Error('missing seeded song')

    // Seed an open conflict on arr1 to confirm unify preserves it rather than clearing it.
    await tables.conflicts.put({
      id: nextId(),
      libraryId: library.session.libraryId,
      entityType: 'arrangement',
      entityId: arr1Before.id,
      status: 'open',
      baseRevision: 1,
      local: { songId: s1, name: 'Original', source: arr1Before.source },
      remote: { songId: s1, name: 'Original', source: '{title: One}\n{artist: Remote}\n[G]A' },
      createdAt: 1_000,
      localDeleted: false,
      remoteDeleted: false,
      remoteRevision: 2,
      remoteUpdatedAt: 1_000,
      remoteDeletedAt: null,
      localUpdatedAt: 1_000,
      conflictReason: 'revision-mismatch',
    })

    const outboxBefore = await tables.outbox.count()
    const res = await unifyArtistSpelling(deps, ['HILLSONG', 'H'], 'Hillsong United Worship Team')
    expect(res.kind).toBe('ok')
    if (res.kind !== 'ok') return

    expect(res.value).toEqual({
      updatedSongCount: 2,
      updatedArrangementCount: 2,
      skippedCount: 1,
    })

    const arr1After = (await tables.arrangements.where('songId').equals(s1).toArray())[0]
    const arr2After = (await tables.arrangements.where('songId').equals(s2).toArray())[0]
    const arr3After = (await tables.arrangements.where('songId').equals(s3).toArray())[0]

    expect(arr1After?.source).toContain('{artist: Hillsong United Worship Team}')
    // Deduplicated: existing canonical artist kept and duplicate `HILLSONG` removed.
    expect(arr2After?.source).toBe(
      '{title: Dup Both}\n{artist: Hillsong United Worship Team}\n[G]B',
    )
    // Near-max chart was skipped cleanly without rolling back s1 and s2.
    expect(arr3After?.source).toContain('{artist: H}')

    // Song touchRev bumped for MiniSearch re-indexing.
    const song1After = await tables.songs.get(s1)
    if (song1After === undefined) throw new Error('missing song1After')
    expect(touchRevOf(song1After)).toBeGreaterThan(touchRevOf(song1Before))

    // Open conflict preserved with updated local payload.
    const conflicts = await tables.conflicts.where('status').equals('open').toArray()
    expect(conflicts).toHaveLength(1)
    expect(JSON.stringify(conflicts[0]?.local)).toContain('Hillsong United Worship Team')

    // Re-running with no matching non-canonical variants writes zero new outbox rows.
    const arrOutbox = (await tables.outbox.toArray()).filter(
      (row) => row.entityType === 'arrangement',
    )
    expect(arrOutbox).toHaveLength(3)
    const arr1Outbox = arrOutbox.find((row) => row.entityId === arr1Before.id)
    const arr3Outbox = arrOutbox.find((row) => row.entityId === arr3After?.id)
    expect(JSON.stringify(arr1Outbox?.mutation)).toContain('Hillsong United Worship Team')
    expect(JSON.stringify(arr3Outbox?.mutation)).toContain('{artist: H}')
    const outboxAfterFirst = await tables.outbox.count()
    expect(outboxAfterFirst).toBe(outboxBefore)
    const noop = await unifyArtistSpelling(
      deps,
      ['Hillsong United Worship Team'],
      'Hillsong United Worship Team',
    )
    expect(noop.kind).toBe('ok')
    if (noop.kind === 'ok') {
      expect(noop.value).toEqual({
        updatedSongCount: 0,
        updatedArrangementCount: 0,
        skippedCount: 0,
      })
    }
    expect(await tables.outbox.count()).toBe(outboxAfterFirst)
  })

  async function ordinaryTagSelection() {
    const { deps, tables, db, library } = await setup()
    onTestFinished(() => {
      library.close()
    })
    const { libraryId } = library.session
    const tag = (label: string, id = nextId()) =>
      recordOf('tag', { label }, { id, libraryId, revision: 1, updatedAt: 1, deletedAt: null })
    const slash = tag('Project/Notes')
    const outside = tag('Folder')
    await tables.tags.bulkPut([tag('Project-Notes'), slash, outside])
    const snapshot = () => readCatalogAuditSnapshot(db, library.session)
    const group = auditCatalog(await snapshot()).tagGroups[0]
    if (!group || group.duplicate) throw new Error('Expected an ordinary spelling group')
    return { deps, tables, tag, slash, outside, snapshot, group }
  }

  it.each(['renamed', 'deleted', 'duplicate source', 'duplicate target'])(
    'refuses a stale ordinary tag selection before writes (%s)',
    async (change) => {
      const { deps, tables, tag, slash, group } = await ordinaryTagSelection()
      if (change === 'renamed') await tables.tags.put(tag('Project/NOTES', slash.id))
      if (change === 'deleted') await tables.tags.update(slash.id, { deletedAt: 2 })
      if (change === 'duplicate source') await tables.tags.put(tag('PRÓJECT/NOTES'))
      if (change === 'duplicate target') await tables.tags.put(tag('FÓLDER'))
      const before = await tables.tags.toArray()
      expect((await unifyTagSpelling(deps, group, '  fólder  ')).kind).toBe('changed')
      expect(await tables.tags.toArray()).toEqual(before)
      expect(await tables.outbox.count()).toBe(0)
    },
  )

  it('allows a single live outside target for an ordinary tag group, ignoring tombstones', async () => {
    const { deps, tables, tag, outside, snapshot, group } = await ordinaryTagSelection()
    const removed = { ...tag('FÓLDER'), deletedAt: 2 }
    await tables.tags.put(removed)
    expect(await unifyTagSpelling(deps, group, '  fólder  ')).toMatchObject({
      kind: 'ok',
      value: { keeperTagId: outside.id, mergedTagCount: 2 },
    })
    expect(await tables.tags.get(removed.id)).toEqual(removed)
    expect((await snapshot()).tags).toMatchObject([{ id: outside.id, label: 'fólder' }])
  })

  it('keeps ID-only cleanup scoped to the complete duplicate pair and its stable keeper', async () => {
    const { deps, tables, tag, outside, group } = await ordinaryTagSelection()
    const duplicate = tag('FÓLDER')
    await tables.tags.put(duplicate)
    const before = await tables.tags.toArray()
    for (const ids of [group.tagIds, [...group.tagIds, outside.id], [outside.id]]) {
      expect((await unifyTagSpelling(deps, ids, duplicate.label)).kind).toBe('changed')
    }
    expect(await tables.tags.toArray()).toEqual(before)
    expect(await tables.outbox.count()).toBe(0)
    expect(await unifyTagSpelling(deps, [duplicate.id, outside.id], duplicate.label)).toMatchObject(
      {
        kind: 'ok',
        value: { keeperTagId: outside.id, mergedTagCount: 1 },
      },
    )
  })

  it('unifyTagSpelling merges outside colliding foldKey tags, keeps localRev/unknown fields, stages safe sync order, and refreshes MiniSearch on pulled tag renames', async () => {
    const { deps, tables, db, library } = await setup()
    const s1 = await seedSong(deps, 'Alpha', '{title: Alpha}\n[G]A')
    const s2 = await seedSong(deps, 'Beta', '{title: Beta}\n[G]B')

    // Two variant tags + one outside live tag whose foldKey collides with typed canonical label.
    const tDash = nextId()
    const tSpace = nextId()
    const tOutside = nextId()
    await tables.tags.bulkPut([
      {
        id: tDash,
        libraryId: library.session.libraryId,
        revision: 3,
        localRev: 5,
        updatedAt: 100,
        deletedAt: null,
        label: 'Mid-Tempo',
        normalizedLabel: 'mid-tempo',
      },
      {
        id: tSpace,
        libraryId: library.session.libraryId,
        revision: 2,
        localRev: 2,
        updatedAt: 101,
        deletedAt: null,
        label: 'Mid Tempo',
        normalizedLabel: 'mid tempo',
      },
      {
        id: tOutside,
        libraryId: library.session.libraryId,
        revision: 4,
        localRev: 7,
        updatedAt: 102,
        deletedAt: null,
        label: 'midtempo',
        normalizedLabel: 'midtempo',
        ...({ futureExt: 'keep-me' } as Record<string, unknown>),
      },
    ])
    await tables.songTags.bulkPut([
      {
        id: nextId(),
        libraryId: library.session.libraryId,
        revision: 1,
        updatedAt: 110,
        deletedAt: null,
        songId: s1,
        tagId: tDash,
      },
      {
        id: nextId(),
        libraryId: library.session.libraryId,
        revision: 1,
        updatedAt: 111,
        deletedAt: null,
        songId: s1,
        tagId: tOutside,
      },
      {
        id: nextId(),
        libraryId: library.session.libraryId,
        revision: 1,
        updatedAt: 112,
        deletedAt: null,
        songId: s2,
        tagId: tSpace,
      },
    ])

    // Unify [tDash, tSpace] into custom label 'Midtempo' which collides on foldKey with tOutside!
    const res = await unifyTagSpelling(deps, [tDash, tSpace], 'Midtempo')
    expect(res.kind).toBe('ok')
    if (res.kind !== 'ok') return

    expect(res.value.keeperTagId).toBe(tOutside)
    expect(res.value.mergedTagCount).toBe(2)

    // Post-condition: at most one live tag exists with normalizedLabel === 'midtempo'.
    const liveTags = (await tables.tags.toArray()).filter((tag) => tag.deletedAt === null)
    expect(liveTags).toHaveLength(1)
    const keeper = liveTags[0]
    if (keeper === undefined) throw new Error('missing keeper tag')
    expect(keeper.id).toBe(tOutside)
    expect(keeper.label).toBe('Midtempo')
    expect(keeper.normalizedLabel).toBe('midtempo')
    expect(localRevOf(keeper)).toBe(8)
    expect((keeper as unknown as Record<string, unknown>).futureExt).toBe('keep-me')

    // Live songTags: s1 linked once (deduplicated) and s2 re-linked to keeper.
    const liveLinks = (await tables.songTags.toArray()).filter((link) => link.deletedAt === null)
    expect(liveLinks.map((l) => `${l.songId}:${l.tagId}`).sort()).toEqual(
      [`${s1}:${tOutside}`, `${s2}:${tOutside}`].sort(),
    )

    // Verify claimPushBatch never sends loser tag deletes before their songTag deletes settle.
    const batch = await claimPushBatch(db, deps.session, 99_999)
    const deletedLoserTags = batch.filter(
      (op) => op.operation.entityType === 'tag' && op.operation.mutation.op === 'delete',
    )
    expect(deletedLoserTags).toHaveLength(0)

    // Verify synced tag rename via applyPullPage bumps touchRev on linked songs for MiniSearch.
    const fresh = await setup()
    const songId = await seedSong(fresh.deps, 'Synced Song', '{title: Synced Song}\n[G]Hi')
    await addTagToSongs(fresh.deps, [songId], 'Hymn')
    const tagRow = (await fresh.tables.tags.toArray())[0]
    if (tagRow === undefined) throw new Error('missing tagRow')
    await fresh.tables.outbox.clear()
    await fresh.tables.tags.update(tagRow.id, { revision: 1 })
    const songBeforePull = await fresh.tables.songs.get(songId)
    if (songBeforePull === undefined) throw new Error('missing songBeforePull')

    const pulled = await applyPullPage(
      fresh.db,
      fresh.library.session,
      {
        libraryId: fresh.library.session.libraryId,
        cursor: '10',
        head: '11',
        hasMore: false,
        items: [
          {
            seq: '11',
            type: 'tag',
            id: tagRow.id,
            revision: 2,
            updatedAt: 90_000,
            deletedAt: null,
            changeType: 'upsert',
            lastOpId: null,
            data: JSON.stringify({ label: 'Classic Hymn' }),
          },
        ],
      },
      90_000,
    )
    expect(pulled.kind).toBe('ok')
    const songAfterPull = await fresh.tables.songs.get(songId)
    if (songAfterPull === undefined) throw new Error('missing songAfterPull')
    expect(touchRevOf(songAfterPull)).toBeGreaterThan(touchRevOf(songBeforePull))
  })
})
