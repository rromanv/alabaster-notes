import { describe, expect, it } from 'vitest'

import {
  analyzeChord,
  bass,
  ukulele,
  type BassDiagram,
  type ChordSymbol,
  type QualityFamily,
  type UkuleleDiagram,
} from '@/music'
import { INSTRUMENTS, instrumentSupportsCapo, isInstrumentId } from '@/music/light'
import {
  BASS_MOVABLE_TEMPLATES,
  BASS_OPEN_SHAPES,
  BASS_SLASH_SHAPES,
} from '@/music/instruments/bass/voicings'
import {
  UKULELE_MOVABLE_TEMPLATES,
  UKULELE_OPEN_SHAPES,
  UKULELE_SLASH_SHAPES,
} from '@/music/instruments/ukulele/voicings'
import { extractValidBackupPreferences } from '@/backup/archive'
import { BACKUP_PREFERENCE_KEYS, PREFERENCE_SCHEMAS } from '@/db/library/preferences'
import { adapterFor, resolvePerformanceDisplay, supportsCapoFor } from '@/performance/key-state'
import { parseChart } from '@/music'
import { parseSetlistPrintQuery, parseSinglePrintQuery } from '@/print/layout'

/** Hand-written independent MIDI oracles: Ukulele G4 C4 E4 A4 and Bass E1 A1 D2 G2. */
const UKULELE_TUNING = [67, 60, 64, 69] as const
const BASS_TUNING = [28, 33, 38, 43] as const

