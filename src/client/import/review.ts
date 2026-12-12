import { titleKey } from '@/bootstrap/project'
import { utf8Bytes } from '@/bootstrap/snapshot'
import type { ExpectedStoredCount, ImportItem } from '@/db/library/operations'
import { sanitizeFilename } from '@/export/filename'
import { isKeyValue, readHeader, updateDirectives, type DirectiveChange } from '@/music/light'

import { normalizeArrangementKey } from '../../shared/charts-manifest'
import { MAX_BODY_BYTES } from '../../shared/entities'
import { fitUtf16, LIMITS } from '../../shared/limits'

import { checkEditedChart, convert, type Conversion, type Flag, type Suggestion } from './convert'
import { detectFormat, type ImportFormat } from './detect'
import { stemOf, type ImportExtension } from './read-files'

/**
 * Import review (B2 PLAN.md §7.4, §17 AM2; v0.5.0 multi-arrangement round-trip).
 * Everything a card shows is read back from the chart text that would be saved, so the preview,
 * the duplicate check and the saved song always agree. An untouched ChordPro chart is saved byte
 * for byte.
 */
export type Choice = 'skip' | 'new' | 'arrangement'

export type ArrangementTarget =
  | { readonly kind: 'song'; readonly songId: string }
  | { readonly kind: 'candidate'; readonly candidateKey: string }

export function serializeTarget(target: ArrangementTarget | null): string {
  if (target === null) return ''
  return target.kind === 'song' ? `song:${target.songId}` : `candidate:${target.candidateKey}`
}

export function parseTarget(value: string): ArrangementTarget | null {
  if (value.startsWith('song:')) {
    const songId = value.slice(5)
    return songId === '' ? null : { kind: 'song', songId }
  }
  if (value.startsWith('candidate:')) {
    const candidateKey = value.slice(10)
    return candidateKey === '' ? null : { kind: 'candidate', candidateKey }
  }
  return null
}

export interface Candidate {
  readonly key: string
  /** Display name (`filename` or `<zip> / <path>`), or null for pasted text. */
  readonly name: string | null
  /** Optional NFC-normalized basename for title/arrangement stems when imported from a ZIP. */
  readonly sourceName?: string
  /** Per-read-call & per-archive song group key from valid `charts.json`. */
  readonly groupKey?: string
  /** Exact arrangement name suggested by `charts.json`. */
  readonly suggestedArrangementName?: string
  /** Exact library song title suggested by `charts.json` (used without rewriting `{title}`). */
  readonly songTitleHint?: string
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
  /** User-typed arrangement name; null means "derived default". */
  arrangementName: string | null
  /** Deduplicated 1-based lines flagged during local OCR before user edits (G1 IMP-06). */
  readonly ocrFlags?: readonly Flag[]
  choice: Choice
  target: ArrangementTarget | null
}

export interface CandidateHints {
  readonly sourceName?: string
  readonly groupKey?: string
  readonly suggestedArrangementName?: string
  readonly songTitleHint?: string
  readonly ocrFlags?: readonly Flag[]
}

