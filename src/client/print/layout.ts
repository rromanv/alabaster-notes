import type { LocationQuery } from 'vue-router'

import { documentTitleFor, format, t } from '@/copy/en'
import { formatDuration, isKeyValue } from '@/music/light'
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
  readonly display: PrintDisplay
  readonly columns: PrintColumns
  readonly size: PrintTextSize
}

export interface SetlistPrintQuery {
  readonly mode: SetlistPrintMode
  readonly instrument: PrintInstrumentOption | null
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
  if (state.display !== 'chordsAndLyrics') query.show = state.display
  if (state.columns !== 1) query.columns = String(state.columns)
  if (state.size !== 'standard') query.size = state.size
  return query
}

export function buildSetlistPrintQuery(
  state: Readonly<{
    mode: SetlistPrintMode
    instrument: PrintInstrumentOption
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
