import { isKeyValue, normalizeSolfegeKey, readHeader, scanSource } from '@/music/light'

import { cleanupHtmlEntities } from './cleanup'
import {
  classifyLine,
  FREE_TEXT_HEADERS,
  hasHeaderShape,
  headerName,
  isChordToken,
  isMarker,
  isOnSongHeader,
  linesOf,
  normalizeOnSongKeyValue,
  type ImportFormat,
} from './detect'
import type { ImportExtension } from './read-files'

/**
 * Text → ChordPro (B2 PLAN.md §7.3, §17 AM1, AM14; E7 PLAN.md §3.4). A clean ChordPro file (and
 * any Alabaster `charts.json` round-trip) is returned byte for byte; HTML entities are decoded in a
 * single pass with an informational `entitiesCleaned` flag when present. Converted text never loses
 * a character: every input line appears in the output, merged with its chords, as a directive it
 * really is, or exactly as written with a flag for review.
 */
export type FlagCode =
  | 'checkTitle'
  | 'tabs'
  | 'maybeChords'
  | 'padded'
  | 'bracketText'
  | 'braceText'
  | 'hashText'
  | 'unknownHeader'
  | 'headerBraces'
  | 'headerValue'
  | 'readAsDetails'
  | 'keyNormalized'
  | 'entitiesCleaned'
  | 'ocrUncertain'

export interface Flag {
  /** 1-based line in the original text. */
  readonly line: number
  readonly code: FlagCode
}

export interface Suggestion {
  readonly field: 'title' | 'artist'
  readonly value: string
  /** 0-based line in the original text. */
  readonly line: number
}

export interface ConvertOptions {
  /** Suggestions the musician accepted, by field. */
  readonly accepted?: ReadonlySet<'title' | 'artist'>
  /** The file's extension; outside `.onsong` files, free-text headers are flagged for a look. */
  readonly extension?: ImportExtension | null
  /** Skip HTML entity cleanup (used for Alabaster `charts.json` round-trips). */
  readonly skipEntityCleanup?: boolean
}

export interface Conversion {
  readonly source: string
  /** The chart's own title, when it has one. */
  readonly title: string | null
  readonly suggestions: readonly Suggestion[]
  readonly flags: readonly Flag[]
}

// Section labels -------------------------------------------------------------------------------

const LABEL =
  /^\s*\[?\s*(verse|verso|chorus|coro|estribillo|refrain|bridge|puente|pre-?\s?chorus|pre-?\s?coro|precoro|intro|outro|final|ending|tag|interlude|interludio|instrumental|solo)(\s*\d+)?\s*\]?\s*:?\s*$/i

const KINDS: readonly (readonly [RegExp, string])[] = [
  [/^(verse|verso)$/i, 'verse'],
  [/^(chorus|coro|estribillo|refrain)$/i, 'chorus'],
  [/^(bridge|puente)$/i, 'bridge'],
  [/^pre/i, 'prechorus'],
  [/^intro$/i, 'intro'],
  [/^(outro|final|ending)$/i, 'outro'],
  [/^tag$/i, 'tag'],
  [/^(interlude|interludio)$/i, 'interlude'],
  [/^instrumental$/i, 'instrumental'],
  [/^solo$/i, 'solo'],
]

export interface Label {
  /** Never hyphenated: B1 reads `pre-chorus` as kind `pre`. */
  readonly kind: string
  /** As written, without brackets or colon. */
  readonly text: string
}

function readLabel(line: string): Label | null {
  const match = LABEL.exec(line)
  if (match === null) return null
  const word = (match[1] ?? '').replace(/[\s-]/g, '')
  const kind = KINDS.find(([pattern]) => pattern.test(word))?.[1] ?? 'verse'
  const text = line
    .trim()
    .replace(/^\[\s*/, '')
    .replace(/\s*\]\s*:?\s*$/, '')
    .replace(/\s*:\s*$/, '')
    .trim()
  return { kind, text }
}

// Columns and merging --------------------------------------------------------------------------

const MARK = /\p{M}/u

/** Each code point with the display column it starts at; combining marks take no width. */
function columns(text: string): { readonly index: number; readonly column: number }[] {
  const out: { index: number; column: number }[] = []
  let column = 0
  let index = 0
  for (const char of text) {
    const width = MARK.test(char) ? 0 : 1
    out.push({ index, column })
    column += width
    index += char.length
  }
  return out
}

