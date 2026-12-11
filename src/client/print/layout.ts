import type { LocationQuery } from 'vue-router'

import { documentTitleFor, format, t } from '@/copy/en'
import { formatDuration, isKeyValue, isNotationSystem, type NotationSystem } from '@/music/light'
import type { SetlistDurationSummary } from '@/setlists/duration'

export type PrintTextSize = 'compact' | 'standard' | 'large'
export type PrintColumns = 1 | 2
export type PrintDisplay = 'chordsAndLyrics' | 'lyricsOnly'
export type PrintInstrumentOption = 'guitar' | 'piano'
export type SetlistPrintMode = 'floor' | 'booklet'
export type FloorDensityTier = 'xl' | 'lg' | 'md' | 'sm'

export const MAX_FLOOR_UNITS_PER_PAGE = 15
export const CUE_UNIT_WEIGHT = 0.45
export const SETLIST_NOTES_UNITS = 1.5

export interface FloorSheetRow {
  readonly position: number
  readonly entryId: string
  readonly title: string
  readonly arrangementName: string | null
  readonly status: 'ok' | 'archived' | 'missing'
  readonly effectiveKey: string | null
  readonly effectiveCapo: number
  readonly shapeKey: string | null
  readonly tempo: string | null
  readonly tempoIsBpm: boolean
  readonly time: string | null
  readonly durationLabel: string | null
  readonly cue: string | null
}

export interface FloorSheetSetInput {
  readonly name: string
  readonly notes?: string | null
  readonly rows: readonly FloorSheetRow[]
}

export interface FloorSheetPage {
  readonly setName: string
  readonly setNotes: string | null
  readonly pageInSet: number
  readonly totalPagesInSet: number
  readonly tier: FloorDensityTier
  readonly weightedUnits: number
  readonly rows: readonly FloorSheetRow[]
}

export interface FloorSheetOptions {
  readonly includeCues: boolean
  readonly includeNotes: boolean
}

export interface SinglePrintQuery {
  readonly arrangementId: string | null
  readonly key: string | null
  readonly shift: number
  readonly capo: number | null
  readonly instrument: PrintInstrumentOption | null
  readonly notation: NotationSystem | null
  readonly display: PrintDisplay
  readonly columns: PrintColumns
  readonly size: PrintTextSize
}

export interface SetlistPrintQuery {
  readonly mode: SetlistPrintMode
  readonly instrument: PrintInstrumentOption | null
  readonly notation: NotationSystem | null
  readonly display: PrintDisplay
  readonly columns: PrintColumns
  readonly size: PrintTextSize
  readonly includeToc: boolean
  readonly showTiming: boolean
  readonly showCues: boolean
  readonly showNotes: boolean
}

function rowUnitWeight(row: FloorSheetRow, includeCues: boolean): number {
  return 1 + (includeCues && row.cue !== null ? CUE_UNIT_WEIGHT : 0)
}

export function floorDensityTierFor(weightedUnits: number): FloorDensityTier {
  if (weightedUnits <= 5) return 'xl'
  if (weightedUnits <= 9) return 'lg'
  if (weightedUnits <= 12) return 'md'
  return 'sm'
}

/**
 * Splits weighted rows across the fewest balanced pages such that every page respects
 * `page.weightedUnits <= MAX_FLOOR_UNITS_PER_PAGE`, accounting for page-1 notes headroom.
 */
