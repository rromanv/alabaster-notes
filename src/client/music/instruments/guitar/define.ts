import { toAscii } from '../../theory/accidentals'
import { analyzeToken } from '../../theory/chord-symbol'
import { chromaOf } from '../../theory/keys'
import type { ChordAnalysis, ChordSymbol, ParsedChart } from '../../types'
import type { Frets } from './voicings'

export interface CustomChordSemantic {
  readonly rootChroma: number
  readonly bassChroma: number | null
  readonly intervalsKey: string | null
}

export interface CustomChordDefinition {
  readonly name: string
  readonly normalizedName: string
  readonly semantic: CustomChordSemantic | null
  readonly frets: Frets
  readonly baseFret: number
  readonly fingers: readonly number[] | null
  readonly line: number
}

export type ParseDefineResult =
  | { readonly ok: true; readonly definition: CustomChordDefinition }
  | { readonly ok: false; readonly reason: 'syntax' | 'strings' | 'frets' | 'span' }

export interface ExtractedChordDefinitions {
  readonly definitions: readonly CustomChordDefinition[]
  readonly invalid: readonly { readonly line: number; readonly text: string }[]
}

const STRING_COUNT = 6
const MAX_BASE_FRET = 20
const MAX_ABSOLUTE_FRET = 24
const FRETBOARD_ROWS = 5

function parseFretToken(token: string): number | null {
  const lower = token.toLowerCase()
  if (lower === 'x' || lower === '-' || lower === '-1') return -1
  if (!/^\d+$/.test(token)) return null
  const value = Number(token)
  return Number.isInteger(value) && value >= 0 && value <= MAX_ABSOLUTE_FRET ? value : null
}

function parseFingerToken(token: string): number | null {
  const lower = token.toLowerCase()
  if (lower === 'x' || lower === '-' || lower === '0' || lower === '-1') return 0
  if (!/^[1-4]$/.test(token)) return null
  return Number(token)
}

function buildSemantic(name: string): CustomChordSemantic | null {
  const analysis = analyzeToken(name)
  if (analysis.kind !== 'chord') return null
  return {
    rootChroma: chromaOf(analysis.root),
    bassChroma: analysis.bass === null ? null : chromaOf(analysis.bass),
    intervalsKey: analysis.quality === null ? null : analysis.quality.intervals.join(' '),
  }
}

function finalizeFrets(
  rawFrets: readonly number[],
  explicitBaseFret: number | null,
): { readonly frets: Frets; readonly baseFret: number } | { readonly error: 'frets' | 'span' } {
  let baseFret: number
  let absolute: number[]

  if (explicitBaseFret !== null) {
    baseFret = explicitBaseFret === 0 ? 1 : explicitBaseFret
    absolute = rawFrets.map((token) => (token <= 0 ? token : baseFret + token - 1))
  } else {
    absolute = [...rawFrets]
    const fretted = absolute.filter((fret) => fret > 0)
    const maxFret = fretted.length === 0 ? 0 : Math.max(...fretted)
    baseFret = maxFret > FRETBOARD_ROWS ? Math.min(...fretted) : 1
  }

  for (const fret of absolute) {
    if (fret > MAX_ABSOLUTE_FRET) return { error: 'frets' }
    if (fret > 0 && (fret < baseFret || fret > baseFret + (FRETBOARD_ROWS - 1))) {
      return { error: 'span' }
    }
  }

  const tuple: Frets = [
    absolute[0] ?? -1,
    absolute[1] ?? -1,
    absolute[2] ?? -1,
    absolute[3] ?? -1,
    absolute[4] ?? -1,
    absolute[5] ?? -1,
  ]
  return { frets: tuple, baseFret }
}

/**
 * Parses a ChordPro `{define: <name> [base-fret <N>] frets <f1>..<f6> [fingers <g1>..<g6>]}`
 * value, plus SongBook's positional `{define: <name> <base-fret> <f1>..<f6>}` form.
 */
