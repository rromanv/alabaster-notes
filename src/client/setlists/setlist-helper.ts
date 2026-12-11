import { titleKey } from '@/bootstrap/project'
import type { LocalImportSnapshot } from '@/db/library/live'
import { localRevOf } from '@/db/library/records'
import type {
  PlannedArrangement,
  PlannedBundleEntry,
  PlannedSong,
  SetlistImportCommitPlan,
} from '@/db/library/setlist-operations'
import type { ArrangementRecord, SongRecord } from '@/db/records'
import { cleanupHtmlEntities } from '@/import/cleanup'
import { decodeImportText, fitsLimits, MAX_FILE_BYTES, type FileLike } from '@/import/read-files'
import { isKeyValue, isWritableValue, normalizeSolfegeKey, readHeader } from '@/music/light'

import { isRealCalendarDate } from '../../shared/date'
import { fitUtf16, LIMITS, MAX_SETLIST_ENTRIES } from '../../shared/limits'

export type SetlistHelperErrorCode = 'unsupportedFormat' | 'tooLarge' | 'unreadable' | 'empty'

export class SetlistHelperError extends Error {
  override readonly name = 'SetlistHelperError'
  readonly code: SetlistHelperErrorCode
  constructor(code: SetlistHelperErrorCode, detail: string) {
    super(detail)
    this.code = code
  }
}

export interface SetlistHelperRow {
  readonly title: string
  readonly artist: string | null
  readonly key: string | null
  readonly tempo: string | null
  readonly time: string | null
  readonly capo: number | null
  readonly duration: string | null
  readonly notes: string | null
  readonly lyrics: string | null
}

export interface ParsedSetlistHelper {
  readonly format: 'csv' | 'html'
  readonly setlistName: string
  readonly date: string | null
  readonly rows: readonly SetlistHelperRow[]
  readonly truncatedCount: number
}

export type SetlistHelperRowStatus = 'reuse' | 'new-song'

export interface SetlistHelperPreviewItem {
  readonly index: number
  readonly row: SetlistHelperRow
  readonly status: SetlistHelperRowStatus
  readonly matchedSongId: string | null
  readonly matchedSongTitle: string | null
  readonly matchedArrangementId: string | null
  readonly matchedArrangementName: string | null
}

export interface SetlistHelperSongOption {
  readonly id: string
  readonly title: string
  readonly artist: string | null
}

export interface SetlistHelperPreview {
  readonly setlistName: string
  readonly date: string | null
  readonly items: readonly SetlistHelperPreviewItem[]
  readonly truncatedCount: number
  readonly songOptions: readonly SetlistHelperSongOption[]
}

export type SetlistHelperRowChoice =
  | { readonly kind: 'reuse'; readonly songId: string }
  | { readonly kind: 'new-song' }
  | { readonly kind: 'skip' }

function compareByCreation(a: ArrangementRecord, b: ArrangementRecord): number {
  const aTime = a.createdAt ?? a.updatedAt
  const bTime = b.createdAt ?? b.updatedAt
  if (aTime !== bTime) return aTime - bTime
  return a.id.localeCompare(b.id)
}

function stemOfFilename(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1).slice(name.lastIndexOf('\\') + 1)
  return base.replace(/\.(?:csv|html?|zip)$/i, '').trim()
}

function normalizeOptionalString(raw: string | undefined): string | null {
  if (raw === undefined) return null
  const trimmed = raw.trim()
  return trimmed === '' ? null : trimmed
}

function normalizeKey(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') return null
  if (isKeyValue(trimmed)) return trimmed
  const solfege = normalizeSolfegeKey(trimmed)
  return solfege !== null && isKeyValue(solfege) ? solfege : null
}

function normalizeCapo(raw: string | undefined): number | null {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') return null
  const match = /(\d+)/.exec(trimmed)
  if (match?.[1] === undefined) return null
  const value = Number.parseInt(match[1], 10)
  return Number.isInteger(value) && value >= 0 && value <= 11 ? value : null
}

function normalizeDate(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? ''
  if (trimmed === '') return null
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(trimmed)?.[1]
  if (iso !== undefined && isRealCalendarDate(iso)) return iso
  return null
}

