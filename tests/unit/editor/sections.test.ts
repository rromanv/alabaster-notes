import { describe, expect, it } from 'vitest'

import {
  addSection,
  deleteSection,
  duplicateSection,
  moveSection,
  readSections,
  renameSection,
  type SectionResult,
} from '@/editor/sections'
import { parseChart } from '@/music'

/** Section changes (B3 PLAN.md §7.2): exact line moves, one directive rewritten, checked. */
function ok(result: SectionResult): string {
  if (!result.ok) throw new Error(result.reason)
  return result.source
}

const CHART = [
  '{title: Luz}',
  '{start_of_verse: Verse 1}',
  '[G]One',
  '{end_of_verse}',
  '',
  '{start_of_chorus}',
  '[C]Two',
  '{end_of_chorus}',
].join('\n')

describe('sections', () => {
  it('lists sections with what can be done to each', () => {
    const list = readSections(CHART)
    expect(list.malformed).toBe(false)
    expect(list.rows.map((row) => [row.kind, row.label, row.whole, row.renamable])).toEqual([
      ['verse', 'Verse 1', true, true],
      ['chorus', null, true, true],
    ])
  })

  it('adds a section after the one holding the cursor, with an empty line before it', () => {
    const result = addSection(CHART, 'bridge', 'Bridge', 2)
    // The cursor goes to the new section's empty line.
    expect(result.ok && result.cursorLine).toBe(6)
    expect(ok(result)).toBe(
      [
        '{title: Luz}',
        '{start_of_verse: Verse 1}',
        '[G]One',
        '{end_of_verse}',
        '',
        '{start_of_bridge: Bridge}',
        '',
        '{end_of_bridge}',
        '',
        '{start_of_chorus}',
        '[C]Two',
        '{end_of_chorus}',
      ].join('\n'),
    )
  })

  it('writes a custom section as start_of_part and refuses a name with braces', () => {
    expect(ok(addSection('[G]a', 'custom', 'Tag', null))).toBe(
      '[G]a\n\n{start_of_part: Tag}\n\n{end_of_part}',
    )
    expect(addSection('[G]a', 'custom', 'x}y', null)).toEqual({ ok: false, reason: 'name' })
  })

  it('renames in place, in each form, and refuses a label attribute', () => {
    expect(ok(renameSection(CHART, 0, 'Verse 2'))).toBe(CHART.replace('Verse 1', 'Verse 2'))
    expect(ok(renameSection(CHART, 1, 'Refrain'))).toBe(
      CHART.replace('{start_of_chorus}', '{start_of_chorus: Refrain}'),
    )
    const attribute = '{start_of_verse label="V1"}\n[G]a\n{end_of_verse}'
    expect(renameSection(attribute, 0, 'V2')).toEqual({ ok: false, reason: 'attribute' })
  })

  it('duplicates, moves and deletes whole lines, keeping every other line', () => {
    const duplicated = ok(duplicateSection(CHART, 0))
    expect(duplicated.split('\n').slice(1, 9)).toEqual([
      '{start_of_verse: Verse 1}',
      '[G]One',
      '{end_of_verse}',
      '',
      '{start_of_verse: Verse 1}',
      '[G]One',
      '{end_of_verse}',
      '',
    ])
    const moved = ok(moveSection(CHART, 1, -1))
    expect(moved).toBe(
      [
        '{title: Luz}',
        '{start_of_chorus}',
        '[C]Two',
        '{end_of_chorus}',
        '',
        '{start_of_verse: Verse 1}',
        '[G]One',
        '{end_of_verse}',
      ].join('\n'),
    )
    expect(ok(moveSection(moved, 0, 1))).toBe(CHART)
    expect(ok(deleteSection(CHART, 1))).toBe(CHART.split('\n').slice(0, 5).join('\n'))
  })

  it('refuses a change that would join a stray CR to a blank line’s LF (Sol R3)', () => {
    const text = 'Intro\r{start_of_verse}\nVerse\n{end_of_verse}\n\nChorus'
    expect(deleteSection(text, 0)).toEqual({ ok: false, reason: 'lineEnding' })
    // Without the stray CR it deletes as usual.
    const plain = 'Intro\n{start_of_verse}\nVerse\n{end_of_verse}\n\nChorus'
    const deleted = deleteSection(plain, 0)
    expect(deleted.ok && deleted.source).toBe('Intro\n\nChorus')
  })

  it('keeps CRLF, the last-line rule and a BOM at offset 0', () => {
    const crlf = '\uFEFF{sov: A}\r\n[G]a\r\n{eov}\r\n{soc: B}\r\n[C]b\r\n{eoc}'
    const moved = ok(moveSection(crlf, 0, 1))
    expect(moved).toBe('\uFEFF{soc: B}\r\n[C]b\r\n{eoc}\r\n{sov: A}\r\n[G]a\r\n{eov}')
    expect(parseChart(moved).mode).toBe('structured')
  })

  it('leaves Duplicate, Move and Delete to Source when a boundary line holds more', () => {
    const shared = '{sov} {tempo: 80}\n[G]a\n{eov} # note'
    expect(readSections(shared).rows[0]?.whole).toBe(false)
    expect(duplicateSection(shared, 0)).toEqual({ ok: false, reason: 'boundary' })
    expect(deleteSection(shared, 0)).toEqual({ ok: false, reason: 'boundary' })
  })

  it('changes nothing while sections are out of order', () => {
    const broken = '{sov}\n[G]a\n{soc}\n[C]b\n{eoc}'
    expect(readSections(broken).malformed).toBe(true)
    expect(moveSection(broken, 0, 1)).toEqual({ ok: false, reason: 'malformed' })
    expect(addSection(broken, 'verse', 'Verse 2', null)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('lists, renames, duplicates, moves, and deletes comment-style sections alongside explicit blocks', () => {
    const mixed = [
      '{title: Battle Belongs}',
      '{c: Intro}',
      '[G]  [C2]',
      '',
      '{c: Verse 1}',
      '[G]When all I see',
      '',
      '{start_of_chorus: Chorus}',
      '[C2]So when I fight',
      '{end_of_chorus}',
      '',
      '{c: Bridge}',
      '[C2]Almighty fortress',
    ].join('\n')
    const list = readSections(mixed)
    expect(list.malformed).toBe(false)
    expect(list.rows.map((row) => [row.origin, row.kind, row.label, row.whole])).toEqual([
      ['comment', 'intro', 'Intro', true],
      ['comment', 'verse', 'Verse 1', true],
      ['block', 'chorus', 'Chorus', true],
      ['comment', 'bridge', 'Bridge', true],
    ])

    // Rename comment heading in place; reject non-section labels on comment headings.
    expect(ok(renameSection(mixed, 1, 'Verse 2'))).toBe(
      mixed.replace('{c: Verse 1}', '{c: Verse 2}'),
    )
    expect(renameSection(mixed, 1, 'Not A Section Label')).toEqual({ ok: false, reason: 'name' })

    // Duplicate and move comment sections cleanly, and round-trip moves.
    const dup = ok(duplicateSection(mixed, 0))
    expect(readSections(dup).rows.map((row) => row.label)).toEqual([
      'Intro',
      'Intro',
      'Verse 1',
      'Chorus',
      'Bridge',
    ])
    const moved = ok(moveSection(mixed, 2, -1))
    expect(readSections(moved).rows.map((row) => row.label)).toEqual([
      'Intro',
      'Chorus',
      'Verse 1',
      'Bridge',
    ])
    expect(ok(moveSection(moved, 1, 1))).toBe(mixed)

    // Delete comment section cleanly.
    const deleted = ok(deleteSection(mixed, 3))
    expect(readSections(deleted).rows.map((row) => row.label)).toEqual([
      'Intro',
      'Verse 1',
      'Chorus',
    ])

    // Refuse moving a comment section above non-blank loose text between sections.
    const withLoose = [
      '{start_of_verse: Verse 1}',
      '[G]One',
      '{end_of_verse}',
      '',
      'Loose lyric line',
      '',
      '{c: Bridge}',
      '[C]Two',
    ].join('\n')
    expect(moveSection(withLoose, 1, -1)).toEqual({ ok: false, reason: 'looseLines' })

    // Refuse moving a comment section down past an explicit block followed by trailing loose text / {chorus}.
    const withTrailing = [
      '{title: Song}',
      '',
      '{c: Verse 1}',
      '[G]First verse line',
      '',
      '{start_of_chorus: Chorus}',
      '[C]Chorus line',
      '{end_of_chorus}',
      '',
      '{chorus}',
    ].join('\n')
    expect(moveSection(withTrailing, 0, 1)).toEqual({ ok: false, reason: 'looseLines' })
    expect(moveSection(withTrailing, 1, -1)).toEqual({ ok: false, reason: 'looseLines' })

    // Swapping across a bodyless comment cue between sections is safe and round-trips.
    const withCueBetween = [
      '{start_of_verse: Verse 1}',
      '[G]One',
      '{end_of_verse}',
      '',
      '{c: Chorus}',
      '',
      '{c: Bridge}',
      '[C]Two',
    ].join('\n')
    const swappedCue = ok(moveSection(withCueBetween, 1, -1))
    expect(readSections(swappedCue).rows.map((row) => row.label)).toEqual(['Bridge', 'Verse 1'])
    expect(ok(moveSection(swappedCue, 0, 1))).toBe(withCueBetween)

    // Deleting an explicit block directly under a bodyless comment heading still succeeds.
    const underBodyless = [
      '{c: Verse 1}',
      '{start_of_verse}',
      'a',
      '{end_of_verse}',
      '[G] ending',
    ].join('\n')
    expect(ok(deleteSection(underBodyless, 0))).toBe('{c: Verse 1}\n[G] ending')

    const underChorusCue = [
      '{c: Chorus}',
      '{start_of_verse: Verse 1}',
      'a',
      '{end_of_verse}',
      'x',
    ].join('\n')
    expect(ok(deleteSection(underChorusCue, 0))).toBe('{c: Chorus}\nx')
  })
})
