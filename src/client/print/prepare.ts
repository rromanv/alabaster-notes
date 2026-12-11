import type { ResolvedSetlistEntry } from '@/db/library/live'
import type { ArrangementRecord, SongRecord } from '@/db/records'
import {
  formatKey,
  formatKeyInNotation,
  layoutChart,
  parseChart,
  planTransposition,
  shapeKey as shapeKeyOf,
  type ChartLayout,
  type ChartNotice,
  type NotationSystem,
  type ParsedChart,
} from '@/music'
import { formatDuration, parseDurationSeconds, parseTempoBpm } from '@/music/light'
import {
  keysForMode,
  resolvePerformanceDisplay,
  supportsCapoFor,
  type InstrumentId,
  type ResolvedPerformanceDisplay,
} from '@/performance/key-state'
import { summarizeSetlistDuration, type SetlistDurationSummary } from '@/setlists/duration'
import { missingArrangementName } from '@/setlists/use-setlists'

import type { FloorSheetRow, PrintDisplay } from './layout'

export interface ChartParseCache {
  parse(arrangement: Pick<ArrangementRecord, 'id' | 'source'>): ParsedChart
}

/** Caches parsed charts by arrangement ID and source text so print control toggles stay instant. */
export function createChartParseCache(): ChartParseCache {
  const map = new Map<string, ParsedChart>()
  return {
    parse(arrangement) {
      const cacheKey = `${arrangement.id}\0${arrangement.source}`
      const hit = map.get(cacheKey)
      if (hit !== undefined) return hit
      const parsed = parseChart(arrangement.source)
      map.set(cacheKey, parsed)
      return parsed
    },
  }
}

export interface PrintableChartMeta {
  readonly title: string
  readonly alternateTitle: string | null
  readonly credits: string | null
  readonly arrangementName: string | null
  /** Canonical English sounding key (used for `<NativeSelect>` and URL `key` query param). */
  readonly soundingKeyLabel: string | null
  /** Display-formatted sounding key in the active print notation (for printed sheet badges). */
  readonly soundingKeyDisplay: string | null
  readonly openingKeyLabel: string | null
  readonly effectiveCapo: number
  readonly capoApplicable: boolean
  /** Canonical English guitar shape key. */
  readonly shapeKeyLabel: string | null
  /** Display-formatted guitar shape key in the active print notation. */
  readonly shapeKeyDisplay: string | null
  readonly tempo: string | null
  readonly tempoIsBpm: boolean
  readonly time: string | null
  readonly durationLabel: string | null
  readonly copyright: string | null
  readonly notices: readonly ChartNotice[]
  readonly capoHint: number | null
}

export interface PreparedSingleChart extends PrintableChartMeta {
  readonly availableKeys: readonly string[]
  readonly soundingSemitones: number
  readonly layout: ChartLayout
}

export interface SingleChartPrintInput {
  readonly song: Pick<SongRecord, 'title' | 'alternateTitle'>
  readonly arrangement: ArrangementRecord
  readonly showArrangementName: boolean
  readonly instrument: InstrumentId
  readonly notation?: NotationSystem
  readonly sessionKey: string | null | undefined
  readonly sessionSemitones: number
  readonly sessionCapo: number | null
  readonly display: PrintDisplay
  readonly cache?: ChartParseCache
}

export interface BookletChartPage extends PrintableChartMeta {
  readonly entryId: string
  readonly position: number
  readonly totalEntries: number
  readonly status: 'ok' | 'archived'
  readonly cue: string | null
  readonly layout: ChartLayout
}

export interface PreparedSetlistBooklet {
  readonly tocRows: readonly FloorSheetRow[]
  readonly chartPages: readonly BookletChartPage[]
  readonly durationSummary: SetlistDurationSummary
  readonly missingCount: number
}

export interface SetlistBookletOptions {
  readonly instrument: InstrumentId
  readonly notation?: NotationSystem
  readonly display: PrintDisplay
  readonly fallbackArrangementName: string
  readonly cache?: ChartParseCache
}

function joinUniqueCredits(
  artists: readonly string[],
  composers: readonly string[],
  lyricists: readonly string[],
): string | null {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of [artists, composers, lyricists]) {
    for (const raw of list) {
      const trimmed = raw.trim()
      if (trimmed.length === 0) continue
      const key = trimmed.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(trimmed)
    }
  }
  return out.length > 0 ? out.join(' · ') : null
}

