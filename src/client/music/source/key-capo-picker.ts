import type { InstrumentId } from './instrument-types'
import { KEY_VALUE } from './key-grammar'
import { formatKeyLabelInNotation, type NotationSystem } from './notation-types'

export const NATURAL_LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
export type NaturalLetter = (typeof NATURAL_LETTERS)[number]
export type AccidentalMark = '' | 'b' | '#'
export type LightKeyMode = 'major' | 'minor'

export interface LightKey {
  readonly letter: NaturalLetter
  readonly accidental: AccidentalMark
  readonly mode: LightKeyMode
  readonly chroma: number
  readonly canonical: string
}

export interface SmartCapoOption {
  readonly fret: number
  /** Canonical English shape key (e.g. `G`, `Em`), or `null` for fret 0 / keyless charts. */
  readonly shapeKey: string | null
  /** Shape key formatted in the active notation system (e.g. `Sol`, `H`), or `null`. */
  readonly shapeKeyDisplay: string | null
  /** True when the fret is a recommended open-shape position (or fret 0 / keyless fallback). */
  readonly isSmart: boolean
}

const NATURAL_CHROMA: Readonly<Record<NaturalLetter, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}

/** Matches `MAJOR_TONICS` / `MINOR_TONICS` in `theory/keys.ts` without importing Tonal. */
const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'] as const

/** Guitar CAGED open major keys (C, D, E, G, A) and idiomatic open minor keys (Dm, Em, F#m, Am, Bm). */
const GUITAR_SMART_MAJOR_CHROMAS = [0, 2, 4, 7, 9] as const
const GUITAR_SMART_MINOR_CHROMAS = [2, 4, 6, 9, 11] as const

/** Ukulele (GCEA) idiomatic open major keys (C, D, F, G, A) and minor keys (Dm, Em, Gm, Am). */
const UKULELE_SMART_MAJOR_CHROMAS = [0, 2, 5, 7, 9] as const
const UKULELE_SMART_MINOR_CHROMAS = [2, 4, 7, 9] as const

const MAX_SMART_CAPO_FRET = 9
const KEYLESS_CAPO_FRETS = [1, 2, 3, 4, 5, 6, 7] as const

function isNaturalLetter(ch: string): ch is NaturalLetter {
  return ch in NATURAL_CHROMA
}

export function canonicalKeyForChroma(chroma: number, mode: LightKeyMode): string {
  const index = ((chroma % 12) + 12) % 12
  if (mode === 'minor') return `${MINOR_TONICS[index] ?? 'A'}m`
  return MAJOR_TONICS[index] ?? 'C'
}

/**
 * Dependency-free parser for key labels (`A`, `Bb`, `F#m`, `A minor`, `D♭`).
 * Preserves the written letter + accidental when single-altered so stored non-canonical overrides
 * (such as `C#` or `Gb`) stay accurately reflected in the tactile key picker.
 */
export function parseLightKey(raw: string | null | undefined): LightKey | null {
  if (raw == null) return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const match = KEY_VALUE.exec(trimmed)
  const rawTonic = match?.[1]
  if (match === null || rawTonic === undefined) return null
  const letter = rawTonic[0] ?? ''
  if (!isNaturalLetter(letter)) return null

  const asciiAcc = rawTonic.slice(1).replace(/♭/g, 'b').replace(/♯/g, '#')
  let offset = 0
  for (const ch of asciiAcc) {
    if (ch === '#') offset += 1
    else if (ch === 'b') offset -= 1
  }
  const chroma = (((NATURAL_CHROMA[letter] + offset) % 12) + 12) % 12
  const quality = (match[2] ?? '').trim().toLowerCase()
  const mode: LightKeyMode = quality === '' || quality.startsWith('maj') ? 'major' : 'minor'
  const canonical = canonicalKeyForChroma(chroma, mode)

  const accidental: AccidentalMark = asciiAcc === 'b' ? 'b' : asciiAcc === '#' ? '#' : ''
  if (asciiAcc === '' || asciiAcc === 'b' || asciiAcc === '#') {
    return { letter, accidental, mode, chroma, canonical }
  }

  // Double accidentals normalize to their canonical single-accidental key.
  const normLetter = (canonical[0] ?? 'C') as NaturalLetter
  const normAcc: AccidentalMark = canonical[1] === 'b' ? 'b' : canonical[1] === '#' ? '#' : ''
  return { letter: normLetter, accidental: normAcc, mode, chroma, canonical }
}

/**
 * Whether an accidental produces a black-key pitch from a natural letter.
 * Disables enharmonic half-step pairs (`Cb`, `Fb`, `E#`, `B#`) just like a keyboard layout.
 */