function widthOf(text: string): number {
  let width = 0
  for (const char of text) if (!MARK.test(char)) width += 1
  return width
}

interface Token {
  readonly text: string
  readonly column: number
  readonly start: number
}

function chordTokens(line: string): Token[] {
  const tokens: Token[] = []
  const cols = columns(line)
  for (const match of line.matchAll(/\S+/g)) {
    const start = match.index
    const column = cols.find((entry) => entry.index === start)?.column ?? start
    tokens.push({ text: match[0], column, start })
  }
  return tokens
}

/** `[G]` for a chord, `[*x2]` for a marker, so nothing on a chord line is lost. */
function bracketFor(token: string): string {
  return isChordToken(token) ? `[${token}]` : `[*${token}]`
}

/** Index in `lyric` where display column `column` starts (after any marks before it). */
function indexAtColumn(lyric: string, column: number): number {
  for (const entry of columns(lyric)) {
    if (entry.column === column) {
      // Insert before the base character, never between a base and its marks.
      const char = lyric.slice(entry.index, entry.index + 2)
      if (!MARK.test(char.charAt(0))) return entry.index
    }
  }
  return lyric.length
}

function mergeChordLine(chordLine: string, lyric: string): { text: string; padded: boolean } {
  const tokens = chordTokens(chordLine)
  const width = widthOf(lyric)
  const last = Math.max(width, ...tokens.map((token) => token.column))
  // Chords past the lyric's end: pad once to the last one, then every chord goes in at its own
  // column, right to left, so trailing chords keep their order.
  const padded = tokens.some((token) => token.column > width)
  let text = `${lyric}${' '.repeat(last - width)}`
  for (const token of [...tokens].reverse()) {
    const at = indexAtColumn(text, token.column)
    text = `${text.slice(0, at)}${bracketFor(token.text)}${text.slice(at)}`
  }
  return { text, padded }
}

function chordOnlyLine(chordLine: string): string {
  let text = chordLine
  for (const token of chordTokens(chordLine).reverse()) {
    text = `${text.slice(0, token.start)}${bracketFor(token.text)}${text.slice(token.start + token.text.length)}`
  }
  return text
}

// OnSong headers -------------------------------------------------------------------------------

const HEADER_DIRECTIVES: Readonly<Record<string, string>> = {
  title: 'title',
  artist: 'artist',
  author: 'artist',
  composer: 'composer',
  lyricist: 'lyricist',
  key: 'key',
  tempo: 'tempo',
  time: 'time',
  capo: 'capo',
  copyright: 'copyright',
  album: 'album',
  year: 'year',
  duration: 'duration',
}

function headerDirective(line: string, flags: Flag[], lineNo: number): string {
  const colon = line.indexOf(':')
  const name = line.slice(0, colon).trim()
  const value = line.slice(colon + 1).trim()
  if (/[{}]/.test(value)) {
    flags.push({ line: lineNo, code: 'headerBraces' })
    return line
  }
  const lower = name.toLowerCase()
  if (lower === 'ccli') return `{meta: ccli ${value}}`
  if (lower === 'key') {
    const normalized = normalizeOnSongKeyValue(value)
    if (normalized !== null) {
      const stripped = value.replace(/^\[|\]$/g, '').trim()
      if (!isKeyValue(stripped)) {
        flags.push({ line: lineNo, code: 'keyNormalized' })
      }
      return `{key: ${normalized}}`
    }
  }
  const directive = HEADER_DIRECTIVES[lower]
  if (directive !== undefined) return `{${directive}: ${value}}`
  flags.push({ line: lineNo, code: 'unknownHeader' })
  return /[{}]/.test(name) ? line : `{c: ${name}: ${value}}`
}

// Conversion -----------------------------------------------------------------------------------

