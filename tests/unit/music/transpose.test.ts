import { describe, expect, it } from 'vitest'

import {
  capoForShapes,
  layoutChart,
  parseChart,
  shapeChord,
  shapeKey,
  type MusicKey,
} from '@/music'
import { chromaOf } from '@/music/theory/keys'

import { fixture, shownChords } from './support'

const MAJOR_SOURCE = '{key: G}\n[G] [D/F#] [Em7] [Cadd9] [Am7] [D7sus4] [Bb] [Eb/G]'
const MINOR_SOURCE = '{key: Em}\n[Em] [C] [G] [D/F#] [B7] [Am7] [F#m7b5]'

/**
 * Hand-written expectations (T5): row n is the progression moved n semitones. Non-diatonic
 * chords follow the target key: bIII in Ab is B (not Cb), and Eb/G in Ab is E/G# (§17 AM4).
 */
const MAJOR_ROWS = [
  'G D/F# Em7 Cadd9 Am7 D7sus4 Bb Eb/G',
  'Ab Eb/G Fm7 Dbadd9 Bbm7 Eb7sus4 B E/G#',
  'A E/G# F#m7 Dadd9 Bm7 E7sus4 C F/A',
  'Bb F/A Gm7 Ebadd9 Cm7 F7sus4 Db Gb/Bb',
  'B F#/A# G#m7 Eadd9 C#m7 F#7sus4 D G/B',
  'C G/B Am7 Fadd9 Dm7 G7sus4 Eb Ab/C',
  'Db Ab/C Bbm7 Gbadd9 Ebm7 Ab7sus4 E A/C#',
  'D A/C# Bm7 Gadd9 Em7 A7sus4 F Bb/D',
  'Eb Bb/D Cm7 Abadd9 Fm7 Bb7sus4 Gb B/D#',
  'E B/D# C#m7 Aadd9 F#m7 B7sus4 G C/E',
  'F C/E Dm7 Bbadd9 Gm7 C7sus4 Ab Db/F',
  'F# C#/E# D#m7 Badd9 G#m7 C#7sus4 A D/F#',
]

const MINOR_ROWS = [
  'Em C G D/F# B7 Am7 F#m7b5',
  'Fm Db Ab Eb/G C7 Bbm7 Gm7b5',
  'F#m D A E/G# C#7 Bm7 G#m7b5',
  'Gm Eb Bb F/A D7 Cm7 Am7b5',
  'G#m E B F#/A# D#7 C#m7 A#m7b5',
  'Am F C G/B E7 Dm7 Bm7b5',
  'Bbm Gb Db Ab/C F7 Ebm7 Cm7b5',
  'Bm G D A/C# F#7 Em7 C#m7b5',
  'Cm Ab Eb Bb/D G7 Fm7 Dm7b5',
  'C#m A E B/D# G#7 F#m7 D#m7b5',
  'Dm Bb F C/E A7 Gm7 Em7b5',
  'Ebm Cb Gb Db/F Bb7 Abm7 Fm7b5',
]

function shown(source: string, semitones: number): string {
  return shownChords(layoutChart(parseChart(source), { transpose: { semitones } })).join(' ')
}

