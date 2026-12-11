import { formatKeyLabelInNotation, type NotationSystem } from '../source/notation-types'
import type { AccidentalStyle, ChordSymbol, MusicKey } from '../types'
import { inStyle } from './accidentals'
import { chromaOf, formatKey } from './keys'

export interface NotationFormatResult {
  readonly text: string
  readonly fallback: 'none' | 'needsKey' | 'unsupportedQuality'
}

interface ScaleDegree {
  readonly accidental: '' | 'b' | '#'
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7
}

const SOLFEGE_BY_LETTER: Readonly<Record<string, string>> = {
  C: 'Do',
  D: 'Re',
  E: 'Mi',
  F: 'Fa',
  G: 'Sol',
  A: 'La',
  B: 'Si',
}

const LETTER_INDEX: Readonly<Record<string, number>> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
}

const MAJOR_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const
const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'] as const

const MAJOR_DIATONIC: Readonly<Record<number, ScaleDegree>> = {
  0: { accidental: '', degree: 1 },
  2: { accidental: '', degree: 2 },
  4: { accidental: '', degree: 3 },
  5: { accidental: '', degree: 4 },
  7: { accidental: '', degree: 5 },
  9: { accidental: '', degree: 6 },
  11: { accidental: '', degree: 7 },
}

const MINOR_DIATONIC: Readonly<Record<number, ScaleDegree>> = {
  0: { accidental: '', degree: 1 },
  2: { accidental: '', degree: 2 },
  3: { accidental: 'b', degree: 3 },
  5: { accidental: '', degree: 4 },
  7: { accidental: '', degree: 5 },
  8: { accidental: 'b', degree: 6 },
  9: { accidental: '', degree: 6 },
  10: { accidental: 'b', degree: 7 },
  11: { accidental: '', degree: 7 },
}

const CANONICAL_CHROMATIC: readonly ScaleDegree[] = [
  { accidental: '', degree: 1 },
  { accidental: 'b', degree: 2 },
  { accidental: '', degree: 2 },
  { accidental: 'b', degree: 3 },
  { accidental: '', degree: 3 },
  { accidental: '', degree: 4 },
  { accidental: '#', degree: 4 },
  { accidental: '', degree: 5 },
  { accidental: 'b', degree: 6 },
  { accidental: '', degree: 6 },
  { accidental: 'b', degree: 7 },
  { accidental: '', degree: 7 },
]

/** Altered scale degrees musicians actually write (rejects `#3`, `b4`, `#7`, `b1`). */
const ALLOWED_ALTERED = new Set(['#1', 'b2', '#2', 'b3', '#4', 'b5', '#5', 'b6', '#6', 'b7'])

const SUPERSCRIPT_DIGITS: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
}

function toSuperscript(text: string): string {
  return text.replace(/[0-9]/g, (digit) => SUPERSCRIPT_DIGITS[digit] ?? digit)
}

function formatPitchName(
  asciiNote: string,
  notation: 'english' | 'solfege' | 'german',
  style: AccidentalStyle,
): string {
  if (notation === 'english') return inStyle(asciiNote, style)
  const letter = asciiNote[0] ?? ''
  const accidental = asciiNote.slice(1)
  if (notation === 'solfege') {
    const syllable = SOLFEGE_BY_LETTER[letter]
    return syllable === undefined
      ? inStyle(asciiNote, style)
      : `${syllable}${inStyle(accidental, style)}`
  }
  if (letter === 'B') {
    if (accidental === '') return 'H'
    if (accidental === 'b') return 'B'
    if (accidental === '#') return inStyle('H#', style)
    if (accidental === 'bb') return inStyle('Bb', style)
  }
  return inStyle(asciiNote, style)
}

function plainChordText(chord: ChordSymbol, root: string, bass: string | null): string {
  const middle = chord.raw.slice(chord.rootEnd, chord.bassStart ?? chord.raw.length)
  const bassText = bass === null ? '' : inStyle(bass, chord.style)
  return `${inStyle(root, chord.style)}${middle}${bassText}`
}

function resolveDegree(asciiNote: string, key: MusicKey): ScaleDegree {
  const delta = (((chromaOf(asciiNote) - chromaOf(key.tonic)) % 12) + 12) % 12
  const diatonic = key.mode === 'minor' ? MINOR_DIATONIC[delta] : MAJOR_DIATONIC[delta]
  if (diatonic !== undefined) return diatonic

  const noteLetter = LETTER_INDEX[asciiNote[0] ?? '']
  const tonicLetter = LETTER_INDEX[key.tonic[0] ?? '']
  if (noteLetter !== undefined && tonicLetter !== undefined) {
    const step = (noteLetter - tonicLetter + 7) % 7
    const expected = MAJOR_SEMITONES[step] ?? 0
    const diff = ((delta - expected + 18) % 12) - 6
    const degree = (step + 1) as ScaleDegree['degree']
    if (diff === 0) return { accidental: '', degree }
    if (diff === 1 || diff === -1) {
      const accidental = diff === 1 ? '#' : 'b'
      if (ALLOWED_ALTERED.has(`${accidental}${degree}`)) {
        return { accidental, degree }
      }
    }
  }
  return CANONICAL_CHROMATIC[delta] ?? { accidental: '', degree: 1 }
}

