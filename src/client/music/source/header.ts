import { classify, normaliseName } from '../parse/directives'
import type { DirectiveKind, SourceLine } from '../types'

import { lexLine, literalLines, readDirective, type LexToken } from './lexer'
import { splitLines } from './lines'

/**
 * A light reading of a chart's metadata and lyrics (B2 PLAN.md §3.4), built on the engine's own
 * lexer so it agrees with `parseChart` without loading the full parser or Tonal. The library uses it
 * to list, filter and search songs.
 */
export const HEADER_FIELDS = [
  'title',
  'subtitle',
  'artist',
  'composer',
  'lyricist',
  'key',
  'tempo',
  'time',
  'duration',
  'copyright',
  'language',
] as const

export type HeaderField = (typeof HEADER_FIELDS)[number]

const FIELD_SET: ReadonlySet<string> = new Set(HEADER_FIELDS)

const BOM = '\uFEFF'

/** One field directive in the source, with exact spans relative to its line. */
export interface FieldDirective {
  readonly field: HeaderField
  readonly line: number
  /** The `{…}` span. */
  readonly start: number
  readonly end: number
  readonly value: string
  readonly valueStart: number
  readonly valueEnd: number
  readonly viaMeta: boolean
}

/** A scanned line: its tokens (null when unbalanced) and whether it sits in a literal block. */
export interface ScannedLine {
  readonly line: SourceLine
  /** Text with a leading BOM removed on line 0; offsets below are relative to the line itself. */
  readonly bomOffset: number
  readonly tokens: readonly LexToken[] | null
  readonly literal: boolean
}

export interface Scan {
  readonly lines: readonly ScannedLine[]
  readonly fields: readonly FieldDirective[]
}

/** The field a directive feeds, or null. Selector-qualified and meta-less names never do (B1 §3.3). */
function fieldOf(
  inner: string,
  innerStart: number,
): Omit<FieldDirective, 'line' | 'start' | 'end'> | null {
  const span = readDirective(inner, innerStart)
  const viaMeta = span.name === 'meta'
  const raw = viaMeta ? span.metaName : span.name
  if (raw === null || raw.includes('-')) return null
  const name = normaliseName(raw)
  if (!FIELD_SET.has(name)) return null
  return {
    field: name as HeaderField,
    value: span.value,
    valueStart: span.valueStart,
    valueEnd: span.valueEnd,
    viaMeta,
  }
}

/** Every line lexed once, plus every top-level field directive in source order. */
export function scanSource(source: string): Scan {
  const lines = splitLines(source)
  const literal = literalLines(lines.map((line) => line.text)).lines
  const scanned: ScannedLine[] = []
  const fields: FieldDirective[] = []
  for (const [index, line] of lines.entries()) {
    const bomOffset = index === 0 && line.text.startsWith(BOM) ? 1 : 0
    const isLiteral = literal.has(index)
    const lexed = isLiteral ? null : lexLine(line.text.slice(bomOffset))
    // Offsets from the lexer are relative to the BOM-less text; shift them back onto the line.
    const tokens = lexed === null ? null : lexed.map((token) => shift(token, bomOffset))
    scanned.push({ line, bomOffset, tokens, literal: isLiteral })
    for (const token of tokens ?? []) {
      if (token.kind !== 'directive') continue
      const field = fieldOf(token.inner, token.start + 1)
      if (field !== null) fields.push({ ...field, line: index, start: token.start, end: token.end })
    }
  }
  return { lines: scanned, fields }
}

function shift(token: LexToken, by: number): LexToken {
  if (by === 0) return token
  return token.kind === 'chord'
    ? { ...token, start: token.start + by, end: token.end + by, rawStart: token.rawStart + by }
    : { ...token, start: token.start + by, end: token.end + by }
}

/** Kinds that may sit in a chart's header (B2 PLAN.md §17 AM11). */
const HEADER_KINDS: ReadonlySet<DirectiveKind> = new Set(['metadata', 'key', 'capoHint'])

/** The kind B1 gives a directive token. */
export function kindOf(token: Extract<LexToken, { kind: 'directive' }>): DirectiveKind {
  const span = readDirective(token.inner, token.start + 1)
  const viaMeta = span.name === 'meta'
  const raw = viaMeta ? (span.metaName ?? '') : span.name
  const dash = raw.indexOf('-')
  const selector =
    dash > 0 && !raw.startsWith('start_of_') && !raw.startsWith('end_of_')
      ? raw.slice(dash + 1)
      : null
  const name = normaliseName(selector === null ? raw : raw.slice(0, dash))
  return classify(name, viaMeta && name !== 'key', selector).kind
}

/**
 * The last line of the header: the leading run of header directives, `#` comments and blank lines.
 * It stops before any other directive, any lyric and any literal block. -1 when there is none.
 */
export function lastHeaderLine(scan: Scan): number {
  let last = -1
  for (const [index, scanned] of scan.lines.entries()) {
    if (scanned.literal || scanned.tokens === null) break
    const meaningful = scanned.tokens.filter(
      (token) => !(token.kind === 'text' && token.text.trim() === ''),
    )
    if (meaningful.length === 0) continue
    if (meaningful.every((token) => token.kind === 'comment')) continue
    const directives = meaningful.filter((token) => token.kind === 'directive')
    if (directives.length !== meaningful.length) break
    if (!directives.every((token) => HEADER_KINDS.has(kindOf(token)))) break
    last = index
  }
  return last
}

export interface ChartHeader {
  readonly title: string | null
  readonly subtitle: string | null
  readonly artists: readonly string[]
  readonly composers: readonly string[]
  readonly lyricists: readonly string[]
  /** The first key event, as written. */
  readonly key: string | null
  readonly tempo: string | null
  readonly time: string | null
  readonly duration: string | null
  readonly copyright: string | null
  readonly language: string | null
}

/** First value of each single field and every value of the list fields, as written. */
export function readHeader(source: string): ChartHeader {
  const { fields } = scanSource(source)
  const first = (field: HeaderField): string | null =>
    fields.find((entry) => entry.field === field && entry.value !== '')?.value ?? null
  const all = (field: HeaderField): string[] =>
    fields
      .filter((entry) => entry.field === field && entry.value !== '')
      .map((entry) => entry.value)
  const keyEvent = fields.find((entry) => entry.field === 'key')
  return {
    title: first('title'),
    subtitle: first('subtitle'),
    artists: all('artist'),
    composers: all('composer'),
    lyricists: all('lyricist'),
    key: keyEvent === undefined || keyEvent.value === '' ? null : keyEvent.value,
    tempo: first('tempo'),
    time: first('time'),
    duration: first('duration'),
    copyright: first('copyright'),
    language: first('language'),
  }
}

/**
 * The words a musician sings, for search: lyric text with chords, annotations, directives and
 * `#` comments removed, and literal blocks skipped. Pieces split by a mid-word chord join
 * without a space, so `A[G]mazing` reads `Amazing` (§17 AM17).
 */
export function lyricsOf(source: string): string {
  const out: string[] = []
  for (const scanned of scanSource(source).lines) {
    if (scanned.literal) continue
    if (scanned.tokens === null) {
      out.push(scanned.line.text.slice(scanned.bomOffset))
      continue
    }
    const text = scanned.tokens
      .map((token) => (token.kind === 'text' ? token.text : ''))
      .join('')
      .trim()
    if (text !== '') out.push(text)
  }
  return out.join('\n')
}
