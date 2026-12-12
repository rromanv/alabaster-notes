import type { Flag } from '@/import/convert'
import { isChordToken, isMarker } from '@/import/detect'
import { isKeyValue, isWritableValue, normalizeSolfegeKey } from '@/music/light'

import type {
  AlignmentResult,
  BoundingBox,
  PositionedPage,
  PositionedToken,
  UncertainToken,
  UncertaintyReason,
} from './types'

/** Raw PDF.js text item shape normalized into PositionedTokens without importing pdfjs-dist here. */
export interface PdfTextItemLike {
  readonly str: string
  readonly transform: readonly number[]
  readonly width: number
  readonly height: number
}

const SECTION_LABEL_RE =
  /^\s*\[?\s*(verse|verso|chorus|coro|estribillo|refrain|bridge|puente|pre-?\s?chorus|pre-?\s?coro|precoro|intro|outro|final|ending|tag|interlude|interludio|instrumental|solo)(\s*\d+)?\s*\]?\s*:?\s*$/i

const SECTION_KINDS: readonly (readonly [RegExp, string])[] = [
  [/^(?:verse|verso)$/i, 'verse'],
  [/^(?:chorus|coro|estribillo|refrain)$/i, 'chorus'],
  [/^(?:bridge|puente)$/i, 'bridge'],
  [/^pre/i, 'prechorus'],
  [/^intro$/i, 'intro'],
  [/^(?:outro|final|ending)$/i, 'outro'],
  [/^tag$/i, 'tag'],
  [/^(?:interlude|interludio)$/i, 'interlude'],
  [/^instrumental$/i, 'instrumental'],
  [/^solo$/i, 'solo'],
]

const METADATA_LINE_RE =
  /^(key|tono|clave|tempo|bpm|capo|cejilla|time|comp[aá]s|artist|artista|author|autor)\s*[:=-]\s*(.+)$/i

