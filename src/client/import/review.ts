import { foldKey } from '@/bootstrap/project'
import type { ImportItem } from '@/db/library/operations'
import { isKeyValue, readHeader, updateDirectives } from '@/music/light'

import { checkEditedChart, convert, type Conversion, type Flag, type Suggestion } from './convert'
import { detectFormat, type ImportFormat } from './detect'
import { stemOf, type ImportExtension } from './read-files'

import { fitUtf16, LIMITS } from '../../shared/limits'

/**
 * Import review (B2 PLAN.md §7.4, §17 AM2). Everything a card shows is read back from the chart
 * text that would be saved, so the preview, the duplicate check and the saved song always agree.
 * An untouched ChordPro chart is saved byte for byte.
 */
export type Choice = 'skip' | 'new' | 'arrangement'

export interface Candidate {
  readonly key: string
  /** Display name (`filename` or `<zip> / <path>`), or null for pasted text. */
  readonly name: string | null
  /** Optional NFC-normalized basename for title/arrangement stems when imported from a ZIP. */
  readonly sourceName?: string
  readonly extension: ImportExtension | null
  readonly original: string
  readonly detected: ImportFormat
  format: ImportFormat
  accepted: Set<'title' | 'artist'>
  /** Text typed in the card's text box; null until the musician actually types (§17 AM13). */
  edited: string | null
  /** The title field; null means "as the chart says". */
  title: string | null
  /** The key field; null means "as the chart says". */
  chartKey: string | null
  choice: Choice
  target: string | null
}

export function candidateFrom(
  key: string,
  name: string | null,
  extension: ImportExtension | null,
  text: string,
  sourceName?: string,
): Candidate {
  const detected = detectFormat(text, extension)
  return {
    key,
    name,
    ...(sourceName === undefined ? {} : { sourceName }),
    extension,
    original: text,
    detected,
    format: detected,
    accepted: new Set(),
    edited: null,
    title: null,
    chartKey: null,
    choice: 'new',
    target: null,
  }
}

export interface Described {
  readonly conversion: Conversion
  /** The chart that would be saved. */
  readonly source: string
  readonly title: string
  readonly key: string | null
  readonly language: string | null
  readonly suggestions: readonly Suggestion[]
  readonly flags: readonly Flag[]
  /** The title field or key field asked for something a directive can't hold. */
  readonly invalidEdit: boolean
}

export function describe(candidate: Candidate, untitled: string): Described {
  const conversion = convert(candidate.original, candidate.format, {
    accepted: candidate.accepted,
    extension: candidate.extension,
  })
  let source = candidate.edited ?? conversion.source
  let invalidEdit = false
  const header = readHeader(source)
  const changes: Parameters<typeof updateDirectives>[1][number][] = []
  // The title field rewrites {title} only when the chart has one; otherwise it names the song.
  if (
    candidate.title !== null &&
    header.title !== null &&
    candidate.title.trim() !== header.title
  ) {
    changes.push({ field: 'title', op: { set: candidate.title.trim() } })
  }
  if (candidate.chartKey !== null && candidate.chartKey.trim() !== (header.key ?? '')) {
    const typed = candidate.chartKey.trim()
    // A key the engine can't read (`H#`) is never written; the card asks for a real one.
    if (typed !== '' && !isKeyValue(typed)) invalidEdit = true
    else changes.push({ field: 'key', op: { set: typed === '' ? null : typed } })
  }
  if (changes.length > 0) {
    const result = updateDirectives(source, changes)
    if (result.ok) source = result.source
    else invalidEdit = true
  }
  const final = readHeader(source)
  const stemSource = candidate.sourceName ?? candidate.name
  const stem = stemSource === null ? '' : stemOf(stemSource)
  const title = final.title ?? candidate.title?.trim() ?? (stem !== '' ? stem : untitled)
  return {
    conversion,
    source,
    title: title === '' ? untitled : title,
    key: final.key,
    language: final.language,
    // Suggestions and flags point at lines of the file as read; once the text is edited they no
    // longer match it, so they are not shown.
    suggestions: candidate.edited === null ? conversion.suggestions : [],
    flags:
      candidate.edited === null
        ? conversion.flags
        : // Edited text is checked again for what still applies to it, with its own line numbers.
          [
            ...(final.title === null && (candidate.title ?? '').trim() === ''
              ? [{ line: 1, code: 'checkTitle' as const }]
              : []),
            ...checkEditedChart(source),
          ],
    invalidEdit,
  }
}

