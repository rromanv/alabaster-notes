import { foldKey, titleKey } from '@/bootstrap/project'
import { utf8Bytes } from '@/bootstrap/snapshot'
import {
  MAX_ARTIST_LENGTH,
  type DuplicateTagLinks,
  type TagSpellingGroup,
} from '@/library/catalog-audit'
import { isWritableValue, readHeader, updateDirectives, type DirectiveChange } from '@/music/light'

import { normalizeArrangementKey } from '../../../shared/charts-manifest'
import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES, type EntityBody } from '../../../shared/entities'
import { LIMITS } from '../../../shared/limits'
import type { ArrangementRecord, SongRecord, TagRecord } from '../records'

import type { LibraryAccess, LibrarySession } from './access'
import { ownsRecord } from './ownership'
import { bodyOf, localRevOf, recordOf } from './records'
import { runWrite, type WriteContext, type WriteResult } from './writes'

/**
 * Song, arrangement and tag operations (B2 PLAN.md §4.4). Each is one `runWrite`: it reads what it
 * depends on inside the transaction, so a stale tab can't overwrite a newer edit or bring a
 * deleted song back (AGENTS.md). Names the app stores ("Original", "(copy)") come from the caller,
 * which takes them from the copy catalog.
 */
export interface WriteDeps {
  readonly access: LibraryAccess
  readonly session: LibrarySession
  readonly now?: () => number
  readonly newId?: () => string
}

export interface SongFields {
  readonly title: string
  readonly alternateTitle: string | null
  readonly language: string | null
  readonly notes: string | null
  readonly sourceReference: string | null
}

export type SongPatch = Partial<
  SongFields & {
    readonly isDraft: boolean
    readonly isFavorite: boolean
    readonly isArchived: boolean
  }
>

function run<T>(
  deps: WriteDeps,
  operation: (context: WriteContext, newId: () => string) => Promise<T>,
): Promise<WriteResult<T>> {
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const now = (deps.now ?? (() => Date.now()))()
  return runWrite(deps.access, deps.session, (context) => operation(context, newId), now, newId)
}

function envelope(
  context: WriteContext,
  id: string,
): {
  id: string
  libraryId: string
  revision: null
  updatedAt: number
  deletedAt: null
} {
  return {
    id,
    libraryId: context.libraryId,
    revision: null,
    updatedAt: context.now,
    deletedAt: null,
  }
}

function newSong(
  context: WriteContext,
  id: string,
  fields: SongFields,
  draft: boolean,
): SongRecord {
  return recordOf(
    'song',
    {
      title: fields.title,
      language: fields.language,
      isFavorite: false,
      isDraft: draft,
      isArchived: false,
      alternateTitle: fields.alternateTitle,
      notes: fields.notes,
      sourceReference: fields.sourceReference,
    },
    envelope(context, id),
  )
}

function newArrangement(
  context: WriteContext,
  id: string,
  songId: string,
  name: string,
  source: string,
  createdAt = context.now,
): ArrangementRecord {
  return recordOf('arrangement', { songId, name, source, createdAt }, envelope(context, id))
}

/** The current song with a patch applied: unknown fields and local counters stay as they were. */
function patchSong(song: SongRecord, patch: SongPatch): SongRecord {
  const body: EntityBody<'song'> = { ...bodyOf('song', song), ...patch }
  return {
    ...song,
    ...recordOf('song', body, {
      id: song.id,
      libraryId: song.libraryId,
      revision: song.revision,
      updatedAt: song.updatedAt,
      deletedAt: song.deletedAt,
    }),
  }
}

/** Tag links: finds a live tag by its folded label (inside the transaction) or creates one. */
async function linkTags(
  context: WriteContext,
  newId: () => string,
  songId: string,
  labels: readonly string[],
  created: Map<string, TagRecord>,
): Promise<void> {
  const linked = new Set(
    (await context.liveBy('songTag', 'songId', songId)).map((link) => link.tagId),
  )
  for (const raw of labels) {
    const label = raw.trim()
    if (label === '') continue
    const folded = foldKey(label)
    let tag = created.get(folded) ?? (await context.liveBy('tag', 'normalizedLabel', folded))[0]
    if (tag === undefined) {
      tag = recordOf('tag', { label }, envelope(context, newId()))
      created.set(folded, tag)
      context.put('tag', tag)
    }
    if (linked.has(tag.id)) continue
    linked.add(tag.id)
    context.put(
      'songTag',
      recordOf('songTag', { songId, tagId: tag.id }, envelope(context, newId())),
    )
  }
}

async function unlinkTags(
  context: WriteContext,
  songId: string,
  tagIds: readonly string[],
): Promise<void> {
  const remove = new Set(tagIds)
  for (const link of await context.liveBy('songTag', 'songId', songId)) {
    if (remove.has(link.tagId)) context.remove('songTag', link)
  }
}