const OCR_CHORD_CANDIDATE_RE =
  /^[A-G][#b♯♭]?(?:maj|min|m|dim|aug|sus|add|alt|no|M|\d|[#b♯♭+\-°øΔ])*(?:[\/|][A-Ga-g0-9#b♯♭]{1,3})?$/

const SOLFEGE_CHORD_RE =
  /^(?:Do|Re|Mi|Fa|Sol|La|Si|DO|RE|MI|FA|SOL|LA|SI)[#b♯♭]?(?:m|min|maj|dim|aug|sus|add|M|\d|[#b♯♭+\-°ø])*(?:\/(?:Do|Re|Mi|Fa|Sol|La|Si|[A-G])[#b♯♭]?)?$/

const STRAY_MARK_RE = /^[~^*=>|\\/_—–•·+`´¨°]+$/
const LOWERCASE_LYRIC_RE = /^[a-záéíóúüñ]{4,}$/
const SLASH_LIKE_RE = /[\/|]/
const ACCIDENTAL_RE = /[#b♯♭]/

const MIN_SELECTABLE_CHARS = 12
const MIN_SELECTABLE_WORDS = 2
const LOW_CONFIDENCE_THRESHOLD = 65
const HANDWRITTEN_CONFIDENCE_THRESHOLD = 45
const SLASH_CONFIDENCE_THRESHOLD = 90
const ACCIDENTAL_CONFIDENCE_THRESHOLD = 85

/** Converts raw PDF.js TextContent items (bottom-up coords) to a top-down PositionedPage. */
export function pdfItemsToPositionedPage(
  pageNumber: number,
  width: number,
  height: number,
  items: readonly PdfTextItemLike[],
): PositionedPage {
  const tokens: PositionedToken[] = []
  for (const item of items) {
    const raw = item.str
    if (raw.trim() === '') continue
    const tx = item.transform[4] ?? 0
    const ty = item.transform[5] ?? 0
    const scaleY = Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0)
    const tokenH = Math.max(1, item.height > 0 ? item.height : scaleY > 0 ? scaleY : 12)
    const totalW = Math.max(1, item.width)
    const y1 = Math.max(0, height - ty)
    const y0 = Math.max(0, y1 - tokenH)
    const totalLen = Math.max(1, raw.length)

    // Split multi-word runs by proportional character offset so chords in one run align accurately.
    const wordRe = /\S+/g
    for (const match of raw.matchAll(wordRe)) {
      const word = match[0]
      const startIdx = match.index
      const endIdx = startIdx + word.length
      const x0 = tx + (startIdx / totalLen) * totalW
      const x1 = Math.max(x0 + 1, tx + (endIdx / totalLen) * totalW)
      tokens.push({
        text: word,
        bbox: { x0, y0, x1, y1 },
        confidence: 100,
        source: 'pdf-text',
      })
    }
  }
  return { pageNumber, width: Math.max(1, width), height: Math.max(1, height), tokens }
}

/** True when a PDF page carries meaningful selectable text rather than a stray page number/watermark. */
export function hasSelectablePdfText(tokens: readonly PositionedToken[]): boolean {
  let nonSpaceChars = 0
  const distinctWords = new Set<string>()
  for (const token of tokens) {
    const clean = token.text.trim()
    if (clean === '') continue
    nonSpaceChars += clean.replace(/\s+/g, '').length
    if (/[A-Za-zÀ-ÿ]/.test(clean)) distinctWords.add(clean.toLocaleLowerCase('en'))
  }
  return nonSpaceChars >= MIN_SELECTABLE_CHARS && distinctWords.size >= MIN_SELECTABLE_WORDS
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function normalizeBbox(bbox: BoundingBox, width: number, height: number): BoundingBox {
  const safeW = Math.max(1, width)
  const safeH = Math.max(1, height)
  return {
    x0: clamp01(bbox.x0 / safeW),
    y0: clamp01(bbox.y0 / safeH),
    x1: clamp01(bbox.x1 / safeW),
    y1: clamp01(bbox.y1 / safeH),
  }
}

function median(values: readonly number[], fallback: number): number {
  if (values.length === 0) return fallback
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const value = sorted[mid]
  return value !== undefined && value > 0 ? value : fallback
}

interface VisualRow {
  readonly tokens: PositionedToken[]
  readonly strayMarks: PositionedToken[]
  y0: number
  y1: number
  centerY: number
}

function isDustSpeck(token: PositionedToken): boolean {
  const w = token.bbox.x1 - token.bbox.x0
  const h = token.bbox.y1 - token.bbox.y0
  return w <= 2 && h <= 2 && token.confidence < 25 && !/[A-Za-z0-9À-ÿ]/.test(token.text)
}

function isHandwrittenOrStrayMark(
  token: PositionedToken,
  medianH: number,
  pageNumber: number,
  pageHeight: number,
): boolean {
  if (token.source !== 'ocr') return false
  if (STRAY_MARK_RE.test(token.text)) return true
  if (token.confidence < HANDWRITTEN_CONFIDENCE_THRESHOLD) return true
  const h = token.bbox.y1 - token.bbox.y0
  const isTopTitleBand = pageNumber === 1 && token.bbox.y0 < pageHeight * 0.18
  return !isTopTitleBand && h > medianH * 2.2
}

function clusterPageRows(page: PositionedPage): { rows: VisualRow[]; medianH: number } {
  const cleaned = page.tokens
    .map((token) => ({ ...token, text: token.text.trim() }))
    .filter((token) => token.text !== '' && !isDustSpeck(token))

  const heights = cleaned.map((token) => Math.max(1, token.bbox.y1 - token.bbox.y0))
  const medianH = median(heights, 16)

  const sorted = [...cleaned].sort((a, b) => {
    const cyA = (a.bbox.y0 + a.bbox.y1) / 2
    const cyB = (b.bbox.y0 + b.bbox.y1) / 2
    if (Math.abs(cyA - cyB) > medianH * 0.25) return cyA - cyB
    return a.bbox.x0 - b.bbox.x0
  })

  const rows: VisualRow[] = []
  for (const token of sorted) {
    const tokH = Math.max(1, token.bbox.y1 - token.bbox.y0)
    const cy = (token.bbox.y0 + token.bbox.y1) / 2
    let target: VisualRow | undefined
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const candidate = rows[i]
      if (candidate === undefined) continue
      const rowH = Math.max(1, candidate.y1 - candidate.y0)
      const overlap = Math.min(token.bbox.y1, candidate.y1) - Math.max(token.bbox.y0, candidate.y0)
      const hasOverlap = overlap >= 0.45 * Math.min(tokH, rowH)
      const closeCenter = Math.abs(cy - candidate.centerY) <= 0.55 * medianH
      if (hasOverlap || closeCenter) {
        target = candidate
        break
      }
      if (cy - candidate.centerY > medianH * 1.5) break
    }
    const pureStray = token.source === 'ocr' && STRAY_MARK_RE.test(token.text)
    if (target === undefined) {
      rows.push({
        tokens: pureStray ? [] : [token],
        strayMarks: pureStray ? [token] : [],
        y0: token.bbox.y0,
        y1: token.bbox.y1,
        centerY: cy,
      })
    } else {
      if (pureStray) target.strayMarks.push(token)
      else target.tokens.push(token)
      target.y0 = Math.min(target.y0, token.bbox.y0)
      target.y1 = Math.max(target.y1, token.bbox.y1)
      const count = target.tokens.length + target.strayMarks.length
      target.centerY = (target.centerY * (count - 1) + cy) / count
    }
  }

  for (const row of rows) {
    row.tokens.sort((a, b) => a.bbox.x0 - b.bbox.x0)
    row.strayMarks.sort((a, b) => a.bbox.x0 - b.bbox.x0)
  }
  rows.sort((a, b) => a.centerY - b.centerY)
  return { rows, medianH }
}

function readSectionLabel(text: string): { kind: string; label: string } | null {
  const match = SECTION_LABEL_RE.exec(text)
  if (match === null) return null
  const word = (match[1] ?? '').replace(/[\s-]/g, '')
  const kind = SECTION_KINDS.find(([pattern]) => pattern.test(word))?.[1] ?? 'verse'
  const label = text
    .trim()
    .replace(/^\[\s*/, '')
    .replace(/\s*\]\s*:?\s*$/, '')
    .replace(/\s*:\s*$/, '')
    .trim()
  return { kind, label }
}

function parseMetadataRow(text: string): string | null {
  const match = METADATA_LINE_RE.exec(text.trim())
  if (match === null) return null
  const rawField = (match[1] ?? '').toLocaleLowerCase('en')
  const rawValue = (match[2] ?? '').trim()
  if (rawValue === '' || !isWritableValue(rawValue)) return null

  if (rawField === 'key' || rawField === 'tono' || rawField === 'clave') {
    const normalized = isKeyValue(rawValue) ? rawValue : normalizeSolfegeKey(rawValue)
    return normalized !== null && isKeyValue(normalized) ? `{key: ${normalized}}` : null
  }
  if (rawField === 'tempo' || rawField === 'bpm') {
    const num = /^(\d{2,3})(?:\s*bpm)?$/i.exec(rawValue)?.[1]
    if (num === undefined) return null
    const bpm = Number.parseInt(num, 10)
    return bpm >= 20 && bpm <= 300 ? `{tempo: ${bpm}}` : null
  }
  if (rawField === 'capo' || rawField === 'cejilla') {
    const num = /^(\d{1,2})$/.exec(rawValue)?.[1]
    if (num === undefined) return null
    const fret = Number.parseInt(num, 10)
    return fret >= 0 && fret <= 12 ? `{capo: ${fret}}` : null
  }
  if (rawField === 'time' || rawField === 'compas' || rawField === 'compás') {
    return /^\d{1,2}\/\d{1,2}$/.test(rawValue) ? `{time: ${rawValue}}` : null
  }
  if (
    rawField === 'artist' ||
    rawField === 'artista' ||
    rawField === 'author' ||
    rawField === 'autor'
  ) {
    return `{artist: ${rawValue}}`
  }
  return null
}

function isSolfegeChord(text: string): boolean {
  return SOLFEGE_CHORD_RE.test(text)
}

function isChordLikeToken(text: string): boolean {
  return isChordToken(text) || OCR_CHORD_CANDIDATE_RE.test(text) || isSolfegeChord(text)
}

function isChordRow(row: VisualRow, nextRow: VisualRow | undefined, medianH: number): boolean {
  if (row.tokens.length === 0) return false
  const nonMarkers = row.tokens.filter((token) => !isMarker(token.text))
  if (nonMarkers.length === 0) return false

  // Lowercase words of 4+ letters indicate a lyric row, not a chord row.
  if (nonMarkers.some((token) => LOWERCASE_LYRIC_RE.test(token.text))) return false

  // A lone "A" or "I" is ambiguous; only treat as chord if sitting directly above a lyric row.
  if (nonMarkers.length === 1) {
    const sole = nonMarkers[0]?.text ?? ''
    if (sole === 'A' || sole === 'I') {
      if (nextRow === undefined || nextRow.tokens.length === 0) return false
      const gap = nextRow.y0 - row.y1
      return gap >= -0.25 * medianH && gap <= 2.4 * medianH
    }
  }

  let validCount = 0
  let chordLikeCount = 0
  for (const token of nonMarkers) {
    if (isChordToken(token.text) || isSolfegeChord(token.text)) {
      validCount += 1
      chordLikeCount += 1
    } else if (OCR_CHORD_CANDIDATE_RE.test(token.text)) {
      chordLikeCount += 1
    }
  }
  return validCount >= 1 && chordLikeCount / nonMarkers.length >= 0.6
}

interface LyricSpan {
  readonly startIndex: number
  readonly endIndex: number
  readonly x0: number
  readonly x1: number
}

function buildLyricLine(lyricRow: VisualRow): { text: string; spans: LyricSpan[] } {
  let text = ''
  const spans: LyricSpan[] = []
  for (let i = 0; i < lyricRow.tokens.length; i += 1) {
    const token = lyricRow.tokens[i]
    if (token === undefined) continue
    if (i > 0) text += ' '
    const startIndex = text.length
    text += token.text
    const endIndex = text.length
    spans.push({ startIndex, endIndex, x0: token.bbox.x0, x1: token.bbox.x1 })
  }
  return { text, spans }
}

function sanitizeChordBracketText(raw: string): string {
  return raw.replaceAll('[', '').replaceAll(']', '').trim()
}

function mergeChordRowIntoLyricRow(
  chordRow: VisualRow,
  lyricRow: VisualRow,
  medianH: number,
): string {
  const { text, spans } = buildLyricLine(lyricRow)
  if (spans.length === 0) return formatStandaloneChordRow(chordRow)

  const insertions: { index: number; chord: string; trailing: boolean }[] = []
  const lastSpan = spans[spans.length - 1]

  for (const token of chordRow.tokens) {
    if (isMarker(token.text)) continue
    const clean = sanitizeChordBracketText(token.text)
    if (clean === '') continue
    const anchorX = token.bbox.x0

    if (lastSpan !== undefined && anchorX > lastSpan.x1 + 0.3 * medianH) {
      insertions.push({ index: text.length, chord: clean, trailing: true })
      continue
    }

    let placedIndex = text.length
    let placed = false
    for (let i = 0; i < spans.length; i += 1) {
      const span = spans[i]
      if (span === undefined) continue
      if (anchorX <= span.x0) {
        const prev = i > 0 ? spans[i - 1] : undefined
        if (prev === undefined) {
          placedIndex = span.startIndex
        } else {
          const gap = Math.max(1, span.x0 - prev.x1)
          const distToNext = span.x0 - anchorX
          placedIndex = distToNext <= gap * 0.4 ? span.startIndex : prev.endIndex
        }
        placed = true
        break
      }
      if (anchorX <= span.x1) {
        const spanW = Math.max(1, span.x1 - span.x0)
        const fraction = (anchorX - span.x0) / spanW
        if (fraction <= 0.25) {
          placedIndex = span.startIndex
        } else {
          const wordLen = span.endIndex - span.startIndex
          const offset = Math.min(wordLen, Math.max(1, Math.round(fraction * wordLen)))
          placedIndex = span.startIndex + offset
        }
        placed = true
        break
      }
    }
    if (!placed) placedIndex = text.length
    insertions.push({ index: placedIndex, chord: clean, trailing: false })
  }

  // Insert left-to-right preserving original chord order at identical character indices.
  let out = ''
  let cursor = 0
  const regular = insertions.filter((item) => !item.trailing).sort((a, b) => a.index - b.index)
  const trailing = insertions.filter((item) => item.trailing)
  for (const item of regular) {
    const safeIdx = Math.max(cursor, Math.min(text.length, item.index))
    out += text.slice(cursor, safeIdx)
    out += `[${item.chord}]`
    cursor = safeIdx
  }
  out += text.slice(cursor)
  for (const item of trailing) {
    out += ` [${item.chord}]`
  }
  return out
}

function formatStandaloneChordRow(chordRow: VisualRow): string {
  const parts: string[] = []
  for (const token of chordRow.tokens) {
    if (isMarker(token.text)) {
      parts.push(token.text)
    } else {
      const clean = sanitizeChordBracketText(token.text)
      if (clean !== '') parts.push(`[${clean}]`)
    }
  }
  return parts.join(' ')
}

function reasonForChordToken(
  token: PositionedToken,
  medianH: number,
  pageNumber: number,
  pageHeight: number,
  loneAmbiguousLetter: boolean,
): UncertaintyReason | null {
  if (token.source !== 'ocr' || isMarker(token.text)) return null
  if (isHandwrittenOrStrayMark(token, medianH, pageNumber, pageHeight)) return 'handwrittenMark'
  if (loneAmbiguousLetter) return 'ambiguousChord'
  if (SLASH_LIKE_RE.test(token.text)) {
    if (!isChordToken(token.text) || token.confidence < SLASH_CONFIDENCE_THRESHOLD) {
      return 'slashChord'
    }
  }
  if (!isChordToken(token.text)) {
    return isSolfegeChord(token.text) || isChordLikeToken(token.text)
      ? 'ambiguousChord'
      : 'ambiguousChord'
  }
  if (ACCIDENTAL_RE.test(token.text) && token.confidence < ACCIDENTAL_CONFIDENCE_THRESHOLD) {
    return 'accidental'
  }
  if (token.confidence < LOW_CONFIDENCE_THRESHOLD) return 'lowConfidence'
  return null
}

function reasonForLyricToken(
  token: PositionedToken,
  medianH: number,
  pageNumber: number,
  pageHeight: number,
): UncertaintyReason | null {
  if (token.source !== 'ocr') return null
  if (isHandwrittenOrStrayMark(token, medianH, pageNumber, pageHeight)) return 'handwrittenMark'
  if (token.confidence < LOW_CONFIDENCE_THRESHOLD) return 'lowConfidence'
  return null
}

/**
 * Deterministically converts positioned PDF/OCR pages into editable ChordPro text plus
 * bounding-box-linked uncertainty flags for human side-by-side review (G1 IMP-06).
 */
export function alignPagesToChordPro(pages: readonly PositionedPage[]): AlignmentResult {
  const outputLines: string[] = []
  const uncertainTokens: UncertainToken[] = []
  let openSectionKind: string | null = null

  const pushLine = (line: string): number => {
    outputLines.push(line)
    return outputLines.length
  }

  const closeOpenSection = (): void => {
    if (openSectionKind !== null) {
      pushLine(`{end_of_${openSectionKind}}`)
      openSectionKind = null
    }
  }

  const recordUncertain = (
    line: number,
    page: PositionedPage,
    token: PositionedToken,
    reason: UncertaintyReason,
  ): void => {
    uncertainTokens.push({
      line,
      page: page.pageNumber,
      token: token.text,
      reason,
      confidence: Math.round(token.confidence),
      normalizedBbox: normalizeBbox(token.bbox, page.width, page.height),
    })
  }

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const page = pages[pageIdx]
    if (page === undefined) continue
    if (pageIdx > 0 && outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
      pushLine('')
    }
    const { rows, medianH } = clusterPageRows(page)

    let i = 0
    while (i < rows.length) {
      const row = rows[i]
      if (row === undefined) break

      // Pure stray-mark row (no text tokens): flag nearest line without emitting garbage text.
      if (row.tokens.length === 0) {
        const nearestLine = Math.max(1, outputLines.length)
        for (const stray of row.strayMarks) {
          recordUncertain(nearestLine, page, stray, 'handwrittenMark')
        }
        i += 1
        continue
      }

      const rowText = row.tokens.map((t) => t.text).join(' ')
      const isTopBand = page.pageNumber === 1 && row.y0 <= page.height * 0.25

      // 1. Metadata directives near top of page 1.
      if (isTopBand && openSectionKind === null) {
        const directive = parseMetadataRow(rowText)
        if (directive !== null) {
          const lineNum = pushLine(directive)
          for (const stray of row.strayMarks) {
            recordUncertain(lineNum, page, stray, 'handwrittenMark')
          }
          i += 1
          continue
        }
      }

      // 2. Section labels (EN / ES).
      const section = readSectionLabel(rowText)
      if (section !== null) {
        closeOpenSection()
        if (outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
          pushLine('')
        }
        const lineNum = pushLine(`{start_of_${section.kind}: ${section.label}}`)
        openSectionKind = section.kind
        for (const stray of row.strayMarks) {
          recordUncertain(lineNum, page, stray, 'handwrittenMark')
        }
        i += 1
        continue
      }

      // 3. Chord rows (paired above lyric row or standalone instrumental/intro line).
      const nextRow = rows[i + 1]
      if (isChordRow(row, nextRow, medianH)) {
        const nonMarkers = row.tokens.filter((t) => !isMarker(t.text))
        const loneAmbiguous =
          nonMarkers.length === 1 && (nonMarkers[0]?.text === 'A' || nonMarkers[0]?.text === 'I')

        const canPairWithNext =
          nextRow !== undefined &&
          nextRow.tokens.length > 0 &&
          readSectionLabel(nextRow.tokens.map((t) => t.text).join(' ')) === null &&
          !isChordRow(nextRow, rows[i + 2], medianH) &&
          nextRow.y0 - row.y1 >= -0.25 * medianH &&
          nextRow.y0 - row.y1 <= 2.4 * medianH

        if (canPairWithNext) {
          const merged = mergeChordRowIntoLyricRow(row, nextRow, medianH)
          const lineNum = pushLine(merged)
          for (const token of row.tokens) {
            const reason = reasonForChordToken(
              token,
              medianH,
              page.pageNumber,
              page.height,
              loneAmbiguous,
            )
            if (reason !== null) recordUncertain(lineNum, page, token, reason)
          }
          for (const token of nextRow.tokens) {
            const reason = reasonForLyricToken(token, medianH, page.pageNumber, page.height)
            if (reason !== null) recordUncertain(lineNum, page, token, reason)
          }
          for (const stray of [...row.strayMarks, ...nextRow.strayMarks]) {
            recordUncertain(lineNum, page, stray, 'handwrittenMark')
          }
          i += 2
          continue
        }

        const standalone = formatStandaloneChordRow(row)
        const lineNum = pushLine(standalone)
        for (const token of row.tokens) {
          const reason = reasonForChordToken(
            token,
            medianH,
            page.pageNumber,
            page.height,
            loneAmbiguous,
          )
          if (reason !== null) recordUncertain(lineNum, page, token, reason)
        }
        for (const stray of row.strayMarks) {
          recordUncertain(lineNum, page, stray, 'handwrittenMark')
        }
        i += 1
        continue
      }

      // 4. Plain lyric row (preserve paragraph gaps when vertical jump > 1.8 * medianH).
      const prevRow = i > 0 ? rows[i - 1] : undefined
      if (
        prevRow !== undefined &&
        row.y0 - prevRow.y1 > medianH * 1.8 &&
        outputLines.length > 0 &&
        outputLines[outputLines.length - 1] !== '' &&
        !(outputLines[outputLines.length - 1] ?? '').startsWith('{start_of_')
      ) {
        pushLine('')
      }
      const lineNum = pushLine(rowText)
      for (const token of row.tokens) {
        const reason = reasonForLyricToken(token, medianH, page.pageNumber, page.height)
        if (reason !== null) recordUncertain(lineNum, page, token, reason)
      }
      for (const stray of row.strayMarks) {
        recordUncertain(lineNum, page, stray, 'handwrittenMark')
      }
      i += 1
    }
  }

  closeOpenSection()
  return {
    source: outputLines.join('\n').trim(),
    uncertainTokens,
    lineCount: outputLines.length,
  }
}

/** Deduplicates uncertain OCR tokens into 1-based `Flag` entries for ImportCard (G1 IMP-06). */
export function ocrFlagsFromTokens(tokens: readonly UncertainToken[]): Flag[] {
  const lines = [...new Set(tokens.map((item) => item.line))].sort((a, b) => a - b)
  return lines.map((line) => ({ line, code: 'ocrUncertain' as const }))
}
