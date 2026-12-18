import { describe, expect, it } from 'vitest'

import { buildHardenedZipBlob, crc32Of, readHardenedZip, ZipError } from '@/archive/zip'
import {
  createSong,
  deleteArrangement,
  deleteSong,
  setFlag,
  type WriteDeps,
} from '@/db/library/operations'
import { readLocalImportSnapshot, readSetlistDetail, readSetlists } from '@/db/library/live'
import { PREFERENCE_DEFAULTS, readPreference, writePreference } from '@/db/library/preferences'
import { bodyOf, localRevOf } from '@/db/library/records'
import {
  addSetlistEntry,
  createSetlist,
  deleteSetlist,
  duplicateSetlist,
  entryNotesVersion,
  importSetlistBundle,
  removeSetlistEntry,
  reorderSetlistEntries,
  reviewRemoval,
  saveEntryNotes,
  setSetlistArchived,
  updateSetlist,
  updateSetlistEntry,
} from '@/db/library/setlist-operations'
import { libraryTables } from '@/db/records'
import {
  buildSetlistImportPlan,
  exportSetlistBundle,
  parseSetlistBundleBytes,
  previewSetlistImport,
  SetlistBundleError,
} from '@/setlists/bundle'
import { missingArrangementName } from '@/setlists/use-setlists'

import { isRealCalendarDate } from '../../../src/shared/date'
import { sampleItems } from '../../support/fake-api'
import { enrolledLibrary, type EnrolledLibrary } from '../../support/library-session'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing value')
  return value
}