function partitionRowsForPages(
  rows: readonly FloorSheetRow[],
  weights: readonly number[],
  page1NotesUnits: number,
): readonly { readonly rows: readonly FloorSheetRow[]; readonly units: number }[] {
  const totalRowUnits = weights.reduce((sum, w) => sum + w, 0)
  const totalWithNotes = page1NotesUnits + totalRowUnits
  if (totalWithNotes <= MAX_FLOOR_UNITS_PER_PAGE) {
    return [{ rows, units: totalWithNotes }]
  }

  // Try balanced partitions starting from the theoretical minimum page count; increment if
  // indivisible row weights cannot fit within `MAX_FLOOR_UNITS_PER_PAGE`.
  const minPages = Math.max(2, Math.ceil(totalWithNotes / MAX_FLOOR_UNITS_PER_PAGE))
  for (let pageCount = minPages; pageCount <= rows.length; pageCount += 1) {
    const targetPerPage = totalWithNotes / pageCount
    const buckets: { rows: FloorSheetRow[]; units: number }[] = []
    let cursor = 0
    let ok = true

    for (let pageIdx = 0; pageIdx < pageCount; pageIdx += 1) {
      const baseUnits = pageIdx === 0 ? page1NotesUnits : 0
      const bucketRows: FloorSheetRow[] = []
      let units = baseUnits
      const pagesRemaining = pageCount - pageIdx
      const isLast = pageIdx === pageCount - 1

      while (cursor < rows.length) {
        const w = weights[cursor] ?? 1
        const nextUnits = units + w
        if (nextUnits > MAX_FLOOR_UNITS_PER_PAGE + 1e-9) break
        const rowsLeftAfter = rows.length - (cursor + 1)
        if (!isLast && bucketRows.length > 0 && rowsLeftAfter < pagesRemaining - 1) break
        if (!isLast && bucketRows.length > 0 && nextUnits > targetPerPage + 0.5) break
        const row = rows[cursor]
        if (row === undefined) break
        bucketRows.push(row)
        units = nextUnits
        cursor += 1
      }

      if (bucketRows.length === 0 && cursor < rows.length) {
        const row = rows[cursor]
        const w = weights[cursor] ?? 1
        if (row !== undefined && units + w <= MAX_FLOOR_UNITS_PER_PAGE + 1e-9) {
          bucketRows.push(row)
          units += w
          cursor += 1
        }
      }

      if (bucketRows.length === 0) {
        ok = false
        break
      }
      buckets.push({ rows: bucketRows, units })
    }

    if (ok && cursor === rows.length) {
      return buckets
    }
  }

  // Fallback greedy pack (guaranteed <= MAX_FLOOR_UNITS_PER_PAGE per page since max single row <= 1.45).
  const greedy: { rows: FloorSheetRow[]; units: number }[] = []
  let currentRows: FloorSheetRow[] = []
  let currentUnits = page1NotesUnits
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const w = weights[i] ?? 1
    if (row === undefined) continue
    if (currentRows.length > 0 && currentUnits + w > MAX_FLOOR_UNITS_PER_PAGE + 1e-9) {
      greedy.push({ rows: currentRows, units: currentUnits })
      currentRows = [row]
      currentUnits = w
    } else {
      currentRows.push(row)
      currentUnits += w
    }
  }
  if (currentRows.length > 0) {
    greedy.push({ rows: currentRows, units: currentUnits })
  }
  return greedy
}

/**
 * Pure deterministic Stage Floor Sheet layout calculation (BAK-06).
 * Emits 1 page per set for standard sets (<= MAX_FLOOR_UNITS_PER_PAGE), and evenly splits
 * oversized sets into balanced continuation pages without ever exceeding the per-page budget.
 */
export function buildFloorSheetPages(
  sets: readonly FloorSheetSetInput[],
  options: FloorSheetOptions,
): readonly FloorSheetPage[] {
  const pages: FloorSheetPage[] = []

  for (const set of sets) {
    if (set.rows.length === 0) continue
    const trimmedNotes = options.includeNotes ? set.notes?.trim() || null : null
    const page1NotesUnits = trimmedNotes !== null ? SETLIST_NOTES_UNITS : 0
    const weights = set.rows.map((row) => rowUnitWeight(row, options.includeCues))
    const buckets = partitionRowsForPages(set.rows, weights, page1NotesUnits)
    const totalPagesInSet = buckets.length

    for (let i = 0; i < buckets.length; i += 1) {
      const bucket = buckets[i]
      if (bucket === undefined) continue
      const roundedUnits = Math.round(bucket.units * 100) / 100
      pages.push({
        setName: set.name,
        setNotes: i === 0 ? trimmedNotes : null,
        pageInSet: i + 1,
        totalPagesInSet,
        tier: floorDensityTierFor(roundedUnits),
        weightedUnits: roundedUnits,
        rows: bucket.rows,
      })
    }
  }

  return pages
}

/** Formats sounding key, capo, and guitar shape key concisely for print sheets. */
export function formatPrintKeySummary(
  soundingKey: string | null,
  capo: number,
  shapeKey: string | null,
): string | null {
  if (soundingKey !== null && capo > 0) {
    return shapeKey !== null
      ? format('print.keyWithCapo', { key: soundingKey, fret: capo, shape: shapeKey })
      : format('print.keyWithCapoNoShape', { key: soundingKey, fret: capo })
  }
  if (soundingKey !== null) return soundingKey
  if (capo > 0) return format('print.keyCapo', { fret: capo })
  return null
}