// Duplicates ------------------------------------------------------------------------------------

/** Title match key: folded, punctuation removed, spaces collapsed. */
export function titleKey(title: string): string {
  return foldKey(title.normalize('NFC'))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export interface LibraryTitles {
  readonly id: string
  readonly title: string
  readonly alternateTitle: string | null
}

export interface DuplicateIndex {
  /** Song ids by title key (title and alternate title; archived songs included). */
  readonly byTitle: ReadonlyMap<string, readonly string[]>
  /** Arrangement sources by length, for exact-chart matches. */
  readonly sourcesByLength: ReadonlyMap<number, readonly { songId: string; source: string }[]>
}

export function duplicateIndex(
  songs: readonly LibraryTitles[],
  arrangements: readonly { songId: string; source: string }[],
): DuplicateIndex {
  const byTitle = new Map<string, string[]>()
  for (const song of songs) {
    for (const title of [song.title, song.alternateTitle]) {
      if (title === null) continue
      const key = titleKey(title)
      if (key === '') continue
      const ids = byTitle.get(key) ?? []
      if (!ids.includes(song.id)) ids.push(song.id)
      byTitle.set(key, ids)
    }
  }
  const sourcesByLength = new Map<number, { songId: string; source: string }[]>()
  for (const arrangement of arrangements) {
    const list = sourcesByLength.get(arrangement.source.length) ?? []
    list.push(arrangement)
    sourcesByLength.set(arrangement.source.length, list)
  }
  return { byTitle, sourcesByLength }
}

export interface Duplicates {
  /** Songs that already hold exactly this chart. */
  readonly sameChart: readonly string[]
  /** Songs with the same title (library), and other cards in this import with the same title. */
  readonly sameTitle: readonly string[]
  readonly sameTitleInImport: readonly string[]
}

export function findDuplicates(
  described: Described,
  index: DuplicateIndex,
  others: readonly { key: string; title: string }[],
  ownKey: string,
): Duplicates {
  const sameChart = [
    ...new Set(
      (index.sourcesByLength.get(described.source.length) ?? [])
        .filter((entry) => entry.source === described.source)
        .map((entry) => entry.songId),
    ),
  ]
  const key = titleKey(described.title)
  return {
    sameChart,
    sameTitle: [...(index.byTitle.get(key) ?? [])],
    sameTitleInImport: others
      .filter((other) => other.key !== ownKey && titleKey(other.title) === key)
      .map((other) => other.key),
  }
}

/** Default choice (B2 PLAN.md §13 D2): the same chart is skipped; the same title is a new song. */
export function defaultChoice(duplicates: Duplicates): Choice {
  return duplicates.sameChart.length > 0 ? 'skip' : 'new'
}

// Commit plan -----------------------------------------------------------------------------------

export interface PlanNames {
  readonly original: string
  readonly imported: string
}

export function importItem(
  candidate: Candidate,
  described: Described,
  names: PlanNames,
): ImportItem | null {
  if (candidate.choice === 'skip') return null
  if (candidate.choice === 'arrangement') {
    if (candidate.target === null) return null
    const stemSource = candidate.sourceName ?? candidate.name
    const stem = stemSource === null ? '' : stemOf(stemSource)
    const name = fitUtf16(stem === '' ? names.imported : stem, LIMITS.arrangementName)
    return { kind: 'arrangement', songId: candidate.target, name, source: described.source }
  }
  return {
    kind: 'song',
    fields: {
      title: fitUtf16(described.title, LIMITS.title),
      alternateTitle: null,
      language: described.language?.slice(0, 35) ?? null,
      notes: null,
      sourceReference: null,
    },
    arrangementName: names.original,
    source: described.source,
  }
}