const PC: Readonly<Record<string, number>> = {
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

const TONES: Readonly<Record<QualityFamily, readonly [readonly number[], readonly number[]]>> = {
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

const SUFFIX: Readonly<Record<QualityFamily, string>> = {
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

const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const

function chord(text: string): ChordSymbol {
  const analysis = analyzeChord(text)
  if (analysis.kind !== 'chord') throw new Error(`not a chord: ${text}`)
  return analysis
}

function ukeDiagram(text: string, capo = 0): UkuleleDiagram {
  const result = ukulele.diagram(chord(text), { capo, regionKey: null })
  if (result.status !== 'ok') throw new Error(`no ukulele diagram for ${text}`)
  return result
}

function bassDiagram(text: string, capo = 0): BassDiagram {
  const result = bass.diagram(chord(text), { capo, regionKey: null })
  if (result.status !== 'ok') throw new Error(`no bass diagram for ${text}`)
  return result
}

function expectValidVoicing(
  frets: readonly number[],
  tuning: readonly number[],
  root: string,
  family: QualityFamily,
  options: { readonly bass?: string; readonly requireRootLowest: boolean },
): void {
  const sounded = frets.flatMap((fret, string) =>
    fret < 0 ? [] : [{ string, fret, midi: (tuning[string] ?? 0) + fret }],
  )
  expect(sounded.length).toBeGreaterThanOrEqual(2)
  const rootPc = PC[root] ?? -1
  const relative = new Set(sounded.map((s) => (((s.midi - rootPc) % 12) + 12) % 12))
  const [essential, optional] = TONES[family]
  const bassRel = options.bass === undefined ? null : ((PC[options.bass] ?? 0) - rootPc + 12) % 12

  for (const tone of essential) {
    expect(relative.has(tone), `${root}${family} missing essential tone ${tone}`).toBe(true)
  }
  for (const tone of relative) {
    expect(
      [...essential, ...optional, bassRel].includes(tone),
      `${root}${family} has unexpected tone ${tone}`,
    ).toBe(true)
  }

  const lowestMidi = Math.min(...sounded.map((s) => s.midi))
  if (options.bass !== undefined) {
    const bassPc = PC[options.bass] ?? -1
    expect(lowestMidi % 12, `${root}${family}/${options.bass} lowest pitch`).toBe(bassPc)
  } else if (options.requireRootLowest) {
    expect(lowestMidi % 12, `${root}${family} lowest pitch must be root`).toBe(rootPc)
  }

  const fretted = frets.filter((fret) => fret > 0)
  if (fretted.length > 0) {
    expect(
      Math.max(...fretted) - Math.min(...fretted),
      `${root}${family} fret span`,
    ).toBeLessThanOrEqual(4)
  }
  expect(Math.max(...frets), `${root}${family} max fret`).toBeLessThanOrEqual(15)
}

describe('E5 Ukulele adapter (GCEA, MUS-11)', () => {
  it.each(UKULELE_OPEN_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}`, s] as const))(
    'open shape %s matches independent GCEA oracle',
    (_name, shape) => {
      expectValidVoicing(shape.frets, UKULELE_TUNING, shape.root, shape.family, {
        requireRootLowest: false,
      })
    },
  )

  it.each(
    UKULELE_SLASH_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}/${s.bass ?? ''}`, s] as const),
  )('slash shape %s matches GCEA oracle with slash bass lowest', (_name, shape) => {
    expectValidVoicing(shape.frets, UKULELE_TUNING, shape.root, shape.family, {
      bass: shape.bass,
      requireRootLowest: false,
    })
  })

  const families = [...new Set(UKULELE_MOVABLE_TEMPLATES.map((t) => t.family))]
  it.each(families)(
    'every %s chord on all 12 roots has a valid playable ukulele diagram and barre',
    (family) => {
      for (const root of ROOTS) {
        const result = ukeDiagram(`${root}${SUFFIX[family]}`)
        expectValidVoicing(result.frets, UKULELE_TUNING, root, family, {
          requireRootLowest: false,
        })
        if (result.barre !== null) {
          for (let s = result.barre.fromString; s <= result.barre.toString; s += 1) {
            expect(result.frets[s], `${root}${family} string ${String(s)}`).toBeGreaterThanOrEqual(
              result.barre.fret,
            )
          }
        }
      }
    },
  )

  it.each([
    ['C', [0, 0, 0, 3]],
    ['G', [0, 2, 3, 2]],
    ['F', [2, 0, 1, 0]],
    ['Am', [2, 0, 0, 0]],
    ['Dm', [2, 2, 1, 0]],
    ['Bb', [3, 2, 1, 1]],
    ['Bm', [4, 2, 2, 2]],
    ['Gadd9', [2, 2, 3, 2]],
  ] as const)('canonical grip for %s is %j', (name, expected) => {
    expect(ukeDiagram(name).frets).toEqual(expected)
  })

  it.each(['F/C', 'G/D', 'A/C#', 'C/E', 'D/F#', 'G/B', 'Am/G', 'Em/D', 'Fm/C'])(
    'slash chord %s sounds the specified bass as lowest pitch on GCEA',
    (name) => {
      const parsed = chord(name)
      const family = parsed.quality?.family
      if (family === null || family === undefined || parsed.bass === null) {
        throw new Error(`expected slash chord: ${name}`)
      }
      const result = ukeDiagram(name)
      expect(result.source).toBe('slash')
      expectValidVoicing(result.frets, UKULELE_TUNING, parsed.root, family, {
        bass: parsed.bass,
        requireRootLowest: false,
      })
    },
  )

  it('applies capo uniformly on re-entrant GCEA: Bb sounding with capo 3 plays G shape', () => {
    const result = ukeDiagram('Bb', 3)
    expect(result.frets).toEqual([0, 2, 3, 2])
    expect(result.capo).toBe(3)
    expect(result.shape.root).toBe('G')
    expect(ukulele.supportsCapo).toBe(true)
  })

  it.each(['C13', 'Cmaj7#11', 'E/C#', 'Bb/C', 'Cmaj7/B'])(
    '%s is unavailable on ukulele, never invented',
    (name) => {
      expect(ukulele.diagram(chord(name), { capo: 0, regionKey: null })).toEqual({
        status: 'unavailable',
        reason: 'noVoicing',
      })
    },
  )

  it('returns notAChord when quality is null', () => {
    const unknown: ChordSymbol = { ...chord('C'), suffix: 'om', quality: null }
    expect(ukulele.diagram(unknown, { capo: 0, regionKey: null })).toEqual({
      status: 'unavailable',
      reason: 'notAChord',
    })
  })
})