export function candidateFrom(
  key: string,
  name: string | null,
  extension: ImportExtension | null,
  text: string,
  hints?: string | CandidateHints,
): Candidate {
  const detected = detectFormat(text, extension)
  const resolved: CandidateHints = typeof hints === 'string' ? { sourceName: hints } : (hints ?? {})
  return {
    key,
    name,
    ...(resolved.sourceName === undefined ? {} : { sourceName: resolved.sourceName }),
    ...(resolved.groupKey === undefined ? {} : { groupKey: resolved.groupKey }),
    ...(resolved.suggestedArrangementName === undefined
      ? {}
      : { suggestedArrangementName: resolved.suggestedArrangementName }),
    ...(resolved.songTitleHint === undefined ? {} : { songTitleHint: resolved.songTitleHint }),
    ...(resolved.ocrFlags === undefined || resolved.ocrFlags.length === 0
      ? {}
      : { ocrFlags: resolved.ocrFlags }),
    extension,
    original: text,
    detected,
    format: detected,
    accepted: new Set(),
    edited: null,
    title: null,
    chartKey: null,
    arrangementName: null,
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
  /** A typed title or key couldn't be written into the chart cleanly (shown on the card). */
  readonly invalidEdit: boolean
  /** Source exceeds `LIMITS.chartSource` (60,000 chars) or serialized body exceeds `MAX_BODY_BYTES` (AM6). */
  readonly tooLarge: boolean
}

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000000'
const MAX_SAMPLE_CREATED_AT = 9_999_999_999_999

export function arrangementBodyFits(name: string, source: string): boolean {
  if (source.length > LIMITS.chartSource) return false
  const bytes = utf8Bytes(
    JSON.stringify({
      songId: SAMPLE_UUID,
      name,
      source,
      createdAt: MAX_SAMPLE_CREATED_AT,
    }),
  )
  return bytes <= MAX_BODY_BYTES
}

/** Strips `<title> - ` prefix from a filename stem when it matches any candidate title (NFC, case-insensitive). */
function stripTitlePrefix(stem: string, titles: readonly (string | null | undefined)[]): string {
  const cleanStem = stem.normalize('NFC').trim()
  if (cleanStem === '') return ''
  // Check titles in caller priority order (targetTitle first), walking every ` - ` boundary
  // advancing by +1 so overlapping ` - - ` separators and Unicode case-folding length changes
  // (e.g. `İ` <-> `i\u0307`) are all handled cleanly.
  for (const rawTitle of titles) {
    const trimmed = rawTitle?.normalize('NFC').trim() ?? ''
    if (trimmed === '') continue
    const variants = [trimmed, sanitizeFilename(trimmed, '')].filter((v) => v !== '')
    for (const variant of variants) {
      const normalizedVariant = variant.toLocaleLowerCase('en')
      let pos = cleanStem.indexOf(' - ')
      while (pos !== -1) {
        if (cleanStem.slice(0, pos).toLocaleLowerCase('en') === normalizedVariant) {
          const rest = cleanStem.slice(pos + 3).trim()
          if (rest !== '') return rest
        }
        pos = cleanStem.indexOf(' - ', pos + 1)
      }
    }
  }
  return cleanStem
}

/** Default arrangement name before any explicit user edit. */
export function defaultArrangementNameOf(
  candidate: Candidate,
  described: Described,
  names: PlanNames,
  targetTitle?: string | null,
): string {
  if (
    candidate.suggestedArrangementName !== undefined &&
    candidate.suggestedArrangementName.trim() !== ''
  ) {
    return fitUtf16(candidate.suggestedArrangementName.trim(), LIMITS.arrangementName)
  }
  if (candidate.choice === 'new') {
    return fitUtf16(names.original, LIMITS.arrangementName)
  }
  const stemSource = candidate.sourceName ?? candidate.name
  const rawStem = stemSource === null ? '' : stemOf(stemSource)
  const stripped = stripTitlePrefix(rawStem, [
    targetTitle,
    described.title,
    candidate.songTitleHint,
  ])
  return fitUtf16(stripped === '' ? names.imported : stripped, LIMITS.arrangementName)
}

/** Resolved arrangement name that will actually be saved. */
export function effectiveArrangementNameOf(
  candidate: Candidate,
  described: Described,
  names: PlanNames,
  targetTitle?: string | null,
): string {
  const typed = candidate.arrangementName?.trim() ?? ''
  if (typed !== '') return fitUtf16(typed, LIMITS.arrangementName)
  return defaultArrangementNameOf(candidate, described, names, targetTitle)
}

/**
 * Computes the chart that would be saved, and reads everything the card displays back from it.
 *
 * When a chart has no `{title}` directive and the musician hasn't typed in the text box, a title
 * typed in the Title field names the song without touching the chart text — so an untouched
 * ChordPro file stays byte for byte (§17 AM13). Once there is a `{title}`, or the chart was
 * edited, the Title field updates the directive in the chart.
 */
export function describe(
  candidate: Candidate,
  untitled: string,
  resolvedArrangementName?: string,
): Described {
  const isChartsManifestEntry =
    candidate.groupKey !== undefined ||
    candidate.suggestedArrangementName !== undefined ||
    candidate.songTitleHint !== undefined
  const conversion = convert(candidate.original, candidate.format, {
    accepted: candidate.accepted,
    extension: candidate.extension,
    skipEntityCleanup: isChartsManifestEntry,
  })
  let source = candidate.edited ?? conversion.source
  let invalidEdit = false
  const header = readHeader(source)
  const changes: DirectiveChange[] = []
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
  const originalTitle = readHeader(candidate.original).title
  const stemSource = candidate.sourceName ?? candidate.name
  const stem = stemSource === null ? '' : stemOf(stemSource)

  // Preserve manifest library songTitleHint across chord/lyric edits unless `{title}` itself changed (AM7).
  const keepTitleHint =
    candidate.songTitleHint !== undefined &&
    candidate.title === null &&
    (candidate.edited === null || final.title === originalTitle)
  const title =
    (keepTitleHint ? candidate.songTitleHint : undefined) ??
    final.title ??
    candidate.title?.trim() ??
    (stem !== '' ? stem : untitled)

  const checkName =
    resolvedArrangementName ??
    candidate.arrangementName?.trim() ??
    candidate.suggestedArrangementName?.trim() ??
    'Original'
  const tooLarge = !arrangementBodyFits(
    fitUtf16(checkName === '' ? 'Original' : checkName, LIMITS.arrangementName),
    source,
  )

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
        ? [...conversion.flags, ...(candidate.ocrFlags ?? [])]
        : // Edited text is checked again for what still applies to it, with its own line numbers.
          [
            ...(final.title === null && (candidate.title ?? '').trim() === ''
              ? [{ line: 1, code: 'checkTitle' as const }]
              : []),
            ...checkEditedChart(source),
          ],
    invalidEdit,
    tooLarge,
  }
}