function applyDirectives(
  context: WriteContext,
  source: string,
  changes: readonly DirectiveChange[],
): string {
  if (changes.length === 0) return source
  const result = updateDirectives(source, changes)
  // A refused edit (too long, an entry that isn't there) is the form's to fix, not a conflict.
  if (!result.ok) context.invalid()
  return result.source
}

// Operations ---------------------------------------------------------------------------------

export interface CreateSongInput {
  readonly fields: SongFields
  readonly draft: boolean
  readonly tags: readonly string[]
  readonly arrangementName: string
  readonly source: string
}

export function createSong(deps: WriteDeps, input: CreateSongInput): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const songId = newId()
    context.put('song', newSong(context, songId, input.fields, input.draft))
    context.put(
      'arrangement',
      newArrangement(context, newId(), songId, input.arrangementName, input.source),
    )
    await linkTags(context, newId, songId, input.tags, new Map())
    return songId
  })
}

export interface UpdateSongInput {
  readonly songId: string
  /** The song's `localRev` when the form loaded it. */
  readonly songRev: number
  readonly patch: SongPatch
  readonly chart?:
    | {
        readonly kind: 'arrangement'
        readonly id: string
        readonly rev: number
        readonly changes: readonly DirectiveChange[]
      }
    | { readonly kind: 'first'; readonly name: string; readonly source: string }
  readonly addTags?: readonly string[]
  readonly removeTagIds?: readonly string[]
}

export function updateSong(deps: WriteDeps, input: UpdateSongInput): Promise<WriteResult<void>> {
  return run(deps, async (context, newId) => {
    const song = await context.live('song', input.songId)
    if (localRevOf(song) !== input.songRev) context.changed()
    const chart = input.chart
    if (chart?.kind === 'arrangement') {
      const arrangement = await context.live('arrangement', chart.id)
      if (arrangement.songId !== song.id || localRevOf(arrangement) !== chart.rev) context.changed()
      const source = applyDirectives(context, arrangement.source, chart.changes)
      if (source !== arrangement.source) context.put('arrangement', { ...arrangement, source })
    } else if (chart?.kind === 'first') {
      // Only for a song with no chart: another window may have added one meanwhile (§17 AM12).
      if ((await context.liveBy('arrangement', 'songId', song.id)).length > 0) context.changed()
      context.put(
        'arrangement',
        newArrangement(context, newId(), song.id, chart.name, chart.source),
      )
    }
    if (Object.keys(input.patch).length > 0) {
      context.put('song', patchSong(song, input.patch))
    } else {
      context.touch(song)
    }
    if (input.removeTagIds !== undefined) await unlinkTags(context, song.id, input.removeTagIds)
    if (input.addTags !== undefined)
      await linkTags(context, newId, song.id, input.addTags, new Map())
  })
}

export type SongFlag = 'isFavorite' | 'isDraft' | 'isArchived'

/** A toggle applies to the current record, so it never overwrites another window's edit. */
export function setFlag(
  deps: WriteDeps,
  songId: string,
  flag: SongFlag,
  value: boolean,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const song = await context.live('song', songId)
    context.put('song', patchSong(song, { [flag]: value }))
  })
}

export function duplicateSong(
  deps: WriteDeps,
  songId: string,
  title: string,
): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const song = await context.live('song', songId)
    const arrangements = await context.liveBy('arrangement', 'songId', song.id)
    const links = await context.liveBy('songTag', 'songId', song.id)
    await context.verifySources([
      { type: 'song', id: songId },
      ...arrangements.map(({ id }) => ({ type: 'arrangement' as const, id })),
      ...links.map(({ id }) => ({ type: 'songTag' as const, id })),
    ])
    const copyId = newId()
    const body = { ...bodyOf('song', song), title, isFavorite: false, isArchived: false }
    context.put('song', recordOf('song', body, envelope(context, copyId)))
    for (const arrangement of arrangements) {
      const copy = {
        ...bodyOf('arrangement', arrangement),
        songId: copyId,
        createdAt: arrangement.createdAt ?? context.now,
      }
      context.put('arrangement', recordOf('arrangement', copy, envelope(context, newId())))
    }
    for (const link of links) {
      context.put(
        'songTag',
        recordOf('songTag', { songId: copyId, tagId: link.tagId }, envelope(context, newId())),
      )
    }
    return copyId
  })
}

/**
 * Snapshots current song title & arrangement name onto every live setlist entry pointing at any
 * arrangement of `song` so setlists keep readable names after deletion (SET-04). Never removes
 * `setlistEntry` rows.
 */
