import { describe, expect, it } from 'vitest'

import { readLocalImportSnapshot } from '@/db/library/live'
import { createSong, deleteSong, type WriteDeps } from '@/db/library/operations'
import { importSetlistBundle } from '@/db/library/setlist-operations'
import { libraryTables } from '@/db/records'
import {
  buildSetlistHelperCommitPlan,
  parseSetlistHelperCsv,
  parseSetlistHelperFile,
  parseSetlistHelperHtml,
  previewSetlistHelperImport,
  SetlistHelperError,
  type SetlistHelperRowChoice,
} from '@/setlists/setlist-helper'

import { MAX_SETLIST_ENTRIES } from '../../../src/shared/limits'
import { enrolledLibrary, type EnrolledLibrary } from '../../support/library-session'

const BASE_FIELDS = {
  title: 'Song',
  alternateTitle: null,
  language: 'en',
  notes: null,
  sourceReference: null,
}

let counter = 0
const nextId = () => `e7500000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

function utf16LeBom(text: string): Uint8Array {
  const buf = new Uint8Array(2 + text.length * 2)
  buf[0] = 0xff
  buf[1] = 0xfe
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    buf[2 + i * 2] = code & 0xff
    buf[2 + i * 2 + 1] = code >> 8
  }
  return buf
}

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
  let clock = 80_000
  return {
    library,
    deps: { access, session: library.session, now: () => (clock += 10), newId: nextId },
    tables: libraryTables(db),
    db,
  }
}

describe('Setlist Helper CSV/HTML import (E7)', () => {
  it('parses RFC 4180 CSV with UTF-16 LE BOM, multiline notes, Solfège keys, optional lyrics, and caps at MAX_SETLIST_ENTRIES', async () => {
    const csv =
      'Setlist,Date,Name,Artist,Key,Tempo,Capo,Notes,Lyrics\r\n' +
      'Sunday Morning,2026-12-13,"Grace &amp; Peace","John {Newton}",Sol,72,2,"Intro soft\r\nBuild chorus","[G]Grace"\r\n' +
      'Sunday Morning,2026-12-13,"No Lyrics Song","Band",InvalidKey,80,99,"Cue",""\r\n'

    const bytes = utf16LeBom(csv)
    const parsed = await parseSetlistHelperFile({
      name: 'sunday.csv',
      size: bytes.byteLength,
      arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
    })

    expect(parsed.format).toBe('csv')
    expect(parsed.setlistName).toBe('Sunday Morning')
    expect(parsed.date).toBe('2026-12-13')
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]).toMatchObject({
      title: 'Grace & Peace',
      artist: 'John {Newton}',
      key: 'G',
      tempo: '72',
      capo: 2,
      notes: 'Intro soft\r\nBuild chorus',
      lyrics: '[G]Grace',
    })
    expect(parsed.rows[1]).toMatchObject({
      title: 'No Lyrics Song',
      key: null,
      capo: null,
      lyrics: null,
    })

    // Truncates safely past MAX_SETLIST_ENTRIES.
    const bigCsv = [
      'Name,Key',
      ...Array.from({ length: MAX_SETLIST_ENTRIES + 5 }, (_, i) => `Song ${i + 1},G`),
    ].join('\n')
    const capped = parseSetlistHelperCsv(bigCsv, 'big.csv')
    expect(capped.rows).toHaveLength(MAX_SETLIST_ENTRIES)
    expect(capped.truncatedCount).toBe(5)
  })

  it('parses Setlist Helper HTML tables and lists linearly, strips scripts/styles/comments before decoding entities, and rejects empty files', () => {
    const tableHtml = `<!doctype html>
      <html>
        <head>
          <title>Ignored Title</title>
          <style>body { color: red; } /* <td>Fake</td> */</style>
          <script>alert('<script><tr><td>Evil</td></tr>')</script>
        </head>
        <body>
          <!-- <tr><td>Commented Out</td></tr> -->
          <h1>Evening Worship &amp; Prayer 2026-12-20</h1>
          <table>
            <thead><tr><th>Song</th><th>Artist</th><th>Key</th><th>Notes</th></tr></thead>
            <tbody>
              <tr>
                <td>&ldquo;Holy&rdquo; Forever</td>
                <td>Chris &amp; Co</td>
                <td>D</td>
                <td>Soft piano<br/>Then band</td>
              </tr>
              <tr>
                <td>Canci&oacute;n Nueva</td>
                <td>Coro</td>
                <td>La</td>
                <td>&lt;intro&gt;</td>
              </tr>
            </tbody>
          </table>
          <script>unclosed script never breaks scanner`

    const parsedTable = parseSetlistHelperHtml(tableHtml, 'evening.html')
    expect(parsedTable.setlistName).toBe('Evening Worship & Prayer 2026-12-20')
    expect(parsedTable.date).toBe('2026-12-20')
    expect(parsedTable.rows).toHaveLength(2)
    expect(parsedTable.rows[0]).toMatchObject({
      title: '“Holy” Forever',
      artist: 'Chris & Co',
      key: 'D',
      notes: 'Soft piano\nThen band',
    })
    expect(parsedTable.rows[1]).toMatchObject({
      title: 'Canción Nueva',
      key: 'A',
      notes: '<intro>',
    })

    const listHtml = `<html><body><h2>Acoustic Set</h2><ol>
      <li>1. Amazing Grace - John Newton (Key: G)</li>
      <li>2. Be Thou My Vision - Traditional Capo 2 (D)</li>
    </ol></body></html>`
    const parsedList = parseSetlistHelperHtml(listHtml, 'acoustic.htm')
    expect(parsedList.setlistName).toBe('Acoustic Set')
    expect(parsedList.rows).toHaveLength(2)
    expect(parsedList.rows[0]).toMatchObject({
      title: 'Amazing Grace',
      artist: 'John Newton',
      key: 'G',
    })
    expect(parsedList.rows[1]).toMatchObject({ title: 'Be Thou My Vision', key: 'D', capo: 2 })

    expect(() =>
      parseSetlistHelperHtml('<html><body><p>Nothing</p></body></html>', 'empty.html'),
    ).toThrow(SetlistHelperError)
  })

  it('filters tombstones, attaches starter chart to 0-arrangement matched songs, deduplicates reprises, and commits atomically via importSetlistBundle', async () => {
    const { deps, tables, db } = await setup()

    // Seed live song with arrangement, a deleted tombstone with same title, and a 0-arrangement live song.
    const deletedId = await createSong(deps, {
      fields: { ...BASE_FIELDS, title: 'Amazing Grace' },
      draft: false,
      tags: [],
      arrangementName: 'Original',
      source: '{title: Amazing Grace}\n[C]Old',
    })
    if (deletedId.kind !== 'ok') throw new Error('seed failed')
    await deleteSong(deps, deletedId.value)

    const liveMatchedRes = await createSong(deps, {
      fields: { ...BASE_FIELDS, title: 'Amazing Grace' },
      draft: false,
      tags: [],
      arrangementName: 'Original',
      source: '{title: Amazing Grace}\n{artist: John Newton}\n{key: G}\n[G]Amazing grace',
    })
    if (liveMatchedRes.kind !== 'ok') throw new Error('seed failed')
    const liveMatchedId = liveMatchedRes.value

    const zeroArrSongRes = await createSong(deps, {
      fields: { ...BASE_FIELDS, title: 'Zero Chart Song' },
      draft: true,
      tags: [],
      arrangementName: 'Temp',
      source: '{title: Zero Chart Song}',
    })
    if (zeroArrSongRes.kind !== 'ok') throw new Error('seed failed')
    const zeroArrSongId = zeroArrSongRes.value
    const tempArr = (await tables.arrangements.where('songId').equals(zeroArrSongId).toArray())[0]
    if (tempArr === undefined) throw new Error('expected temp arrangement')
    // Directly tombstone its arrangement to simulate a 0-arrangement live song in snapshot.
    await tables.arrangements.update(tempArr.id, { deletedAt: 99_000 })

    const csv = [
      'Name,Artist,Key,Capo,Notes',
      'Amazing Grace,John Newton,A,2,Lead acoustic',
      'Zero Chart Song,Band {Live},D,0,Needs lyrics',
      'Brand New Reprise,Author,E,1,First time',
      'Brand New Reprise,Author,F,3,Reprise ending',
      'Skip Me,Nobody,C,,',
    ].join('\n')

    const parsed = parseSetlistHelperCsv(csv, 'rehearsal.csv')
    const snapshot = await readLocalImportSnapshot(db, deps.session)
    const preview = previewSetlistHelperImport(parsed, snapshot)

    expect(preview.items[0]?.status).toBe('reuse')
    expect(preview.items[0]?.matchedSongId).toBe(liveMatchedId)
    expect(preview.items[1]?.status).toBe('reuse')
    expect(preview.items[1]?.matchedSongId).toBe(zeroArrSongId)
    expect(preview.items[1]?.matchedArrangementId).toBeNull()
    expect(preview.items[2]?.status).toBe('new-song')

    const choices = new Map<number, SetlistHelperRowChoice>([
      [0, { kind: 'reuse', songId: liveMatchedId }],
      [1, { kind: 'reuse', songId: zeroArrSongId }],
      [2, { kind: 'new-song' }],
      [3, { kind: 'new-song' }],
      [4, { kind: 'skip' }],
    ])

    const plan = buildSetlistHelperCommitPlan(parsed, preview, snapshot, choices, {
      defaultArrangementName: 'Original',
      newId: nextId,
    })

    // Deduplicated reprise: 3 songs total (2 existing + 1 new), 4 entries (skip excluded).
    expect(plan.songs).toHaveLength(3)
    expect(plan.arrangements).toHaveLength(3)
    expect(plan.entries).toHaveLength(4)

    const committed = await importSetlistBundle(deps, plan)
    expect(committed.kind).toBe('ok')
    if (committed.kind !== 'ok') return

    const createdSetlist = await tables.setlists.get(committed.value)
    expect(createdSetlist?.name).toBe('rehearsal')

    const entries = await tables.setlistEntries
      .where('setlistId')
      .equals(committed.value)
      .sortBy('position')
    expect(entries).toHaveLength(4)
    expect(entries[0]).toMatchObject({ keyOverride: 'A', capoOverride: 2, notes: 'Lead acoustic' })
    expect(entries[2]?.arrangementId).toBe(entries[3]?.arrangementId)
    expect(entries[2]?.keyOverride).toBe('E')
    expect(entries[3]?.keyOverride).toBe('F')

    // Zero-arrangement matched song gained one sanitized starter arrangement without braces.
    const zeroArrAfter = (
      await tables.arrangements.where('songId').equals(zeroArrSongId).toArray()
    ).filter((a) => a.deletedAt === null)
    expect(zeroArrAfter).toHaveLength(1)
    expect(zeroArrAfter[0]?.source).toContain('{artist: Band Live}')
  })

  it('parses huge whitespace HTML in linear time, clamps header metadata, handles unaliased <th> tables, and rejects blank files as empty', async () => {
    const pad = ' '.repeat(200_000)
    const start = performance.now()
    const bigTable = parseSetlistHelperHtml(
      `<table><tr><th>Custom Song Col</th><th>Key</th></tr><tr><td>${pad}Grace${pad}\n${pad}</td><td>G</td></tr></table>`,
      'big.html',
    )
    const bigList = parseSetlistHelperHtml(
      `<ul><li>1. ${pad}Grace${pad}-${pad}Band${pad}</li></ul>`,
      'big-list.html',
    )
    const elapsedMs = performance.now() - start
    expect(elapsedMs).toBeLessThan(500)
    expect(bigTable.rows[0]?.title).toBe('Grace')
    expect(bigTable.rows[0]?.key).toBe('G')
    expect(bigList.rows[0]?.title).toBe('Grace')
    expect(bigList.rows[0]?.artist).toBe('Band')

    const longMeta = 'x'.repeat(20_000)
    const clamped = parseSetlistHelperCsv(
      `Title,Tempo,Time,Duration\nHuge Meta,${longMeta},${longMeta},${longMeta}\n`,
      'clamped.csv',
    )
    expect((clamped.rows[0]?.tempo ?? '').length).toBeLessThanOrEqual(64)
    expect((clamped.rows[0]?.time ?? '').length).toBeLessThanOrEqual(64)
    expect((clamped.rows[0]?.duration ?? '').length).toBeLessThanOrEqual(64)

    const blankBytes = new TextEncoder().encode('   \n\t  ')
    await expect(
      parseSetlistHelperFile({
        name: 'blank.csv',
        size: blankBytes.byteLength,
        arrayBuffer: () => Promise.resolve(blankBytes.buffer),
      }),
    ).rejects.toMatchObject({ code: 'empty' })
  })
})
