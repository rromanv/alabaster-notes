import * as Chord from '@tonaljs/chord'

import {
  QUALITY_FAMILIES,
  type ChordAnalysis,
  type ChordQuality,
  type QualityFamily,
} from '../types'
import { styleOf, toAscii } from './accidentals'

/**
 * Chord-token analysis (PLAN.md §4.1, §17 AM2/AM3). A token is a chord when its root and suffix
 * fit a strict chord grammar; Tonal then supplies the quality. Words and cues (`Chorus`, `Coda`,
 * `Fa`) fail the grammar and stay text, so they are never transposed.
 */

const ROOT = /^[A-G][#b♯♭]?/
const SLASH_BASS = /\/([A-G][#b♯♭]?)$/
const NO_CHORD = /^n\.?c\.?$/i

/** Suffix vocabulary (PLAN.md §4.1). */
const SUFFIX_WORDS = [
  'maj',
  'Maj',
  'min',
  'dim',
  'aug',
  'sus',
  'add',
  'alt',
  'omit',
  'no',
  'ma',
  'mi',
  'M',
  'm',
  'o',
  'ø',
  'Δ',
  '°',
  '+',
  '-',
  '#',
  'b',
  '♯',
  '♭',
] as const

/**
 * Whether `text` can be read as chord vocabulary, by a memoised left-to-right scan: linear in the
 * length, whatever the input (PR Round 3 replaced a backtracking pattern). It still finds every
 * reading, so `madd9` is `m` + `add9`. `/` only between digits (`6/9`); spaces and commas only
 * inside one level of parentheses (`7(b9, #11)`).
 */
function fits(text: string, inGroup: boolean): boolean {
  const reached = new Array<boolean>(text.length + 1).fill(false)
  reached[0] = true
  for (let i = 0; i < text.length; i += 1) {
    if (reached[i] !== true) continue
    const char = text.charAt(i)
    if (/\d/.test(char)) reached[i + 1] = true
    if (char === '/' && /\d/.test(text.charAt(i - 1)) && /\d/.test(text.charAt(i + 1))) {
      reached[i + 1] = true
    }
    if (inGroup && (char === ' ' || char === ',')) reached[i + 1] = true
    if (!inGroup && char === '(') {
      const close = text.indexOf(')', i + 1)
      if (close !== -1 && fits(text.slice(i + 1, close), true)) reached[close + 1] = true
    }
    for (const word of SUFFIX_WORDS) {
      if (text.startsWith(word, i)) reached[i + word.length] = true
    }
  }
  return reached[text.length] === true
}

/** Whether `suffix` is made only of chord vocabulary. */
export function isChordSuffix(suffix: string): boolean {
  return fits(suffix, false)
}

/**
 * Normalises a parenthesised group (§17 AM2, PR Round 1): `(b9,#11)` → `b9#11`; `(-5)` → `b5`;
 * `(9)` → `add9` without a 7th, or `9` in place of the 7th; a lone `(#5)` / `(b5)` on a major
 * chord is `aug` / `Mb5`.
 */
function groupCandidates(before: string, group: string, after: string): string[] {
  const inner = group
    .replaceAll(',', '')
    .replaceAll(' ', '')
    .replace(/(^|[^\d])-(?=\d)/g, '$1b')
    .replace(/(^|[^\d])\+(?=\d)/g, '$1#')
  if (/^\d+$/.test(inner) && inner !== '7') {
    const hasSeventh = /7/.test(before)
    if (!hasSeventh) return [`${before}add${inner}${after}`]
    return [`${before}add${inner}${after}`, `${before.replace(/7$/, '')}${inner}${after}`]
  }
  if (before === '' && after === '' && inner === '#5') return ['aug']
  if (before === '' && after === '' && inner === 'b5') return ['Mb5']
  return [`${before}${inner}${after}`]
}

/** Ordered, anchored alias rules (PLAN.md §4.1, §17 AM2), for analysis only. */
function aliasSuffix(suffix: string): string {
  let s = toAscii(suffix)
  s = s.replace(/^6\/9/, '69').replace(/6\/9/, '69')
  s = s.replace(/ø7?/, 'm7b5')
  s = s.replace(/Δ(?=\d)/, 'maj').replace(/Δ/, 'maj7')
  s = s.replace(/°7/, 'dim7').replace(/°/, 'dim')
  s = s.replace(/^-/, 'm')
  s = s.replace(/(\d)-(\d)/g, '$1b$2')
  s = s.replace(/sus(?![24])/, 'sus4')
  s = s.replace(/^Maj/, 'maj').replace(/mMaj/, 'mmaj')
  s = s.replace(/^M(?=(?:7|9|11|13)(?!\d))/, 'maj')
  if (s === '4') s = 'sus4'
  return s
}

/** Suffixes whose meaning the plan fixes, ahead of Tonal's own reading (§17 AM2, A7). */
const OVERRIDES = new Set(['4'])

/**
 * Candidates in order: the suffix as Tonal spells it (so `M6` and `M7b6` keep Tonal's meaning),
 * then the aliased form (PR Round 2). The plan's overrides skip the first.
 */
function suffixCandidates(suffix: string): string[] {
  const ascii = toAscii(suffix)
  const exact = OVERRIDES.has(ascii) ? [] : expandGroups(ascii)
  return [...new Set([...exact, ...expandGroups(aliasSuffix(suffix))])]
}

function expandGroups(aliased: string): string[] {
  const open = aliased.indexOf('(')
  const close = aliased.indexOf(')', open)
  if (open === -1 || close === -1) return [aliased.replaceAll('(', '').replaceAll(')', '')]
  return groupCandidates(
    aliased.slice(0, open),
    aliased.slice(open + 1, close),
    aliased.slice(close + 1),
  ).map((candidate) => candidate.replaceAll('(', '').replaceAll(')', ''))
}

/** Interval sets per diagram family (PLAN.md §7.1). */
export const FAMILY_INTERVALS: Readonly<Record<QualityFamily, readonly string[]>> = {
  maj: ['1P', '3M', '5P'],
  m: ['1P', '3m', '5P'],
  '5': ['1P', '5P'],
  sus2: ['1P', '2M', '5P'],
  sus4: ['1P', '4P', '5P'],
  '7': ['1P', '3M', '5P', '7m'],
  maj7: ['1P', '3M', '5P', '7M'],
  m7: ['1P', '3m', '5P', '7m'],
  '7sus4': ['1P', '4P', '5P', '7m'],
  '6': ['1P', '3M', '5P', '6M'],
  m6: ['1P', '3m', '5P', '6M'],
  add9: ['1P', '3M', '5P', '9M'],
  '9': ['1P', '3M', '5P', '7m', '9M'],
  m7b5: ['1P', '3m', '5d', '7m'],
  dim: ['1P', '3m', '5d'],
  dim7: ['1P', '3m', '5d', '7d'],
  aug: ['1P', '3M', '5A'],
}

function familyOf(intervals: readonly string[]): QualityFamily | null {
  const key = intervals.join(' ')
  return QUALITY_FAMILIES.find((family) => FAMILY_INTERVALS[family].join(' ') === key) ?? null
}

/**
 * Tonal's view of root + suffix (never the bass: slash chords make Tonal invert). Root and suffix
 * go in as separate tokens, so a suffix that starts with `#` or `b` can't join the root.
 */
export function qualityOf(root: string, suffix: string): ChordQuality | null {
  for (const candidate of suffixCandidates(suffix)) {
    const chord = Chord.get([root, candidate])
    if (!chord.empty && chord.intervals.length > 0) {
      return { intervals: chord.intervals, family: familyOf(chord.intervals) }
    }
  }
  return null
}

/** Analyses one bracketed token (already trimmed). */
export function analyzeToken(raw: string): ChordAnalysis {
  if (NO_CHORD.test(raw)) return { kind: 'noChord', raw }
  const rootMatch = ROOT.exec(raw)
  if (rootMatch === null) return { kind: 'text', raw }
  const rootEnd = rootMatch[0].length
  const rest = raw.slice(rootEnd)
  const bassMatch = SLASH_BASS.exec(rest)
  const suffix = bassMatch === null ? rest : rest.slice(0, bassMatch.index)
  if (!isChordSuffix(suffix)) return { kind: 'text', raw }
  const root = toAscii(rootMatch[0])
  const bass = bassMatch?.[1] === undefined ? null : toAscii(bassMatch[1])
  return {
    kind: 'chord',
    raw,
    root,
    rootEnd,
    suffix,
    bass,
    bassStart: bassMatch === null ? null : rootEnd + bassMatch.index + 1,
    style: styleOf(raw),
    quality: qualityOf(root, suffix),
  }
}

const SOLFEGE_NAME = '(?:Do|Re|Mi|Fa|Sol|La|Si)'
const SOLFEGE = new RegExp(`^(${SOLFEGE_NAME})[#b♯♭]?(.*?)(?:/(?:${SOLFEGE_NAME}|[A-G])[#b♯♭]?)?$`)
/** `Re Mi Sol La Si` can't be letter chords; `Do Fa` can (D diminished, F + "a"). */
const UNAMBIGUOUS = new Set(['Re', 'Mi', 'Sol', 'La', 'Si'])
/** Cues that happen to look like solfège chords. */
const SOLFEGE_LOOKALIKES = new Set(['Solo'])

/** The solfège name of a token shaped like a solfège chord (`Sol`, `Lam`, `Re7/Fa#`), or `null`. */
function solfegeName(token: string): string | null {
  if (SOLFEGE_LOOKALIKES.has(token)) return null
  const match = SOLFEGE.exec(token)
  const name = match?.[1]
  return name !== undefined && isChordSuffix(match?.[2] ?? '') ? name : null
}

/**
 * Whether a chart writes its chords in solfège (PLAN.md §4.1): any lyric chord token that is a
 * whole solfège chord with a name that can't be a letter chord. Cues such as `[Solo]` or
 * `[Last chorus]` don't match the whole-token grammar (PR Rounds 1–2).
 */
export function usesSolfege(tokens: readonly string[]): boolean {
  return tokens.some((token) => UNAMBIGUOUS.has(solfegeName(token) ?? ''))
}

export function isSolfegeToken(token: string): boolean {
  return solfegeName(token) !== null
}

/**
 * Manual chord entry (EDT-09): a recognised chord, including non-diatonic, extended, sus, dim,
 * aug and slash chords. Words, cues and unknown qualities are rejected.
 */
export function analyzeChord(text: string): ChordAnalysis {
  const analysis = analyzeToken(text.trim())
  if (analysis.kind === 'chord' && analysis.quality === null) {
    return { kind: 'text', raw: analysis.raw }
  }
  return analysis
}
