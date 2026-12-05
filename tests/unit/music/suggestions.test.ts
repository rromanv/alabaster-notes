import { describe, expect, it } from 'vitest'

import { scaleNotes, suggestChords, type KeyMode, type MusicKey } from '@/music'
import { analyzeToken } from '@/music/theory/chord-symbol'
import { chromaOf, scaleOf } from '@/music/theory/keys'
import * as Note from '@tonaljs/note'

const key = (tonic: string, mode: KeyMode = 'major'): MusicKey => ({ tonic, mode })

/** Hand-written diatonic tables (T7). */
const MAJOR: Record<string, [triads: string, sevenths: string, scale: string]> = {
  C: ['C Dm Em F G Am Bdim', 'Cmaj7 Dm7 Em7 Fmaj7 G7 Am7 Bm7b5', 'C D E F G A B'],
  G: ['G Am Bm C D Em F#dim', 'Gmaj7 Am7 Bm7 Cmaj7 D7 Em7 F#m7b5', 'G A B C D E F#'],
  F: ['F Gm Am Bb C Dm Edim', 'Fmaj7 Gm7 Am7 Bbmaj7 C7 Dm7 Em7b5', 'F G A Bb C D E'],
  Bb: ['Bb Cm Dm Eb F Gm Adim', 'Bbmaj7 Cm7 Dm7 Ebmaj7 F7 Gm7 Am7b5', 'Bb C D Eb F G A'],
  E: ['E F#m G#m A B C#m D#dim', 'Emaj7 F#m7 G#m7 Amaj7 B7 C#m7 D#m7b5', 'E F# G# A B C# D#'],
  'F#': [
    'F# G#m A#m B C# D#m E#dim',
    'F#maj7 G#m7 A#m7 Bmaj7 C#7 D#m7 E#m7b5',
    'F# G# A# B C# D# E#',
  ],
}

const MINOR: Record<string, [triads: string, sevenths: string, dominant: string, scale: string]> = {
  A: ['Am Bdim C Dm Em F G', 'Am7 Bm7b5 Cmaj7 Dm7 Em7 Fmaj7 G7', 'E E7', 'A B C D E F G'],
  E: ['Em F#dim G Am Bm C D', 'Em7 F#m7b5 Gmaj7 Am7 Bm7 Cmaj7 D7', 'B B7', 'E F# G A B C D'],
  D: ['Dm Edim F Gm Am Bb C', 'Dm7 Em7b5 Fmaj7 Gm7 Am7 Bbmaj7 C7', 'A A7', 'D E F G A Bb C'],
  'F#': [
    'F#m G#dim A Bm C#m D E',
    'F#m7 G#m7b5 Amaj7 Bm7 C#m7 Dmaj7 E7',
    'C# C#7',
    'F# G# A B C# D E',
  ],
  Bb: [
    'Bbm Cdim Db Ebm Fm Gb Ab',
    'Bbm7 Cm7b5 Dbmaj7 Ebm7 Fm7 Gbmaj7 Ab7',
    'F F7',
    'Bb C Db Eb F Gb Ab',
  ],
}

function symbols(
  result: ReturnType<typeof suggestChords>,
  kind: 'triad' | 'seventh',
  source: string,
) {
  return result.suggestions
    .filter((s) => s.kind === kind && s.source === source)
    .map((s) => s.symbol)
    .join(' ')
}

describe('T7 scales and suggestions', () => {
  it.each(Object.entries(MAJOR))('%s major', (tonic, [triads, sevenths, scale]) => {
    const result = suggestChords(key(tonic))
    expect(symbols(result, 'triad', 'diatonic')).toBe(triads)
    expect(symbols(result, 'seventh', 'diatonic')).toBe(sevenths)
    expect(scaleNotes(key(tonic)).join(' ')).toBe(scale)
    expect(result.suggestions.map((s) => s.degree)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7,
    ])
  })

  it.each(Object.entries(MINOR))('%s minor', (tonic, [triads, sevenths, dominant, scale]) => {
    const result = suggestChords(key(tonic, 'minor'))
    expect(symbols(result, 'triad', 'diatonic')).toBe(triads)
    expect(symbols(result, 'seventh', 'diatonic')).toBe(sevenths)
    const harmonic = result.suggestions.filter((s) => s.source === 'harmonicMinor')
    expect(harmonic.map((s) => s.symbol).join(' ')).toBe(dominant)
    expect(harmonic.every((s) => s.degree === 5)).toBe(true)
    expect(scaleNotes(key(tonic, 'minor')).join(' ')).toBe(scale)
  })

  // The 24 conventional keys (PLAN.md §4.3); theoretical keys such as Db minor need double flats.
  const ALL_KEYS = [
    ...['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'].map((tonic) => key(tonic)),
    ...['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'].map((tonic) =>
      key(tonic, 'minor'),
    ),
  ]

  it.each(ALL_KEYS)('every suggestion in $tonic $mode stays in the key', (k) => {
    const allowed = new Set(scaleOf(k).map((note) => chromaOf(note)))
    for (const suggestion of suggestChords(k).suggestions) {
      const chord = analyzeToken(suggestion.symbol)
      expect(chord.kind, suggestion.symbol).toBe('chord')
      if (chord.kind !== 'chord') continue
      for (const interval of chord.quality?.intervals ?? []) {
        expect(allowed.has(chromaOf(Note.transpose(chord.root, interval))), suggestion.symbol).toBe(
          true,
        )
      }
    }
  })

  it('needs a key', () => {
    expect(suggestChords(null)).toEqual({ suggestions: [], reason: 'noKey' })
  })
})