function extractTimingAndDuration(parsed: ParsedChart): {
  readonly tempo: string | null
  readonly tempoIsBpm: boolean
  readonly time: string | null
  readonly durationLabel: string | null
} {
  const rawTempo = parsed.metadata.tempo?.trim() || null
  const parsedBpm = parsed.metadata.tempoBpm ?? parseTempoBpm(rawTempo)
  const tempo = parsedBpm !== null ? String(parsedBpm) : rawTempo
  const tempoIsBpm = parsedBpm !== null
  const time = parsed.metadata.time?.trim() || null
  const firstDuration = parsed.metadata.duration[0] ?? null
  const seconds = parseDurationSeconds(firstDuration)
  const durationLabel = seconds !== null ? formatDuration(seconds) : null
  return { tempo, tempoIsBpm, time, durationLabel }
}

function entryDisplayTitle(item: ResolvedSetlistEntry, fallbackArrangementName: string): string {
  return (
    item.song?.title ??
    item.entry.songTitle ??
    missingArrangementName(item, fallbackArrangementName)
  )
}

interface ResolvedEntryMeta {
  readonly row: FloorSheetRow
  readonly parsed: ParsedChart | null
  readonly resolved: ResolvedPerformanceDisplay | null
}

/**
 * Single canonical key, capo, timing, and duration resolver shared by both Stage Floor Sheet
 * and Setlist Chart Booklet so displayed metadata can never diverge between views.
 */
function resolveEntryPrintMeta(
  item: ResolvedSetlistEntry,
  position: number,
  instrument: InstrumentId,
  notation: NotationSystem,
  display: PrintDisplay,
  fallbackArrangementName: string,
  cache: ChartParseCache,
): ResolvedEntryMeta {
  const title = entryDisplayTitle(item, fallbackArrangementName)
  const rawArrangementName = item.arrangement?.name ?? item.entry.arrangementName ?? null
  const arrangementName =
    item.status === 'missing' || item.siblings.length > 1 ? rawArrangementName : null
  const cue = item.entry.notes?.trim() || null

  if (item.status === 'missing' || item.arrangement === null) {
    return {
      row: {
        position,
        entryId: item.entry.id,
        title,
        arrangementName,
        status: 'missing',
        effectiveKey: null,
        effectiveCapo: 0,
        shapeKey: null,
        tempo: null,
        tempoIsBpm: false,
        time: null,
        durationLabel: null,
        cue,
      },
      parsed: null,
      resolved: null,
    }
  }

  const parsed = cache.parse(item.arrangement)
  const resolved = resolvePerformanceDisplay({
    parsed,
    instrument,
    entryKeyOverride: item.entry.keyOverride,
    entryCapoOverride: item.entry.capoOverride,
    sessionKey: undefined,
    sessionSemitones: 0,
    sessionCapo: null,
    display,
  })
  const plan = planTransposition(parsed.keyEvents, resolved.options.transpose)
  const sounding = plan.target(plan.opening)
  const shape = resolved.effectiveCapo > 0 ? shapeKeyOf(sounding, resolved.effectiveCapo) : null
  const timing = extractTimingAndDuration(parsed)

  return {
    row: {
      position,
      entryId: item.entry.id,
      title,
      arrangementName,
      status: item.status,
      effectiveKey: sounding === null ? null : formatKeyInNotation(sounding, notation),
      effectiveCapo: resolved.effectiveCapo,
      shapeKey: shape === null ? null : formatKeyInNotation(shape, notation),
      tempo: timing.tempo,
      tempoIsBpm: timing.tempoIsBpm,
      time: timing.time,
      durationLabel: timing.durationLabel,
      cue,
    },
    parsed,
    resolved,
  }
}