function sanitizeDirectiveValue(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clampText(raw: string, max: number): string {
  return fitUtf16(raw.trim(), max)
}

const MAX_HEADER_META_LENGTH = 64

function clampOptional(raw: string | undefined, max: number): string | null {
  const value = normalizeOptionalString(raw?.replace(/[\r\n]+/g, ' '))
  return value === null ? null : clampText(value, max)
}

function normalizeRow(fields: {
  readonly title: string
  readonly artist?: string
  readonly key?: string
  readonly tempo?: string
  readonly time?: string
  readonly capo?: string
  readonly duration?: string
  readonly notes?: string
  readonly lyrics?: string
}): SetlistHelperRow | null {
  const title = clampText(fields.title.replace(/[\r\n]+/g, ' '), LIMITS.title)
  if (title === '') return null
  const notesRaw = normalizeOptionalString(fields.notes)
  const lyricsRaw = normalizeOptionalString(fields.lyrics)
  return {
    title,
    artist: clampOptional(fields.artist, 200),
    key: normalizeKey(fields.key),
    tempo: clampOptional(fields.tempo, MAX_HEADER_META_LENGTH),
    time: clampOptional(fields.time, MAX_HEADER_META_LENGTH),
    capo: normalizeCapo(fields.capo),
    duration: clampOptional(fields.duration, MAX_HEADER_META_LENGTH),
    notes: notesRaw === null ? null : fitUtf16(notesRaw, LIMITS.entryNotes),
    lyrics: lyricsRaw,
  }
}

// RFC 4180 CSV parser --------------------------------------------------------------------------

function parseCsvMatrix(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < text.length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i += 1
        }
      } else {
        field += ch ?? ''
        i += 1
      }
      continue
    }

    if (ch === '"' && field === '') {
      inQuotes = true
      i += 1
    } else if (ch === ',') {
      row.push(field)
      field = ''
      i += 1
    } else if (ch === '\r') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += text[i + 1] === '\n' ? 2 : 1
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += 1
    } else {
      field += ch ?? ''
      i += 1
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

type CsvColumn =
  | 'title'
  | 'artist'
  | 'key'
  | 'tempo'
  | 'time'
  | 'capo'
  | 'duration'
  | 'notes'
  | 'setlist'
  | 'date'
  | 'lyrics'

const HEADER_ALIASES: Readonly<Record<string, CsvColumn>> = {
  name: 'title',
  title: 'title',
  song: 'title',
  track: 'title',
  'song name': 'title',
  'song title': 'title',
  titulo: 'title',
  nombre: 'title',
  cancion: 'title',
  artist: 'artist',
  author: 'artist',
  composer: 'artist',
  artista: 'artist',
  key: 'key',
  'song key': 'key',
  tono: 'key',
  tonalidad: 'key',
  tempo: 'tempo',
  bpm: 'tempo',
  time: 'time',
  'time signature': 'time',
  meter: 'time',
  compas: 'time',
  capo: 'capo',
  duration: 'duration',
  length: 'duration',
  duracion: 'duration',
  notes: 'notes',
  note: 'notes',
  comments: 'notes',
  comment: 'notes',
  notas: 'notes',
  setlist: 'setlist',
  'set list': 'setlist',
  'setlist name': 'setlist',
  date: 'date',
  fecha: 'date',
  lyrics: 'lyrics',
  chart: 'lyrics',
  chordpro: 'lyrics',
  letra: 'lyrics',
}

function classifyHeaderCell(raw: string): CsvColumn | null {
  const key = titleKey(raw)
  return HEADER_ALIASES[key] ?? null
}

function mapColumns(headerCells: readonly string[]): Partial<Record<CsvColumn, number>> {
  const map: Partial<Record<CsvColumn, number>> = {}
  for (let i = 0; i < headerCells.length; i += 1) {
    const col = classifyHeaderCell(headerCells[i] ?? '')
    if (col !== null && map[col] === undefined) {
      map[col] = i
    }
  }
  return map
}

export function parseSetlistHelperCsv(
  rawText: string,
  filename: string,
  fallbackName: string = 'Imported Setlist',
): ParsedSetlistHelper {
  const matrix = parseCsvMatrix(rawText).filter((row) => row.some((cell) => cell.trim() !== ''))
  if (matrix.length === 0) {
    throw new SetlistHelperError('empty', 'CSV file contains no rows.')
  }

  const firstRow = matrix[0] ?? []
  const columns = mapColumns(firstRow)
  const hasHeader = columns.title !== undefined
  const dataRows = hasHeader ? matrix.slice(1) : matrix

  const allRows: SetlistHelperRow[] = []
  let setlistFromCol: string | null = null
  let dateFromCol: string | null = null

  for (const cells of dataRows) {
    const cellOf = (col: CsvColumn): string | undefined => {
      const idx = columns[col]
      if (idx === undefined) return undefined
      const raw = cells[idx]
      return raw === undefined ? undefined : cleanupHtmlEntities(raw).text
    }

    const rawTitle = hasHeader ? cellOf('title') : cleanupHtmlEntities(cells[0] ?? '').text
    if (rawTitle === undefined || rawTitle.trim() === '') continue

    if (setlistFromCol === null) {
      const candidate = normalizeOptionalString(cellOf('setlist'))
      if (candidate !== null) setlistFromCol = candidate
    }
    if (dateFromCol === null) {
      const candidate = normalizeDate(cellOf('date'))
      if (candidate !== null) dateFromCol = candidate
    }

    const normalized = normalizeRow({
      title: rawTitle,
      artist: hasHeader ? cellOf('artist') : cleanupHtmlEntities(cells[1] ?? '').text,
      key: hasHeader ? cellOf('key') : cleanupHtmlEntities(cells[2] ?? '').text,
      tempo: cellOf('tempo'),
      time: cellOf('time'),
      capo: cellOf('capo'),
      duration: cellOf('duration'),
      notes: cellOf('notes'),
      lyrics: cellOf('lyrics'),
    })
    if (normalized !== null) allRows.push(normalized)
  }

  if (allRows.length === 0) {
    throw new SetlistHelperError('empty', 'No songs found in CSV file.')
  }

  const rows = allRows.slice(0, MAX_SETLIST_ENTRIES)
  const truncatedCount = Math.max(0, allRows.length - rows.length)
  const rawName = setlistFromCol ?? (stemOfFilename(filename) || fallbackName)

  return {
    format: 'csv',
    setlistName:
      clampText(rawName, LIMITS.setlistName) || clampText(fallbackName, LIMITS.setlistName),
    date: dateFromCol,
    rows,
    truncatedCount,
  }
}

// Linear O(n) zero-DOM HTML scanner ------------------------------------------------------------

type HtmlToken =
  | { readonly kind: 'open'; readonly tag: string }
  | { readonly kind: 'close'; readonly tag: string }
  | { readonly kind: 'text'; readonly raw: string }

function scanHtmlTokens(html: string): readonly HtmlToken[] {
  const tokens: HtmlToken[] = []
  const len = html.length
  const lowerHtml = html.toLowerCase()
  let i = 0
  let textStart = 0

  const flushText = (end: number): void => {
    if (end > textStart) {
      tokens.push({ kind: 'text', raw: html.slice(textStart, end) })
    }
  }

  const findClosingTag = (tagName: string, from: number): number => {
    const needle = `</${tagName}`
    let pos = from
    while (pos < len) {
      const idx = lowerHtml.indexOf(needle, pos)
      if (idx === -1) return len
      const after = idx + needle.length
      const nextCh = lowerHtml[after]
      if (
        nextCh === '>' ||
        nextCh === ' ' ||
        nextCh === '\t' ||
        nextCh === '\n' ||
        nextCh === '\r' ||
        nextCh === '/'
      ) {
        const gt = html.indexOf('>', after)
        return gt === -1 ? len : gt + 1
      }
      pos = after
    }
    return len
  }

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      flushText(len)
      break
    }
    flushText(lt)

    // HTML comment `<!-- ... -->` (unclosed advances safely to EOF).
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      i = endComment === -1 ? len : endComment + 3
      textStart = i
      continue
    }

    // Declarations / processing instructions (`<!DOCTYPE ...>`, `<?xml ...>`).
    const second = html[lt + 1]
    if (second === '!' || second === '?') {
      const gt = html.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      textStart = i
      continue
    }

    // Parse tag name linearly, respecting quoted attributes so `>` inside quotes doesn't prematurely end the tag.
    let p = lt + 1
    const isClose = html[p] === '/'
    if (isClose) p += 1
    const nameStart = p
    while (p < len && /[a-zA-Z0-9-]/.test(html[p] ?? '')) p += 1
    const tag = html.slice(nameStart, p).toLowerCase()

    if (tag === '') {
      // Bare `<` in text content.
      tokens.push({ kind: 'text', raw: '<' })
      i = lt + 1
      textStart = i
      continue
    }

    let quote: string | null = null
    while (p < len) {
      const ch = html[p]
      if (quote !== null) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      p += 1
    }
    const tagEnd = p < len ? p + 1 : len

    if (!isClose && (tag === 'script' || tag === 'style')) {
      i = findClosingTag(tag, tagEnd)
      textStart = i
      continue
    }

    if (tag === 'br') {
      tokens.push({ kind: 'text', raw: '\n' })
    } else if (isClose) {
      tokens.push({ kind: 'close', tag })
    } else {
      tokens.push({ kind: 'open', tag })
    }

    i = tagEnd
    textStart = i
  }

  return tokens
}