// Duplicate detection (IMP-03, B2 PLAN.md §7.4) -------------------------------------------------

export { titleKey }

export interface StoredArrangementSummary {
  readonly songId: string
  readonly name?: string
  readonly source: string
}

export interface DuplicateIndex {
  /** Folded title (primary or alternate) → song IDs. */
  readonly byTitle: ReadonlyMap<string, readonly string[]>
  /** Song ID → primary folded title. */
  readonly titleBySongId: ReadonlyMap<string, string>
  /** Chart length → stored arrangements of that length (exact check only compares equal lengths). */
  readonly sourcesByLength: ReadonlyMap<
    number,
    readonly {
      readonly songId: string
      readonly arrangementName: string
      readonly source: string
    }[]
  >
  /** Song ID → all live arrangements stored on that song. */
  readonly arrangementsBySongId: ReadonlyMap<
    string,
    readonly { readonly arrangementName: string; readonly source: string }[]
  >
}

export function duplicateIndex(
  songs: readonly { id: string; title: string; alternateTitle: string | null }[],
  arrangements: readonly StoredArrangementSummary[],
): DuplicateIndex {
  const byTitle = new Map<string, string[]>()
  const titleBySongId = new Map<string, string>()
  for (const song of songs) {
    titleBySongId.set(song.id, titleKey(song.title))
    for (const title of [song.title, song.alternateTitle]) {
      if (title === null) continue
      const key = titleKey(title)
      if (key === '') continue
      const ids = byTitle.get(key) ?? []
      if (!ids.includes(song.id)) ids.push(song.id)
      byTitle.set(key, ids)
    }
  }
  const sourcesByLength = new Map<
    number,
    { songId: string; arrangementName: string; source: string }[]
  >()
  const arrangementsBySongId = new Map<string, { arrangementName: string; source: string }[]>()
  for (const arrangement of arrangements) {
    const arrangementName = arrangement.name ?? ''
    const list = sourcesByLength.get(arrangement.source.length) ?? []
    list.push({ songId: arrangement.songId, arrangementName, source: arrangement.source })
    sourcesByLength.set(arrangement.source.length, list)

    const bySong = arrangementsBySongId.get(arrangement.songId) ?? []
    bySong.push({ arrangementName, source: arrangement.source })
    arrangementsBySongId.set(arrangement.songId, bySong)
  }
  return { byTitle, titleBySongId, sourcesByLength, arrangementsBySongId }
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

// Manifest group default resolution (v0.5.0 AM1, AM2, AM4) --------------------------------------

export interface GroupMemberInput {
  readonly candidate: Candidate
  readonly described: Described
  readonly duplicates: Duplicates
}

/** Evidence-only record of a skipped member removed via Remove Skipped (Sol B1 / Opus B1). */
export interface RemovedGroupEvidence {
  readonly source: string
  readonly suggestedArrangementName?: string
  readonly songTitleHint?: string
}

export interface GroupMemberDefault {
  readonly choice: Choice
  readonly target: ArrangementTarget | null
  /** Populated for auto-linked songbook arrangements for transaction-level recheck (AM1/AM2). */
  readonly expectedCounts?: readonly ExpectedStoredCount[]
  readonly expectedMatchSources?: readonly string[]
  readonly expectedUnmatchedSources?: readonly string[]
  readonly expectedTitleKey?: string
}

export type GroupMatchKind = 'none' | 'unique' | 'ambiguous'

export interface ResolvedGroupDefaults {
  readonly matchKind: GroupMatchKind
  readonly matchedSongId: string | null
  readonly defaultsByKey: ReadonlyMap<string, GroupMemberDefault>
}

/**
 * Resolves defaults for one `charts.json` manifest group (AM1, AM2):
 * - `unique`: all exact-chart hits across active + removed evidence members point to one live song
 *   `S` present in `liveSongIds` whose primary/alternate titles include the group's normalized
 *   title. Uses `(normalizedManifestArrangementName, source)` multiset accounting on `S` so
 *   identical-byte siblings (e.g. `Original` + `Original (copy)`) don't silently skip a missing
 *   arrangement.
 * - `none`: zero exact-chart hits across the group. The first active card in manifest order
 *   defaults to `'new'` and remaining cards default to `{ kind: 'candidate', candidateKey: parent.key }`.
 * - `ambiguous`: hits span multiple songs, a non-live song, or a title-mismatched song. Falls back
 *   to conservative per-card `sameChart -> skip` / `'new'` with zero automatic linking.
 */
export function resolveGroupDefaults(
  members: readonly GroupMemberInput[],
  index: DuplicateIndex,
  liveSongIds: ReadonlySet<string>,
  removedEvidence: readonly RemovedGroupEvidence[] = [],
): ResolvedGroupDefaults {
  const defaultsByKey = new Map<string, GroupMemberDefault>()
  const firstMember = members[0]
  if (firstMember === undefined) {
    return { matchKind: 'none', matchedSongId: null, defaultsByKey }
  }

  const allMatchedSongs = new Set<string>()
  const matchedSourcesSet = new Set<string>()
  const unmatchedSourcesSet = new Set<string>()
  for (const member of members) {
    if (member.duplicates.sameChart.length > 0) {
      matchedSourcesSet.add(member.described.source)
      unmatchedSourcesSet.delete(member.described.source)
    } else if (!matchedSourcesSet.has(member.described.source)) {
      unmatchedSourcesSet.add(member.described.source)
    }
    for (const songId of member.duplicates.sameChart) {
      allMatchedSongs.add(songId)
    }
  }
  for (const ev of removedEvidence) {
    const hits = (index.sourcesByLength.get(ev.source.length) ?? []).filter(
      (entry) => entry.source === ev.source,
    )
    if (hits.length > 0) {
      matchedSourcesSet.add(ev.source)
      unmatchedSourcesSet.delete(ev.source)
    } else if (!matchedSourcesSet.has(ev.source)) {
      unmatchedSourcesSet.add(ev.source)
    }
    for (const hit of hits) allMatchedSongs.add(hit.songId)
  }

  // Case 1: No exact-chart match in songbook -> in-batch parent + child linking (AM1).
  if (allMatchedSongs.size === 0) {
    defaultsByKey.set(firstMember.candidate.key, { choice: 'new', target: null })
    for (let i = 1; i < members.length; i++) {
      const child = members[i]
      if (child === undefined) continue
      defaultsByKey.set(child.candidate.key, {
        choice: 'arrangement',
        target: { kind: 'candidate', candidateKey: firstMember.candidate.key },
      })
    }
    return { matchKind: 'none', matchedSongId: null, defaultsByKey }
  }

  // Case 2: Check for one unambiguous live songbook match with matching title (AM1).
  const [onlyMatchedSongId] = allMatchedSongs
  const candidateSongId =
    allMatchedSongs.size === 1 && onlyMatchedSongId !== undefined ? onlyMatchedSongId : null
  const groupTitle =
    firstMember.candidate.songTitleHint ??
    removedEvidence[0]?.songTitleHint ??
    firstMember.described.title
  const groupTitleKey = titleKey(groupTitle)
  const titleSongs = new Set(index.byTitle.get(groupTitleKey) ?? [])
  const isUniqueTitleMatch =
    candidateSongId !== null &&
    liveSongIds.has(candidateSongId) &&
    (index.titleBySongId.get(candidateSongId) === groupTitleKey || titleSongs.has(candidateSongId))

  if (!isUniqueTitleMatch) {
    // Case 3: Ambiguous or title-mismatched -> conservative per-card Skip / New (AM1).
    for (const member of members) {
      defaultsByKey.set(member.candidate.key, {
        choice: defaultChoice(member.duplicates),
        target: null,
      })
    }
    return { matchKind: 'ambiguous', matchedSongId: null, defaultsByKey }
  }

  // Unique match `S`: build multiset of stored (normalizedArrangementName, source) pairs on `S`.
  const storedArrangements = index.arrangementsBySongId.get(candidateSongId) ?? []
  const pairKey = (arrangementKey: string, source: string) =>
    `${arrangementKey.length}:${arrangementKey}:${source}`

  const storedCounts = new Map<string, number>()
  for (const arr of storedArrangements) {
    const key = pairKey(normalizeArrangementKey(arr.arrangementName), arr.source)
    storedCounts.set(key, (storedCounts.get(key) ?? 0) + 1)
  }

  const reviewedCounts: ExpectedStoredCount[] = []
  const seenReviewedPairs = new Set<string>()
  const remaining = new Map(storedCounts)

  const recordPair = (manifestName: string, source: string): string => {
    const arrKey = normalizeArrangementKey(manifestName)
    const pk = pairKey(arrKey, source)
    if (!seenReviewedPairs.has(pk)) {
      seenReviewedPairs.add(pk)
      reviewedCounts.push({
        arrangementKey: arrKey,
        source,
        count: storedCounts.get(pk) ?? 0,
      })
    }
    return pk
  }

  // Account for already-removed skipped members first so their stored slots remain consumed.
  for (const ev of removedEvidence) {
    const pk = recordPair(ev.suggestedArrangementName ?? '', ev.source)
    const avail = remaining.get(pk) ?? 0
    if (avail > 0) remaining.set(pk, avail - 1)
  }

  const pendingAttachKeys: string[] = []
  for (const member of members) {
    // Use manifest arrangement name (not user rename edits) so renaming never flips Skip (AM2/Opus NB3).
    const pk = recordPair(member.candidate.suggestedArrangementName ?? '', member.described.source)
    const avail = remaining.get(pk) ?? 0
    if (avail > 0) {
      remaining.set(pk, avail - 1)
      defaultsByKey.set(member.candidate.key, { choice: 'skip', target: null })
    } else {
      pendingAttachKeys.push(member.candidate.key)
    }
  }

  // Freeze reviewedCounts snapshot after loop completion (Opus NB7).
  const frozenCounts: readonly ExpectedStoredCount[] = [...reviewedCounts]
  const matchedSources: readonly string[] = [...matchedSourcesSet]
  const unmatchedSources: readonly string[] = [...unmatchedSourcesSet]
  for (const key of pendingAttachKeys) {
    defaultsByKey.set(key, {
      choice: 'arrangement',
      target: { kind: 'song', songId: candidateSongId },
      expectedCounts: frozenCounts,
      expectedMatchSources: matchedSources,
      expectedUnmatchedSources: unmatchedSources,
      expectedTitleKey: groupTitleKey,
    })
  }

  return { matchKind: 'unique', matchedSongId: candidateSongId, defaultsByKey }
}

// Commit plan -----------------------------------------------------------------------------------

export interface PlanNames {
  readonly original: string
  readonly imported: string
}

export interface ImportItemOptions {
  readonly targetTitle?: string | null
  readonly expectedCounts?: readonly ExpectedStoredCount[]
  readonly expectedMatchSources?: readonly string[]
  readonly expectedUnmatchedSources?: readonly string[]
  readonly expectedTitleKey?: string
}

export function importItem(
  candidate: Candidate,
  described: Described,
  names: PlanNames,
  options: ImportItemOptions = {},
): ImportItem | null {
  if (candidate.choice === 'skip') return null
  if (candidate.choice === 'arrangement') {
    if (candidate.target === null) return null
    const name = effectiveArrangementNameOf(candidate, described, names, options.targetTitle)
    if (candidate.target.kind === 'candidate') {
      return {
        kind: 'batch-arrangement',
        parentBatchKey: candidate.target.candidateKey,
        name,
        source: described.source,
      }
    }
    return {
      kind: 'arrangement',
      songId: candidate.target.songId,
      name,
      source: described.source,
      ...(options.expectedCounts === undefined ? {} : { expectedCounts: options.expectedCounts }),
      ...(options.expectedMatchSources === undefined
        ? {}
        : { expectedMatchSources: options.expectedMatchSources }),
      ...(options.expectedUnmatchedSources === undefined
        ? {}
        : { expectedUnmatchedSources: options.expectedUnmatchedSources }),
      ...(options.expectedTitleKey === undefined
        ? {}
        : { expectedTitleKey: options.expectedTitleKey }),
    }
  }
  const arrangementName = effectiveArrangementNameOf(candidate, described, names)
  return {
    kind: 'song',
    batchKey: candidate.key,
    fields: {
      title: fitUtf16(described.title, LIMITS.title),
      alternateTitle: null,
      language: described.language?.slice(0, 35) ?? null,
      notes: null,
      sourceReference: null,
    },
    arrangementName,
    source: described.source,
  }
}