/** Formats BPM / descriptive tempo concisely for print sheets. */
export function formatPrintTempo(tempo: string | null, tempoIsBpm: boolean): string | null {
  if (tempo === null) return null
  return tempoIsBpm ? format('print.meta.bpm', { bpm: tempo }) : tempo
}

/** Formats truthful full or partial setlist runtime summary for print headers & TOC. */
export function formatSetlistRuntimeSummary(summary: SetlistDurationSummary): string | null {
  if (summary.timedCount === 0) return null
  const duration = formatDuration(summary.totalSeconds)
  return summary.timedCount === summary.totalCount
    ? format('setlist.runtime.full', { duration })
    : format('setlist.runtime.partial', {
        duration,
        timed: summary.timedCount,
        total: summary.totalCount,
      })
}

/** Builds a clean `document.title` (used by browsers as the default Save-as-PDF filename). */
export function buildSinglePrintTitle(
  songTitle: string,
  soundingKey: string | null,
  capo: number,
): string {
  const parts: string[] = []
  if (soundingKey !== null) parts.push(soundingKey)
  if (capo > 0) parts.push(format('print.keyCapo', { fret: capo }))
  const label = parts.length > 0 ? `${songTitle} (${parts.join(' · ')})` : songTitle
  return documentTitleFor(label)
}

/** Builds a clean `document.title` for Setlist Stage Floor Sheet or Chart Booklet PDFs. */
export function buildSetlistPrintTitle(setlistName: string, mode: SetlistPrintMode): string {
  const suffix = mode === 'floor' ? t('print.titleSuffix.floor') : t('print.titleSuffix.booklet')
  return documentTitleFor(`${setlistName} — ${suffix}`)
}

function firstQueryString(query: LocationQuery, key: string): string | null {
  const raw = query[key]
  if (typeof raw === 'string') return raw.trim() || null
  if (Array.isArray(raw)) {
    const first = raw[0]
    return typeof first === 'string' ? first.trim() || null : null
  }
  return null
}

function parseInstrumentParam(raw: string | null): PrintInstrumentOption | null {
  if (raw === 'guitar' || raw === 'piano') return raw
  return null
}

function parseNotationParam(raw: string | null): NotationSystem | null {
  return isNotationSystem(raw) ? raw : null
}

function parseColumnsParam(raw: string | null): PrintColumns {
  return raw === '2' ? 2 : 1
}

function parseTextSizeParam(raw: string | null): PrintTextSize {
  if (raw === 'compact' || raw === 'large') return raw
  return 'standard'
}

function parseBoolDefaultTrue(raw: string | null): boolean {
  return raw !== '0'
}

export function parseSetlistPrintMode(query: LocationQuery): SetlistPrintMode {
  return firstQueryString(query, 'mode') === 'booklet' ? 'booklet' : 'floor'
}

export function parseSetlistPrintQuery(query: LocationQuery): SetlistPrintQuery {
  const showRaw = firstQueryString(query, 'show')
  return {
    mode: parseSetlistPrintMode(query),
    instrument: parseInstrumentParam(firstQueryString(query, 'instrument')),
    notation: parseNotationParam(firstQueryString(query, 'notation')),
    display: showRaw === 'lyricsOnly' ? 'lyricsOnly' : 'chordsAndLyrics',
    columns: parseColumnsParam(firstQueryString(query, 'columns')),
    size: parseTextSizeParam(firstQueryString(query, 'size')),
    includeToc: parseBoolDefaultTrue(firstQueryString(query, 'toc')),
    showTiming: parseBoolDefaultTrue(firstQueryString(query, 'timing')),
    showCues: parseBoolDefaultTrue(firstQueryString(query, 'cues')),
    showNotes: parseBoolDefaultTrue(firstQueryString(query, 'notes')),
  }
}

export function parseSinglePrintQuery(query: LocationQuery): SinglePrintQuery {
  const arrangementId = firstQueryString(query, 'arrangement')
  const rawKey = firstQueryString(query, 'key')
  const key = rawKey !== null && isKeyValue(rawKey) ? rawKey : null
  const rawShift = firstQueryString(query, 'shift')
  let shift = 0
  if (rawShift !== null && /^-?\d{1,2}$/.test(rawShift)) {
    const parsed = Number(rawShift)
    if (Number.isInteger(parsed) && parsed >= -11 && parsed <= 11) {
      shift = ((parsed % 12) + 12) % 12
    }
  }
  const rawCapo = firstQueryString(query, 'capo')
  let capo: number | null = null
  if (rawCapo !== null && /^\d{1,2}$/.test(rawCapo)) {
    const parsed = Number(rawCapo)
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 11) capo = parsed
  }
  const showRaw = firstQueryString(query, 'show')
  const display: PrintDisplay = showRaw === 'lyricsOnly' ? 'lyricsOnly' : 'chordsAndLyrics'
  return {
    arrangementId,
    key,
    shift,
    capo,
    instrument: parseInstrumentParam(firstQueryString(query, 'instrument')),
    notation: parseNotationParam(firstQueryString(query, 'notation')),
    display,
    columns: parseColumnsParam(firstQueryString(query, 'columns')),
    size: parseTextSizeParam(firstQueryString(query, 'size')),
  }
}