async function snapshotEntryNames(
  context: WriteContext,
  song: SongRecord,
  arrangements: readonly ArrangementRecord[],
): Promise<void> {
  for (const arrangement of arrangements) {
    const entries = await context.liveBy('setlistEntry', 'arrangementId', arrangement.id)
    for (const entry of entries) {
      if (
        entry.arrangementName === arrangement.name &&
        entry.songTitle === song.title &&
        (entry.arrangementName ?? '') !== '' &&
        (entry.songTitle ?? '') !== ''
      ) {
        continue
      }
      const body: EntityBody<'setlistEntry'> = {
        ...bodyOf('setlistEntry', entry),
        arrangementName: arrangement.name,
        songTitle: song.title,
      }
      context.put('setlistEntry', {
        ...entry,
        ...recordOf('setlistEntry', body, {
          id: entry.id,
          libraryId: entry.libraryId,
          revision: entry.revision,
          updatedAt: entry.updatedAt,
          deletedAt: entry.deletedAt,
        }),
      })
    }
  }
}

export function deleteSong(deps: WriteDeps, songId: string): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const song = await context.live('song', songId)
    const arrangements = await context.liveBy('arrangement', 'songId', song.id)
    await snapshotEntryNames(context, song, arrangements)
    for (const arrangement of arrangements) {
      context.remove('arrangement', arrangement)
    }
    for (const link of await context.liveBy('songTag', 'songId', song.id)) {
      context.remove('songTag', link)
    }
    context.remove('song', song)
  })
}

export type BulkSongFlag = 'isFavorite' | 'isArchived'

export interface DeleteSongsResult {
  readonly deletedCount: number
  readonly skippedCount: number
}

/**
 * Deletes multiple songs atomically in one `runWrite` (E0-05). Snapshots live setlist entry names
 * before soft-deleting children (`arrangement`, `songTag`) and then each `song` (FIFO outbox).
 */
export function deleteSongs(
  deps: WriteDeps,
  songIds: readonly string[],
): Promise<WriteResult<DeleteSongsResult>> {
  return run(deps, async (context) => {
    const unique = [...new Set(songIds)]
    let deletedCount = 0
    let skippedCount = 0

    for (const songId of unique) {
      const song = await context.get('song', songId)
      if (song?.deletedAt !== null || !ownsRecord(song, context.libraryId)) {
        skippedCount += 1
        continue
      }
      const arrangements = await context.liveBy('arrangement', 'songId', song.id)
      await snapshotEntryNames(context, song, arrangements)
      for (const arrangement of arrangements) {
        context.remove('arrangement', arrangement)
      }
      for (const link of await context.liveBy('songTag', 'songId', song.id)) {
        context.remove('songTag', link)
      }
      context.remove('song', song)
      deletedCount += 1
    }

    return { deletedCount, skippedCount }
  })
}

export interface SetSongsFlagResult {
  readonly updatedCount: number
  readonly skippedCount: number
}

/**
 * Updates `isFavorite` or `isArchived` across multiple songs in one transaction, skipping missing,
 * foreign, deleted, and already-matching rows so no-op rows never queue unnecessary outbox writes.
 */
export function setSongsFlag(
  deps: WriteDeps,
  songIds: readonly string[],
  flag: BulkSongFlag,
  value: boolean,
): Promise<WriteResult<SetSongsFlagResult>> {
  return run(deps, async (context) => {
    const unique = [...new Set(songIds)]
    let updatedCount = 0
    let skippedCount = 0

    for (const songId of unique) {
      const song = await context.get('song', songId)
      if (song?.deletedAt !== null || !ownsRecord(song, context.libraryId)) {
        skippedCount += 1
        continue
      }
      if ((song[flag] === 1) === value) {
        skippedCount += 1
        continue
      }
      context.put('song', patchSong(song, { [flag]: value }))
      updatedCount += 1
    }

    return { updatedCount, skippedCount }
  })
}

export interface AddTagToSongsResult {
  readonly taggedCount: number
  readonly alreadyTaggedCount: number
  readonly missingCount: number
  readonly skippedCount: number
}

/**
 * Links a single tag label across multiple live songs in one atomic `runWrite`. Resolves live
 * songs before creating any `TagRecord`, skips already-linked songs, and touches only newly linked
 * songs.
 */
