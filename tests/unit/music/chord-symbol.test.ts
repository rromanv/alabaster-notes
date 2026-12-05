import { describe, expect, it } from 'vitest'

import { analyzeChord, parseChart } from '@/music'
import { analyzeToken } from '@/music/theory/chord-symbol'

import { fixture, issueCodes } from './support'

type Row = [token: string, root: string, suffix: string, bass: string | null, intervals: string]

/** Hand-written: what each token means (Tonal interval names, without the bass). */
const CHORDS: Row[] = [
  ['C', 'C', '', null, '1P 3M 5P'],
  ['Cm', 'C', 'm', null, '1P 3m 5P'],
  ['Cmin', 'C', 'min', null, '1P 3m 5P'],
  ['C-7', 'C', '-7', null, '1P 3m 5P 7m'],
  ['CM7', 'C', 'M7', null, '1P 3M 5P 7M'],
  ['Cmaj7', 'C', 'maj7', null, '1P 3M 5P 7M'],
  ['CΔ7', 'C', 'Δ7', null, '1P 3M 5P 7M'],
  ['CΔ', 'C', 'Δ', null, '1P 3M 5P 7M'],
  ['Cø7', 'C', 'ø7', null, '1P 3m 5d 7m'],
  ['Cø', 'C', 'ø', null, '1P 3m 5d 7m'],
  ['Cm7b5', 'C', 'm7b5', null, '1P 3m 5d 7m'],
  ['C°', 'C', '°', null, '1P 3m 5d'],
  ['C°7', 'C', '°7', null, '1P 3m 5d 7d'],
  ['Cdim7', 'C', 'dim7', null, '1P 3m 5d 7d'],
  ['C+', 'C', '+', null, '1P 3M 5A'],
  ['Caug', 'C', 'aug', null, '1P 3M 5A'],
  ['Csus', 'C', 'sus', null, '1P 4P 5P'],
  ['Csus4', 'C', 'sus4', null, '1P 4P 5P'],
  ['Csus2', 'C', 'sus2', null, '1P 2M 5P'],
  ['C4', 'C', '4', null, '1P 4P 5P'],
  ['C2', 'C', '2', null, '1P 3M 5P 9M'],
  ['Cadd9', 'C', 'add9', null, '1P 3M 5P 9M'],
  ['C(add9)', 'C', '(add9)', null, '1P 3M 5P 9M'],
  ['C(9)', 'C', '(9)', null, '1P 3M 5P 9M'],
  ['Cmaj7(9)', 'C', 'maj7(9)', null, '1P 3M 5P 7M 9M'],
  ['C7-9', 'C', '7-9', null, '1P 3M 5P 7m 9m'],
  ['C7(b9,#11)', 'C', '7(b9,#11)', null, '1P 3M 5P 7m 9m 11A'],
  ['C6/9', 'C', '6/9', null, '1P 3M 5P 6M 9M'],
  ['C69', 'C', '69', null, '1P 3M 5P 6M 9M'],
  ['C13', 'C', '13', null, '1P 3M 5P 7m 9M 13M'],
  ['Am(maj7)', 'A', 'm(maj7)', null, '1P 3m 5P 7M'],
  ['C5', 'C', '5', null, '1P 5P'],
  ['D/F#', 'D', '', 'F#', '1P 3M 5P'],
  ['Bb/C', 'Bb', '', 'C', '1P 3M 5P'],
  ['Em7/D', 'E', 'm7', 'D', '1P 3m 5P 7m'],
  ['F#7(b9)/A#', 'F#', '7(b9)', 'A#', '1P 3M 5P 7m 9m'],
  ['B♭', 'Bb', '', null, '1P 3M 5P'],
  ['F♯m7', 'F#', 'm7', null, '1P 3m 5P 7m'],
  ['E♭/G', 'Eb', '', 'G', '1P 3M 5P'],
  ['Do', 'D', 'o', null, '1P 3m 5d'],
  // PR Round 1: a suffix that starts with an accidental never joins the root.
  ['C(#5)', 'C', '(#5)', null, '1P 3M 5A'],
  ['C(b5)', 'C', '(b5)', null, '1P 3M 5d'],
  ['Bb(b5)', 'Bb', '(b5)', null, '1P 3M 5d'],
  ['C7(-9)', 'C', '7(-9)', null, '1P 3M 5P 7m 9m'],
  ['Cm7(-5)', 'C', 'm7(-5)', null, '1P 3m 5d 7m'],
  ['CM9', 'C', 'M9', null, '1P 3M 5P 7M 9M'],
  // PR Round 2: the grammar backtracks (`madd9`), reads `Maj`, and allows spaces inside groups.
  ['Cmadd9', 'C', 'madd9', null, '1P 3m 5P 9M'],
  ['Emadd9', 'E', 'madd9', null, '1P 3m 5P 9M'],
  ['Cmadd11', 'C', 'madd11', null, '1P 3m 5P 11P'],
  ['CMaj7', 'C', 'Maj7', null, '1P 3M 5P 7M'],
  ['CmMaj7', 'C', 'mMaj7', null, '1P 3m 5P 7M'],
  ['CMaj9', 'C', 'Maj9', null, '1P 3M 5P 7M 9M'],
  ['C7(b9, #11)', 'C', '7(b9, #11)', null, '1P 3M 5P 7m 9m 11A'],
  ['C7(b9 #11)', 'C', '7(b9 #11)', null, '1P 3M 5P 7m 9m 11A'],
  ['CM6', 'C', 'M6', null, '1P 3M 5P 6M'],
  ['CM7b6', 'C', 'M7b6', null, '1P 3M 6m 7M'],
]