function normalizeChordProSolfegeKeys(text: string): {
  readonly source: string
  readonly flags: readonly Flag[]
} {
  const scan = scanSource(text)
  const replacements: {
    readonly start: number
    readonly end: number
    readonly value: string
    readonly line: number
  }[] = []
  for (const field of scan.fields) {
    if (field.field !== 'key') continue
    if (isKeyValue(field.value)) continue
    const normalized = normalizeSolfegeKey(field.value)
    if (normalized === null) continue
    const scannedLine = scan.lines[field.line]
    if (scannedLine === undefined) continue
    const lineStart = scannedLine.line.start
    replacements.push({
      start: lineStart + field.valueStart,
      end: lineStart + field.valueEnd,
      value: normalized,
      line: field.line + 1,
    })
  }
  if (replacements.length === 0) return { source: text, flags: [] }
  let out = text
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const rep = replacements[i]
    if (rep === undefined) continue
    out = `${out.slice(0, rep.start)}${rep.value}${out.slice(rep.end)}`
  }
  const flags: Flag[] = replacements.map((rep) => ({ line: rep.line, code: 'keyNormalized' }))
  return { source: out, flags }
}

export function convert(
  text: string,
  format: ImportFormat,
  options: ConvertOptions = {},
): Conversion {
  const cleaned =
    options.skipEntityCleanup === true
      ? { text, count: 0, firstLine: null }
      : cleanupHtmlEntities(text)
  const entityFlags: readonly Flag[] =
    cleaned.count > 0 && cleaned.firstLine !== null
      ? [{ line: cleaned.firstLine, code: 'entitiesCleaned' }]
      : []

  if (format === 'chordpro') {
    const normalized = normalizeChordProSolfegeKeys(cleaned.text)
    const title = titleOf(normalized.source)
    // A chart with no {title} is named from its file: worth a look (§7.3).
    const flags: Flag[] = [
      ...(title === null ? [{ line: 1, code: 'checkTitle' as const }] : []),
      ...entityFlags,
      ...normalized.flags,
    ]
    return { source: normalized.source, title, suggestions: [], flags }
  }
  const accepted = options.accepted ?? new Set()
  const lines = linesOf(cleaned.text)
  const flags: Flag[] = [...entityFlags]
  const suggestions: Suggestion[] = []
  const header: string[] = []
  const consumed = new Set<number>()
  let title: string | null = null

  if (format === 'onsong') {
    let index = 0
    // Leading plain lines before the headers may be a title and an artist: suggestions only.
    const leading: number[] = []
    while (index < lines.length) {
      const line = lines[index] ?? ''
      if (line.trim() === '') {
        index += 1
        continue
      }
      if (isOnSongHeader(line)) break
      if (leading.length >= 2 || classifyLine(line) !== 'other' || readLabel(line) !== null) break
      leading.push(index)
      index += 1
    }
    const hasHeaders = lines.slice(index).some((line) => isOnSongHeader(line))
    if (!hasHeaders) index = leading[0] ?? 0
    const [titleLine, artistLine] = hasHeaders ? leading : []
    let titleHeader = false
    let readAny = false
    for (; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      // OnSong headers sit together: the first blank line after them is where the body starts,
      // so nothing past it is ever read as a header or moved above it (§17 AM1).
      if (line.trim() === '') {
        if (readAny) break
        continue
      }
      const name = headerName(line)
      if (name === null) break
      const value = line.slice(line.indexOf(':') + 1).trim()
      consumed.add(index)
      readAny = true
      if (!hasHeaderShape(name, value)) {
        // A known header with an odd value (`Key: of my heart`): kept as written, flagged, and
        // the headers after it are still read.
        flags.push({ line: index + 1, code: 'headerValue' })
        header.push(line)
        continue
      }
      const directive = headerDirective(line, flags, index + 1)
      // Outside an .onsong file, a free-text header could be a lyric: when it became song details,
      // say so (AM1). Lines kept as written or as a note already carry their own flag.
      const becameDetails = directive !== line && !directive.startsWith('{c: ')
      if (options.extension !== '.onsong' && FREE_TEXT_HEADERS.has(name) && becameDetails) {
        flags.push({ line: index + 1, code: 'readAsDetails' })
      }
      if (/^\{title:/.test(directive)) {
        titleHeader = true
        title = directive.slice(8, -1).trim()
      }
      header.push(directive)
    }
    if (!titleHeader && titleLine !== undefined) {
      const value = (lines[titleLine] ?? '').trim()
      suggestions.push({ field: 'title', value, line: titleLine })
      if (accepted.has('title')) {
        title = value
        header.unshift(`{title: ${value}}`)
        consumed.add(titleLine)
      }
    }
    if (artistLine !== undefined) {
      const value = (lines[artistLine] ?? '').trim()
      suggestions.push({ field: 'artist', value, line: artistLine })
      if (accepted.has('artist')) {
        header.push(`{artist: ${value}}`)
        consumed.add(artistLine)
      }
    }
  } else {
    // Plain text: a short first line followed by a blank line may be the title.
    const first = lines.findIndex((line) => line.trim() !== '')
    const candidate = lines[first] ?? ''
    if (
      first >= 0 &&
      candidate.trim().length <= 80 &&
      readLabel(candidate) === null &&
      classifyLine(candidate) === 'other' &&
      !/[{}[\]]/.test(candidate) &&
      (lines[first + 1] ?? '').trim() === ''
    ) {
      suggestions.push({ field: 'title', value: candidate.trim(), line: first })
      if (accepted.has('title')) {
        title = candidate.trim()
        header.push(`{title: ${title}}`)
        consumed.add(first)
      }
    }
  }
  if (title === null) flags.push({ line: 1, code: 'checkTitle' })

  const body: string[] = []
  let open: string | null = null
  const close = (): void => {
    if (open === null) return
    const trailing: string[] = []
    while (body.length > 0 && (body.at(-1) ?? '').trim() === '') trailing.unshift(body.pop() ?? '')
    body.push(`{end_of_${open}}`)
    body.push(...trailing)
    open = null
  }
  // Lines not consumed by a header or an accepted suggestion are the body, in order.
  for (let index = 0; index < lines.length; index += 1) {
    if (consumed.has(index)) continue
    const line = lines[index] ?? ''
    const lineNo = index + 1
    const label = readLabel(line)
    if (label !== null) {
      close()
      open = label.kind
      body.push(`{start_of_${label.kind}: ${label.text}}`)
      continue
    }
    const kind = classifyLine(line)
    if (kind === 'chords') {
      if (line.includes('\t')) flags.push({ line: lineNo, code: 'tabs' })
      const next = lines[index + 1]
      if (
        next !== undefined &&
        !consumed.has(index + 1) &&
        next.trim() !== '' &&
        classifyLine(next) === 'other' &&
        readLabel(next) === null
      ) {
        const merged = mergeChordLine(line, next)
        if (merged.padded) flags.push({ line: lineNo, code: 'padded' })
        flagText(next, lineNo + 1, flags)
        body.push(merged.text)
        index += 1
      } else {
        body.push(chordOnlyLine(line))
      }
      continue
    }
    if (kind === 'mixed') flags.push({ line: lineNo, code: 'maybeChords' })
    flagText(line, lineNo, flags)
    body.push(line)
  }
  close()
  const source = [...header, ...body].join('\n')
  return { source, title, suggestions, flags }
}

/** Text a ChordPro reader would take for markup: kept as written, flagged for review. */
function flagText(line: string, lineNo: number, flags: Flag[]): void {
  if (hasOddBrackets(line)) flags.push({ line: lineNo, code: 'bracketText' })
  if (/[{}]/.test(line)) flags.push({ line: lineNo, code: 'braceText' })
  if (/^\s*#/.test(line)) flags.push({ line: lineNo, code: 'hashText' })
}

/**
 * Inline chords such as `[G]`, markers such as `[N.C.]` and ChordPro annotations (`[*softly]`)
 * are what a chart holds in brackets; anything else would be read as a chord.
 */
function hasOddBrackets(line: string): boolean {
  return [...line.matchAll(/\[([^\]]*)\]?/g)].some((match) => {
    const inner = (match[1] ?? '').trim()
    return !(isChordToken(inner) || isMarker(inner) || inner.startsWith('*'))
  })
}

/**
 * The checks that still apply once the musician has edited a chart's text (B2 PLAN.md §7.4):
 * brackets holding something other than a chord, numbered as the text box shows them.
 */
export function checkEditedChart(source: string): Flag[] {
  const flags: Flag[] = []
  linesOf(source).forEach((line, index) => {
    if (/^\s*#/.test(line)) return
    if (hasOddBrackets(line)) flags.push({ line: index + 1, code: 'bracketText' })
  })
  return flags
}

function titleOf(source: string): string | null {
  return readHeader(source).title
}
