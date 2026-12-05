import { describe, expect, it } from 'vitest'

import {
  analyzeChord,
  guitar,
  type ChordSymbol,
  type GuitarDiagram,
  type QualityFamily,
} from '@/music'
import { MOVABLE_TEMPLATES, OPEN_SHAPES, SLASH_SHAPES } from '@/music/instruments/guitar/voicings'

/** The independent oracle (T8): open strings E2 A2 D3 G3 B3 E4 as MIDI, written out by hand. */
const TUNING = [40, 45, 50, 55, 59, 64]
const PC: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
}

/** Hand-written semitone sets per family: essential tones, then permitted omissions. */
const TONES: Record<QualityFamily, [essential: number[], optional: number[]]> = {
  maj: [[0, 4], [7]],
  m: [[0, 3], [7]],
  '5': [[0, 7], []],
  sus2: [[0, 2, 7], []],
  sus4: [[0, 5, 7], []],
  '7': [[0, 4, 10], [7]],
  maj7: [[0, 4, 11], [7]],
  m7: [[0, 3, 10], [7]],
  '7sus4': [[0, 5, 10], [7]],
  '6': [[0, 4, 9], [7]],
  m6: [[0, 3, 9], [7]],
  add9: [[0, 2, 4], [7]],
  '9': [[0, 2, 4, 10], [7]],
  m7b5: [[0, 3, 6, 10], []],
  dim: [[0, 3, 6], []],
  dim7: [[0, 3, 6, 9], []],
  aug: [[0, 4, 8], []],
}

const SUFFIX: Record<QualityFamily, string> = {
  maj: '',
  m: 'm',
  '5': '5',
  sus2: 'sus2',
  sus4: 'sus4',
  '7': '7',
  maj7: 'maj7',
  m7: 'm7',
  '7sus4': '7sus4',
  '6': '6',
  m6: 'm6',
  add9: 'add9',
  '9': '9',
  m7b5: 'm7b5',
  dim: 'dim',
  dim7: 'dim7',
  aug: 'aug',
}

const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

function chord(text: string): ChordSymbol {
  const analysis = analyzeChord(text)
  if (analysis.kind !== 'chord') throw new Error(`not a chord: ${text}`)
  return analysis
}

function diagram(text: string, capo = 0): GuitarDiagram {
  const result = guitar.diagram(chord(text), { capo, regionKey: null })
  if (result.status !== 'ok') throw new Error(`no diagram for ${text}`)
  return result
}

function expectValid(frets: readonly number[], root: string, family: QualityFamily, bass?: string) {
  const midis = frets.flatMap((fret, string) => (fret < 0 ? [] : [(TUNING[string] ?? 0) + fret]))
  const rootPc = PC[root] ?? -1
  const relative = new Set(midis.map((midi) => (((midi - rootPc) % 12) + 12) % 12))
  const [essential, optional] = TONES[family]
  const bassRel = bass === undefined ? null : ((PC[bass] ?? 0) - rootPc + 12) % 12
  for (const tone of essential)
    expect(relative.has(tone), `${root}${family} needs ${tone}`).toBe(true)
  for (const tone of relative) {
    expect(
      [...essential, ...optional, bassRel].includes(tone),
      `${root}${family} has ${tone}`,
    ).toBe(true)
  }
  const lowest = Math.min(...midis)
  expect((((lowest - (bassRel === null ? rootPc : (PC[bass ?? ''] ?? 0))) % 12) + 12) % 12).toBe(0)
  const fretted = frets.filter((fret) => fret > 0)
  if (fretted.length > 0) expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(4)
  expect(Math.max(...frets)).toBeLessThanOrEqual(15)
}

describe('T8 guitar', () => {
  it.each(OPEN_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}`, s] as const))(
    'open shape %s is right',
    (_name, shape) => {
      expectValid(shape.frets, shape.root, shape.family)
    },
  )

  it.each(SLASH_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}/${s.bass ?? ''}`, s] as const))(
    'slash shape %s is right',
    (_name, shape) => {
      expectValid(shape.frets, shape.root, shape.family, shape.bass)
    },
  )

  const families = [...new Set(MOVABLE_TEMPLATES.map((t) => t.family))]
  it.each(families)('every %s chord on all 12 roots has a valid diagram', (family) => {
    for (const root of ROOTS) {
      const result = diagram(`${root}${SUFFIX[family]}`)
      expectValid(result.frets, root, family)
    }
  })

  it.each([
    ['C', [-1, 3, 2, 0, 1, 0]],
    ['G', [3, 2, 0, 0, 0, 3]],
    ['D/F#', [2, 0, 0, 2, 3, 2]],
    ['Bm', [-1, 2, 4, 4, 3, 2]],
    ['F', [1, 3, 3, 2, 1, 1]],
    ['Bb7', [-1, 1, 3, 1, 3, 1]],
    ['Cdim', [-1, 3, 4, 5, 4, -1]],
    ['Caug', [-1, 3, 2, 1, 1, -1]],
    ['Eadd9', [0, 2, 4, 1, 0, 0]],
  ])('%s is %j', (text, frets) => {
    expect(diagram(text).frets).toEqual(frets)
  })

  it('only draws barres that can be played (PR Round 1)', () => {
    for (const family of families) {
      for (const root of ROOTS) {
        const result = diagram(`${root}${SUFFIX[family]}`)
        if (result.barre === null) continue
        for (let s = result.barre.fromString; s <= result.barre.toString; s += 1) {
          expect(result.frets[s], `${root}${family} string ${String(s)}`).toBeGreaterThanOrEqual(
            result.barre.fret,
          )
        }
      }
    }
    expect(diagram('C9').barre).toEqual({ fret: 3, fromString: 3, toString: 5 })
    expect(diagram('F#maj7').barre).toBeNull()
  })

  it('marks the barre and base fret of a movable shape', () => {
    const result = diagram('Bm')
    expect(result).toMatchObject({
      source: 'movable',
      baseFret: 1,
      barre: { fret: 2, fromString: 1, toString: 5 },
    })
    expect(diagram('Ab').baseFret).toBe(4)
  })

  it('applies the capo itself: Bb sounding with capo 3 plays a G shape', () => {
    const result = diagram('Bb', 3)
    expect(result.frets).toEqual([3, 2, 0, 0, 0, 3])
    expect(result.capo).toBe(3)
    expect(result.shape.root).toBe('G')
    expect(guitar.supportsCapo).toBe(true)
  })

  it.each(['C13', 'Cmaj7#11', 'E/C#', 'Bb/C'])('%s is unavailable, never invented', (text) => {
    expect(guitar.diagram(chord(text), { capo: 0, regionKey: null })).toEqual({
      status: 'unavailable',
      reason: 'noVoicing',
    })
  })

  it('has nothing for a chord Tonal does not know', () => {
    const unknown: ChordSymbol = { ...chord('C'), suffix: 'om', quality: null }
    expect(guitar.diagram(unknown, { capo: 0, regionKey: null })).toEqual({
      status: 'unavailable',
      reason: 'notAChord',
    })
  })
})
