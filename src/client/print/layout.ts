import type { LocationQuery } from 'vue-router'

import { documentTitleFor, format, t } from '@/copy/en'
import { formatDuration, isKeyValue } from '@/music/light'
import type { SetlistDurationSummary } from '@/setlists/duration'

export type PrintTextSize = 'compact' | 'standard' | 'large'
export type PrintColumns = 1 | 2
export type PrintDisplay = 'chordsAndLyrics' | 'lyricsOnly'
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
  readonly capo: number | null
  readonly display: PrintDisplay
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

export function parseSetlistPrintMode(query: LocationQuery): SetlistPrintMode {
  return firstQueryString(query, 'mode') === 'booklet' ? 'booklet' : 'floor'
}

export function parseSinglePrintQuery(query: LocationQuery): SinglePrintQuery {
  const arrangementId = firstQueryString(query, 'arrangement')
  const rawKey = firstQueryString(query, 'key')
  const key = rawKey !== null && isKeyValue(rawKey) ? rawKey : null
  const rawCapo = firstQueryString(query, 'capo')
  let capo: number | null = null
  if (rawCapo !== null && /^\d{1,2}$/.test(rawCapo)) {
    const parsed = Number(rawCapo)
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 11) capo = parsed
  }
  const showRaw = firstQueryString(query, 'show')
  const display: PrintDisplay = showRaw === 'lyricsOnly' ? 'lyricsOnly' : 'chordsAndLyrics'
  return { arrangementId, key, capo, display }
}