describe('T4 chord symbols', () => {
  it.each(CHORDS)('%s', (token, root, suffix, bass, intervals) => {
    const chord = analyzeToken(token)
    expect(chord.kind).toBe('chord')
    if (chord.kind !== 'chord') return
    expect([chord.root, chord.suffix, chord.bass]).toEqual([root, suffix, bass])
    expect(chord.quality?.intervals.join(' ')).toBe(intervals)
  })

  it.each([
    'Chorus',
    'Coda',
    'Bridge',
    'Break',
    'Ending',
    'Coro',
    'Final',
    'Fa',
    'Ch',
    'Cfoo',
    'x2',
    'Riff',
    'H',
    'Re',
    'Fade',
    'Cmajor',
    'C Major',
    '',
  ])('%j is text, never a chord', (token) => {
    expect(analyzeToken(token).kind).toBe('text')
  })

  it.each(['N.C.', 'NC', 'n.c', 'N.C'])('%s is no chord', (token) => {
    expect(analyzeToken(token).kind).toBe('noChord')
  })

  it.each(['C(b9)', 'C(#11)', 'Cb9', 'C#11b'])(
    '%s has no quality rather than a wrong one (PR Round 1)',
    (token) => {
      const chord = analyzeToken(token)
      expect(chord.kind === 'chord' && chord.quality?.intervals.join(' ')).not.toBe('1P 5P')
      if (chord.kind === 'chord' && token.startsWith('C(')) expect(chord.quality).toBeNull()
    },
  )

  it.each(['[Solo]', '[Last chorus]', '[Middle 8]', '[Rest]', '[Last time]'])(
    '%s does not make a chart solfège (PR Round 1)',
    (cue) => {
      const parsed = parseChart(`{key: Bb}\n[Do]and ${cue} [G]x`)
      expect(issueCodes(parsed)).not.toContain('solfegeChords')
    },
  )

  it.each([
    ['digits', `C${'1'.repeat(5000)}x`],
    ['mino repeats', `C${'mino'.repeat(2000)}x`],
    ['groups', `C${'(b9)'.repeat(2000)}(`],
  ])('reads a hostile %s suffix in linear time (PR Round 3)', (_name, token) => {
    const started = performance.now()
    expect(analyzeToken(token).kind).toBe('text')
    expect(performance.now() - started).toBeLessThan(250)
  })

  it('treats a short solfège progression as solfège (PR Round 2)', () => {
    const parsed = parseChart('[Do]Santo [Fa]es [Sol]Dios [Do]')
    expect(issueCodes(parsed)).toContain('solfegeChords')
  })

  it('ignores solfège-looking brackets in indented and trailing # comments (PR Round 3)', () => {
    for (const source of ['  # [Sol] rehearsal\n[Do]x', '[Do]verse # rehearse [Sol] and [La]']) {
      const parsed = parseChart(source)
      expect(issueCodes(parsed)).not.toContain('solfegeChords')
      expect(issueCodes(parsed)).not.toContain('unreadableLine')
    }
  })

  it('ignores solfège-looking brackets in literal blocks and comments', () => {
    const parsed = parseChart('{sot}\ne|--[Sol]--[La]--|\n{eot}\n# [Sol] [La]\n[Do]x')
    expect(issueCodes(parsed)).not.toContain('solfegeChords')
  })

  it('treats a grammar-valid but unknown quality as a chord without a quality (§17 AM3)', () => {
    const chord = analyzeToken('Dom')
    expect(chord).toMatchObject({ kind: 'chord', root: 'D', suffix: 'om', quality: null })
  })

  it('records where the root ends and the bass starts in the token', () => {
    const chord = analyzeToken('F♯7(b9)/A♯')
    expect(chord).toMatchObject({ rootEnd: 2, bassStart: 8, style: 'unicode' })
  })

  it('accepts manual entry only for recognised chords (EDT-09)', () => {
    for (const ok of ['Bb', 'F#m7b5', 'Gsus4', 'C+', 'Ebdim7', 'D/F#', 'Abmaj7#11']) {
      expect(analyzeChord(ok).kind).toBe('chord')
    }
    for (const no of ['Chorus', 'Dom', 'hello', 'x']) expect(analyzeChord(no).kind).toBe('text')
  })

  it('keeps solfège chords as written when the chart uses solfège names', () => {
    const parsed = parseChart(fixture('solfege.chordpro'))
    expect(issueCodes(parsed)).toContain('solfegeChords')
    const kinds = parsed.chartLines.flatMap((line) =>
      line.kind === 'lyrics'
        ? line.tokens.flatMap((t) => (t.kind === 'chord' ? [t.chord.kind] : []))
        : [],
    )
    expect(kinds).toEqual(['text', 'text', 'text', 'text'])
    const english = parseChart('[Do]x [G]y')
    expect(
      english.chartLines[0]?.kind === 'lyrics' && english.chartLines[0].tokens[0],
    ).toMatchObject({ chord: { kind: 'chord', root: 'D' } })
  })

  it('keeps bracket words as text in a chart', () => {
    const parsed = parseChart(fixture('bracket-words.chordpro'))
    const unsupported = parsed.issues.flatMap((issue) =>
      issue.code === 'unsupportedChord' ? [issue.text] : [],
    )
    expect(unsupported).toEqual(['Chorus', 'x2', 'Coda', 'Riff', 'Bridge'])
  })
})