export function addTagToSongs(
  deps: WriteDeps,
  songIds: readonly string[],
  rawLabel: string,
): Promise<WriteResult<AddTagToSongsResult>> {
  return run(deps, async (context, newId) => {
    const label = rawLabel.trim()
    if (label.length === 0 || label.length > LIMITS.tag) context.invalid()

    const unique = [...new Set(songIds)]
    const liveSongs: SongRecord[] = []
    let missingCount = 0

    for (const songId of unique) {
      const song = await context.get('song', songId)
      if (song?.deletedAt !== null || !ownsRecord(song, context.libraryId)) {
        missingCount += 1
        continue
      }
      liveSongs.push(song)
    }

    if (liveSongs.length === 0) {
      return { taggedCount: 0, alreadyTaggedCount: 0, missingCount, skippedCount: missingCount }
    }

    const folded = foldKey(label)
    const created = new Map<string, TagRecord>()
    let tag = (await context.liveBy('tag', 'normalizedLabel', folded))[0]
    let taggedCount = 0
    let alreadyTaggedCount = 0

    for (const song of liveSongs) {
      const links = await context.liveBy('songTag', 'songId', song.id)
      if (tag !== undefined && links.some((link) => link.tagId === tag?.id)) {
        alreadyTaggedCount += 1
        continue
      }
      if (tag === undefined) {
        tag = created.get(folded)
        if (tag === undefined) {
          tag = recordOf('tag', { label }, envelope(context, newId()))
          created.set(folded, tag)
          context.put('tag', tag)
        }
      }
      context.put(
        'songTag',
        recordOf('songTag', { songId: song.id, tagId: tag.id }, envelope(context, newId())),
      )
      context.touch(song)
      taggedCount += 1
    }

    return {
      taggedCount,
      alreadyTaggedCount,
      missingCount,
      skippedCount: missingCount + alreadyTaggedCount,
    }
  })
}

export function addArrangement(
  deps: WriteDeps,
  fromId: string,
  name: string,
): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const from = await context.live('arrangement', fromId)
    await context.verifySources([{ type: 'arrangement', id: fromId }])
    const song = await context.live('song', from.songId)
    const id = newId()
    context.put('arrangement', newArrangement(context, id, song.id, name, from.source))
    context.touch(song)
    return id
  })
}

export function renameArrangement(
  deps: WriteDeps,
  id: string,
  rev: number,
  name: string,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const arrangement = await context.live('arrangement', id)
    if (localRevOf(arrangement) !== rev) context.changed()
    const song = await context.live('song', arrangement.songId)
    context.put('arrangement', { ...arrangement, name })
    context.touch(song)
  })
}

/** Refused for a song's last chart; the screen offers Delete song instead. */
export function deleteArrangement(deps: WriteDeps, id: string): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const arrangement = await context.live('arrangement', id)
    const song = await context.live('song', arrangement.songId)
    const siblings = await context.liveBy('arrangement', 'songId', song.id)
    const survivor = siblings.find((entry) => entry.id !== id)
    if (!survivor) return context.changed()
    await context.verifySources([{ type: 'arrangement', id: survivor.id }])
    context.remove('arrangement', arrangement)
    context.touch(song)
  })
}

/**
 * One chart to import. `unmatched`: the musician saw no stored copy of this chart when they pressed
 * Import, so the write stops as `changed` if one has appeared since (IMP-03).
 */
export interface ExpectedStoredCount {
  readonly arrangementKey: string
  readonly source: string
  readonly count: number
}

export type ImportItem = { readonly unmatched?: boolean } & (
  | {
      readonly kind: 'song'
      /** Optional batch-local key allowing `batch-arrangement` items to attach to this new song. */
      readonly batchKey?: string
      readonly fields: SongFields
      readonly arrangementName: string
      readonly source: string
    }
  | {
      readonly kind: 'arrangement'
      readonly songId: string
      readonly name: string
      readonly source: string
      /** Reviewed stored counts for auto-linked manifest items; rechecked inside the write (AM2). */
      readonly expectedCounts?: readonly ExpectedStoredCount[]
      /** Matched sources from the manifest group; each must still belong exclusively to `songId`. */
      readonly expectedMatchSources?: readonly string[]
      /** Previously unmatched sources in the manifest group; none may now exist on any live song. */
      readonly expectedUnmatchedSources?: readonly string[]
      /** Folded group title key that `songId` (primary or alternate title) must still match. */
      readonly expectedTitleKey?: string
    }
  | {
      readonly kind: 'batch-arrangement'
      readonly parentBatchKey: string
      readonly name: string
      readonly source: string
    }
)