export function buildSinglePrintQuery(
  state: Readonly<{
    arrangementId: string | null
    key: string | null
    shift: number
    capo: number | null
    instrument: PrintInstrumentOption
    notation?: NotationSystem
    display: PrintDisplay
    columns: PrintColumns
    size: PrintTextSize
  }>,
): Record<string, string> {
  const query: Record<string, string> = {}
  if (state.arrangementId !== null) query.arrangement = state.arrangementId
  if (state.key !== null) query.key = state.key
  if (state.shift !== 0) query.shift = String(((state.shift % 12) + 12) % 12)
  if (state.capo !== null && state.capo > 0) query.capo = String(state.capo)
  query.instrument = state.instrument
  if (state.notation !== undefined && state.notation !== 'english') query.notation = state.notation
  if (state.display !== 'chordsAndLyrics') query.show = state.display
  if (state.columns !== 1) query.columns = String(state.columns)
  if (state.size !== 'standard') query.size = state.size
  return query
}

export function buildSetlistPrintQuery(
  state: Readonly<{
    mode: SetlistPrintMode
    instrument: PrintInstrumentOption
    notation?: NotationSystem
    display: PrintDisplay
    columns: PrintColumns
    size: PrintTextSize
    includeToc: boolean
    showTiming: boolean
    showCues: boolean
    showNotes: boolean
  }>,
): Record<string, string> {
  const query: Record<string, string> = {
    mode: state.mode,
    instrument: state.instrument,
  }
  if (state.notation !== undefined && state.notation !== 'english') query.notation = state.notation
  if (state.mode === 'floor') {
    if (!state.showTiming) query.timing = '0'
    if (!state.showCues) query.cues = '0'
    if (!state.showNotes) query.notes = '0'
  } else {
    if (state.display !== 'chordsAndLyrics') query.show = state.display
    if (state.columns !== 1) query.columns = String(state.columns)
    if (state.size !== 'standard') query.size = state.size
    if (!state.includeToc) query.toc = '0'
  }
  return query
}

export interface PrintLyricsSegmentLike {
  readonly text: string
  readonly mark: unknown
}

export interface PrintLyricsItemLike {
  readonly kind: 'gap' | 'unit'
  readonly text?: string
  readonly segments?: readonly PrintLyricsSegmentLike[]
}

export interface PrintLineLike {
  readonly kind: string
  readonly text?: string
  readonly style?: string
  readonly label?: string | null
  readonly items?: readonly PrintLyricsItemLike[]
  readonly lines?: readonly PrintLineLike[]
}

export interface PrintSectionBlockLike<TLine extends PrintLineLike = PrintLineLike> {
  readonly kind: string | null
  readonly label: string | null
  readonly setup?: boolean
  readonly lines: readonly TLine[]
}

export interface TwoColumnChartSpread<TBlock extends PrintSectionBlockLike> {
  readonly left: readonly TBlock[]
  readonly right: readonly TBlock[]
}

export interface TwoColumnSpreadOptions {
  readonly textSize: PrintTextSize
  readonly hasAlternateTitle?: boolean
  readonly hasCue?: boolean
  readonly hasCopyright?: boolean
}

interface PrintColumnMetrics {
  readonly charsPerLine: number
  readonly chordRowPt: number
  readonly lyricRowPt: number
  readonly cardChromePt: number
  readonly looseChromePt: number
  readonly literalRowPt: number
  readonly spacerPt: number
}

const TWO_COLUMN_METRICS: Readonly<Record<PrintTextSize, PrintColumnMetrics>> = {
  compact: {
    charsPerLine: 44,
    chordRowPt: 24.5,
    lyricRowPt: 13.5,
    cardChromePt: 28,
    looseChromePt: 8,
    literalRowPt: 12,
    spacerPt: 10,
  },
  standard: {
    charsPerLine: 38,
    chordRowPt: 29,
    lyricRowPt: 15.5,
    cardChromePt: 30,
    looseChromePt: 9,
    literalRowPt: 13.5,
    spacerPt: 11,
  },
  large: {
    charsPerLine: 32,
    chordRowPt: 35.5,
    lyricRowPt: 18.5,
    cardChromePt: 33,
    looseChromePt: 10,
    literalRowPt: 15.5,
    spacerPt: 12,
  },
}