function cleanExtractedHtmlText(raw: string): string {
  const lines = cleanupHtmlEntities(raw).text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+/g, ' ').trim()
    if (trimmed !== '' || (out.length > 0 && out[out.length - 1] !== '')) {
      out.push(trimmed)
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

function parseListItemLine(text: string): SetlistHelperRow | null {
  let remaining = text.replace(/\s+/g, ' ').trim()
  remaining = remaining.replace(/^\d+ ?[.):-] /, '').trim()
  if (remaining === '') return null

  let key: string | null = null
  let capo: number | null = null
  const parenKey = /\( ?(?:key ?[:=-]? ?)?([A-G][#b♯♭]?m?(?:aj7|m7|7)?) ?\)$/i.exec(remaining)
  if (parenKey?.[1] !== undefined) {
    const candidateKey = normalizeKey(parenKey[1])
    if (candidateKey !== null) {
      key = candidateKey
      remaining = remaining.slice(0, parenKey.index).trim()
    }
  } else {
    const keyTag = /\bkey ?[:=-] ?([^\s,;|)]+)/i.exec(remaining)
    if (keyTag?.[1] !== undefined) {
      const candidateKey = normalizeKey(keyTag[1])
      if (candidateKey !== null) {
        key = candidateKey
        remaining =
          `${remaining.slice(0, keyTag.index)} ${remaining.slice(keyTag.index + keyTag[0].length)}`
            .replace(/\s+/g, ' ')
            .trim()
      }
    }
  }

  const capoTag = /\bcapo ?[:=-]? ?(\d{1,2})\b/i.exec(remaining)
  if (capoTag?.[1] !== undefined) {
    capo = normalizeCapo(capoTag[1])
    remaining =
      `${remaining.slice(0, capoTag.index)} ${remaining.slice(capoTag.index + capoTag[0].length)}`
        .replace(/\s+/g, ' ')
        .trim()
  }

  let title = remaining
  let artist: string | undefined
  for (const sep of [' - ', ' – ', ' — ']) {
    const idx = remaining.indexOf(sep)
    if (idx > 0) {
      const first = remaining.slice(0, idx).trim()
      const rest = remaining.slice(idx + sep.length).trim()
      if (first !== '' && rest !== '') {
        title = first
        artist = rest
        break
      }
    }
  }

  return normalizeRow({
    title,
    artist,
    key: key ?? undefined,
    capo: capo === null ? undefined : String(capo),
  })
}

export function parseSetlistHelperHtml(
  rawHtml: string,
  filename: string,
  fallbackName: string = 'Imported Setlist',
): ParsedSetlistHelper {
  const tokens = scanHtmlTokens(rawHtml)

  let titleText: string | null = null
  let headingText: string | null = null
  let detectedDate: string | null = null

  const tableRows: { readonly isHeader: boolean; readonly cells: string[] }[] = []
  const listItems: string[] = []

  let activeHeadingTag: string | null = null
  let headingBuf = ''

  let inTr = false
  let trHasTh = false
  let trCells: string[] = []
  let inCell = false
  let cellBuf = ''

  let inLi = false
  let liBuf = ''

  for (const token of tokens) {
    if (token.kind === 'open') {
      const tag = token.tag
      if (tag === 'h1' || tag === 'h2' || tag === 'title') {
        if (activeHeadingTag === null) {
          activeHeadingTag = tag
          headingBuf = ''
        }
      } else if (tag === 'tr') {
        inTr = true
        trHasTh = false
        trCells = []
        inCell = false
        cellBuf = ''
      } else if (inTr && (tag === 'th' || tag === 'td')) {
        if (inCell) {
          trCells.push(cleanExtractedHtmlText(cellBuf))
        }
        inCell = true
        cellBuf = ''
        if (tag === 'th') trHasTh = true
      } else if (tag === 'li' && !inTr) {
        if (inLi) {
          const cleaned = cleanExtractedHtmlText(liBuf)
          if (cleaned !== '') listItems.push(cleaned)
        }
        inLi = true
        liBuf = ''
      }
      continue
    }

    if (token.kind === 'close') {
      const tag = token.tag
      if (activeHeadingTag === tag) {
        const cleaned = cleanExtractedHtmlText(headingBuf)
        if (cleaned !== '') {
          if (detectedDate === null) detectedDate = normalizeDate(cleaned)
          if (tag === 'title') {
            if (titleText === null) titleText = cleaned
          } else if (headingText === null) {
            headingText = cleaned
          }
        }
        activeHeadingTag = null
        headingBuf = ''
      } else if (inCell && (tag === 'th' || tag === 'td')) {
        trCells.push(cleanExtractedHtmlText(cellBuf))
        inCell = false
        cellBuf = ''
      } else if (inTr && tag === 'tr') {
        if (inCell) {
          trCells.push(cleanExtractedHtmlText(cellBuf))
          inCell = false
          cellBuf = ''
        }
        if (trCells.some((cell) => cell !== '')) {
          tableRows.push({ isHeader: trHasTh, cells: trCells })
        }
        inTr = false
        trCells = []
      } else if (inLi && tag === 'li') {
        const cleaned = cleanExtractedHtmlText(liBuf)
        if (cleaned !== '') listItems.push(cleaned)
        inLi = false
        liBuf = ''
      }
      continue
    }

    // Text token
    if (activeHeadingTag !== null) headingBuf += token.raw
    if (inCell) cellBuf += token.raw
    if (inLi) liBuf += token.raw
  }

  if (inLi) {
    const cleaned = cleanExtractedHtmlText(liBuf)
    if (cleaned !== '') listItems.push(cleaned)
  }

  const allRows: SetlistHelperRow[] = []

  if (tableRows.length > 0) {
    const first = tableRows[0]
    const firstMapped = first !== undefined ? mapColumns(first.cells) : {}
    const hasHeader = first !== undefined && (first.isHeader || firstMapped.title !== undefined)
    const columns = hasHeader ? firstMapped : {}
    const bodyRows = hasHeader ? tableRows.slice(1) : tableRows

    for (const entry of bodyRows) {
      const cellOf = (col: CsvColumn): string | undefined => {
        const idx = columns[col]
        return idx === undefined ? undefined : entry.cells[idx]
      }
      const rawTitle = columns.title !== undefined ? cellOf('title') : entry.cells[0]
      if (rawTitle === undefined || rawTitle.trim() === '') continue
      if (detectedDate === null) detectedDate = normalizeDate(cellOf('date'))
      const normalized = normalizeRow({
        title: rawTitle,
        artist: hasHeader ? cellOf('artist') : entry.cells[1],
        key: hasHeader ? cellOf('key') : entry.cells[2],
        tempo: cellOf('tempo'),
        time: cellOf('time'),
        capo: cellOf('capo'),
        duration: cellOf('duration'),
        notes: cellOf('notes'),
        lyrics: cellOf('lyrics'),
      })
      if (normalized !== null) allRows.push(normalized)
    }
  } else if (listItems.length > 0) {
    for (const item of listItems) {
      const parsed = parseListItemLine(item)
      if (parsed !== null) allRows.push(parsed)
    }
  }

  if (allRows.length === 0) {
    throw new SetlistHelperError('empty', 'No songs found in HTML file.')
  }

  const rows = allRows.slice(0, MAX_SETLIST_ENTRIES)
  const truncatedCount = Math.max(0, allRows.length - rows.length)
  const rawName = headingText ?? titleText ?? (stemOfFilename(filename) || fallbackName)

  return {
    format: 'html',
    setlistName:
      clampText(rawName, LIMITS.setlistName) || clampText(fallbackName, LIMITS.setlistName),
    date: detectedDate,
    rows,
    truncatedCount,
  }
}

export function isSetlistHelperFilename(name: string): 'csv' | 'html' | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.csv')) return 'csv'
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  return null
}

export async function parseSetlistHelperFile(
  file: FileLike,
  fallbackName: string = 'Imported Setlist',
): Promise<ParsedSetlistHelper> {
  const kind = isSetlistHelperFilename(file.name)
  if (kind === null) {
    throw new SetlistHelperError('unsupportedFormat', 'Unsupported setlist file format.')
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new SetlistHelperError('tooLarge', 'Setlist file exceeds size limit.')
  }
  const bytes = await file.arrayBuffer().then(
    (buf) => new Uint8Array(buf),
    () => null,
  )
  if (bytes === null) {
    throw new SetlistHelperError('unreadable', 'Could not read setlist file.')
  }
  const text = decodeImportText(bytes)
  if (text === null) {
    throw new SetlistHelperError('unreadable', 'Setlist file could not be decoded as text.')
  }
  if (text.replace(/^\uFEFF/, '').trim() === '') {
    throw new SetlistHelperError('empty', 'No songs found in setlist file.')
  }
  return kind === 'csv'
    ? parseSetlistHelperCsv(text, file.name, fallbackName)
    : parseSetlistHelperHtml(text, file.name, fallbackName)
}

// Library matching & commit planning -----------------------------------------------------------

interface LiveSongSummary {
  readonly song: SongRecord
  readonly primaryArrangement: ArrangementRecord | null
  readonly artistKeys: ReadonlySet<string>
  readonly primaryArtist: string | null
}

function summarizeLiveLibrary(snapshot: LocalImportSnapshot): {
  readonly byId: ReadonlyMap<string, LiveSongSummary>
  readonly byTitleKey: ReadonlyMap<string, readonly LiveSongSummary[]>
  readonly options: readonly SetlistHelperSongOption[]
} {
  const liveSongs = [...snapshot.songs.values()].filter((song) => song.deletedAt === null)
  const arrsBySong = new Map<string, ArrangementRecord[]>()
  for (const arr of snapshot.arrangements.values()) {
    if (arr.deletedAt !== null) continue
    const list = arrsBySong.get(arr.songId)
    if (list === undefined) arrsBySong.set(arr.songId, [arr])
    else list.push(arr)
  }

  const byId = new Map<string, LiveSongSummary>()
  const byTitleKey = new Map<string, LiveSongSummary[]>()
  const options: SetlistHelperSongOption[] = []

  for (const song of liveSongs) {
    const arrs = (arrsBySong.get(song.id) ?? []).sort(compareByCreation)
    const artistKeys = new Set<string>()
    let primaryArtist: string | null = null
    for (const arr of arrs) {
      const header = readHeader(arr.source)
      for (const artist of header.artists) {
        if (primaryArtist === null) primaryArtist = artist
        const key = titleKey(artist)
        if (key !== '') artistKeys.add(key)
      }
    }
    const summary: LiveSongSummary = {
      song,
      primaryArrangement: arrs[0] ?? null,
      artistKeys,
      primaryArtist,
    }
    byId.set(song.id, summary)
    const keys = [titleKey(song.title), song.alternateTitle ? titleKey(song.alternateTitle) : '']
    for (const k of new Set(keys.filter(Boolean))) {
      const bucket = byTitleKey.get(k)
      if (bucket === undefined) byTitleKey.set(k, [summary])
      else bucket.push(summary)
    }
    options.push({ id: song.id, title: song.title, artist: primaryArtist })
  }

  for (const bucket of byTitleKey.values()) {
    bucket.sort((a, b) => {
      if (a.song.isArchived !== b.song.isArchived) return a.song.isArchived - b.song.isArchived
      return a.song.id.localeCompare(b.song.id)
    })
  }
  options.sort((a, b) => a.title.localeCompare(b.title, 'en'))

  return { byId, byTitleKey, options }
}

function matchRow(
  row: SetlistHelperRow,
  byTitleKey: ReadonlyMap<string, readonly LiveSongSummary[]>,
): LiveSongSummary | null {
  const key = titleKey(row.title)
  if (key === '') return null
  const candidates = byTitleKey.get(key)
  if (candidates === undefined || candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0] ?? null

  const rowArtistKey = row.artist !== null ? titleKey(row.artist) : ''
  if (rowArtistKey !== '') {
    const artistMatched = candidates.filter((candidate) => candidate.artistKeys.has(rowArtistKey))
    if (artistMatched.length === 1) return artistMatched[0] ?? null
    if (artistMatched.length > 1) return artistMatched[0] ?? null
  }
  return candidates[0] ?? null
}

export function previewSetlistHelperImport(
  parsed: ParsedSetlistHelper,
  snapshot: LocalImportSnapshot,
): SetlistHelperPreview {
  const { byTitleKey, options } = summarizeLiveLibrary(snapshot)
  const items: SetlistHelperPreviewItem[] = parsed.rows.map((row, index) => {
    const matched = matchRow(row, byTitleKey)
    if (matched !== null) {
      return {
        index,
        row,
        status: 'reuse',
        matchedSongId: matched.song.id,
        matchedSongTitle: matched.song.title,
        matchedArrangementId: matched.primaryArrangement?.id ?? null,
        matchedArrangementName: matched.primaryArrangement?.name ?? null,
      }
    }
    return {
      index,
      row,
      status: 'new-song',
      matchedSongId: null,
      matchedSongTitle: null,
      matchedArrangementId: null,
      matchedArrangementName: null,
    }
  })

  return {
    setlistName: parsed.setlistName,
    date: parsed.date,
    items,
    truncatedCount: parsed.truncatedCount,
    songOptions: options,
  }
}

function buildStarterChart(row: SetlistHelperRow): string {
  const headerLines: string[] = []
  const pushDirective = (name: string, raw: string | null): void => {
    if (raw === null) return
    const safe = sanitizeDirectiveValue(raw)
    if (safe !== '' && isWritableValue(safe)) {
      headerLines.push(`{${name}: ${safe}}`)
    }
  }
  pushDirective('title', row.title)
  pushDirective('artist', row.artist)
  pushDirective('key', row.key)
  pushDirective('tempo', row.tempo)
  pushDirective('time', row.time)
  pushDirective('duration', row.duration)

  const headerBlock = headerLines.join('\n')
  if (row.lyrics === null || row.lyrics.trim() === '') {
    return fitsLimits(headerBlock) ? headerBlock : fitUtf16(headerBlock, LIMITS.chartSource)
  }

  const normalizedLyrics = row.lyrics.replace(/\r\n?/g, '\n').trim()
  const hasOwnHeader = /^\{(?:title|t)\s*:/im.test(normalizedLyrics)
  const combined = hasOwnHeader
    ? normalizedLyrics
    : headerBlock === ''
      ? normalizedLyrics
      : `${headerBlock}\n\n${normalizedLyrics}`

  if (fitsLimits(combined)) return combined
  // Trim oversized lyrics cleanly so `importSetlistBundle` never rejects the whole setlist.
  const prefix = hasOwnHeader || headerBlock === '' ? '' : `${headerBlock}\n\n`
  let maxChars = Math.max(0, LIMITS.chartSource - prefix.length)
  let candidate = `${prefix}${fitUtf16(normalizedLyrics, maxChars)}`
  while (!fitsLimits(candidate) && maxChars > 0) {
    maxChars = Math.floor(maxChars * 0.85)
    candidate = `${prefix}${fitUtf16(normalizedLyrics, maxChars)}`
  }
  return fitsLimits(candidate) ? candidate : headerBlock
}

export interface BuildSetlistHelperPlanOptions {
  readonly setlistName?: string
  readonly defaultArrangementName: string
  readonly newId?: () => string
}

export function buildSetlistHelperCommitPlan(
  parsed: ParsedSetlistHelper,
  preview: SetlistHelperPreview,
  snapshot: LocalImportSnapshot,
  choices: ReadonlyMap<number, SetlistHelperRowChoice>,
  options: BuildSetlistHelperPlanOptions,
): SetlistImportCommitPlan {
  const newId = options.newId ?? (() => crypto.randomUUID())
  const { byId } = summarizeLiveLibrary(snapshot)
  const arrName = clampText(options.defaultArrangementName, LIMITS.arrangementName) || 'Original'

  const songs: PlannedSong[] = []
  const arrangements: PlannedArrangement[] = []
  const entries: PlannedBundleEntry[] = []

  const existingSongBundleId = new Map<string, string>()
  const existingArrBundleId = new Map<string, string>()
  const attachedArrForZeroArrSong = new Map<string, string>()
  const newSongBundleByKey = new Map<string, { readonly songId: string; readonly arrId: string }>()

  let position = 0

  for (const item of preview.items) {
    const choice =
      choices.get(item.index) ??
      (item.matchedSongId !== null
        ? { kind: 'reuse' as const, songId: item.matchedSongId }
        : { kind: 'new-song' as const })

    if (choice.kind === 'skip') continue
    if (position >= MAX_SETLIST_ENTRIES) break

    let bundleArrangementId: string

    if (choice.kind === 'reuse') {
      const target = byId.get(choice.songId)
      if (target === undefined) continue

      let bSongId = existingSongBundleId.get(target.song.id)
      if (bSongId === undefined) {
        bSongId = `existing-song:${target.song.id}`
        existingSongBundleId.set(target.song.id, bSongId)
        songs.push({
          kind: 'existing',
          bundleSongId: bSongId,
          songId: target.song.id,
          expectedLocalRev: localRevOf(target.song),
        })
      }

      if (target.primaryArrangement !== null) {
        const arr = target.primaryArrangement
        let bArrId = existingArrBundleId.get(arr.id)
        if (bArrId === undefined) {
          bArrId = `existing-arr:${arr.id}`
          existingArrBundleId.set(arr.id, bArrId)
          arrangements.push({
            kind: 'reuse',
            bundleArrangementId: bArrId,
            arrangementId: arr.id,
            expectedSongId: target.song.id,
            expectedLocalRev: localRevOf(arr),
            expectedSource: arr.source,
          })
        }
        bundleArrangementId = bArrId
      } else {
        // 0-arrangement matched song: attach one starter arrangement cleanly via `importSetlistBundle`.
        let bArrId = attachedArrForZeroArrSong.get(target.song.id)
        if (bArrId === undefined) {
          const targetArrId = newId()
          bArrId = `attach-arr:${targetArrId}`
          attachedArrForZeroArrSong.set(target.song.id, bArrId)
          arrangements.push({
            kind: 'create',
            bundleArrangementId: bArrId,
            bundleSongId: bSongId,
            targetId: targetArrId,
            preserveId: false,
            name: arrName,
            source: buildStarterChart(item.row),
          })
        }
        bundleArrangementId = bArrId
      }
    } else {
      const dedupeKey = `${titleKey(item.row.title)}\0${titleKey(item.row.artist ?? '')}\0${item.row.lyrics ?? ''}`
      const existingNew = newSongBundleByKey.get(dedupeKey)
      if (existingNew !== undefined) {
        bundleArrangementId = existingNew.arrId
      } else {
        const targetSongId = newId()
        const targetArrId = newId()
        const bSongId = `new-song:${targetSongId}`
        const bArrId = `new-arr:${targetArrId}`
        newSongBundleByKey.set(dedupeKey, { songId: bSongId, arrId: bArrId })
        songs.push({
          kind: 'create',
          bundleSongId: bSongId,
          targetId: targetSongId,
          preserveId: false,
          body: {
            title: item.row.title,
            language: null,
            isFavorite: false,
            isDraft: item.row.lyrics === null,
            isArchived: false,
            alternateTitle: null,
            notes: null,
            sourceReference: null,
          },
        })
        arrangements.push({
          kind: 'create',
          bundleArrangementId: bArrId,
          bundleSongId: bSongId,
          targetId: targetArrId,
          preserveId: false,
          name: arrName,
          source: buildStarterChart(item.row),
        })
        bundleArrangementId = bArrId
      }
    }

    entries.push({
      targetId: newId(),
      preserveId: false,
      bundleArrangementId,
      missingCheck: null,
      position,
      keyOverride: item.row.key,
      capoOverride: item.row.capo,
      notes: item.row.notes,
      arrangementName: null,
      songTitle: null,
    })
    position += 1
  }

  const finalSetlistName =
    clampText(options.setlistName ?? parsed.setlistName, LIMITS.setlistName) || parsed.setlistName

  return {
    setlistTargetId: newId(),
    preserveSetlistId: false,
    setlistBody: {
      name: finalSetlistName,
      date: parsed.date,
      notes: null,
      isArchived: false,
    },
    songs,
    arrangements,
    entries,
  }
}