/** The whole import in one transaction: all of it is saved, or none (B2 PLAN.md §7.4). */
export function importBatch(
  deps: WriteDeps,
  items: readonly ImportItem[],
  draft: boolean,
): Promise<WriteResult<string[]>> {
  return run(deps, async (context, newId) => {
    // 1. Validate batch references up-front before touching Dexie.
    const songBatchKeys = new Set<string>()
    for (const item of items) {
      if (item.kind === 'song' && item.batchKey !== undefined) {
        if (songBatchKeys.has(item.batchKey)) context.invalid()
        songBatchKeys.add(item.batchKey)
      }
    }
    for (const item of items) {
      if (item.kind === 'batch-arrangement' && !songBatchKeys.has(item.parentBatchKey)) {
        context.invalid()
      }
    }

    // 2. Checked inside the write, so a copy saved after the musician's last look can't slip in.
    const hasAutoLinkedChecks = items.some(
      (item) =>
        item.kind === 'arrangement' &&
        (item.expectedCounts !== undefined ||
          item.expectedMatchSources !== undefined ||
          item.expectedUnmatchedSources !== undefined ||
          item.expectedTitleKey !== undefined),
    )
    let allLiveArrangements: ArrangementRecord[] | null = null
    if (items.some((item) => item.unmatched === true) || hasAutoLinkedChecks) {
      allLiveArrangements = await context.liveAll('arrangement')
    }
    if (allLiveArrangements !== null && items.some((item) => item.unmatched === true)) {
      const stored = new Set(allLiveArrangements.map((arrangement) => arrangement.source))
      if (items.some((item) => item.unmatched === true && stored.has(item.source))) {
        context.changed()
      }
    }

    // 3. Recheck auto-linked songbook destinations (live, title parity, per-source ownership across
    //    every reviewed group source, and reviewed multiset counts) inside the transaction (AM1/AM2).
    if (hasAutoLinkedChecks && allLiveArrangements !== null) {
      const liveArrsBySong = new Map<string, ArrangementRecord[]>()
      const songIdsBySource = new Map<string, Set<string>>()
      for (const arrangement of allLiveArrangements) {
        const list = liveArrsBySong.get(arrangement.songId) ?? []
        list.push(arrangement)
        liveArrsBySong.set(arrangement.songId, list)
        const owners = songIdsBySource.get(arrangement.source) ?? new Set<string>()
        owners.add(arrangement.songId)
        songIdsBySource.set(arrangement.source, owners)
      }

      for (const item of items) {
        if (
          item.kind !== 'arrangement' ||
          (item.expectedCounts === undefined &&
            item.expectedMatchSources === undefined &&
            item.expectedUnmatchedSources === undefined &&
            item.expectedTitleKey === undefined)
        ) {
          continue
        }
        const liveSong = await context.live('song', item.songId)
        if (item.expectedTitleKey !== undefined) {
          const matchesPrimary = titleKey(liveSong.title) === item.expectedTitleKey
          const matchesAlternate =
            typeof liveSong.alternateTitle === 'string' &&
            titleKey(liveSong.alternateTitle) === item.expectedTitleKey
          if (!matchesPrimary && !matchesAlternate) context.changed()
        }
        // Every previously matched source must still exist and belong exclusively to `item.songId`.
        if (item.expectedMatchSources !== undefined) {
          for (const source of item.expectedMatchSources) {
            const owners = songIdsBySource.get(source)
            if (owners === undefined || owners.size !== 1 || !owners.has(item.songId)) {
              context.changed()
            }
          }
        }
        // Every previously unmatched source in the group (including skipped cards) must still be absent.
        if (item.expectedUnmatchedSources !== undefined) {
          for (const source of item.expectedUnmatchedSources) {
            const owners = songIdsBySource.get(source)
            if (owners !== undefined && owners.size > 0) {
              context.changed()
            }
          }
        }
        if (item.expectedCounts !== undefined) {
          const liveArrs = liveArrsBySong.get(item.songId) ?? []
          for (const expected of item.expectedCounts) {
            const actual = liveArrs.filter(
              (arrangement) =>
                normalizeArrangementKey(arrangement.name) === expected.arrangementKey &&
                arrangement.source === expected.source,
            ).length
            if (actual !== expected.count) context.changed()
          }
        }
      }
    }

    // 4. Two-pass write inside one atomic transaction with strictly increasing createdAt (AM7).
    const createdByBatchKey = new Map<string, string>()
    const ids = new Array<string>(items.length)
    let ordinal = 0

    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      if (item?.kind !== 'song') continue
      const songId = newId()
      context.put('song', newSong(context, songId, item.fields, draft))
      context.put(
        'arrangement',
        newArrangement(
          context,
          newId(),
          songId,
          item.arrangementName,
          item.source,
          context.now + ordinal++,
        ),
      )
      if (item.batchKey !== undefined) createdByBatchKey.set(item.batchKey, songId)
      ids[index] = songId
    }

    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      if (item === undefined || item.kind === 'song') continue
      if (item.kind === 'arrangement') {
        const song = await context.live('song', item.songId)
        context.put(
          'arrangement',
          newArrangement(
            context,
            newId(),
            song.id,
            item.name,
            item.source,
            context.now + ordinal++,
          ),
        )
        context.touch(song)
        ids[index] = song.id
      } else {
        const songId = createdByBatchKey.get(item.parentBatchKey)
        if (songId === undefined) return context.invalid()
        context.put(
          'arrangement',
          newArrangement(context, newId(), songId, item.name, item.source, context.now + ordinal++),
        )
        ids[index] = songId
      }
    }

    return ids
  })
}