// US Letter printable body height = 792pt - 68pt (2 x 12mm margins) = 724pt;
// keep a ~34pt cushion for browser print headers/footers and font metric variance.
const PRINT_PAGE_BODY_PT = 690
const PRINT_BASE_HEADER_PT = 86
const PRINT_ALT_TITLE_PT = 20
const PRINT_CUE_PT = 34
const PRINT_COPYRIGHT_PT = 26

function lyricLineCharsAndMarks(line: PrintLineLike): { chars: number; hasMarks: boolean } {
  let chars = 0
  let hasMarks = false
  for (const item of line.items ?? []) {
    if (item.kind === 'gap') {
      chars += (item.text ?? '').length
    } else {
      for (const seg of item.segments ?? []) {
        let chordLen = 0
        if (seg.mark !== null && seg.mark !== undefined) {
          hasMarks = true
          const markText = (seg.mark as { readonly text?: unknown }).text
          if (typeof markText === 'string') chordLen = markText.length + 1
        }
        chars += Math.max(seg.text.length, chordLen)
      }
    }
  }
  return { chars, hasMarks }
}

function estimatePrintLineHeightPt(line: PrintLineLike, m: PrintColumnMetrics): number {
  if (line.kind === 'lyrics') {
    const { chars, hasMarks } = lyricLineCharsAndMarks(line)
    const wrappedRows = Math.max(1, Math.ceil(Math.max(1, chars) / m.charsPerLine))
    return wrappedRows * (hasMarks ? m.chordRowPt : m.lyricRowPt)
  }
  if (line.kind === 'comment' || line.kind === 'chorusRecall') {
    const wrappedRows = Math.max(
      1,
      Math.ceil(Math.max(1, (line.text ?? '').length) / m.charsPerLine),
    )
    return wrappedRows * m.lyricRowPt
  }
  if (line.kind === 'vocalCue') {
    let cueHeight = m.cardChromePt
    for (const inner of line.lines ?? []) {
      cueHeight += estimatePrintLineHeightPt(inner, m)
    }
    return cueHeight
  }
  if (line.kind === 'literal' || line.kind === 'unreadable') {
    const rows = (line.text ?? '').split('\n').length
    return Math.max(1, rows) * m.literalRowPt
  }
  if (line.kind === 'spacer') {
    return m.spacerPt
  }
  return m.lyricRowPt
}

/**
 * Estimates a section block's rendered vertical height in points inside one column of a
 * 2-column US Letter/A4 chart spread.
 */
export function estimatePrintBlockHeightPt(
  block: PrintSectionBlockLike,
  textSize: PrintTextSize,
): number {
  const m = TWO_COLUMN_METRICS[textSize]
  const hasCard = block.label !== null || block.kind !== null || block.setup === true
  let total = hasCard ? m.cardChromePt : m.looseChromePt
  for (const line of block.lines) {
    total += estimatePrintLineHeightPt(line, m)
  }
  return total
}

function splitHeaderlessStanzas<
  TLine extends PrintLineLike,
  TBlock extends PrintSectionBlockLike<TLine>,
>(blocks: readonly TBlock[]): TBlock[] {
  const result: TBlock[] = []
  for (const block of blocks) {
    if (block.kind !== null || block.label !== null || block.setup === true) {
      result.push(block)
      continue
    }
    const hasSpacer = block.lines.some((line) => line.kind === 'spacer')
    if (!hasSpacer) {
      result.push(block)
      continue
    }
    let current: TLine[] = []
    for (const line of block.lines) {
      if (line.kind === 'spacer') {
        if (current.length > 0) {
          result.push({ ...block, lines: current })
          current = []
        }
      } else {
        current.push(line)
      }
    }
    if (current.length > 0) result.push({ ...block, lines: current })
  }
  return result
}