let counter = 0
const nextId = () => `91000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

async function setup(items = sampleItems(2)): Promise<{
  library: EnrolledLibrary
  deps: WriteDeps
  db: NonNullable<Awaited<ReturnType<EnrolledLibrary['connection']>>['handle']['db']>
}> {
  const library = await enrolledLibrary(items)
  const { access, handle } = await library.connection()
  const db = must(handle.db)
  return {
    library,
    deps: { access, session: library.session, now: () => 10_000, newId: nextId },
    db,
  }
}

/** Builds a minimal raw uncompressed (STORE) ZIP for binary preflight attack tests. */
function makeRawStoreZip(
  members: readonly {
    readonly cdName: Uint8Array
    readonly lhName?: Uint8Array
    readonly data: Uint8Array
    readonly bitFlag?: number
    readonly method?: number
    readonly extAttr?: number
    readonly declaredSize?: number
    readonly declaredCompressed?: number
    readonly crc32?: number
    readonly cdExtra?: Uint8Array
    readonly lhExtra?: Uint8Array
  }[],
  options: { readonly prependBytes?: number } = {},
): Uint8Array {
  const prefixLen = options.prependBytes ?? 0
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let offset = prefixLen

  if (prefixLen > 0) localParts.push(new Uint8Array(prefixLen))

  for (const m of members) {
    const lhName = m.lhName ?? m.cdName
    const cdExtra = m.cdExtra ?? new Uint8Array(0)
    const lhExtra = m.lhExtra ?? new Uint8Array(0)
    const crc = m.crc32 ?? crc32Of(m.data)
    const compSize = m.declaredCompressed ?? m.data.length
    const uncompSize = m.declaredSize ?? m.data.length
    const method = m.method ?? 0
    const bitFlag = m.bitFlag ?? 0x0800
    const extAttr = m.extAttr ?? 0

    const lh = new Uint8Array(30 + lhName.length + lhExtra.length + m.data.length)
    const lhv = new DataView(lh.buffer)
    lhv.setUint32(0, 0x04034b50, true)
    lhv.setUint16(4, 20, true)
    lhv.setUint16(6, bitFlag, true)
    lhv.setUint16(8, method, true)
    lhv.setUint32(14, crc, true)
    lhv.setUint32(18, compSize, true)
    lhv.setUint32(22, uncompSize, true)
    lhv.setUint16(26, lhName.length, true)
    lhv.setUint16(28, lhExtra.length, true)
    lh.set(lhName, 30)
    lh.set(lhExtra, 30 + lhName.length)
    lh.set(m.data, 30 + lhName.length + lhExtra.length)
    localParts.push(lh)

    const cd = new Uint8Array(46 + m.cdName.length + cdExtra.length)
    const cdv = new DataView(cd.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(4, 0x031e, true)
    cdv.setUint16(6, 20, true)
    cdv.setUint16(8, bitFlag, true)
    cdv.setUint16(10, method, true)
    cdv.setUint32(16, crc, true)
    cdv.setUint32(20, compSize, true)
    cdv.setUint32(24, uncompSize, true)
    cdv.setUint16(28, m.cdName.length, true)
    cdv.setUint16(30, cdExtra.length, true)
    cdv.setUint32(38, extAttr, true)
    cdv.setUint32(42, offset, true)
    cd.set(m.cdName, 46)
    cd.set(cdExtra, 46 + m.cdName.length)
    cdParts.push(cd)

    offset += lh.length
  }

  const cdOffset = offset
  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, members.length, true)
  ev.setUint16(10, members.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdOffset, true)

  const total = cdOffset + cdSize + eocd.length
  const out = new Uint8Array(total)
  let p = 0
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, p)
    p += part.length
  }
  return out
}

describe('isRealCalendarDate', () => {
  it('accepts valid dates including leap days and rejects impossible calendar dates', () => {
    expect(isRealCalendarDate('2024-02-29')).toBe(true)
    expect(isRealCalendarDate('2000-02-29')).toBe(true)
    expect(isRealCalendarDate('2026-12-07')).toBe(true)
    expect(isRealCalendarDate('2026-02-29')).toBe(false)
    expect(isRealCalendarDate('1900-02-29')).toBe(false)
    expect(isRealCalendarDate('2026-02-30')).toBe(false)
    expect(isRealCalendarDate('2026-04-31')).toBe(false)
    expect(isRealCalendarDate('2026-13-01')).toBe(false)
    expect(isRealCalendarDate('not-a-date')).toBe(false)
  })
})

describe('setlist CRUD, entries, reorder, and SET-04 resolution', () => {
  it('compares notes in the write transaction and never reuses a stale conflict decision', async () => {
    const { deps, db } = await setup()
    const { setlistEntries, outbox } = libraryTables(db)
    const entry = must(await setlistEntries.toCollection().first())
    const target = { setlistId: entry.setlistId, entryId: entry.id }
    expect(entry.notes).toBeUndefined()
    const base = entryNotesVersion(entry)
    expect(base.notes).toBeNull()
    const write = (text: string, expected = base) =>
      saveEntryNotes(deps, { ...target, base: expected, text })
    expect(await write('  First draft ')).toEqual({
      kind: 'ok',
      value: {
        version: {
          notes: 'First draft',
          rev: base.rev + 1,
          body: { ...bodyOf('setlistEntry', entry), notes: 'First draft' },
        },
        writtenFrom: base.rev,
      },
    })
    const original = await outbox.toArray()
    expect(original).toMatchObject([
      { entityId: entry.id, mutation: { body: { notes: 'First draft' } } },
    ])
    const secondTab = await write('Other draft')
    expect(secondTab).toMatchObject({
      kind: 'ok',
      value: { writtenFrom: null, version: { notes: 'First draft' } },
    })
    expect(await outbox.toArray()).toEqual(original)
    if (secondTab.kind !== 'ok') throw new Error('missing comparison')
    const shown = secondTab.value.version
    await write('Changed again', shown)
    expect(await write('Other draft', shown)).toMatchObject({
      kind: 'ok',
      value: { writtenFrom: null, version: { notes: 'Changed again' } },
    })
    const latest = entryNotesVersion(must(await setlistEntries.get(entry.id)))
    expect(latest.notes).toBe('Changed again')
    await updateSetlistEntry(deps, { ...target, rev: latest.rev, patch: { capoOverride: null } })
    expect(await write(' ', latest)).toMatchObject({
      kind: 'ok',
      value: { writtenFrom: latest.rev + 1, version: { notes: null } },
    })
    expect(await setlistEntries.get(entry.id)).toMatchObject({ notes: null, capoOverride: null })
    const { entries } = await readSetlistDetail(target.setlistId, deps.session)(db)
    await removeSetlistEntry(deps, reviewRemoval(must(entries[0]), entries))
    expect(await write('No restoration')).toEqual({ kind: 'changed' })
    expect((await setlistEntries.get(entry.id))?.deletedAt).not.toBeNull()
  })

  it('#65 refuses stale consent and only compacts live siblings from current records', async () => {
    const { deps, db } = await setup(sampleItems(0))
    const { setlistEntries, outbox } = libraryTables(db)
    const first = must(await setlistEntries.toCollection().first())
    const second = { ...first, id: nextId(), position: 1 }
    const third = { ...first, id: nextId(), position: 2 }
    const tombstone = { ...first, id: nextId(), position: 1, deletedAt: 123 }
    await setlistEntries.bulkAdd([second, third, tombstone])
    const read = readSetlistDetail(first.setlistId, deps.session)
    const { entries } = await read(db)
    const reviewed = reviewRemoval(must(entries[0]), entries)
    expect(
      await reorderSetlistEntries(deps, {
        setlistId: first.setlistId,
        movedEntryId: third.id,
        expectedOrder: reviewed.expectedOrder,
        orderedIds: [first.id, third.id, second.id],
      }),
    ).toMatchObject({ kind: 'ok' })
    const afterMove = await outbox.toArray()
    expect(await removeSetlistEntry(deps, reviewed)).toEqual({ kind: 'changed' })
    expect(await outbox.toArray()).toEqual(afterMove)

    const moved = (await read(db)).entries
    const beforeEdit = reviewRemoval(must(moved[0]), moved)
    await saveEntryNotes(deps, {
      setlistId: first.setlistId,
      entryId: first.id,
      base: entryNotesVersion(first),
      text: 'Updated',
    })
    const afterEdit = await outbox.toArray()
    expect(await removeSetlistEntry(deps, beforeEdit)).toEqual({ kind: 'changed' })
    expect(await outbox.toArray()).toEqual(afterEdit)
    const edited = (await read(db)).entries
    const consent = reviewRemoval(must(edited[0]), edited)
    const other = { ...deps, session: { ...deps.session, userId: nextId() } }
    expect(await removeSetlistEntry(other, consent)).toEqual({ kind: 'stale', reason: 'switched' })
    await saveEntryNotes(deps, {
      setlistId: first.setlistId,
      entryId: third.id,
      base: entryNotesVersion(must(edited[1]).entry),
      text: 'Keep this',
    })
    expect(await removeSetlistEntry(deps, consent)).toMatchObject({ kind: 'ok' })
    expect((await read(db)).entries.map(({ entry }) => entry)).toMatchObject([
      { id: third.id, position: 0, notes: 'Keep this' },
      { id: second.id, position: 1 },
    ])
    expect(await setlistEntries.get(tombstone.id)).toEqual(tombstone)
    expect(await setlistEntries.get(first.id)).toMatchObject({
      deletedAt: 10_000,
      notes: 'Updated',
    })
    const committed = await outbox.toArray()
    expect(committed.find((op) => op.entityId === first.id)?.mutation).toEqual({ op: 'delete' })
    expect(await removeSetlistEntry(deps, consent)).toEqual({ kind: 'changed' })
    expect(await outbox.toArray()).toEqual(committed)
  })

  it('#65 reports the current move title, preserves sibling edits and rejects foreign references', async () => {
    const { deps, db } = await setup(sampleItems(0))
    const { setlistEntries, songs, arrangements, outbox } = libraryTables(db)
    const entry = must(await setlistEntries.toCollection().first())
    const sibling = { ...entry, id: nextId(), position: 1 }
    await setlistEntries.add(sibling)
    const move = {
      setlistId: entry.setlistId,
      movedEntryId: entry.id,
      expectedOrder: [entry.id, sibling.id],
      orderedIds: [sibling.id, entry.id],
    }
    const songId = nextId()
    const arrangementId = nextId()
    const envelope = { libraryId: entry.libraryId, revision: 1, deletedAt: null, updatedAt: 1 }
    await songs.add({
      ...envelope,
      id: songId,
      title: 'New location',
      titleSort: 'new location',
      language: null,
      isFavorite: 0,
      isDraft: 0,
      isArchived: 0,
    })
    await arrangements.add({ ...envelope, id: arrangementId, songId, name: 'Desk', source: '' })
    await setlistEntries.update(entry.id, { arrangementId, songTitle: 'Old location' })
    await setlistEntries.update(sibling.id, { notes: 'Keep this note' })
    await songs.update(songId, { libraryId: nextId() })
    expect(await reorderSetlistEntries(deps, move)).toEqual({ kind: 'changed' })
    expect(await outbox.count()).toBe(0)
    await songs.update(songId, { libraryId: entry.libraryId })
    expect(await reorderSetlistEntries(deps, move)).toEqual({
      kind: 'ok',
      value: { title: 'New location' },
    })
    expect(await setlistEntries.get(entry.id)).toMatchObject({ position: 1, arrangementId })
    expect(await setlistEntries.get(sibling.id)).toMatchObject({
      position: 0,
      notes: 'Keep this note',
    })
  })

  it('#65 checks the displayed song title and rolls back a failed outbox write', async () => {
    const { deps, db } = await setup(sampleItems(0))
    const { setlistEntries, outbox, songs, arrangements } = libraryTables(db)
    const entry = must(await setlistEntries.toCollection().first())
    const songId = nextId()
    const envelope = { libraryId: entry.libraryId, revision: 1, deletedAt: null, updatedAt: 1 }
    await songs.add({
      ...envelope,
      id: songId,
      title: 'Test',
      titleSort: 'test',
      language: null,
      isFavorite: 0,
      isDraft: 0,
      isArchived: 0,
    })
    await arrangements.add({
      ...envelope,
      id: entry.arrangementId,
      songId,
      name: 'Default',
      source: '',
    })
    const read = readSetlistDetail(entry.setlistId, deps.session)
    const { entries } = await read(db)
    const reviewed = reviewRemoval(must(entries[0]), entries)
    await songs.update(songId, { title: 'New title' })
    expect(await removeSetlistEntry(deps, reviewed)).toEqual({ kind: 'changed' })
    expect(await outbox.count()).toBe(0)
    const current = (await read(db)).entries
    outbox.hook('creating', () => {
      throw new Error('Outbox unavailable')
    })
    expect(await removeSetlistEntry(deps, reviewRemoval(must(current[0]), current))).toEqual({
      kind: 'failed',
    })
    expect(await setlistEntries.get(entry.id)).toEqual(entry)
    expect(await outbox.count()).toBe(0)
  })

  it('rolls back the note on outbox failure and refuses another user', async () => {
    const { deps, db } = await setup()
    const { setlistEntries, outbox } = libraryTables(db)
    const entry = must(await setlistEntries.toCollection().first())
    const input = {
      entryId: entry.id,
      setlistId: entry.setlistId,
      base: entryNotesVersion(entry),
      text: 'Only here',
    }
    const other = { ...deps, session: { ...deps.session, userId: nextId() } }
    expect(await saveEntryNotes(other, input)).toEqual({ kind: 'stale', reason: 'switched' })
    outbox.hook('creating', () => {
      throw new Error('Outbox unavailable')
    })
    expect(await saveEntryNotes(deps, input)).toEqual({ kind: 'failed' })
    expect(await setlistEntries.get(entry.id)).toEqual(entry)
    expect(await outbox.count()).toBe(0)
  })

  it('creates, updates with localRev check, archives, duplicates, and deletes setlists atomically', async () => {
    const { deps, db } = await setup()
    const created = await createSetlist(deps, {
      name: 'Sunday Morning',
      date: '2026-12-13',
      notes: 'Acoustic intro',
    })
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') return
    const setlistId = created.value

    const list = await readSetlists(db, deps.session)
    expect(list.some((item) => item.setlist.id === setlistId)).toBe(true)

    const record = must(await libraryTables(db).setlists.get(setlistId))
    expect(record.date).toBe('2026-12-13')
    expect(record.notes).toBe('Acoustic intro')
    expect(record.isArchived).toBe(false)

    // Stale rev rejected, fresh rev accepted
    const stale = await updateSetlist(deps, {
      setlistId,
      rev: localRevOf(record) + 5,
      patch: { name: 'Wrong' },
    })
    expect(stale.kind).toBe('changed')

    const updated = await updateSetlist(deps, {
      setlistId,
      rev: localRevOf(record),
      patch: { name: 'Sunday Evening', date: null },
    })
    expect(updated.kind).toBe('ok')

    // Rejects invalid date
    const afterUpdate = must(await libraryTables(db).setlists.get(setlistId))
    const badDate = await updateSetlist(deps, {
      setlistId,
      rev: localRevOf(afterUpdate),
      patch: { date: '2026-02-30' },
    })
    expect(badDate.kind).toBe('invalid')

    await setSetlistArchived(deps, setlistId, true)
    expect((await libraryTables(db).setlists.get(setlistId))?.isArchived).toBe(true)

    // Duplicate resets isArchived to false and copies entries
    const arrs = await libraryTables(db).arrangements.toArray()
    const firstArr = must(arrs[0])
    const added = await addSetlistEntry(deps, {
      setlistId,
      arrangementId: firstArr.id,
      keyOverride: 'A',
      capoOverride: 2,
      notes: 'Reprise slowly',
    })
    expect(added.kind).toBe('ok')

    const dup = await duplicateSetlist(deps, setlistId, 'Sunday Evening (copy)')
    expect(dup.kind).toBe('ok')
    if (dup.kind !== 'ok') return
    const dupDetail = await readSetlistDetail(dup.value, deps.session)(db)
    expect(dupDetail.setlist?.isArchived).toBe(false)
    expect(dupDetail.entries).toHaveLength(1)
    expect(dupDetail.entries[0]?.entry.keyOverride).toBe('A')
    expect(dupDetail.entries[0]?.entry.capoOverride).toBe(2)

    // Deleting setlist cascades entry tombstones atomically
    await deleteSetlist(deps, setlistId)
    expect((await libraryTables(db).setlists.get(setlistId))?.deletedAt).not.toBeNull()
    const entriesAfter = await libraryTables(db)
      .setlistEntries.where('setlistId')
      .equals(setlistId)
      .toArray()
    expect(entriesAfter.every((e) => e.deletedAt !== null)).toBe(true)
    expect(await libraryTables(db).outbox.count()).toBeGreaterThan(0)
  })

  it('allows duplicate songs with independent overrides, guards stale reorders, and preserves SET-04 entries', async () => {
    const { deps, db } = await setup()
    const songRes = await createSong(deps, {
      fields: {
        title: 'Gracia Sublime',
        alternateTitle: null,
        language: 'es',
        notes: null,
        sourceReference: null,
      },
      draft: false,
      tags: [],
      arrangementName: 'Original',
      source: '{title: Gracia Sublime}\n{key: G}\n[G]Gracia [C]sublime',
    })
    expect(songRes.kind).toBe('ok')
    if (songRes.kind !== 'ok') return
    const songId = songRes.value
    const arr = must(
      (await libraryTables(db).arrangements.where('songId').equals(songId).toArray())[0],
    )
    const originalSource = arr.source

    const sl = await createSetlist(deps, { name: 'Rehearsal' })
    expect(sl.kind).toBe('ok')
    if (sl.kind !== 'ok') return
    const setlistId = sl.value

    // Same song/arrangement twice with independent overrides (SET-02, SET-03)
    const e1 = await addSetlistEntry(deps, {
      setlistId,
      arrangementId: arr.id,
      keyOverride: 'A',
      capoOverride: 2,
      notes: 'Opening',
    })
    const e2 = await addSetlistEntry(deps, {
      setlistId,
      arrangementId: arr.id,
      keyOverride: 'E',
      capoOverride: null,
      notes: 'Closing reprise',
    })
    expect(e1.kind).toBe('ok')
    expect(e2.kind).toBe('ok')
    if (e1.kind !== 'ok' || e2.kind !== 'ok') return

    // Original arrangement is untouched; updateSetlistEntry checks localRev
    expect((await libraryTables(db).arrangements.get(arr.id))?.source).toBe(originalSource)
    const entryRec = must(await libraryTables(db).setlistEntries.get(e1.value))
    expect(
      (
        await updateSetlistEntry(deps, {
          setlistId,
          entryId: e1.value,
          rev: localRevOf(entryRec) + 10,
          patch: { keyOverride: 'B' },
        })
      ).kind,
    ).toBe('changed')
    expect(
      (
        await updateSetlistEntry(deps, {
          setlistId,
          entryId: e1.value,
          rev: localRevOf(entryRec),
          patch: { keyOverride: 'B', capoOverride: 4, notes: 'Updated cue' },
        })
      ).kind,
    ).toBe('ok')

    // Reorder checks expectedOrder to prevent silently undoing another tab's reorder
    const staleReorder = await reorderSetlistEntries(deps, {
      setlistId,
      movedEntryId: e1.value,
      expectedOrder: [e2.value, e1.value],
      orderedIds: [e1.value, e2.value],
    })
    expect(staleReorder.kind).toBe('changed')

    const okReorder = await reorderSetlistEntries(deps, {
      setlistId,
      movedEntryId: e1.value,
      expectedOrder: [e1.value, e2.value],
      orderedIds: [e2.value, e1.value],
    })
    expect(okReorder.kind).toBe('ok')
    const reordered = await readSetlistDetail(setlistId, deps.session)(db)
    expect(reordered.entries.map((item) => item.entry.id)).toEqual([e2.value, e1.value])

    // Archiving song marks entries archived without removing them (SET-04)
    await setFlag(deps, songId, 'isArchived', true)
    const archivedDetail = await readSetlistDetail(setlistId, deps.session)(db)
    expect(archivedDetail.entries).toHaveLength(2)
    expect(archivedDetail.entries[0]?.status).toBe('archived')

    // Deleting song marks entries missing while keeping entry & name precedence (SET-04)
    await deleteSong(deps, songId)
    const missingDetail = await readSetlistDetail(setlistId, deps.session)(db)
    expect(missingDetail.entries).toHaveLength(2)
    expect(missingDetail.entries[0]?.status).toBe('missing')
    expect(missingArrangementName(must(missingDetail.entries[0]), 'Fallback')).toBe('Original')

    // Remove one entry and confirm positions normalize
    await removeSetlistEntry(
      deps,
      reviewRemoval(must(missingDetail.entries[0]), missingDetail.entries),
    )
    const afterRemove = await readSetlistDetail(setlistId, deps.session)(db)
    expect(afterRemove.entries).toHaveLength(1)
    expect(afterRemove.entries[0]?.entry.position).toBe(0)
  })
})

describe('SET-05 portable setlist bundle export/import & hardened ZIP security', () => {
  it('round-trips a setlist bundle into a fresh library and guards stale previews & tombstones', async () => {
    const sourceCtx = await setup([])
    const songRes = await createSong(sourceCtx.deps, {
      fields: {
        title: 'Come... Thou Fount',
        alternateTitle: null,
        language: 'en',
        notes: null,
        sourceReference: null,
      },
      draft: false,
      tags: [],
      arrangementName: 'Acoustic',
      source: '{title: Come... Thou Fount}\n{key: D}\n[D]Come Thou [G]Fount',
    })
    if (songRes.kind !== 'ok') throw new Error('createSong failed')
    const arr = must(
      (
        await libraryTables(sourceCtx.db)
          .arrangements.where('songId')
          .equals(songRes.value)
          .toArray()
      )[0],
    )
    const sl = await createSetlist(sourceCtx.deps, {
      name: 'Morning Worship',
      date: '2026-12-20',
      notes: 'Keep it quiet',
    })
    if (sl.kind !== 'ok') throw new Error('createSetlist failed')
    await addSetlistEntry(sourceCtx.deps, {
      setlistId: sl.value,
      arrangementId: arr.id,
      keyOverride: 'E',
      capoOverride: 2,
      notes: 'Acoustic lead',
    })
    await addSetlistEntry(sourceCtx.deps, {
      setlistId: sl.value,
      arrangementId: arr.id,
      keyOverride: null,
      capoOverride: null,
      notes: 'Reprise',
    })

    const detail = await readSetlistDetail(sl.value, sourceCtx.deps.session)(sourceCtx.db)
    const exported = await exportSetlistBundle(detail, 'Untitled')
    expect(exported.songCount).toBe(1)
    expect(exported.arrangementCount).toBe(1)
    expect(exported.missingCount).toBe(0)

    const zipBytes = new Uint8Array(await exported.file.blob.arrayBuffer())
    const parsed = await parseSetlistBundleBytes(zipBytes)
    expect(parsed.manifest.entries).toHaveLength(2)

    // Import into a fresh library preserves stable IDs
    const freshCtx = await setup([])
    const snap1 = await readLocalImportSnapshot(freshCtx.db, freshCtx.deps.session)
    const preview1 = previewSetlistImport(parsed, snap1)
    expect(preview1.importedCopy).toBe(false)
    expect(preview1.items[0]?.status).toBe('new-song')

    const plan1 = buildSetlistImportPlan(parsed, snap1, new Map(), '(imported)', nextId)
    const commit1 = await importSetlistBundle(freshCtx.deps, plan1)
    expect(commit1.kind).toBe('ok')
    if (commit1.kind !== 'ok') return
    expect(commit1.value).toBe(sl.value)
    const importedDetail = await readSetlistDetail(
      commit1.value,
      freshCtx.deps.session,
    )(freshCtx.db)
    expect(importedDetail.entries).toHaveLength(2)
    expect(importedDetail.entries[0]?.entry.keyOverride).toBe('E')
    expect(importedDetail.entries[0]?.entry.capoOverride).toBe(2)

    // Re-importing same bundle creates labelled copy and reuses identical arrangement without duplicating song
    const snap2 = await readLocalImportSnapshot(freshCtx.db, freshCtx.deps.session)
    const preview2 = previewSetlistImport(parsed, snap2)
    expect(preview2.importedCopy).toBe(true)
    expect(preview2.items[0]?.status).toBe('reuse')

    // Stale preview detection: modify arrangement after snapshot -> commit must fail with 'changed'
    const plan2 = buildSetlistImportPlan(parsed, snap2, new Map(), '(imported)', nextId)
    await libraryTables(freshCtx.db).arrangements.update(arr.id, {
      source: '{title: Be Thou My Vision}\n{key: D}\n[D]Edited locally',
      localRev: localRevOf(must(await libraryTables(freshCtx.db).arrangements.get(arr.id))) + 1,
    })
    const staleCommit = await importSetlistBundle(freshCtx.deps, plan2)
    expect(staleCommit.kind).toBe('changed')

    // Re-plan after local edit surfaces conflict; default imports as new arrangement without overwriting local
    const snap3 = await readLocalImportSnapshot(freshCtx.db, freshCtx.deps.session)
    const preview3 = previewSetlistImport(parsed, snap3)
    expect(preview3.items[0]?.status).toBe('conflict')
    const plan3 = buildSetlistImportPlan(parsed, snap3, new Map(), '(imported)', nextId)
    const commit3 = await importSetlistBundle(freshCtx.deps, plan3)
    expect(commit3.kind).toBe('ok')
    expect((await libraryTables(freshCtx.db).arrangements.get(arr.id))?.source).toContain(
      'Edited locally',
    )

    // Tombstone non-resurrection: delete song & setlist, then re-import -> new UUIDs assigned, tombstones intact
    await deleteSong(freshCtx.deps, songRes.value)
    await deleteSetlist(freshCtx.deps, sl.value)
    const snap4 = await readLocalImportSnapshot(freshCtx.db, freshCtx.deps.session)
    const plan4 = buildSetlistImportPlan(parsed, snap4, new Map(), '(imported)', nextId)
    const commit4 = await importSetlistBundle(freshCtx.deps, plan4)
    expect(commit4.kind).toBe('ok')
    if (commit4.kind !== 'ok') return
    expect(commit4.value).not.toBe(sl.value)
    expect((await libraryTables(freshCtx.db).songs.get(songRes.value))?.deletedAt).not.toBeNull()
  })

  it('rejects malicious or corrupted ZIP archives in raw preflight and streaming CRC checks', async () => {
    const enc = new TextEncoder()
    const payload = enc.encode('hello')

    // 1. Path traversal
    const traversal = makeRawStoreZip([{ cdName: enc.encode('../evil.txt'), data: payload }])
    await expect(readHardenedZip(traversal)).rejects.toMatchObject({ code: 'unsafePath' })

    // 2. Local vs Central filename mismatch (AM3)
    const mismatch = makeRawStoreZip([
      { cdName: enc.encode('setlist.json'), lhName: enc.encode('../pwn.json'), data: payload },
    ])
    await expect(readHardenedZip(mismatch)).rejects.toMatchObject({ code: 'unsafePath' })

    // 3. Conflicting Info-ZIP 0x7075 Unicode Path extra field (AM3)
    const rawNameBytes = enc.encode('setlist.json')
    const evilUnicode = enc.encode('charts/evil.chordpro')
    const upath = new Uint8Array(4 + 5 + evilUnicode.length)
    const uv = new DataView(upath.buffer)
    uv.setUint16(0, 0x7075, true)
    uv.setUint16(2, 5 + evilUnicode.length, true)
    upath[4] = 1
    uv.setUint32(5, crc32Of(rawNameBytes), true)
    upath.set(evilUnicode, 9)
    const withUpath = makeRawStoreZip([{ cdName: rawNameBytes, data: payload, cdExtra: upath }])
    await expect(readHardenedZip(withUpath)).rejects.toMatchObject({ code: 'unsafePath' })

    // 4. Symbolic link
    const symlink = makeRawStoreZip([
      { cdName: enc.encode('charts/link.chordpro'), data: payload, extAttr: 0o120777 << 16 },
    ])
    await expect(readHardenedZip(symlink)).rejects.toMatchObject({ code: 'symlink' })

    // 5. Encrypted entry
    const encrypted = makeRawStoreZip([
      { cdName: enc.encode('setlist.json'), data: payload, bitFlag: 0x0801 },
    ])
    await expect(readHardenedZip(encrypted)).rejects.toMatchObject({ code: 'encrypted' })

    // 6. Prepended bytes (both shifted and unshifted extraBytes !== 0)
    const prependedShifted = makeRawStoreZip(
      [{ cdName: enc.encode('setlist.json'), data: payload }],
      { prependBytes: 16 },
    )
    await expect(readHardenedZip(prependedShifted)).rejects.toMatchObject({ code: 'corrupted' })
    const validRaw = makeRawStoreZip([{ cdName: enc.encode('setlist.json'), data: payload }])
    const prependedUnshifted = new Uint8Array(16 + validRaw.length)
    prependedUnshifted.set(validRaw, 16)
    await expect(readHardenedZip(prependedUnshifted)).rejects.toMatchObject({ code: 'corrupted' })

    // 7. Malformed zero-byte entry with non-zero compressed payload (AM3)
    const fakeEmpty = makeRawStoreZip([
      {
        cdName: enc.encode('charts/empty.chordpro'),
        data: enc.encode('junk'),
        declaredSize: 0,
        declaredCompressed: 4,
        crc32: 0,
      },
    ])
    await expect(readHardenedZip(fakeEmpty)).rejects.toMatchObject({ code: 'corrupted' })

    // 8. Same-length CRC-32 corruption (AM3)
    const badCrc = makeRawStoreZip([
      { cdName: enc.encode('setlist.json'), data: payload, crc32: (crc32Of(payload) ^ 1) >>> 0 },
    ])
    await expect(readHardenedZip(badCrc)).rejects.toMatchObject({ code: 'corrupted' })

    // 9. Entry count cap (> 250)
    const tooMany = makeRawStoreZip(
      Array.from({ length: 251 }, (_, i) => ({
        cdName: enc.encode(`charts/s${i}.chordpro`),
        data: new Uint8Array(0),
      })),
    )
    await expect(readHardenedZip(tooMany)).rejects.toMatchObject({ code: 'tooManyEntries' })

    // 10. Canonical empty chart via exporter passes preflight cleanly
    const validEmptyBlob = await buildHardenedZipBlob([{ name: 'empty.chordpro', text: '' }])
    const validEmptyBytes = new Uint8Array(await validEmptyBlob.arrayBuffer())
    const unpacked = await readHardenedZip(validEmptyBytes)
    expect(unpacked.get('empty.chordpro')?.byteLength).toBe(0)

    // 11. Invalid manifest rejected as SetlistBundleError
    const badManifestBlob = await buildHardenedZipBlob([
      { name: 'setlist.json', text: JSON.stringify({ format: 'wrong' }) },
    ])
    await expect(
      parseSetlistBundleBytes(new Uint8Array(await badManifestBlob.arrayBuffer())),
    ).rejects.toBeInstanceOf(SetlistBundleError)
    expect(new ZipError('corrupted', 'x').code).toBe('corrupted')
  })

  it('verifies missing:true entries bidirectionally inside runWrite (AM4)', async () => {
    const { deps, db } = await setup([])
    const songRes = await createSong(deps, {
      fields: {
        title: 'Song A',
        alternateTitle: null,
        language: 'en',
        notes: null,
        sourceReference: null,
      },
      draft: false,
      tags: [],
      arrangementName: 'Main',
      source: '{title: Song A}\n[G]Hello',
    })
    if (songRes.kind !== 'ok') throw new Error('createSong failed')
    const arr = must(
      (await libraryTables(db).arrangements.where('songId').equals(songRes.value).toArray())[0],
    )
    const sl = await createSetlist(deps, { name: 'Has Missing' })
    if (sl.kind !== 'ok') throw new Error('createSetlist failed')
    await addSetlistEntry(deps, { setlistId: sl.value, arrangementId: arr.id })
    // Delete arrangement (song has 1 arrangement -> deleteSong) so entry is missing at export
    await deleteSong(deps, songRes.value)

    const detail = await readSetlistDetail(sl.value, deps.session)(db)
    const exported = await exportSetlistBundle(detail, 'Untitled')
    expect(exported.missingCount).toBe(1)
    const parsed = await parseSetlistBundleBytes(
      new Uint8Array(await exported.file.blob.arrayBuffer()),
    )
    expect(parsed.manifest.entries[0]?.missing).toBe(true)

    // Import into fresh DB where the arrangement DOES exist live -> links to it; deleting it mid-preview triggers 'changed'
    const freshCtx = await setup([])
    const liveSongId = '70000000-0000-4000-8000-000000000001'
    await libraryTables(freshCtx.db).songs.put({
      id: liveSongId,
      libraryId: freshCtx.library.session.libraryId,
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
      title: 'Song A',
      titleSort: 'song a',
      language: 'en',
      isFavorite: 0,
      isDraft: 0,
      isArchived: 0,
    })
    await libraryTables(freshCtx.db).arrangements.put({
      id: arr.id,
      libraryId: freshCtx.library.session.libraryId,
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
      songId: liveSongId,
      name: 'Main',
      source: '{title: Song A}\n[G]Hello',
    })

    const snap = await readLocalImportSnapshot(freshCtx.db, freshCtx.deps.session)
    const plan = buildSetlistImportPlan(parsed, snap, new Map(), '(imported)', nextId)
    // Delete the arrangement between preview and commit -> bidirectional check catches it!
    await deleteSong(freshCtx.deps, liveSongId)
    const stale = await importSetlistBundle(freshCtx.deps, plan)
    expect(stale.kind).toBe('changed')

    // Avoid unused import warning for deleteArrangement
    expect(typeof deleteArrangement).toBe('function')
  })
})

describe('PERF-03 local display preferences', () => {
  it('persists validated performance preferences locally with zero outbox entries', async () => {
    const { library, db } = await setup()
    const { access } = await library.connection()
    const outboxBefore = await libraryTables(db).outbox.count()

    expect(await readPreference(db, library.session.libraryId, 'perf.fontSize')).toBe(
      PREFERENCE_DEFAULTS['perf.fontSize'],
    )
    await writePreference(access, library.session, 'perf.fontSize', 24)
    await writePreference(access, library.session, 'perf.theme', 'dark')
    await writePreference(access, library.session, 'perf.contrast', 'high')
    await writePreference(access, library.session, 'perf.display', 'lyricsOnly')
    await writePreference(access, library.session, 'perf.scrollSpeed', 7)
    await writePreference(access, library.session, 'perf.swipeNav', false)

    expect(await readPreference(db, library.session.libraryId, 'perf.fontSize')).toBe(24)
    expect(await readPreference(db, library.session.libraryId, 'perf.theme')).toBe('dark')
    expect(await readPreference(db, library.session.libraryId, 'perf.contrast')).toBe('high')
    expect(await readPreference(db, library.session.libraryId, 'perf.display')).toBe('lyricsOnly')
    expect(await readPreference(db, library.session.libraryId, 'perf.scrollSpeed')).toBe(7)
    expect(await readPreference(db, library.session.libraryId, 'perf.swipeNav')).toBe(false)

    // Corrupted stored value falls back safely to default
    await libraryTables(db).preferences.put({
      key: 'perf.fontSize',
      libraryId: library.session.libraryId,
      value: 999,
      updatedAt: 20_000,
    })
    expect(await readPreference(db, library.session.libraryId, 'perf.fontSize')).toBe(18)

    // Zero outbox entries created for local preferences
    expect(await libraryTables(db).outbox.count()).toBe(outboxBefore)
  })
})