export function canApplyAccidental(letter: NaturalLetter, accidental: 'b' | '#'): boolean {
  if (accidental === 'b') return letter !== 'C' && letter !== 'F'
  return letter !== 'E' && letter !== 'B'
}

/** Resolves a tactile letter + accidental tap into a canonical key string (or `null` if invalid). */
export function resolveKeyFromLetterAndAccidental(
  letter: NaturalLetter,
  accidental: AccidentalMark,
  mode: LightKeyMode,
): string | null {
  if (accidental !== '' && !canApplyAccidental(letter, accidental)) return null
  const offset = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0
  return canonicalKeyForChroma(NATURAL_CHROMA[letter] + offset, mode)
}

/** Formats a natural-letter picker button in the active notation system (`C..B`, `Do..Si`, `H`). */
export function formatNaturalLetterInNotation(
  letter: NaturalLetter,
  mode: LightKeyMode,
  notation: NotationSystem,
): string {
  const base = mode === 'minor' ? `${letter}m` : letter
  return formatKeyLabelInNotation(base, notation)
}

/** Computes the canonical English shape key for a sounding key + capo fret (1–11). */
export function shapeKeyLabelForCapo(
  soundingKey: string | null | undefined,
  capo: number,
): string | null {
  if (!Number.isInteger(capo) || capo <= 0 || capo > 11) return null
  const parsed = parseLightKey(soundingKey)
  if (parsed === null) return null
  return canonicalKeyForChroma(parsed.chroma - capo, parsed.mode)
}

/** Computes the notation-formatted shape key for a sounding key + capo fret (1–11). */
export function formatShapeKeyForCapo(
  soundingKey: string | null | undefined,
  capo: number,
  notation: NotationSystem = 'english',
): string | null {
  const canonical = shapeKeyLabelForCapo(soundingKey, capo)
  return canonical === null ? null : formatKeyLabelInNotation(canonical, notation)
}

function smartTargetChromas(instrument: InstrumentId, mode: LightKeyMode): readonly number[] {
  if (instrument === 'ukulele') {
    return mode === 'minor' ? UKULELE_SMART_MINOR_CHROMAS : UKULELE_SMART_MAJOR_CHROMAS
  }
  return mode === 'minor' ? GUITAR_SMART_MINOR_CHROMAS : GUITAR_SMART_MAJOR_CHROMAS
}

/**
 * Returns ChartBuilder-style smart capo positions for the current sounding key and instrument.
 * Always starts with fret `0` (no capo). If `activeCapo` is set to a non-smart fret (e.g. a
 * previously saved setlist override), it is preserved in ascending fret order so it stays visible.
 */
export function smartCapoOptions(params: {
  readonly soundingKey: string | null | undefined
  readonly instrument?: InstrumentId
  readonly activeCapo?: number
  readonly notation?: NotationSystem
}): readonly SmartCapoOption[] {
  const instrument = params.instrument ?? 'guitar'
  const notation = params.notation ?? 'english'
  const activeCapo =
    params.activeCapo !== undefined &&
    Number.isInteger(params.activeCapo) &&
    params.activeCapo >= 1 &&
    params.activeCapo <= 11
      ? params.activeCapo
      : 0

  const parsed = parseLightKey(params.soundingKey)
  const options: SmartCapoOption[] = [
    { fret: 0, shapeKey: null, shapeKeyDisplay: null, isSmart: true },
  ]

  if (parsed === null) {
    const frets = new Set<number>(KEYLESS_CAPO_FRETS)
    if (activeCapo > 0) frets.add(activeCapo)
    for (const fret of [...frets].sort((a, b) => a - b)) {
      options.push({
        fret,
        shapeKey: null,
        shapeKeyDisplay: null,
        isSmart: fret <= 7,
      })
    }
    return options
  }

  const smartFrets = new Set<number>()
  for (const targetChroma of smartTargetChromas(instrument, parsed.mode)) {
    const fret = (((parsed.chroma - targetChroma) % 12) + 12) % 12
    if (fret >= 1 && fret <= MAX_SMART_CAPO_FRET) {
      smartFrets.add(fret)
    }
  }

  const allFrets = new Set<number>(smartFrets)
  if (activeCapo > 0) allFrets.add(activeCapo)

  for (const fret of [...allFrets].sort((a, b) => a - b)) {
    const shapeKey = canonicalKeyForChroma(parsed.chroma - fret, parsed.mode)
    options.push({
      fret,
      shapeKey,
      shapeKeyDisplay: formatKeyLabelInNotation(shapeKey, notation),
      isSmart: smartFrets.has(fret),
    })
  }

  return options
}