/** Prepares a Single Transposed Chart without mutating canonical arrangement records. */
export function prepareSingleChartPrint(input: SingleChartPrintInput): PreparedSingleChart {
  const cache = input.cache ?? createChartParseCache()
  const notation: NotationSystem = input.notation ?? 'english'
  const parsed = cache.parse(input.arrangement)
  const resolved = resolvePerformanceDisplay({
    parsed,
    instrument: input.instrument,
    entryKeyOverride: null,
    entryCapoOverride: null,
    sessionKey: input.sessionKey,
    sessionSemitones: input.sessionSemitones,
    sessionCapo: input.sessionCapo,
    display: input.display,
  })
  const layout = layoutChart(parsed, { ...resolved.options, notation })
  const timing = extractTimingAndDuration(parsed)
  const credits = joinUniqueCredits(
    parsed.metadata.artist,
    parsed.metadata.composer,
    parsed.metadata.lyricist,
  )
  const copyright =
    parsed.metadata.copyright
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join(' · ') || null

  return {
    title: input.song.title,
    alternateTitle: input.song.alternateTitle?.trim() || null,
    credits,
    arrangementName: input.showArrangementName ? input.arrangement.name : null,
    soundingKeyLabel: layout.soundingKey === null ? null : formatKey(layout.soundingKey),
    soundingKeyDisplay:
      layout.soundingKey === null ? null : formatKeyInNotation(layout.soundingKey, notation),
    openingKeyLabel: resolved.openingKeyLabel,
    effectiveCapo: layout.capo,
    capoApplicable: supportsCapoFor(input.instrument),
    shapeKeyLabel: layout.shapeKey === null ? null : formatKey(layout.shapeKey),
    shapeKeyDisplay:
      layout.shapeKey === null ? null : formatKeyInNotation(layout.shapeKey, notation),
    tempo: timing.tempo,
    tempoIsBpm: timing.tempoIsBpm,
    time: timing.time,
    durationLabel: timing.durationLabel,
    copyright,
    notices: layout.notices,
    capoHint: layout.capoHint,
    availableKeys: keysForMode(resolved.openingKey?.mode ?? null),
    soundingSemitones: resolved.soundingSemitones,
    layout,
  }
}

/** Prepares ordered Stage Floor Sheet rows using the canonical key/capo resolution path. */
export function prepareSetlistFloorRows(
  entries: readonly ResolvedSetlistEntry[],
  instrument: InstrumentId,
  fallbackArrangementName: string,
  cache: ChartParseCache = createChartParseCache(),
  notation: NotationSystem = 'english',
): readonly FloorSheetRow[] {
  return entries.map(
    (item, index) =>
      resolveEntryPrintMeta(
        item,
        index + 1,
        instrument,
        notation,
        'chordsAndLyrics',
        fallbackArrangementName,
        cache,
      ).row,
  )
}

/** Prepares Setlist Chart Booklet (TOC rows + one transposed chart per printable entry). */
export function prepareSetlistBooklet(
  entries: readonly ResolvedSetlistEntry[],
  options: SetlistBookletOptions,
): PreparedSetlistBooklet {
  const cache = options.cache ?? createChartParseCache()
  const notation: NotationSystem = options.notation ?? 'english'
  const tocRows: FloorSheetRow[] = []
  const chartPages: BookletChartPage[] = []
  const capoApplicable = supportsCapoFor(options.instrument)
  let missingCount = 0

  for (let index = 0; index < entries.length; index += 1) {
    const item = entries[index]
    if (item === undefined) continue
    const position = index + 1
    const meta = resolveEntryPrintMeta(
      item,
      position,
      options.instrument,
      notation,
      options.display,
      options.fallbackArrangementName,
      cache,
    )
    tocRows.push(meta.row)

    if (item.status === 'missing' || meta.parsed === null || meta.resolved === null) {
      missingCount += 1
      continue
    }

    const layout = layoutChart(meta.parsed, { ...meta.resolved.options, notation })
    const credits = joinUniqueCredits(
      meta.parsed.metadata.artist,
      meta.parsed.metadata.composer,
      meta.parsed.metadata.lyricist,
    )
    const copyright =
      meta.parsed.metadata.copyright
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join(' · ') || null

    chartPages.push({
      entryId: item.entry.id,
      position,
      totalEntries: entries.length,
      status: item.status,
      title: meta.row.title,
      alternateTitle: item.song?.alternateTitle?.trim() || null,
      credits,
      arrangementName: meta.row.arrangementName,
      soundingKeyLabel: layout.soundingKey === null ? null : formatKey(layout.soundingKey),
      soundingKeyDisplay:
        layout.soundingKey === null ? null : formatKeyInNotation(layout.soundingKey, notation),
      openingKeyLabel: meta.resolved.openingKeyLabel,
      effectiveCapo: layout.capo,
      capoApplicable,
      shapeKeyLabel: layout.shapeKey === null ? null : formatKey(layout.shapeKey),
      shapeKeyDisplay:
        layout.shapeKey === null ? null : formatKeyInNotation(layout.shapeKey, notation),
      tempo: meta.row.tempo,
      tempoIsBpm: meta.row.tempoIsBpm,
      time: meta.row.time,
      durationLabel: meta.row.durationLabel,
      copyright,
      notices: layout.notices,
      capoHint: layout.capoHint,
      cue: meta.row.cue,
      layout,
    })
  }

  return {
    tocRows,
    chartPages,
    durationSummary: summarizeSetlistDuration(entries),
    missingCount,
  }
}