// Chart editor (B3 PLAN.md §9.1) ---------------------------------------------------------------

export type ChartTarget =
  | { readonly kind: 'arrangement'; readonly id: string; readonly rev: number }
  | { readonly kind: 'first'; readonly name: string }

export interface SaveChartInput {
  readonly songId: string
  readonly target: ChartTarget
  readonly source: string
}

/** Where a chart now lives, and the `localRev` its record has after this write. */
export interface SavedChart {
  readonly arrangementId: string
  readonly rev: number
}

/**
 * The chart editor's one write: the arrangement's whole ChordPro text, checked against the
 * revision the editor last saw, so another window's newer chart is never overwritten (EDT-08).
 * `first` writes a song's first chart, and only if it still has none. Song fields never change:
 * editing `{title}` changes only the chart (B2 PLAN.md §3.2).
 */
export function saveChart(
  deps: WriteDeps,
  input: SaveChartInput,
): Promise<WriteResult<SavedChart>> {
  return run(deps, async (context, newId) => {
    if (input.source.length > LIMITS.chartSource) context.invalid()
    const song = await context.live('song', input.songId)
    const target = input.target
    if (target.kind === 'first') {
      if ((await context.liveBy('arrangement', 'songId', song.id)).length > 0) context.changed()
      const created = newArrangement(context, newId(), song.id, target.name, input.source)
      context.put('arrangement', created)
      context.touch(song)
      // `runWrite` raises every written record's `localRev` by one.
      return { arrangementId: created.id, rev: localRevOf(created) + 1 }
    }
    const arrangement = await context.live('arrangement', target.id)
    if (arrangement.songId !== song.id || localRevOf(arrangement) !== target.rev) context.changed()
    if (arrangement.source === input.source)
      return { arrangementId: arrangement.id, rev: target.rev }
    context.put('arrangement', { ...arrangement, source: input.source })
    context.touch(song)
    return { arrangementId: arrangement.id, rev: target.rev + 1 }
  })
}

export interface ArrangementFromInput {
  readonly songId: string
  readonly sourceId?: string | null
  readonly name: string
  readonly source: string
}

/** Save as New Arrangement (EDT-08): the editor's text as a new arrangement of a live song. */
export function addArrangementFrom(
  deps: WriteDeps,
  input: ArrangementFromInput,
): Promise<WriteResult<SavedChart>> {
  return run(deps, async (context, newId) => {
    if (input.source.length > LIMITS.chartSource) context.invalid()
    const song = await context.live('song', input.songId)
    if (input.sourceId) {
      const source = await context.get('arrangement', input.sourceId)
      if (source && (!ownsRecord(source, context.libraryId) || source.songId !== song.id))
        context.changed()
    }
    await context.verifySources([
      { type: 'song', id: song.id },
      ...(input.sourceId ? [{ type: 'arrangement' as const, id: input.sourceId }] : []),
    ])
    const created = newArrangement(context, newId(), song.id, input.name, input.source)
    context.put('arrangement', created)
    context.touch(song)
    return { arrangementId: created.id, rev: localRevOf(created) + 1 }
  })
}

function patchTag(tag: TagRecord, label: string): TagRecord {
  const body: EntityBody<'tag'> = { ...bodyOf('tag', tag), label }
  return {
    ...tag,
    ...recordOf('tag', body, {
      id: tag.id,
      libraryId: tag.libraryId,
      revision: tag.revision,
      updatedAt: tag.updatedAt,
      deletedAt: tag.deletedAt,
    }),
  }
}

export interface UnifyArtistResult {
  readonly updatedSongCount: number
  readonly updatedArrangementCount: number
  readonly skippedCount: number
}