function formatArabicDegree(degree: ScaleDegree, style: AccidentalStyle): string {
  return `${inStyle(degree.accidental, style)}${degree.degree}`
}

function formatNashvilleSuffix(suffix: string): string {
  return suffix.replace(/^(\d+(?:\/\d+)?)/, (lead) => toSuperscript(lead))
}

function formatRomanCore(sounding: ChordSymbol, degree: ScaleDegree): string {
  const intervals = new Set(sounding.quality?.intervals ?? [])
  const isMinorThird = intervals.has('3m')
  const isDimFifth = intervals.has('5d')
  const isAugFifth = intervals.has('5A')
  const isDimSeventh = intervals.has('7d')
  const isMinorSeventh = intervals.has('7m')

  const baseNumeral = ROMAN_NUMERALS[degree.degree - 1] ?? 'I'
  const numeral = isMinorThird ? baseNumeral.toLowerCase() : baseNumeral
  const prefix = inStyle(degree.accidental, sounding.style)
  const rawSuffix = sounding.suffix

  let suffix: string
  if (isMinorThird && isDimFifth && isMinorSeventh) {
    const rest = rawSuffix.replace(/^(?:ø7?|(?:min|mi|m|-)(?:7)?(?:\(?(?:b5|♭5|-5)\)?))/, '')
    suffix = `ø7${rest}`
  } else if (isMinorThird && isDimFifth && isDimSeventh) {
    const rest = rawSuffix.replace(/^(?:dim|°|o)7/i, '')
    suffix = `°7${rest}`
  } else if (isMinorThird && isDimFifth) {
    const rest = rawSuffix.replace(/^(?:dim|°|o)/i, '')
    suffix = `°${rest}`
  } else if (isMinorThird) {
    suffix = rawSuffix.replace(/^(?:min|mi|m|-)(?!aj)/, '')
  } else if (isAugFifth) {
    const rest = rawSuffix.replace(/^(?:aug|\+)/i, '')
    suffix = `+${rest}`
  } else {
    suffix = rawSuffix === 'maj' || rawSuffix === 'Maj' ? '' : rawSuffix
  }

  return `${prefix}${numeral}${suffix}`
}

function superscriptTrailingNumber(text: string): string {
  return text.replace(/(\d+(?:\/\d+)?)$/, (tail) => toSuperscript(tail))
}

/**
 * Formats a chord for display in one of the five notation systems without mutating canonical
 * storage (MUS-10). Key-relative systems compute scale degrees from `(sounding, regionKey)`.
 */
export function formatChordInNotation(
  sounding: ChordSymbol,
  shape: ChordSymbol | null,
  regionKey: MusicKey | null,
  notation: NotationSystem,
  options?: { readonly unchanged?: boolean },
): NotationFormatResult {
  const shown = shape ?? sounding
  const englishText =
    options?.unchanged === true ? sounding.raw : plainChordText(sounding, shown.root, shown.bass)

  if (notation === 'english') {
    return { text: englishText, fallback: 'none' }
  }

  if (notation === 'solfege' || notation === 'german') {
    const middle = sounding.raw.slice(sounding.rootEnd, sounding.bassStart ?? sounding.raw.length)
    const rootText = formatPitchName(shown.root, notation, sounding.style)
    const bassText =
      shown.bass === null ? '' : formatPitchName(shown.bass, notation, sounding.style)
    return { text: `${rootText}${middle}${bassText}`, fallback: 'none' }
  }

  if (regionKey === null) {
    return { text: englishText, fallback: 'needsKey' }
  }

  const rootDegree = resolveDegree(sounding.root, regionKey)
  const bassDegree = sounding.bass === null ? null : resolveDegree(sounding.bass, regionKey)

  if (notation === 'nashville') {
    const rootText = formatArabicDegree(rootDegree, sounding.style)
    const suffixText = formatNashvilleSuffix(sounding.suffix)
    const bassText = bassDegree === null ? '' : `/${formatArabicDegree(bassDegree, sounding.style)}`
    return { text: `${rootText}${suffixText}${bassText}`, fallback: 'none' }
  }

  // Roman numerals require recognized quality to classify major vs minor case reliably.
  if (sounding.quality === null) {
    return { text: englishText, fallback: 'unsupportedQuality' }
  }

  const core = formatRomanCore(sounding, rootDegree)
  if (bassDegree === null) {
    return { text: core, fallback: 'none' }
  }
  const bassArabic = formatArabicDegree(bassDegree, sounding.style)
  return { text: `${superscriptTrailingNumber(core)}/${bassArabic}`, fallback: 'none' }
}

/** Formats a parsed `MusicKey` for UI badges and print headers in the active notation system. */
export function formatKeyInNotation(key: MusicKey, notation: NotationSystem): string {
  return formatKeyLabelInNotation(formatKey(key), notation)
}
