import { analyzeChord } from '@/music'
import { KEY_VALUE, normalizeSolfegeKey } from '@/music/light'

import type { ImportExtension } from './read-files'

/**
 * Import format detection (B2 PLAN.md §7.2). The extension decides first; for `.txt`, `.crd`
 * without directives or brackets, and pasted text, the content decides. A leading BOM is ignored
 * here only (§17 AM13); the text itself keeps it.
 */
export const FORMATS = ['chordpro', 'onsong', 'chordsOverLyrics', 'lyricsOnly'] as const

export type ImportFormat = (typeof FORMATS)[number]

const DIRECTIVE_NAMES = new Set([
  'title',
  't',
  'subtitle',
  'st',
  'artist',
  'composer',
  'lyricist',
  'album',
  'year',
  'key',
  'tempo',
  'time',
  'capo',
  'copyright',
  'meta',
  'comment',
  'c',
  'ci',
  'cb',
  'highlight',
  'chorus',
  'soc',
  'eoc',
  'sov',
  'eov',
  'sob',
  'eob',
  'soh',
  'eoh',
  'sot',
  'eot',
  'sog',
  'eog',
  'transpose',
  'define',
  'new_page',
  'np',
  'columns',
  'col',
])

const DIRECTIVE_LINE = /^\s*\{\s*([A-Za-z_][\w-]*)\s*[:\s}]/

export function withoutBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}

export function linesOf(text: string): string[] {
  return withoutBom(text).split(/\r\n|\n|\r/)
}

export function isDirectiveLine(line: string): boolean {
  const match = DIRECTIVE_LINE.exec(line)
  if (match === null) return false
  const name = (match[1] ?? '').toLowerCase()
  return DIRECTIVE_NAMES.has(name) || name.startsWith('start_of_') || name.startsWith('end_of_')
}

const ONSONG_HEADER =
  /^\s*(title|artist|author|key|tempo|time|capo|ccli|copyright|album|year|duration|flow|lyricist|composer|keywords|topic|book|number)\s*:\s*\S/i

/**
 * Headers whose values have a fixed shape. A line that names one but doesn't fit it, such as
 * `Key: of my heart` or `Time: is passing by`, is a lyric, not a header (§17 AM1).
 */
const HEADER_VALUES: Readonly<Record<string, RegExp>> = {
  key: KEY_VALUE,
  tempo: /^\d{2,3}(?:\s*bpm)?$/i,
  time: /^\d{1,2}\/\d{1,2}$/,
  capo: /^\d{1,2}$/,
  ccli: /^\d{1,10}$/,
  year: /^\d{4}$/,
  duration: /^\d{1,2}:\d{2}$/,
}

const BRACKETED_KEY = /^\[([^[\]]*)\]$/

/**
 * Normalizes an OnSong `Key:` value, stripping one outer `[…]` pair and converting Solfège keys
 * (`Sol`, `Lam`, `Si bemol`) to canonical English (`G`, `Am`, `Bb`) when valid.
 */
export function normalizeOnSongKeyValue(raw: string): string | null {
  const trimmed = raw.trim()
  const bracketed = BRACKETED_KEY.exec(trimmed)
  const candidate = bracketed === null ? trimmed : (bracketed[1] ?? '').trim()
  if (KEY_VALUE.test(candidate)) return candidate
  return normalizeSolfegeKey(candidate)
}

/** The header a line names (`key`, `artist`…), lower-cased, whatever its value; or null. */
export function headerName(line: string): string | null {
  const match = ONSONG_HEADER.exec(line)
  return match === null ? null : (match[1] ?? '').toLowerCase()
}

/** A header whose value has the shape its name calls for; used to recognise an OnSong file. */
export function isOnSongHeader(line: string): boolean {
  const name = headerName(line)
  return name !== null && hasHeaderShape(name, line.slice(line.indexOf(':') + 1).trim())
}

export function hasHeaderShape(name: string, value: string): boolean {
  if (name === 'key') return normalizeOnSongKeyValue(value) !== null
  const shape = HEADER_VALUES[name]
  return shape === undefined || shape.test(value)
}

/** Headers whose value is free text, so a lyric line could look like one (§17 AM1). */
export const FREE_TEXT_HEADERS: ReadonlySet<string> = new Set([
  'artist',
  'author',
  'composer',
  'lyricist',
  'copyright',
  'album',
  'flow',
  'keywords',
  'topic',
  'book',
  'number',
])

/** Repeat and bar markers that may sit on a chord line. */
const MARKER = /^(?:\|+|[|:]+|\/+|-+|%|x\d+|\(x?\d+x?\)|\d+x|N\.?C\.?)$/i

export function isMarker(token: string): boolean {
  return MARKER.test(token)
}

export function isChordToken(token: string): boolean {
  return analyzeChord(token).kind === 'chord'
}

export type LineKind = 'chords' | 'mixed' | 'other'

/**
 * A chord line has at least one real chord and nothing but chords and markers. A line where at
 * least half the tokens are chords, but not all, is `mixed` and is kept as written (§7.3).
 */
export function classifyLine(line: string): LineKind {
  const tokens = line
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '')
  if (tokens.length === 0) return 'other'
  const chords = tokens.filter(isChordToken).length
  const markers = tokens.filter(isMarker).length
  if (chords >= 1 && chords + markers === tokens.length) return 'chords'
  if (chords * 2 >= tokens.length && chords >= 1) return 'mixed'
  return 'other'
}

const BRACKET = /\[([^\]\n]*)\]/g

function bracketTokens(lines: readonly string[]): string[] {
  return lines.flatMap((line) => [...line.matchAll(BRACKET)].map((match) => match[1] ?? ''))
}

function mostlyChords(tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false
  return tokens.filter(isChordToken).length * 2 > tokens.length
}

/** The leading OnSong header block: at least one known header line before the body starts. */
export function hasOnSongHeader(lines: readonly string[]): boolean {
  const top = lines.filter((line) => line.trim() !== '').slice(0, 12)
  return top.some(isOnSongHeader)
}

export function detectFormat(text: string, extension: ImportExtension | null): ImportFormat {
  const lines = linesOf(text)
  const directives = lines.some(isDirectiveLine)
  const inline = mostlyChords(bracketTokens(lines))
  switch (extension) {
    case '.chordpro':
    case '.cho':
    case '.chopro':
      return 'chordpro'
    case '.onsong':
      return directives ? 'chordpro' : 'onsong'
    case '.crd':
      if (directives || inline) return 'chordpro'
      break
    default:
      break
  }
  if (directives) return 'chordpro'
  if (hasOnSongHeader(lines)) return 'onsong'
  if (inline) return 'chordpro'
  if (lines.some((line) => classifyLine(line) === 'chords')) return 'chordsOverLyrics'
  return 'lyricsOnly'
}