/** Unifies matching `{artist:}` spellings across live arrangements in one atomic transaction. */
export function unifyArtistSpelling(
  deps: WriteDeps,
  variantSpellings: readonly string[],
  canonicalRaw: string,
  reviewedIds: readonly string[] = [],
): Promise<WriteResult<UnifyArtistResult>> {
  return run(deps, async (context) => {
    const canonical = canonicalRaw.trim()
    if (
      canonical.length === 0 ||
      canonical.length > MAX_ARTIST_LENGTH ||
      !isWritableValue(canonical)
    ) {
      context.invalid()
    }
    const variants = new Set(variantSpellings.map((item) => item.trim()).filter(Boolean))
    if (variants.size === 0) {
      return { updatedSongCount: 0, updatedArrangementCount: 0, skippedCount: 0 }
    }

    const liveSongs = await context.liveAll('song')
    const songById = new Map(liveSongs.map((song) => [song.id, song]))
    const liveArrangements = await context.liveAll('arrangement')

    // A canonical spelling can come from a record that needs no change itself. Include
    // those sources and the reviewed IDs even if a participant changed since preview.
    const participants = new Set(reviewedIds)
    const candidates = new Map<ArrangementRecord, readonly string[]>()
    for (const arrangement of liveArrangements) {
      if (!songById.has(arrangement.songId)) continue
      const artists = readHeader(arrangement.source).artists
      if (artists.some((artist) => variants.has(artist.trim()) || artist.trim() === canonical)) {
        participants.add(arrangement.id)
        candidates.set(arrangement, artists)
      }
    }
    await context.verifySources([...participants].map((id) => ({ type: 'arrangement', id })))

    let updatedArrangementCount = 0
    let skippedCount = 0
    const touchedSongIds = new Set<string>()

    for (const [arrangement, artists] of candidates) {
      const matchingIndices: number[] = []
      let hasCanonical = false
      for (let i = 0; i < artists.length; i += 1) {
        const value = artists[i]
        if (value === undefined) continue
        if (value === canonical) hasCanonical = true
        if (variants.has(value) && value !== canonical) {
          matchingIndices.push(i)
        }
      }
      if (matchingIndices.length === 0) continue

      const changes: DirectiveChange[] = []
      let removeIndices: number[]
      if (!hasCanonical) {
        const firstIndex = matchingIndices[0]
        if (firstIndex !== undefined) {
          changes.push({ field: 'artist', op: { setAt: firstIndex, value: canonical } })
        }
        removeIndices = matchingIndices.slice(1)
      } else {
        removeIndices = matchingIndices
      }
      for (let i = removeIndices.length - 1; i >= 0; i -= 1) {
        const idx = removeIndices[i]
        if (idx !== undefined) {
          changes.push({ field: 'artist', op: { removeAt: idx } })
        }
      }

      const updated = updateDirectives(arrangement.source, changes)
      if (!updated.ok) {
        skippedCount += 1
        continue
      }
      if (updated.source === arrangement.source) continue

      const nextRecord: ArrangementRecord = { ...arrangement, source: updated.source }
      const body = bodyOf('arrangement', nextRecord)
      const parsed = ENTITY_BODY_SCHEMAS.arrangement.safeParse(body)
      if (!parsed.success || utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES) {
        skippedCount += 1
        continue
      }

      context.put('arrangement', nextRecord)
      updatedArrangementCount += 1
      touchedSongIds.add(arrangement.songId)
    }

    for (const songId of touchedSongIds) {
      const song = songById.get(songId)
      if (song !== undefined) context.touch(song)
    }

    return {
      updatedSongCount: touchedSongIds.size,
      updatedArrangementCount,
      skippedCount,
    }
  })
}

export function keepOneTagLink(
  deps: WriteDeps,
  group: DuplicateTagLinks,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const { songId, tagId } = group
    const song = await context.live('song', songId)
    const tag = await context.live('tag', tagId)
    if (song.title !== group.title || tag.label !== group.label) context.changed()
    const current = await context.liveBy('songTag', '[songId+tagId]', [songId, tagId])
    const expected = new Map(group.links.map((link) => [link.id, localRevOf(link)]))
    if (current.length < 2 || current.length !== expected.size) context.changed()
    for (const link of current) {
      if (expected.get(link.id) !== localRevOf(link)) context.changed()
    }
    // Devices reviewing the same pair offline must keep the same ID, not create another link.
    const keeper = current.reduce((left, right) => (left.id < right.id ? left : right))
    await context.verifySources([
      { type: 'song', id: songId },
      { type: 'tag', id: tagId },
      ...current.map(({ id }) => ({ type: 'songTag' as const, id })),
    ])
    for (const link of current) {
      if (link.id !== keeper.id) context.remove('songTag', link)
    }
    context.touch(song)
  })
}

export interface UnifyTagResult {
  readonly updatedSongCount: number
  readonly mergedTagCount: number
  readonly keeperTagId: string | null
}

/**
 * Ordinary spellings can include one existing target. A folded duplicate set must be
 * cleaned up on its own, with the same keeper on every device.
 */
