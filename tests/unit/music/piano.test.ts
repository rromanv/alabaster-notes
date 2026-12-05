import * as Chord from '@tonaljs/chord'
import * as Interval from '@tonaljs/interval'
import { describe, expect, it } from 'vitest'

import { analyzeChord, piano, type ChordSymbol, type PianoDiagram } from '@/music'

function chord(text: string): ChordSymbol {
  const analysis = analyzeChord(text)
  if (analysis.kind !== 'chord') throw new Error(`not a chord: ${text}`)
  return analysis
}

function keys(text: string): PianoDiagram {
  const result = piano.diagram(chord(text), { capo: 0, regionKey: null })
  if (result.status !== 'ok') throw new Error(`no keys for ${text}`)
  return result
}

/** Hand-written (T9): [MIDI, spelled name, role] from low to high. */
const EXPECTED: [string, [number, string, 'bass' | 'tone'][]][] = [
  [
    'C',
    [
      [48, 'C', 'bass'],
      [52, 'E', 'tone'],
      [55, 'G', 'tone'],
    ],
  ],
  [
    'Cm',
    [
      [48, 'C', 'bass'],
      [51, 'Eb', 'tone'],
      [55, 'G', 'tone'],
    ],
  ],
  [
    'G7',
    [
      [55, 'G', 'bass'],
      [59, 'B', 'tone'],
      [62, 'D', 'tone'],
      [65, 'F', 'tone'],
    ],
  ],
  [
    'D/F#',
    [
      [42, 'F#', 'bass'],
      [50, 'D', 'tone'],
      [54, 'F#', 'tone'],
      [57, 'A', 'tone'],
    ],
  ],
  [
    'Bb/C',
    [
      [36, 'C', 'bass'],
      [58, 'Bb', 'tone'],
      [62, 'D', 'tone'],
      [65, 'F', 'tone'],
    ],
  ],
  [
    'Bbmaj7',
    [
      [58, 'Bb', 'bass'],
      [62, 'D', 'tone'],
      [65, 'F', 'tone'],
      [69, 'A', 'tone'],
    ],
  ],
  [
    'F#m7b5',
    [
      [54, 'F#', 'bass'],
      [57, 'A', 'tone'],
      [60, 'C', 'tone'],
      [64, 'E', 'tone'],
    ],
  ],
  [
    'Badd9',
    [
      [59, 'B', 'bass'],
      [63, 'D#', 'tone'],
      [66, 'F#', 'tone'],
      [73, 'C#', 'tone'],
    ],
  ],
  [
    'B9',
    [
      [59, 'B', 'bass'],
      [63, 'D#', 'tone'],
      [66, 'F#', 'tone'],
      [69, 'A', 'tone'],
      [73, 'C#', 'tone'],
    ],
  ],
  [
    'G13',
    [
      [55, 'G', 'bass'],
      [59, 'B', 'tone'],
      [62, 'D', 'tone'],
      [65, 'F', 'tone'],
      [69, 'A', 'tone'],
      [76, 'E', 'tone'],
    ],
  ],
  [
    'Bmaj7#11',
    [
      [59, 'B', 'bass'],
      [63, 'D#', 'tone'],
      [66, 'F#', 'tone'],
      [70, 'A#', 'tone'],
      [77, 'E#', 'tone'],
    ],
  ],
  [
    'Cb',
    [
      [59, 'Cb', 'bass'],
      [63, 'Eb', 'tone'],
      [66, 'Gb', 'tone'],
    ],
  ],
  [
    'Caug',
    [
      [48, 'C', 'bass'],
      [52, 'E', 'tone'],
      [56, 'G#', 'tone'],
    ],
  ],
  [
    'Cdim7',
    [
      [48, 'C', 'bass'],
      [51, 'Eb', 'tone'],
      [54, 'Gb', 'tone'],
      [57, 'Bbb', 'tone'],
    ],
  ],
]

const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

describe('T9 piano', () => {
  it.each(EXPECTED)('%s', (text, expected) => {
    const result = keys(text)
    expect(result.keys.map((key) => [key.midi, key.name, key.role])).toEqual(expected)
  })

  it('names the slash bass separately', () => {
    expect(keys('D/F#').slashBass).toBe('F#')
    expect(keys('D').slashBass).toBeNull()
    expect(keys('C/C').slashBass).toBeNull()
  })

  it('shows at least two octaves, from C to B', () => {
    expect(keys('C').range).toEqual({ low: 48, high: 71 })
    expect(keys('Bb/C').range).toEqual({ low: 36, high: 71 })
    expect(keys('G13').range).toEqual({ low: 48, high: 83 })
  })

  const TYPES = [
    ...new Set(
      ['C5', 'C', 'Cm', 'Csus2', 'Csus4', 'Cdim', 'Caug', 'C7', 'Cm7b5', 'Cmaj7'].flatMap((base) =>
        Chord.extended(base),
      ),
    ),
  ].filter((name) => !Chord.get(name).empty)

  it(`fits every one of ${String(TYPES.length)} Tonal chord types × 12 roots, with or without a bass`, () => {
    expect(TYPES.length).toBeGreaterThan(80)
    const base = chord('C')
    for (const name of TYPES) {
      const { intervals } = Chord.get(name)
      ROOTS.forEach((root, index) => {
        for (const bass of [null, ROOTS[(index + 1) % 12] ?? 'C']) {
          const symbol: ChordSymbol = { ...base, root, bass, quality: { intervals, family: null } }
          const result = piano.diagram(symbol, { capo: 0, regionKey: null })
          if (result.status !== 'ok') throw new Error(name)
          const wanted = new Set(intervals.map((iv) => (index + Interval.semitones(iv)) % 12))
          if (bass !== null) wanted.add((index + 1) % 12)
          expect(new Set(result.keys.map((key) => key.midi % 12)), `${root}${name}`).toEqual(wanted)
          expect(result.keys).toHaveLength(intervals.length + (bass === null ? 0 : 1))
          for (const key of result.keys) {
            expect(key.midi).toBeGreaterThanOrEqual(result.range.low)
            expect(key.midi).toBeLessThanOrEqual(result.range.high)
          }
          expect(result.range.low).toBeGreaterThanOrEqual(36)
          expect(result.range.high).toBeLessThanOrEqual(83)
        }
      })
    }
  })

  it('has no capo and nothing for unknown chords', () => {
    expect(piano.supportsCapo).toBe(false)
    const unknown: ChordSymbol = { ...chord('C'), quality: null }
    expect(piano.diagram(unknown, { capo: 0, regionKey: null })).toEqual({
      status: 'unavailable',
      reason: 'notAChord',
    })
  })
})