describe('E5 Bass adapter (EADG, MUS-11)', () => {
  it.each(BASS_OPEN_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}`, s] as const))(
    'open shape %s matches independent EADG oracle with root lowest',
    (_name, shape) => {
      expectValidVoicing(shape.frets, BASS_TUNING, shape.root, shape.family, {
        requireRootLowest: true,
      })
    },
  )

  it.each(
    BASS_SLASH_SHAPES.map((s) => [`${s.root}${SUFFIX[s.family]}/${s.bass ?? ''}`, s] as const),
  )('slash shape %s matches EADG oracle with slash bass lowest', (_name, shape) => {
    expectValidVoicing(shape.frets, BASS_TUNING, shape.root, shape.family, {
      bass: shape.bass,
      requireRootLowest: true,
    })
  })

  const families = [...new Set(BASS_MOVABLE_TEMPLATES.map((t) => t.family))]
  it.each(families)(
    'every %s chord on all 12 roots has a valid playable bass diagram anchored on root',
    (family) => {
      for (const root of ROOTS) {
        const result = bassDiagram(`${root}${SUFFIX[family]}`)
        expectValidVoicing(result.frets, BASS_TUNING, root, family, {
          requireRootLowest: true,
        })
        const lowestMidi = BASS_TUNING[result.bassString] + result.frets[result.bassString]
        expect(lowestMidi % 12).toBe(PC[root])
        expect(result.bassNote).toBe(root)
        expect(result.slashBass).toBeNull()
      }
    },
  )

  it.each([
    'G/B',
    'G/D',
    'D/F#',
    'D/A',
    'C/E',
    'C/G',
    'A/C#',
    'Am/G',
    'F/C',
    'F/G',
    'Bb/C',
    'G/F#',
    'D/C',
    'Em/D',
  ])('slash chord %s anchors the specified slash bass on lowest string', (name) => {
    const parsed = chord(name)
    const family = parsed.quality?.family
    if (family === null || family === undefined || parsed.bass === null) {
      throw new Error(`expected slash chord: ${name}`)
    }
    const result = bassDiagram(name)
    expect(result.source).toBe('slash')
    expect(result.slashBass).toBe(parsed.bass)
    expect(result.bassNote).toBe(parsed.bass)
    expectValidVoicing(result.frets, BASS_TUNING, parsed.root, family, {
      bass: parsed.bass,
      requireRootLowest: true,
    })
    const bassMidi = BASS_TUNING[result.bassString] + result.frets[result.bassString]
    expect(bassMidi % 12).toBe(PC[parsed.bass])
  })

  it('ignores capo and always shows sounding harmony (MUS-07)', () => {
    expect(bass.supportsCapo).toBe(false)
    expect(bassDiagram('G', 0)).toEqual(bassDiagram('G', 3))
  })

  it.each(['C13', 'Cmaj7#11', 'E/C#', 'C/F#', 'Cmaj7/B'])(
    '%s is unavailable on bass, never invented',
    (name) => {
      expect(bass.diagram(chord(name), { capo: 0, regionKey: null })).toEqual({
        status: 'unavailable',
        reason: 'noVoicing',
      })
    },
  )

  it('returns notAChord when quality is null', () => {
    const unknown: ChordSymbol = { ...chord('C'), suffix: 'om', quality: null }
    expect(bass.diagram(unknown, { capo: 0, regionKey: null })).toEqual({
      status: 'unavailable',
      reason: 'notAChord',
    })
  })
})

describe('E5 instrument metadata, capo gating & schemas (MUS-07, MUS-11)', () => {
  it('keeps light-engine instrumentSupportsCapo identical to adapter.supportsCapo', () => {
    expect(INSTRUMENTS).toEqual(['guitar', 'ukulele', 'bass', 'piano'])
    for (const id of INSTRUMENTS) {
      expect(isInstrumentId(id)).toBe(true)
      expect(adapterFor(id).id).toBe(id)
      expect(instrumentSupportsCapo(id)).toBe(supportsCapoFor(id))
    }
    expect(instrumentSupportsCapo('guitar')).toBe(true)
    expect(instrumentSupportsCapo('ukulele')).toBe(true)
    expect(instrumentSupportsCapo('bass')).toBe(false)
    expect(instrumentSupportsCapo('piano')).toBe(false)
    expect(isInstrumentId('banjo')).toBe(false)
  })

  it('gates capo in resolvePerformanceDisplay for ukulele vs bass without mutating source', () => {
    const parsed = parseChart('{title: Grace}\n{key: G}\n[G]Line [C]here')
    const uke = resolvePerformanceDisplay({
      parsed,
      instrument: 'ukulele',
      entryKeyOverride: null,
      entryCapoOverride: 2,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    const bassDisplay = resolvePerformanceDisplay({
      parsed,
      instrument: 'bass',
      entryKeyOverride: null,
      entryCapoOverride: 2,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(uke.capoApplicable).toBe(true)
    expect(uke.effectiveCapo).toBe(2)
    expect(bassDisplay.capoApplicable).toBe(false)
    expect(bassDisplay.effectiveCapo).toBe(0)
  })

  it('accepts ukulele and bass in preference schema, backup extraction, and print URL queries', () => {
    expect(BACKUP_PREFERENCE_KEYS).toContain('instrument')
    for (const id of INSTRUMENTS) {
      expect(PREFERENCE_SCHEMAS.instrument.safeParse(id).success).toBe(true)
      expect(parseSinglePrintQuery({ instrument: id }).instrument).toBe(id)
      expect(parseSetlistPrintQuery({ instrument: id }).instrument).toBe(id)
      expect(extractValidBackupPreferences({ instrument: id }).instrument).toBe(id)
    }
    expect(PREFERENCE_SCHEMAS.instrument.safeParse('drums').success).toBe(false)
    expect(parseSinglePrintQuery({ instrument: 'drums' }).instrument).toBeNull()
    expect(extractValidBackupPreferences({ instrument: 'drums' }).instrument).toBeUndefined()
  })
})