export function unifyTagSpelling(
  deps: WriteDeps,
  selection: readonly string[] | TagSpellingGroup,
  canonicalRaw: string,
): Promise<WriteResult<UnifyTagResult>> {
  return run(deps, async (context, newId) => {
    const expected = new Map<string, string>()
    if ('variants' in selection) {
      for (const { tagId, label } of selection.variants) expected.set(tagId, label)
      const ids = new Set(selection.tagIds)
      if (ids.size !== expected.size || selection.variants.some(({ tagId }) => !ids.has(tagId))) {
        context.changed()
      }
    } else {
      for (const id of new Set(selection)) expected.set(id, (await context.live('tag', id)).label)
    }
    if (expected.size === 0) return context.invalid()

    // A selected spelling can itself become a duplicate while the form is open, even
    // if the new target is unused. Check each reviewed fold before queuing any writes.
    const sourceFolds = new Set(Array.from(expected.values(), foldKey))
    const duplicates = sourceFolds.size === 1 && expected.size > 1
    if ('variants' in selection && selection.duplicate !== duplicates) context.changed()
    const mergeMap = new Map<string, TagRecord>()
    for (const key of sourceFolds) {
      const current = await context.liveBy('tag', 'normalizedLabel', key)
      if (!duplicates && current.length !== 1) context.changed()
      for (const tag of current) {
        if (expected.get(tag.id) !== tag.label) context.changed()
        mergeMap.set(tag.id, tag)
      }
    }
    if (mergeMap.size !== expected.size) context.changed()

    // Fitting a sync copy to the tag limit can leave a trailing space. That space is
    // significant to foldKey: trimming an existing choice can pull in a different tag.
    const existing = [...mergeMap.values()].some((tag) => tag.label === canonicalRaw)
    const canonical = existing ? canonicalRaw : canonicalRaw.trim()
    if (canonical.length === 0 || canonical.length > LIMITS.tag) context.invalid()
    const canonicalFold = foldKey(canonical)
    if (!sourceFolds.has(canonicalFold)) {
      const matches = await context.liveBy('tag', 'normalizedLabel', canonicalFold)
      if (matches.length > 1 || (duplicates && matches.length > 0)) context.changed()
      const outside = matches[0]
      if (outside) mergeMap.set(outside.id, outside)
    }

    const mergeList = [...mergeMap.values()]
    const linksByTag = new Map<string, Awaited<ReturnType<typeof context.liveBy<'songTag'>>>>()
    for (const tag of mergeList) {
      linksByTag.set(tag.id, await context.liveBy('songTag', 'tagId', tag.id))
    }
    await context.verifySources([
      ...mergeList.map(({ id }) => ({ type: 'tag' as const, id })),
      ...[...linksByTag.values()].flatMap((links) =>
        links.map(({ id }) => ({ type: 'songTag' as const, id })),
      ),
    ])

    const rankOf = (tag: TagRecord): number => {
      if (tag.label === canonical) return 2
      if (tag.normalizedLabel === canonicalFold) return 1
      return 0
    }
    mergeList.sort((a, b) => {
      // Offline devices must keep the same duplicate ID even when they choose different
      // spellings or see different links. Apply the chosen name to that ID below.
      if (duplicates) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      const rankDiff = rankOf(b) - rankOf(a)
      if (rankDiff !== 0) return rankDiff
      const countDiff = (linksByTag.get(b.id)?.length ?? 0) - (linksByTag.get(a.id)?.length ?? 0)
      if (countDiff !== 0) return countDiff
      return a.id.localeCompare(b.id)
    })

    const keeper = mergeList[0]
    if (keeper === undefined) {
      return { updatedSongCount: 0, mergedTagCount: 0, keeperTagId: null }
    }
    const losers = mergeList.slice(1)
    context.protectTagKeeper(keeper.id)

    const liveSongs = await context.liveAll('song')
    const liveSongById = new Map(liveSongs.map((song) => [song.id, song]))

    const keeperLinks = linksByTag.get(keeper.id) ?? []
    const keeperSongIds = new Set<string>(
      keeperLinks.filter((link) => liveSongById.has(link.songId)).map((link) => link.songId),
    )
    const touchedSongIds = new Set<string>()

    if (keeper.label !== canonical) {
      context.put('tag', patchTag(keeper, canonical))
      for (const songId of keeperSongIds) touchedSongIds.add(songId)
    }

    for (const loser of losers) {
      const loserLinks = linksByTag.get(loser.id) ?? []
      for (const link of loserLinks) {
        context.remove('songTag', link)
        if (liveSongById.has(link.songId)) {
          if (!keeperSongIds.has(link.songId)) {
            context.put(
              'songTag',
              recordOf(
                'songTag',
                { songId: link.songId, tagId: keeper.id },
                envelope(context, newId()),
              ),
            )
            keeperSongIds.add(link.songId)
          }
          touchedSongIds.add(link.songId)
        }
      }
      context.remove('tag', loser)
    }

    for (const songId of touchedSongIds) {
      const song = liveSongById.get(songId)
      if (song !== undefined) context.touch(song)
    }

    return {
      updatedSongCount: touchedSongIds.size,
      mergedTagCount: losers.length,
      keeperTagId: keeper.id,
    }
  })
}