function findBalancedSplitIndex(
  heights: readonly number[],
  start: number,
  end: number,
): { splitIndex: number; maxHeight: number } {
  const count = end - start
  if (count <= 1) {
    return { splitIndex: end, maxHeight: heights[start] ?? 0 }
  }
  let total = 0
  for (let i = start; i < end; i += 1) total += heights[i] ?? 0

  let bestSplit = start + 1
  let bestMax = Number.POSITIVE_INFINITY
  let leftSum = 0
  for (let split = start + 1; split < end; split += 1) {
    leftSum += heights[split - 1] ?? 0
    const rightSum = total - leftSum
    const maxCol = Math.max(leftSum, rightSum)
    // Prefer slightly taller left column on ties so reading balance feels natural.
    if (maxCol < bestMax || (maxCol === bestMax && leftSum >= rightSum)) {
      bestMax = maxCol
      bestSplit = split
    }
  }
  return { splitIndex: bestSplit, maxHeight: bestMax }
}

/**
 * Packs expanded chart blocks into page-sized 2-column spreads so iOS/macOS Safari and Chromium
 * render true side-by-side 2-column pages via CSS Grid (avoiding WebKit's broken multi-column
 * `column-count` print pagination) with left->right->next-page reading order and intact cards.
 */
export function buildTwoColumnSpreads<
  TLine extends PrintLineLike,
  TBlock extends PrintSectionBlockLike<TLine>,
>(blocks: readonly TBlock[], options: TwoColumnSpreadOptions): TwoColumnChartSpread<TBlock>[] {
  const units = splitHeaderlessStanzas(blocks)
  if (units.length === 0) return []

  const heights = units.map((block) => estimatePrintBlockHeightPt(block, options.textSize))
  const headerPt =
    PRINT_BASE_HEADER_PT +
    (options.hasAlternateTitle ? PRINT_ALT_TITLE_PT : 0) +
    (options.hasCue ? PRINT_CUE_PT : 0)
  const page1BudgetPt = Math.max(320, PRINT_PAGE_BODY_PT - headerPt)
  const nextPageBudgetPt = PRINT_PAGE_BODY_PT - 15
  const footerPt = options.hasCopyright ? PRINT_COPYRIGHT_PT : 0

  const spreads: TwoColumnChartSpread<TBlock>[] = []
  let cursor = 0
  let pageIndex = 0

  while (cursor < units.length) {
    const baseBudget = pageIndex === 0 ? page1BudgetPt : nextPageBudgetPt
    const finalPageBudget = Math.max(240, baseBudget - footerPt)

    // If all remaining blocks fit on this page in a balanced 2-column spread, emit it and finish.
    const balanced = findBalancedSplitIndex(heights, cursor, units.length)
    if (balanced.maxHeight <= finalPageBudget || units.length - cursor === 1) {
      spreads.push({
        left: units.slice(cursor, balanced.splitIndex),
        right: units.slice(balanced.splitIndex),
      })
      break
    }

    // Otherwise pack left column then right column sequentially for this page's height budget.
    const left: TBlock[] = []
    let leftHeight = 0
    while (cursor < units.length) {
      const h = heights[cursor] ?? 0
      if (left.length > 0 && leftHeight + h > baseBudget) break
      const block = units[cursor]
      if (block !== undefined) left.push(block)
      leftHeight += h
      cursor += 1
    }

    const right: TBlock[] = []
    let rightHeight = 0
    while (cursor < units.length) {
      const h = heights[cursor] ?? 0
      if (right.length > 0 && rightHeight + h > baseBudget) break
      const block = units[cursor]
      if (block !== undefined) right.push(block)
      rightHeight += h
      cursor += 1
    }

    spreads.push({ left, right })
    pageIndex += 1
  }

  return spreads
}

/**
 * Rewrites an `https://` URL to Apple's `x-safari-https://` scheme so an iOS/iPadOS Home Screen
 * standalone PWA breaks out of `manifest.scope: "/"` and hands the page directly to Safari.
 * Leaves non-HTTPS URLs untouched (iOS does not register `x-safari-http:`).
 */
export function toIosSafariHref(url: string): string {
  return url.startsWith('https://') ? `x-safari-${url}` : url
}

/**
 * Detects an iOS/iPadOS Home Screen standalone PWA, where Apple WebKit silently ignores
 * `window.print()` without throwing or presenting a print dialog.
 */
export function isIosStandalonePwa(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  if (win === undefined) return false
  const nav = win.navigator as Navigator & { readonly standalone?: boolean }
  const standalone =
    nav.standalone === true ||
    (typeof win.matchMedia === 'function' &&
      (win.matchMedia('(display-mode: standalone)').matches ||
        win.matchMedia('(display-mode: fullscreen)').matches))
  if (!standalone) return false
  const ua = nav.userAgent
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)
}