describe('T5 all 12 transpositions', () => {
  it.each(MAJOR_ROWS.map((row, n) => [n, row] as const))('major, +%i → %s', (n, row) => {
    expect(shown(MAJOR_SOURCE, n)).toBe(row)
  })

  it.each(MINOR_ROWS.map((row, n) => [n, row] as const))('minor, +%i → %s', (n, row) => {
    expect(shown(MINOR_SOURCE, n)).toBe(row)
  })

  it.each(Array.from({ length: 11 }, (_, i) => i + 1))('−%i equals the mod-12 row', (down) => {
    expect(shown(MAJOR_SOURCE, -down)).toBe(MAJOR_ROWS[12 - down])
  })

  it('moves every key region by the same offset', () => {
    const parsed = parseChart(fixture('key-change.chordpro'))
    expect(shownChords(layoutChart(parsed, { transpose: { semitones: 2 } })).join(' ')).toBe(
      'A D E/G# E A B/D# C#m B F# C#/E#',
    )
    const toBb = layoutChart(parsed, { transpose: { toKey: { tonic: 'Bb', mode: 'major' } } })
    expect(shownChords(toBb).join(' ')).toBe('Bb Eb F/A F Bb C/E Dm C G D/F#')
    expect(toBb.soundingKey).toEqual({ tonic: 'Bb', mode: 'major' })
  })

  it('never spells a root or bass with a double accidental (PR Round 1)', () => {
    for (const source of [MAJOR_SOURCE, MINOR_SOURCE, '{key: Gm}\n[D/F#] [Eb] [Cm/Eb] [F#dim7]']) {
      for (let n = 0; n < 12; n += 1) {
        for (const chord of shown(source, n).split(' '))
          expect(chord, `${source} +${String(n)}`).not.toMatch(/##|bb/)
      }
    }
    expect(shown('{key: Gm}\n[D/F#]', 1)).toBe('D#/G')
  })

  it('treats a zero offset as no change, keeping the written spelling', () => {
    const source = '{key: Gb}\n[Gb] [Cb] [Db/F]'
    expect(shown(source, 0)).toBe('Gb Cb Db/F')
    expect(shownChords(layoutChart(parseChart(source))).join(' ')).toBe('Gb Cb Db/F')
  })

  it('spells keyless charts with the neutral table', () => {
    expect(shown(fixture('no-key.chordpro'), 1)).toBe('Eb Gm B E/G#')
    expect(shown(fixture('no-key.chordpro'), 3)).toBe('F Am C# F#/A#')
  })

  it('keeps each token’s accidental style', () => {
    expect(shown(fixture('unicode-accidentals.chordpro'), 2)).toBe('C G♯m F/A')
  })

  it('transposes the root of a chord Tonal does not know, keeping its suffix', () => {
    expect(shown('{key: C}\n[Com] [Fa] [Chorus]', 2)).toBe('Dom Fa Chorus')
  })

  it.each([12, -12, 0.5, Number.NaN])('rejects %s semitones', (semitones) => {
    expect(() => layoutChart(parseChart(MAJOR_SOURCE), { transpose: { semitones } })).toThrow(
      RangeError,
    )
  })

  it('needs a key in the same mode for a target key', () => {
    expect(() =>
      layoutChart(parseChart('[G]x'), { transpose: { toKey: { tonic: 'A', mode: 'major' } } }),
    ).toThrow('noKey')
    expect(() =>
      layoutChart(parseChart(MAJOR_SOURCE), {
        transpose: { toKey: { tonic: 'A', mode: 'minor' } },
      }),
    ).toThrow('modeMismatch')
  })
})

const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

describe('T6 capo', () => {
  it('shape root = sounding root − capo (mod 12), root and slash bass alike', () => {
    for (const root of ROOTS) {
      for (let capo = 0; capo <= 11; capo += 1) {
        const bass = ROOTS[(ROOTS.indexOf(root) + 4) % 12] ?? 'C'
        const input: { root: string; bass: string | null } = { root, bass }
        const shape = shapeChord(input, capo, null)
        expect(chromaOf(shape.root)).toBe((chromaOf(root) - capo + 12) % 12)
        expect(shape.bass === null ? -1 : chromaOf(shape.bass)).toBe(
          (chromaOf(bass) - capo + 12) % 12,
        )
      }
    }
  })

  it.each([
    ['Bb', 3, 'G'],
    ['Eb', 1, 'D'],
    ['F#', 2, 'E'],
    ['Ab', 1, 'G'],
    ['B', 2, 'A'],
    ['C', 5, 'G'],
  ])('%s sounding with capo %i plays %s shapes', (tonic, capo, shape) => {
    const key: MusicKey = { tonic, mode: 'major' }
    expect(shapeKey(key, capo)).toEqual({ tonic: shape, mode: 'major' })
    expect(capoForShapes(key, { tonic: shape, mode: 'major' })).toBe(capo)
  })

  it('capo 0 changes nothing', () => {
    const chord = { root: 'Gb', bass: 'Bb' }
    expect(shapeChord(chord, 0, { tonic: 'Gb', mode: 'major' })).toBe(chord)
  })

  it('shows shapes in the chart without touching the sounding key', () => {
    const layout = layoutChart(parseChart('{key: Bb}\n[Bb]One [Eb]two [F/A]three'), { capo: 3 })
    expect(shownChords(layout).join(' ')).toBe('G C D/F#')
    expect(layout.soundingKey).toEqual({ tonic: 'Bb', mode: 'major' })
    expect(layout.shapeKey).toEqual({ tonic: 'G', mode: 'major' })
  })

  it.each([-1, 12, 1.5])('rejects capo %s', (capo) => {
    expect(() => shapeKey({ tonic: 'C', mode: 'major' }, capo)).toThrow(RangeError)
    expect(() => layoutChart(parseChart('[C]x'), { capo })).toThrow(RangeError)
  })
})
