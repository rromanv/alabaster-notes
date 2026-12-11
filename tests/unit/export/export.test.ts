import { describe, expect, it } from 'vitest'

import { batchFiles } from '@/export/batch'
import { batchName } from '@/export/download'
import { arrangementBase, sanitizeFilename, uniqueNames } from '@/export/filename'
import { plainText } from '@/export/plain-text'
import { unsavedCopy } from '@/export/unsaved'

/** Export (B2 PLAN.md §8, §17 AM6, AM15). */
describe('filenames', () => {
  it.each([
    ['Luz del Alba', 'Luz del Alba'],
    ['A/B: "C"?*<>|\\', 'AB C'],
    ['  ..Hidden.  ', 'Hidden'],
    ['CON', 'CON_'],
    ['con.live', 'con_.live'],
    ['LPT1', 'LPT1_'],
    ['\u0000\u0007', 'Untitled song'],
    ['Corazo\u0301n', 'Corazón'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFilename(input, 'Untitled song')).toBe(expected)
  })

  it('cuts at 100 UTF-16 units without splitting an emoji', () => {
    const name = sanitizeFilename(`${'a'.repeat(99)}🎵🎵`, 'U')
    expect(name).toBe('a'.repeat(99))
    expect(sanitizeFilename(`${'a'.repeat(98)}🎵🎵`, 'U')).toBe(`${'a'.repeat(98)}🎵`)
  })

  it('names arrangements only when a song has several, and dedupes a batch ignoring case', () => {
    expect(arrangementBase('Luz', 'Original', false)).toBe('Luz')
    expect(arrangementBase('Luz', 'Acústica', true)).toBe('Luz - Acústica')
    expect(uniqueNames(['Luz', 'luz', 'Luz', 'Sol'], '.txt')).toEqual([
      'Luz.txt',
      'luz (2).txt',
      'Luz (3).txt',
      'Sol.txt',
    ])
  })

  it('dates a batch in local time', () => {
    expect(batchName(new Date(2026, 11, 5, 23, 59))).toBe('alabaster-charts-2026-12-05.zip')
  })
})

describe('plain text', () => {
  it('puts chords above lyrics, with sections and the header', () => {
    const source =
      '{title: Luz del Alba}\n{artist: Ana}\n{key: G}\n{tempo: 76}\n\n{start_of_verse: Verso 1}\n[G]Te doy mi [C]corazón\n{end_of_verse}\n{start_of_chorus}\n[D]Luz\n{end_of_chorus}\n{chorus}'
    expect(plainText(source, 'Ignored')).toBe(
      [
        'Luz del Alba',
        'Ana',
        'Key: G',
        'Tempo: 76',
        '',
        'Verso 1',
        'G         C',
        'Te doy mi corazón',
        '',
        'Chorus',
        'D',
        'Luz',
        '',
        'Chorus',
        'D',
        'Luz',
        '',
      ].join('\n'),
    )
  })

  it('pads the lyric where chords would touch, never changing its letters', () => {
    const out = plainText('[G7sus4]A[C]men', 'Amen')
    expect(out).toBe('Amen\n\nG7sus4 C\nA      men\n')
  })

  it('keeps comments, tabs and unreadable lines as written, and leaves # notes out', () => {
    const out = plainText(
      '{title: X}\n{c: Slowly}\n# rehearsal note\n{start_of_tab}\ne|--0--|\n{end_of_tab}\n[G]x',
      'X',
    )
    expect(out).toContain('Slowly')
    expect(out).toContain('e|--0--|')
    expect(out).not.toContain('rehearsal note')
  })

  it('falls back to the song title when the chart has none', () => {
    expect(plainText('[G]la', 'Canción').split('\n')[0]).toBe('Canción')
  })
})

describe('batch files', () => {
  it('makes one file per arrangement and lists songs with no chart', async () => {
    const batch = await batchFiles(
      [
        { id: 'a', title: 'Luz' },
        { id: 'b', title: 'Sol' },
        { id: 'c', title: 'luz' },
      ],
      [
        { songId: 'a', name: 'Original', source: '\uFEFF{title: Luz}\r\n[G]x' },
        { songId: 'c', name: 'Original', source: '[D]y' },
      ],
      'chordpro',
      'Untitled song',
    )
    expect(batch.files).toEqual([
      { name: 'Luz.chordpro', text: '\uFEFF{title: Luz}\r\n[G]x' },
      { name: 'luz (2).chordpro', text: '[D]y' },
    ])
    expect(batch.leftOut).toEqual(['Sol'])
  })
})

describe('unsaved copy', () => {
  it('keeps every filled-in field and the chart', () => {
    expect(
      unsavedCopy(
        [
          { label: 'Title', value: 'Luz' },
          { label: 'Notes', value: '' },
        ],
        { heading: 'Chart', text: '[G]x' },
      ),
    ).toBe('Title: Luz\n\nChart\n\n[G]x\n')
  })
})