export function parseDefineDirective(value: string, line = 0): ParseDefineResult {
  const tokens = value
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '')
  const name = tokens[0]
  if (name === undefined || tokens.length < 2) return { ok: false, reason: 'syntax' }

  // Legacy SongBook positional form: `<name> <base-fret> <f1> <f2> <f3> <f4> <f5> <f6>`.
  if (tokens.length === 8 && /^\d+$/.test(tokens[1] ?? '')) {
    const rawBase = Number(tokens[1])
    if (!Number.isInteger(rawBase) || rawBase < 0 || rawBase > MAX_BASE_FRET) {
      return { ok: false, reason: 'frets' }
    }
    const parsedFrets: number[] = []
    for (let i = 2; i < 8; i += 1) {
      const fret = parseFretToken(tokens[i] ?? '')
      if (fret === null) return { ok: false, reason: 'frets' }
      parsedFrets.push(fret)
    }
    const finalized = finalizeFrets(parsedFrets, rawBase)
    if ('error' in finalized) return { ok: false, reason: finalized.error }
    return {
      ok: true,
      definition: {
        name,
        normalizedName: toAscii(name),
        semantic: buildSemantic(name),
        frets: finalized.frets,
        baseFret: finalized.baseFret,
        fingers: null,
        line,
      },
    }
  }

  let explicitBaseFret: number | null = null
  let rawFrets: number[] | null = null
  let fingers: number[] | null = null
  let cursor = 1

  while (cursor < tokens.length) {
    const keyword = (tokens[cursor] ?? '').toLowerCase()
    if (keyword === 'base-fret') {
      const next = tokens[cursor + 1]
      if (next === undefined || !/^\d+$/.test(next)) return { ok: false, reason: 'frets' }
      const parsed = Number(next)
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_BASE_FRET) {
        return { ok: false, reason: 'frets' }
      }
      explicitBaseFret = parsed
      cursor += 2
      continue
    }
    if (keyword === 'frets') {
      cursor += 1
      const list: number[] = []
      while (cursor < tokens.length) {
        const peek = (tokens[cursor] ?? '').toLowerCase()
        if (peek === 'base-fret' || peek === 'fingers' || peek === 'frets') break
        const fret = parseFretToken(tokens[cursor] ?? '')
        if (fret === null) return { ok: false, reason: 'frets' }
        list.push(fret)
        cursor += 1
      }
      if (list.length !== STRING_COUNT) return { ok: false, reason: 'strings' }
      rawFrets = list
      continue
    }
    if (keyword === 'fingers') {
      cursor += 1
      const list: number[] = []
      while (cursor < tokens.length) {
        const peek = (tokens[cursor] ?? '').toLowerCase()
        if (peek === 'base-fret' || peek === 'frets' || peek === 'fingers') break
        const finger = parseFingerToken(tokens[cursor] ?? '')
        if (finger === null) return { ok: false, reason: 'syntax' }
        list.push(finger)
        cursor += 1
      }
      if (list.length !== STRING_COUNT) return { ok: false, reason: 'strings' }
      fingers = list
      continue
    }
    return { ok: false, reason: 'syntax' }
  }

  if (rawFrets === null) return { ok: false, reason: 'syntax' }
  const finalized = finalizeFrets(rawFrets, explicitBaseFret)
  if ('error' in finalized) return { ok: false, reason: finalized.error }

  return {
    ok: true,
    definition: {
      name,
      normalizedName: toAscii(name),
      semantic: buildSemantic(name),
      frets: finalized.frets,
      baseFret: finalized.baseFret,
      fingers,
      line,
    },
  }
}

export function canonicalChordKey(shape: ChordSymbol): string {
  const suffix = toAscii(shape.suffix)
  return `${shape.root}${suffix}${shape.bass === null ? '' : `/${shape.bass}`}`
}

/** Finds the last matching custom guitar definition for a fingered `shape` chord. */
export function matchCustomChord(
  shape: ChordSymbol,
  customChords: readonly CustomChordDefinition[] | undefined,
): CustomChordDefinition | null {
  if (customChords === undefined || customChords.length === 0) return null
  const shapeRoot = chromaOf(shape.root)
  const shapeBass = shape.bass === null ? null : chromaOf(shape.bass)
  const shapeIntervals = shape.quality === null ? null : shape.quality.intervals.join(' ')
  const shapeKey = canonicalChordKey(shape)

  for (let i = customChords.length - 1; i >= 0; i -= 1) {
    const def = customChords[i]
    if (def === undefined) continue
    if (
      shapeIntervals !== null &&
      def.semantic !== null &&
      def.semantic.intervalsKey !== null &&
      def.semantic.rootChroma === shapeRoot &&
      def.semantic.bassChroma === shapeBass &&
      def.semantic.intervalsKey === shapeIntervals
    ) {
      return def
    }
    if (def.normalizedName === shapeKey) return def
  }
  return null
}

/**
 * Extracts validated 6-string guitar `{define}` / `{define-guitar}` definitions from a parsed
 * chart without altering `ParsedChart` shape (preserving frozen B1.1 oracle snapshots). Non-guitar
 * selectors (e.g., `{define-ukulele}`) are ignored silently.
 */
export function extractChordDefinitions(parsed: ParsedChart): ExtractedChordDefinitions {
  const definitions: CustomChordDefinition[] = []
  const invalid: { readonly line: number; readonly text: string }[] = []

  for (const directive of parsed.directives) {
    if (directive.name !== 'define') continue
    if (directive.selector !== null && directive.selector.toLowerCase() !== 'guitar') continue
    const result = parseDefineDirective(directive.value, directive.line)
    if (result.ok) {
      definitions.push(result.definition)
    } else {
      invalid.push({ line: directive.line, text: directive.value })
    }
  }

  return { definitions, invalid }
}

/**
 * Analyses a manually entered or palette chord name, accepting chords whose quality Tonal knows
 * or that match a custom `{define}` shape on the current chart.
 */
export function analyzeChordForCustom(
  text: string,
  customChords: readonly CustomChordDefinition[] | undefined,
): ChordAnalysis {
  const analysis = analyzeToken(text.trim())
  if (analysis.kind === 'chord' && analysis.quality === null) {
    return matchCustomChord(analysis, customChords) !== null
      ? analysis
      : { kind: 'text', raw: analysis.raw }
  }
  return analysis
}
