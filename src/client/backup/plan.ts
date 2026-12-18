import { foldKey } from '@/bootstrap/project'
import { utf8Bytes } from '@/bootstrap/snapshot'
import { archivedComparisons, planArchivedConflicts, type ArchivedPair } from './archived-conflicts'
import { remapManifest, type Evidence } from './evidence'
import type { BackupRestoreSnapshot, ConflictCheck } from '@/db/library/live'
import type { BackupPreferences } from '@/db/library/preferences'
import { localRevOf, TABLE_OF } from '@/db/library/records'
import type {
  ArrangementRecord,
  SetlistEntryRecord,
  SetlistRecord,
  SongRecord,
  SongTagRecord,
  TagRecord,
} from '@/db/records'

import { ENTITY_TYPES, MAX_BODY_BYTES, type EntityType } from '../../shared/entities'
import { fitUtf16, LIMITS } from '../../shared/limits'
import { canonicalJson } from '../../shared/lossless-json'
import { IdSchema } from '../../shared/ids'

import {
  fitArrangementNameForBody,
  type BackupArrangement,
  type BackupSetlist,
  type BackupSetlistEntry,
  type BackupSong,
  type FieldPresence,
  type ParsedBackup,
} from './schema'
import {
  displacedTagLabel,
  findPendingDeletion,
  findTagDuplicate,
  unsettledRestore,
  type PendingDeletion,
  type TagDuplicate,
} from './tag-duplicates'

export type BackupRestoreMode = 'merge' | 'replace'
export type BackupConflictStrategy = 'keep-both' | 'keep-existing' | 'replace-existing'

export interface BackupRestoreOptions {
  readonly mode: BackupRestoreMode
  readonly conflictStrategy: BackupConflictStrategy
  readonly restorePreferences: boolean
  readonly includeUnresolvedEdits: boolean
  readonly includeArchivedConflicts?: boolean
  readonly recoveredSuffix?: string
  readonly copySuffix: string
  readonly draftSuffix: string
}

export interface ConflictPreviewItem {
  readonly kind: 'song' | 'arrangement' | 'setlist'
  readonly label: string
}

export interface BackupRestorePreview {
  readonly sourceIds?: Readonly<Record<string, string>>
  readonly archived: readonly ArchivedPair[]
  readonly replaceBlocker: TagDuplicate | 'tagIdentityConflict' | null
  readonly displacedTag: string | null
  readonly pendingDeletion: PendingDeletion | null
  readonly blockedByTagConflict: boolean
  readonly recoverableArchivedCount: number
  readonly includeArchivedConflicts: boolean
  readonly exportedAt: string
  readonly backupCounts: {
    readonly songs: number
    readonly arrangements: number
    readonly setlists: number
    readonly tags: number
    readonly unresolvedEdits: number
  }
  readonly localEmpty: boolean
  readonly localCounts: {
    readonly songs: number
    readonly arrangements: number
    readonly setlists: number
    readonly tags: number
  }
  readonly conflicts: {
    readonly songs: number
    readonly arrangements: number
    readonly setlists: number
    readonly total: number
    readonly items: readonly ConflictPreviewItem[]
  }
  readonly effect: {
    readonly songsAdded: number
    readonly songsUpdated: number
    readonly songsRemoved: number
    readonly arrangementsAdded: number
    readonly arrangementsUpdated: number
    readonly arrangementsRemoved: number
    readonly setlistsAdded: number
    readonly setlistsUpdated: number
    readonly setlistsRemoved: number
    readonly entriesAdded: number
    readonly entriesUpdated: number
    readonly entriesRemoved: number
    readonly tagsAdded: number
    readonly tagsUpdated: number
    readonly tagsRemoved: number
    readonly songTagsAdded: number
    readonly songTagsRemoved: number
    readonly unresolvedDraftsAdded: number
  }
  readonly preferenceCount: number
}

// Commit plan types consumed by `restoreBackup` inside one atomic Dexie transaction ------------

export interface PlannedEntityRevCheck {
  readonly id: string
  readonly localRev: number
}

export interface PlannedMissingTargetCheck {
  readonly arrangementId: string
  /**
   * - `'not-both-live'`: Merge mode — arrangement & parent song are not both live.
   * - `'absent-or-removed'`: Replace mode — target is absent/tombstoned OR live at `expectedLiveRev`
   *   and included in this Replace plan's soft-delete set (AM16).
   */
  readonly kind: 'not-both-live' | 'absent-or-removed'
  readonly expectedLiveRev: number | null
}

export interface PlannedLinkTargetCheck {
  readonly arrangementId: string
  readonly arrangementLocalRev: number
  readonly songId: string
  readonly songLocalRev: number
}

export interface PlannedSetlistEntryMembershipCheck {
  readonly setlistId: string
  readonly entryIds: readonly string[]
}

export interface PlannedSongTagPairsCheck {
  readonly songId: string
  readonly tagIds: readonly string[]
}

export interface PlannedSongWrite {
  readonly kind: 'create' | 'update'
  readonly id: string
  readonly expectedLocalRev: number | null
  readonly title: string
  readonly alternateTitle: string | null
  readonly language: string | null
  readonly notes: string | null
  readonly sourceReference: string | null
  readonly isFavorite: boolean
  readonly isDraft: boolean
  readonly isArchived: boolean
  /** Original backed-up timestamp preserved on fresh creates (envelope metadata only). */
  readonly updatedAt?: number
}

export interface PlannedArrangementWrite {
  readonly kind: 'create' | 'update'
  readonly id: string
  readonly expectedLocalRev: number | null
  readonly songId: string
  readonly name: string
  readonly source: string
  readonly createdAt?: number
  readonly updatedAt?: number
}

export interface PlannedSetlistWrite {
  readonly kind: 'create' | 'update'
  readonly id: string
  readonly expectedLocalRev: number | null
  readonly name: string
  readonly date: string | null
  readonly notes: string | null
  readonly isArchived: boolean
  readonly updatedAt?: number
}

export interface PlannedSetlistEntryWrite {
  readonly kind: 'create' | 'update'
  readonly id: string
  readonly expectedLocalRev: number | null
  readonly setlistId: string
  readonly position: number
  readonly arrangementId: string
  readonly keyOverride: string | null
  readonly capoOverride: number | null
  readonly notes: string | null
  readonly arrangementName: string | null
  readonly songTitle: string | null
  readonly updatedAt?: number
}

export interface PlannedTagWrite {
  readonly kind: 'create' | 'update'
  readonly id: string
  /** Only a new copy of an already deleted backup tag has this source. */
  readonly tombstoneId?: string
  readonly expectedLocalRev: number | null
  readonly label: string
  readonly updatedAt?: number
}

export interface PlannedSongTagWrite {
  readonly kind: 'create'
  readonly id: string
  readonly tombstoneId?: string
  readonly songId: string
  readonly tagId: string
  readonly updatedAt?: number
}

export interface PlannedDelete {
  readonly id: string
  readonly expectedLocalRev: number
}

export interface BackupRestoreCommitPlan {
  readonly presence?: FieldPresence
  readonly activity?: Readonly<Record<string, number>>
  readonly tagBlocked?: boolean
  readonly survivors?: readonly { id: string; type: EntityType }[]
  readonly evidence?: readonly Evidence[]
  readonly additiveOnly?: boolean
  readonly mode: BackupRestoreMode
  readonly songs: readonly PlannedSongWrite[]
  readonly arrangements: readonly PlannedArrangementWrite[]
  readonly setlists: readonly PlannedSetlistWrite[]
  readonly setlistEntries: readonly PlannedSetlistEntryWrite[]
  readonly tags: readonly PlannedTagWrite[]
  readonly songTags: readonly PlannedSongTagWrite[]
  /** Unchanged live songs affected by child adds/deletes or tag renames (must bump touchRev). */
  readonly touchSongIds: readonly string[]
  readonly deletes: {
    readonly songs: readonly PlannedDelete[]
    readonly arrangements: readonly PlannedDelete[]
    readonly setlists: readonly PlannedDelete[]
    readonly setlistEntries: readonly PlannedDelete[]
    readonly tags: readonly PlannedDelete[]
    readonly songTags: readonly PlannedDelete[]
  }
  /** Selected preferences written atomically inside the SAME Dexie transaction (AM3). */
  readonly preferences: BackupPreferences | null
  /** Bidirectional stale-preview preconditions checked before ANY write runs (AM4, AM15, AM16). */
  readonly preconditions: {
    readonly partialBackup: boolean
    readonly requireEmpty: boolean
    readonly conflictChecks: readonly ConflictCheck[]
    readonly blockedByDeletion: boolean
    readonly liveSongs: readonly PlannedEntityRevCheck[]
    readonly liveArrangements: readonly PlannedEntityRevCheck[]
    readonly liveSetlists: readonly PlannedEntityRevCheck[]
    readonly liveSetlistEntries: readonly PlannedEntityRevCheck[]
    readonly liveTags: readonly PlannedEntityRevCheck[]
    readonly liveSongTags: readonly PlannedEntityRevCheck[]
    /** IDs expected to be absent (never existed) before writing. */
    readonly expectedAbsent: {
      readonly songs: readonly string[]
      readonly arrangements: readonly string[]
      readonly setlists: readonly string[]
      readonly setlistEntries: readonly string[]
      readonly tags: readonly string[]
      readonly songTags: readonly string[]
    }
    /** IDs expected to be tombstoned before writing (so tombstones are never resurrected). */
    readonly expectedTombstoned: {
      readonly songs: readonly string[]
      readonly arrangements: readonly string[]
      readonly setlists: readonly string[]
      readonly setlistEntries: readonly string[]
      readonly tags: readonly string[]
      readonly songTags: readonly string[]
    }
    readonly setlistEntryIdsBySetlist: readonly PlannedSetlistEntryMembershipCheck[]
    readonly songTagPairsBySong: readonly PlannedSongTagPairsCheck[]
    readonly linkedTargets: readonly PlannedLinkTargetCheck[]
    readonly missingTargets: readonly PlannedMissingTargetCheck[]
    /** Replace and archived recovery depend on full membership; tags are always checked. */
    readonly fullLiveIds: {
      readonly songs: readonly string[] | null
      readonly arrangements: readonly string[] | null
      readonly setlists: readonly string[] | null
      readonly setlistEntries: readonly string[] | null
      readonly tags: readonly string[]
      readonly songTags: readonly string[] | null
    }
  }
  readonly preview: BackupRestorePreview
}

// Equality & body-budget helpers ---------------------------------------------------------------

function copyTitle(song: BackupSong, suffix: string): string {
  const title = fitUtf16(`${song.title} ${suffix}`, LIMITS.title)
  const body = {
    title,
    language: song.language,
    isFavorite: song.isFavorite,
    isDraft: song.isDraft,
    isArchived: song.isArchived,
    alternateTitle: song.alternateTitle ?? undefined,
    notes: song.notes ?? undefined,
    sourceReference: song.sourceReference ?? undefined,
  }
  return utf8Bytes(JSON.stringify(body)) <= MAX_BODY_BYTES ? title : song.title
}

function songMatches(local: SongRecord, backup: BackupSong): boolean {
  return (
    local.title === backup.title &&
    (local.alternateTitle ?? null) === backup.alternateTitle &&
    local.language === backup.language &&
    (local.notes ?? null) === backup.notes &&
    (local.sourceReference ?? null) === backup.sourceReference &&
    (local.isFavorite === 1) === backup.isFavorite &&
    (local.isDraft === 1) === backup.isDraft &&
    (local.isArchived === 1) === backup.isArchived
  )
}

function arrangementMatches(
  local: ArrangementRecord,
  backup: BackupArrangement,
  source: string,
): boolean {
  return local.name === backup.name && local.source === source
}

function setlistMatches(local: SetlistRecord, backup: BackupSetlist): boolean {
  return (
    local.name === backup.name &&
    (local.date ?? null) === backup.date &&
    (local.notes ?? null) === backup.notes &&
    (local.isArchived ?? false) === backup.isArchived
  )
}

function entryMatches(
  local: SetlistEntryRecord,
  backup: BackupSetlistEntry,
  resolvedArrangementId: string,
  position: number,
): boolean {
  return (
    local.position === position &&
    local.arrangementId === resolvedArrangementId &&
    local.keyOverride === backup.keyOverride &&
    local.capoOverride === backup.capoOverride &&
    (local.notes ?? null) === backup.notes &&
    (local.arrangementName ?? null) === backup.arrangementName &&
    (local.songTitle ?? null) === backup.songTitle
  )
}

function byEntryOrder(
  a: { readonly position: number; readonly id: string },
  b: { readonly position: number; readonly id: string },
): number {
  if (a.position !== b.position) return a.position - b.position
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function liveMap<T extends { readonly id: string; readonly deletedAt: number | null }>(
  all: ReadonlyMap<string, T>,
): Map<string, T> {
  const out = new Map<string, T>()
  for (const row of all.values()) {
    if (row.deletedAt === null) out.set(row.id, row)
  }
  return out
}

function revList<T extends { readonly id: string; readonly localRev?: number }>(
  map: ReadonlyMap<string, T>,
): PlannedEntityRevCheck[] {
  return [...map.values()].map((row) => ({ id: row.id, localRev: localRevOf(row) }))
}

// Planner --------------------------------------------------------------------------------------

// Only the exact plan shown in this session can authorize a restore. The file,
// settings, random choices and destination identity stay private to this plan instance.
const reviews = new WeakMap<
  BackupRestoreCommitPlan,
  {
    binding: NonNullable<BackupRestoreSnapshot['binding']>
    source: ParsedBackup
    destination: string
    options: BackupRestoreOptions
    ids: string[]
  }
>()

function destinationState(snapshot: BackupRestoreSnapshot): string {
  // Legacy stores have no write generation. Include physical membership and
  // tombstones, even when the visible counts and local revisions are unchanged.
  return JSON.stringify([
    snapshot.preferences,
    ...ENTITY_TYPES.map((type) => [...snapshot[TABLE_OF[type]].values()]),
  ])
}

export function reviewedRestore(
  plan: BackupRestoreCommitPlan,
  current: BackupRestoreSnapshot,
): BackupRestoreCommitPlan | null | 'invalid' {
  const review = reviews.get(plan)
  if (!review) return 'invalid'
  const binding = current.binding
  if (
    !binding ||
    review.binding.db !== binding.db ||
    review.destination !== destinationState(current) ||
    canonicalJson(review.binding.owner) !== canonicalJson(binding.owner) ||
    canonicalJson(review.binding.generation) !== canonicalJson(binding.generation)
  )
    return null
  let index = 0
  try {
    const rebuilt = planRestore(review.source, current, review.options, () => {
      const id = review.ids[index++]
      if (!id) throw new Error('Unexpected restore allocation')
      return id
    })
    return index === review.ids.length && canonicalJson(rebuilt) === canonicalJson(plan)
      ? rebuilt
      : null
  } catch {
    return null
  }
}

export function buildBackupRestorePlan(
  parsed: ParsedBackup,
  local: BackupRestoreSnapshot,
  options: BackupRestoreOptions,
  newId: () => string = () => crypto.randomUUID(),
): BackupRestoreCommitPlan {
  const binding = local.binding
  if (!binding) {
    if (local.fresh) throw new Error('Missing restore binding')
    return planRestore(parsed, local, options, newId)
  }
  const ids: string[] = []
  const reserved = new Set(
    ENTITY_TYPES.flatMap((type) => [
      ...local[TABLE_OF[type]].keys(),
      ...parsed.manifest[TABLE_OF[type]].map((row) => row.id),
    ]),
  )
  const plan = planRestore(parsed, local, options, () => {
    const id = IdSchema.parse(newId())
    if (local.fresh && reserved.has(id)) throw new Error('Duplicate restore identifier')
    reserved.add(id)
    ids.push(id)
    return id
  })
  reviews.set(plan, {
    binding: {
      ...binding,
      owner: { ...binding.owner },
      generation: binding.generation && { ...binding.generation },
    },
    destination: destinationState(local),
    source: structuredClone(parsed),
    options: { ...options },
    ids,
  })
  return plan
}

function planRestore(
  parsed: ParsedBackup,
  local: BackupRestoreSnapshot,
  options: BackupRestoreOptions,
  newId: () => string,
): BackupRestoreCommitPlan {
  let { manifest, chartsByArrangementId, draftsByEditId } = parsed
  let presence = parsed.presence
  let activity = parsed.activity
  const preferences = Object.fromEntries(
    Object.entries(parsed.preferences).filter(
      ([key, value]) => !local.preferences.some((pref) => pref.key === key && pref.value === value),
    ),
  )
  let mapComparisonId: ((id: string) => string) | undefined
  const sourceIds: Record<string, string> = {}
  if (local.fresh) {
    const reserved = new Set(
      [
        local.songs,
        local.arrangements,
        local.tags,
        local.songTags,
        local.setlists,
        local.setlistEntries,
      ].flatMap((rows) => [...rows.keys()]),
    )
    const aliases = new Map<string, string>()
    const mapId = (id: string) => {
      const known = aliases.get(id)
      if (known) return known
      const fresh = newId()
      if (fresh === id || reserved.has(fresh)) throw new Error('Restore identifier collision')
      reserved.add(fresh)
      aliases.set(id, fresh)
      sourceIds[fresh] = id
      return fresh
    }
    manifest = remapManifest(manifest, mapId)
    mapComparisonId = mapId
    if (presence)
      presence = Object.fromEntries(
        Object.entries(presence).map(([id, fields]) => [mapId(id), fields]),
      )
    if (activity)
      activity = Object.fromEntries(
        Object.entries(activity).map(([id, stamp]) => [mapId(id), stamp]),
      )
    chartsByArrangementId = new Map(
      [...chartsByArrangementId].map(([id, text]) => [mapId(id), text]),
    )
    draftsByEditId = new Map([...draftsByEditId].map(([id, text]) => [mapId(id), text]))
  }
  const liveSongs = liveMap(local.songs)
  const liveArrs = liveMap(local.arrangements)
  const liveSetlists = liveMap(local.setlists)
  const liveEntries = liveMap(local.setlistEntries)
  const liveTags = liveMap(local.tags)
  const liveSongTags = liveMap(local.songTags)

  const localEmpty =
    liveSongs.size === 0 &&
    liveArrs.size === 0 &&
    liveSetlists.size === 0 &&
    liveEntries.size === 0 &&
    liveTags.size === 0 &&
    liveSongTags.size === 0

  const mode: BackupRestoreMode = localEmpty ? 'merge' : options.mode
  const strategy: BackupConflictStrategy = options.conflictStrategy

  const songsOut: PlannedSongWrite[] = []
  const arrsOut: PlannedArrangementWrite[] = []
  const setlistsOut: PlannedSetlistWrite[] = []
  const entriesOut: PlannedSetlistEntryWrite[] = []
  const tagsOut: PlannedTagWrite[] = []
  const songTagsOut: PlannedSongTagWrite[] = []
  const touchSongIds = new Set<string>()

  const delSongs: PlannedDelete[] = []
  const delArrs: PlannedDelete[] = []
  const delSetlists: PlannedDelete[] = []
  const delEntries: PlannedDelete[] = []
  const delTags: PlannedDelete[] = []
  const delSongTags: PlannedDelete[] = []

  const absentSongs = new Set<string>()
  const absentArrs = new Set<string>()
  const absentSetlists = new Set<string>()
  const absentEntries = new Set<string>()
  const absentTags = new Set<string>()
  const absentSongTags = new Set<string>()

  const tombSongs = new Set<string>()
  const tombArrs = new Set<string>()
  const tombSetlists = new Set<string>()
  const tombEntries = new Set<string>()
  const tombTags = new Set<string>()
  const tombSongTags = new Set<string>()

  const linkedTargets = new Map<string, PlannedLinkTargetCheck>()
  const missingTargets = new Map<string, PlannedMissingTargetCheck>()
  const setlistEntryIdsBySetlist = new Map<string, PlannedSetlistEntryMembershipCheck>()
  const songTagPairsBySong = new Map<string, PlannedSongTagPairsCheck>()

  const conflictItems: ConflictPreviewItem[] = []
  let songConflicts = 0
  let arrConflicts = 0
  let setlistConflicts = 0
  let unresolvedDraftsAdded = 0

  const usedSongIds = new Set(local.songs.keys())
  const usedArrIds = new Set(local.arrangements.keys())
  const usedSetlistIds = new Set(local.setlists.keys())
  const usedEntryIds = new Set(local.setlistEntries.keys())
  const usedTagIds = new Set(local.tags.keys())
  for (const tag of manifest.tags) usedTagIds.add(tag.id)
  const usedSongTagIds = new Set(local.songTags.keys())
  for (const link of manifest.songTags) usedSongTagIds.add(link.id)

  const allocId = (used: Set<string>): string => {
    let candidate = newId()
    while (used.has(candidate)) candidate = newId()
    used.add(candidate)
    return candidate
  }

  const survivingSongIds = new Set<string>()
  const survivingArrIds = new Set<string>()
  const survivingSetlistIds = new Set<string>()
  const survivingEntryIds = new Set<string>()
  const survivingTagIds = new Set<string>()
  const survivingSongTagIds = new Set<string>()

  // 1. Tags ------------------------------------------------------------------------------------
  const liveTagByNorm = new Map<string, TagRecord>()
  const ambiguousLabels = new Set<string>()
  for (const tag of liveTags.values()) {
    const label = foldKey(tag.label)
    if (liveTagByNorm.has(label)) ambiguousLabels.add(label)
    liveTagByNorm.set(label, tag)
  }
  const reservations = local.tagReservations
  const affected = new Set(manifest.tags.map((tag) => foldKey(tag.label)))
  if (mode === 'replace') for (const label of liveTagByNorm.keys()) affected.add(label)
  const tagBlocked =
    [...affected].some((label) => ambiguousLabels.has(label)) ||
    (!!reservations &&
      ((mode === 'replace' && (reservations.ids.size > 0 || reservations.labels.size > 0)) ||
        [...affected].some(
          (label) =>
            reservations.labels.has(label) ||
            reservations.ids.has(liveTagByNorm.get(label)?.id ?? ''),
        )))
  const tagIdMap = new Map<string, string>()
  const renamedTagIds = new Set<string>()

  for (const bTag of manifest.tags) {
    const existingAll = local.tags.get(bTag.id)
    const existingLive = liveTags.get(bTag.id)
    const normMatch = liveTagByNorm.get(foldKey(bTag.label))

    if (mode === 'replace') {
      if (existingLive !== undefined) {
        survivingTagIds.add(existingLive.id)
        tagIdMap.set(bTag.id, existingLive.id)
        if (existingLive.label !== bTag.label) {
          renamedTagIds.add(existingLive.id)
          tagsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            label: bTag.label,
          })
        }
      } else if (existingAll !== undefined) {
        tombTags.add(bTag.id)
        const id = allocId(usedTagIds)
        absentTags.add(id)
        survivingTagIds.add(id)
        tagIdMap.set(bTag.id, id)
        tagsOut.push({
          kind: 'create',
          id,
          tombstoneId: bTag.id,
          expectedLocalRev: null,
          label: bTag.label,
          updatedAt: bTag.updatedAt,
        })
      } else {
        absentTags.add(bTag.id)
        usedTagIds.add(bTag.id)
        survivingTagIds.add(bTag.id)
        tagIdMap.set(bTag.id, bTag.id)
        tagsOut.push({
          kind: 'create',
          id: bTag.id,
          expectedLocalRev: null,
          label: bTag.label,
          updatedAt: bTag.updatedAt,
        })
      }
    } else {
      if (existingLive !== undefined) {
        survivingTagIds.add(existingLive.id)
        tagIdMap.set(bTag.id, existingLive.id)
      } else if (normMatch !== undefined) {
        survivingTagIds.add(normMatch.id)
        tagIdMap.set(bTag.id, normMatch.id)
      } else if (existingAll !== undefined) {
        tombTags.add(bTag.id)
        const id = allocId(usedTagIds)
        absentTags.add(id)
        survivingTagIds.add(id)
        tagIdMap.set(bTag.id, id)
        tagsOut.push({
          kind: 'create',
          id,
          tombstoneId: bTag.id,
          expectedLocalRev: null,
          label: bTag.label,
          updatedAt: bTag.updatedAt,
        })
      } else {
        absentTags.add(bTag.id)
        usedTagIds.add(bTag.id)
        survivingTagIds.add(bTag.id)
        tagIdMap.set(bTag.id, bTag.id)
        tagsOut.push({
          kind: 'create',
          id: bTag.id,
          expectedLocalRev: null,
          label: bTag.label,
          updatedAt: bTag.updatedAt,
        })
      }
    }
  }

  // 2. Songs -----------------------------------------------------------------------------------
  const songIdMap = new Map<string, string>()
  const backupSongTitleById = new Map(manifest.songs.map((s) => [s.id, s.title]))
  const clonedSong = new Set<string>()
  const unchangedLiveSongs = new Set<string>()

  for (const bSong of manifest.songs) {
    const existingAll = local.songs.get(bSong.id)
    const existingLive = liveSongs.get(bSong.id)

    if (mode === 'replace') {
      if (existingLive !== undefined) {
        survivingSongIds.add(existingLive.id)
        songIdMap.set(bSong.id, existingLive.id)
        if (songMatches(existingLive, bSong)) {
          unchangedLiveSongs.add(existingLive.id)
        } else {
          songsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            title: bSong.title,
            alternateTitle: bSong.alternateTitle,
            language: bSong.language,
            notes: bSong.notes,
            sourceReference: bSong.sourceReference,
            isFavorite: bSong.isFavorite,
            isDraft: bSong.isDraft,
            isArchived: bSong.isArchived,
          })
        }
      } else if (existingAll !== undefined) {
        tombSongs.add(bSong.id)
        const id = allocId(usedSongIds)
        survivingSongIds.add(id)
        songIdMap.set(bSong.id, id)
        clonedSong.add(bSong.id)
        songsOut.push({
          kind: 'create',
          id,
          expectedLocalRev: null,
          title: bSong.title,
          alternateTitle: bSong.alternateTitle,
          language: bSong.language,
          notes: bSong.notes,
          sourceReference: bSong.sourceReference,
          isFavorite: bSong.isFavorite,
          isDraft: bSong.isDraft,
          isArchived: bSong.isArchived,
          updatedAt: bSong.updatedAt,
        })
      } else {
        absentSongs.add(bSong.id)
        usedSongIds.add(bSong.id)
        survivingSongIds.add(bSong.id)
        songIdMap.set(bSong.id, bSong.id)
        songsOut.push({
          kind: 'create',
          id: bSong.id,
          expectedLocalRev: null,
          title: bSong.title,
          alternateTitle: bSong.alternateTitle,
          language: bSong.language,
          notes: bSong.notes,
          sourceReference: bSong.sourceReference,
          isFavorite: bSong.isFavorite,
          isDraft: bSong.isDraft,
          isArchived: bSong.isArchived,
          updatedAt: bSong.updatedAt,
        })
      }
      continue
    }

    // Merge mode
    if (existingLive !== undefined) {
      if (songMatches(existingLive, bSong)) {
        survivingSongIds.add(existingLive.id)
        songIdMap.set(bSong.id, existingLive.id)
        unchangedLiveSongs.add(existingLive.id)
      } else {
        songConflicts += 1
        conflictItems.push({
          kind: 'song',
          label: local.partialBackup ? bSong.title : existingLive.title,
        })
        if (strategy === 'keep-both') {
          survivingSongIds.add(existingLive.id)
          const copyId = allocId(usedSongIds)
          survivingSongIds.add(copyId)
          songIdMap.set(bSong.id, copyId)
          clonedSong.add(bSong.id)
          songsOut.push({
            kind: 'create',
            id: copyId,
            expectedLocalRev: null,
            title: copyTitle(bSong, options.copySuffix),
            alternateTitle: bSong.alternateTitle,
            language: bSong.language,
            notes: bSong.notes,
            sourceReference: bSong.sourceReference,
            isFavorite: bSong.isFavorite,
            isDraft: bSong.isDraft,
            isArchived: bSong.isArchived,
            updatedAt: bSong.updatedAt,
          })
        } else if (strategy === 'keep-existing') {
          survivingSongIds.add(existingLive.id)
          songIdMap.set(bSong.id, existingLive.id)
          unchangedLiveSongs.add(existingLive.id)
        } else {
          survivingSongIds.add(existingLive.id)
          songIdMap.set(bSong.id, existingLive.id)
          songsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            title: bSong.title,
            alternateTitle: bSong.alternateTitle,
            language: bSong.language,
            notes: bSong.notes,
            sourceReference: bSong.sourceReference,
            isFavorite: bSong.isFavorite,
            isDraft: bSong.isDraft,
            isArchived: bSong.isArchived,
          })
        }
      }
    } else if (existingAll !== undefined) {
      tombSongs.add(bSong.id)
      const id = allocId(usedSongIds)
      survivingSongIds.add(id)
      songIdMap.set(bSong.id, id)
      clonedSong.add(bSong.id)
      songsOut.push({
        kind: 'create',
        id,
        expectedLocalRev: null,
        title: bSong.title,
        alternateTitle: bSong.alternateTitle,
        language: bSong.language,
        notes: bSong.notes,
        sourceReference: bSong.sourceReference,
        isFavorite: bSong.isFavorite,
        isDraft: bSong.isDraft,
        isArchived: bSong.isArchived,
        updatedAt: bSong.updatedAt,
      })
    } else {
      absentSongs.add(bSong.id)
      usedSongIds.add(bSong.id)
      survivingSongIds.add(bSong.id)
      songIdMap.set(bSong.id, bSong.id)
      songsOut.push({
        kind: 'create',
        id: bSong.id,
        expectedLocalRev: null,
        title: bSong.title,
        alternateTitle: bSong.alternateTitle,
        language: bSong.language,
        notes: bSong.notes,
        sourceReference: bSong.sourceReference,
        isFavorite: bSong.isFavorite,
        isDraft: bSong.isDraft,
        isArchived: bSong.isArchived,
        updatedAt: bSong.updatedAt,
      })
    }
  }

  // 3. Arrangements ----------------------------------------------------------------------------
  const arrIdMap = new Map<string, string>()

  for (const bArr of manifest.arrangements) {
    const targetSongId = songIdMap.get(bArr.songId)
    const source = chartsByArrangementId.get(bArr.id)
    if (targetSongId === undefined || source === undefined) continue
    const createdAt =
      bArr.createdAt === undefined || bArr.createdAt === null ? undefined : bArr.createdAt

    if (clonedSong.has(bArr.songId)) {
      const id = allocId(usedArrIds)
      survivingArrIds.add(id)
      arrIdMap.set(bArr.id, id)
      arrsOut.push({
        kind: 'create',
        id,
        expectedLocalRev: null,
        songId: targetSongId,
        name: bArr.name,
        source,
        ...(createdAt === undefined ? {} : { createdAt }),
        updatedAt: bArr.updatedAt,
      })
      continue
    }

    const existingAll = local.arrangements.get(bArr.id)
    const existingLive = liveArrs.get(bArr.id)
    const parentIsLiveLocal = liveSongs.has(targetSongId)

    if (mode === 'replace') {
      if (existingLive !== undefined && existingLive.songId === targetSongId) {
        survivingArrIds.add(existingLive.id)
        arrIdMap.set(bArr.id, existingLive.id)
        if (!arrangementMatches(existingLive, bArr, source)) {
          arrsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            songId: targetSongId,
            name: bArr.name,
            source,
            ...(createdAt === undefined ? {} : { createdAt }),
          })
          if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
        }
      } else if (existingAll !== undefined) {
        if (existingAll.deletedAt !== null) tombArrs.add(bArr.id)
        const id = allocId(usedArrIds)
        survivingArrIds.add(id)
        arrIdMap.set(bArr.id, id)
        arrsOut.push({
          kind: 'create',
          id,
          expectedLocalRev: null,
          songId: targetSongId,
          name: bArr.name,
          source,
          ...(createdAt === undefined ? {} : { createdAt }),
          updatedAt: bArr.updatedAt,
        })
        if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
      } else {
        absentArrs.add(bArr.id)
        usedArrIds.add(bArr.id)
        survivingArrIds.add(bArr.id)
        arrIdMap.set(bArr.id, bArr.id)
        arrsOut.push({
          kind: 'create',
          id: bArr.id,
          expectedLocalRev: null,
          songId: targetSongId,
          name: bArr.name,
          source,
          ...(createdAt === undefined ? {} : { createdAt }),
          updatedAt: bArr.updatedAt,
        })
        if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
      }
      continue
    }

    // Merge mode
    if (existingLive !== undefined && existingLive.songId === targetSongId) {
      if (arrangementMatches(existingLive, bArr, source)) {
        survivingArrIds.add(existingLive.id)
        arrIdMap.set(bArr.id, existingLive.id)
      } else {
        arrConflicts += 1
        const songTitle = local.partialBackup
          ? backupSongTitleById.get(bArr.songId)
          : (liveSongs.get(targetSongId)?.title ?? backupSongTitleById.get(bArr.songId))
        conflictItems.push({
          kind: 'arrangement',
          label: songTitle === undefined ? bArr.name : `${songTitle} — ${bArr.name}`,
        })
        if (strategy === 'keep-both') {
          survivingArrIds.add(existingLive.id)
          const copyId = allocId(usedArrIds)
          survivingArrIds.add(copyId)
          arrIdMap.set(bArr.id, copyId)
          arrsOut.push({
            kind: 'create',
            id: copyId,
            expectedLocalRev: null,
            songId: targetSongId,
            name:
              fitArrangementNameForBody(
                targetSongId,
                `${bArr.name} ${options.copySuffix}`,
                bArr.name,
                source,
                createdAt,
              ) ?? bArr.name,
            source,
            ...(createdAt === undefined ? {} : { createdAt }),
            updatedAt: bArr.updatedAt,
          })
          if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
        } else if (strategy === 'keep-existing') {
          survivingArrIds.add(existingLive.id)
          arrIdMap.set(bArr.id, existingLive.id)
        } else {
          survivingArrIds.add(existingLive.id)
          arrIdMap.set(bArr.id, existingLive.id)
          arrsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            songId: targetSongId,
            name: bArr.name,
            source,
            ...(createdAt === undefined ? {} : { createdAt }),
          })
          if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
        }
      }
    } else if (existingAll !== undefined && existingAll.deletedAt !== null) {
      tombArrs.add(bArr.id)
      // Child tombstone under an already-live parent song: skip so deleted child isn't resurrected (AM4)
      if (!parentIsLiveLocal) {
        const id = allocId(usedArrIds)
        survivingArrIds.add(id)
        arrIdMap.set(bArr.id, id)
        arrsOut.push({
          kind: 'create',
          id,
          expectedLocalRev: null,
          songId: targetSongId,
          name: bArr.name,
          source,
          ...(createdAt === undefined ? {} : { createdAt }),
          updatedAt: bArr.updatedAt,
        })
      }
    } else if (existingLive !== undefined) {
      const id = allocId(usedArrIds)
      survivingArrIds.add(id)
      arrIdMap.set(bArr.id, id)
      arrsOut.push({
        kind: 'create',
        id,
        expectedLocalRev: null,
        songId: targetSongId,
        name: bArr.name,
        source,
        ...(createdAt === undefined ? {} : { createdAt }),
        updatedAt: bArr.updatedAt,
      })
      if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
    } else {
      absentArrs.add(bArr.id)
      usedArrIds.add(bArr.id)
      survivingArrIds.add(bArr.id)
      arrIdMap.set(bArr.id, bArr.id)
      arrsOut.push({
        kind: 'create',
        id: bArr.id,
        expectedLocalRev: null,
        songId: targetSongId,
        name: bArr.name,
        source,
        ...(createdAt === undefined ? {} : { createdAt }),
        updatedAt: bArr.updatedAt,
      })
      if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
    }
  }

  // 4. SongTags --------------------------------------------------------------------------------
  const existingLivePairMap = new Map<string, SongTagRecord>()
  const existingTagIdsBySong = new Map<string, string[]>()
  for (const link of liveSongTags.values()) {
    existingLivePairMap.set(`${link.songId}:${link.tagId}`, link)
    const list = existingTagIdsBySong.get(link.songId) ?? []
    list.push(link.tagId)
    existingTagIdsBySong.set(link.songId, list)
  }
  const plannedPairs = new Set<string>()
  const recordSongTagCheck = (songId: string): void => {
    if (mode !== 'merge' || !liveSongs.has(songId) || songTagPairsBySong.has(songId)) return
    songTagPairsBySong.set(songId, {
      songId,
      tagIds: [...new Set(existingTagIdsBySong.get(songId) ?? [])],
    })
  }

  for (const bLink of manifest.songTags) {
    const mappedSongId = songIdMap.get(bLink.songId)
    const mappedTagId = tagIdMap.get(bLink.tagId)
    if (mappedSongId === undefined || mappedTagId === undefined) continue
    const pairKey = `${mappedSongId}:${mappedTagId}`
    if (plannedPairs.has(pairKey)) continue

    const existingPair = existingLivePairMap.get(pairKey)
    const existingAll = local.songTags.get(bLink.id)
    const parentIsLiveLocal = liveSongs.has(mappedSongId)

    if (mode === 'replace') {
      if (existingPair !== undefined && existingPair.id === bLink.id) {
        survivingSongTagIds.add(existingPair.id)
        plannedPairs.add(pairKey)
      } else if (existingPair !== undefined && existingAll === undefined) {
        survivingSongTagIds.add(existingPair.id)
        plannedPairs.add(pairKey)
      } else if (existingAll !== undefined) {
        if (existingAll.deletedAt !== null) tombSongTags.add(bLink.id)
        const id = allocId(usedSongTagIds)
        absentSongTags.add(id)
        survivingSongTagIds.add(id)
        plannedPairs.add(pairKey)
        songTagsOut.push({
          kind: 'create',
          id,
          ...(existingAll.deletedAt !== null ? { tombstoneId: bLink.id } : {}),
          songId: mappedSongId,
          tagId: mappedTagId,
          updatedAt: bLink.updatedAt,
        })
        if (unchangedLiveSongs.has(mappedSongId)) touchSongIds.add(mappedSongId)
      } else {
        absentSongTags.add(bLink.id)
        usedSongTagIds.add(bLink.id)
        survivingSongTagIds.add(bLink.id)
        plannedPairs.add(pairKey)
        songTagsOut.push({
          kind: 'create',
          id: bLink.id,
          songId: mappedSongId,
          tagId: mappedTagId,
          updatedAt: bLink.updatedAt,
        })
        if (unchangedLiveSongs.has(mappedSongId)) touchSongIds.add(mappedSongId)
      }
      continue
    }

    // Merge mode: dedupe on (mappedSongId, mappedTagId) & never resurrect child tombstones under live song
    recordSongTagCheck(mappedSongId)
    if (existingPair !== undefined) {
      survivingSongTagIds.add(existingPair.id)
      plannedPairs.add(pairKey)
      continue
    }
    if (existingAll !== undefined && existingAll.deletedAt !== null) {
      tombSongTags.add(bLink.id)
      if (parentIsLiveLocal) continue
      const id = allocId(usedSongTagIds)
      absentSongTags.add(id)
      survivingSongTagIds.add(id)
      plannedPairs.add(pairKey)
      songTagsOut.push({
        kind: 'create',
        id,
        tombstoneId: bLink.id,
        songId: mappedSongId,
        tagId: mappedTagId,
        updatedAt: bLink.updatedAt,
      })
      continue
    }
    if (existingAll !== undefined || clonedSong.has(bLink.songId)) {
      const id = allocId(usedSongTagIds)
      absentSongTags.add(id)
      survivingSongTagIds.add(id)
      plannedPairs.add(pairKey)
      songTagsOut.push({
        kind: 'create',
        id,
        songId: mappedSongId,
        tagId: mappedTagId,
        updatedAt: bLink.updatedAt,
      })
      if (unchangedLiveSongs.has(mappedSongId)) touchSongIds.add(mappedSongId)
      continue
    }
    absentSongTags.add(bLink.id)
    usedSongTagIds.add(bLink.id)
    survivingSongTagIds.add(bLink.id)
    plannedPairs.add(pairKey)
    songTagsOut.push({
      kind: 'create',
      id: bLink.id,
      songId: mappedSongId,
      tagId: mappedTagId,
      updatedAt: bLink.updatedAt,
    })
    if (unchangedLiveSongs.has(mappedSongId)) touchSongIds.add(mappedSongId)
  }

  // 5. Unresolved edits (separate drafts — never overwrite live arrangements) ------------------
  if (options.includeUnresolvedEdits && manifest.unresolvedEdits.length > 0) {
    for (const edit of manifest.unresolvedEdits) {
      const draftText = draftsByEditId.get(edit.id)
      if (draftText === undefined) continue
      const mappedSongId = songIdMap.get(edit.songId)
      let targetSongId: string
      if (
        mappedSongId !== undefined &&
        (survivingSongIds.has(mappedSongId) || liveSongs.has(mappedSongId))
      ) {
        targetSongId = mappedSongId
        if (unchangedLiveSongs.has(targetSongId)) touchSongIds.add(targetSongId)
      } else {
        targetSongId = allocId(usedSongIds)
        survivingSongIds.add(targetSongId)
        songsOut.push({
          kind: 'create',
          id: targetSongId,
          expectedLocalRev: null,
          title: fitUtf16(`${edit.songTitle} ${options.draftSuffix}`, LIMITS.title),
          alternateTitle: null,
          language: null,
          notes: null,
          sourceReference: null,
          isFavorite: false,
          isDraft: true,
          isArchived: false,
        })
      }
      const arrId = allocId(usedArrIds)
      survivingArrIds.add(arrId)
      arrsOut.push({
        kind: 'create',
        id: arrId,
        expectedLocalRev: null,
        songId: targetSongId,
        name:
          fitArrangementNameForBody(
            targetSongId,
            `${edit.songTitle} ${options.draftSuffix}`,
            options.draftSuffix,
            draftText,
          ) ?? options.draftSuffix,
        source: draftText,
      })
      unresolvedDraftsAdded += 1
    }
  }

  // 6. Setlists & SetlistEntries (cohesive unit per setlist, AM4, AM12, AM15, AM16) ------------
  const backupEntriesBySetlist = new Map<string, BackupSetlistEntry[]>()
  for (const entry of manifest.setlistEntries) {
    const list = backupEntriesBySetlist.get(entry.setlistId) ?? []
    list.push(entry)
    backupEntriesBySetlist.set(entry.setlistId, list)
  }
  const localEntriesBySetlist = new Map<string, SetlistEntryRecord[]>()
  for (const entry of liveEntries.values()) {
    const list = localEntriesBySetlist.get(entry.setlistId) ?? []
    list.push(entry)
    localEntriesBySetlist.set(entry.setlistId, list)
  }

  const finalLiveSongIds =
    mode === 'replace'
      ? survivingSongIds
      : new Set<string>([...liveSongs.keys(), ...survivingSongIds])
  const finalLiveArrIds =
    mode === 'replace' ? survivingArrIds : new Set<string>([...liveArrs.keys(), ...survivingArrIds])

  const resolveEntryArrangement = (bEntry: BackupSetlistEntry): string => {
    const mapped = arrIdMap.get(bEntry.arrangementId)
    if (mapped !== undefined) {
      const liveArr = liveArrs.get(mapped)
      const liveParent = liveArr === undefined ? undefined : liveSongs.get(liveArr.songId)
      if (liveArr !== undefined && liveParent !== undefined) {
        linkedTargets.set(mapped, {
          arrangementId: mapped,
          arrangementLocalRev: localRevOf(liveArr),
          songId: liveParent.id,
          songLocalRev: localRevOf(liveParent),
        })
      }
      return mapped
    }
    // Entry arrangement was missing in backup or skipped by merge: check if UUID survives live! (AM15)
    const liveArr = liveArrs.get(bEntry.arrangementId)
    const liveParent = liveArr === undefined ? undefined : liveSongs.get(liveArr.songId)
    const survivesLive =
      liveArr !== undefined &&
      liveParent !== undefined &&
      finalLiveArrIds.has(liveArr.id) &&
      finalLiveSongIds.has(liveParent.id)

    if (survivesLive) {
      linkedTargets.set(liveArr.id, {
        arrangementId: liveArr.id,
        arrangementLocalRev: localRevOf(liveArr),
        songId: liveParent.id,
        songLocalRev: localRevOf(liveParent),
      })
      return liveArr.id
    }

    if (mode === 'replace') {
      const willBeSoftDeletedLive = liveArr !== undefined && !finalLiveArrIds.has(liveArr.id)
      missingTargets.set(bEntry.arrangementId, {
        arrangementId: bEntry.arrangementId,
        kind: 'absent-or-removed',
        expectedLiveRev: willBeSoftDeletedLive ? localRevOf(liveArr) : null,
      })
    } else {
      missingTargets.set(bEntry.arrangementId, {
        arrangementId: bEntry.arrangementId,
        kind: 'not-both-live',
        expectedLiveRev: null,
      })
    }
    return bEntry.arrangementId
  }

  const writeFreshEntries = (
    targetSetlistId: string,
    orderedBackupEntries: readonly BackupSetlistEntry[],
    forceFreshIds: boolean,
  ): void => {
    for (const [index, bEntry] of orderedBackupEntries.entries()) {
      const position = presence ? bEntry.position : index
      const resolvedArrId = resolveEntryArrangement(bEntry)
      const existingAll = local.setlistEntries.get(bEntry.id)
      let id: string
      if (forceFreshIds || existingAll !== undefined) {
        if (!forceFreshIds && existingAll?.deletedAt !== null) tombEntries.add(bEntry.id)
        id = allocId(usedEntryIds)
      } else {
        absentEntries.add(bEntry.id)
        usedEntryIds.add(bEntry.id)
        id = bEntry.id
      }
      survivingEntryIds.add(id)
      entriesOut.push({
        kind: 'create',
        id,
        expectedLocalRev: null,
        setlistId: targetSetlistId,
        position,
        arrangementId: resolvedArrId,
        keyOverride: bEntry.keyOverride,
        capoOverride: bEntry.capoOverride,
        notes: bEntry.notes,
        arrangementName: bEntry.arrangementName,
        songTitle: bEntry.songTitle,
        updatedAt: bEntry.updatedAt,
      })
    }
  }

  const replaceEntriesInPlace = (
    targetSetlistId: string,
    orderedBackupEntries: readonly BackupSetlistEntry[],
    existingLocalEntries: readonly SetlistEntryRecord[],
  ): void => {
    const localById = new Map(existingLocalEntries.map((e) => [e.id, e]))
    const keptLocalEntryIds = new Set<string>()

    for (const [index, bEntry] of orderedBackupEntries.entries()) {
      const position = presence ? bEntry.position : index
      const resolvedArrId = resolveEntryArrangement(bEntry)
      const existingSameSetlist = localById.get(bEntry.id)
      if (existingSameSetlist !== undefined) {
        keptLocalEntryIds.add(existingSameSetlist.id)
        survivingEntryIds.add(existingSameSetlist.id)
        if (!entryMatches(existingSameSetlist, bEntry, resolvedArrId, position)) {
          entriesOut.push({
            kind: 'update',
            id: existingSameSetlist.id,
            expectedLocalRev: localRevOf(existingSameSetlist),
            setlistId: targetSetlistId,
            position,
            arrangementId: resolvedArrId,
            keyOverride: bEntry.keyOverride,
            capoOverride: bEntry.capoOverride,
            notes: bEntry.notes,
            arrangementName: bEntry.arrangementName,
            songTitle: bEntry.songTitle,
          })
        }
      } else {
        const existingAny = local.setlistEntries.get(bEntry.id)
        let id: string
        if (existingAny !== undefined) {
          if (existingAny.deletedAt !== null) tombEntries.add(bEntry.id)
          id = allocId(usedEntryIds)
        } else {
          absentEntries.add(bEntry.id)
          usedEntryIds.add(bEntry.id)
          id = bEntry.id
        }
        survivingEntryIds.add(id)
        entriesOut.push({
          kind: 'create',
          id,
          expectedLocalRev: null,
          setlistId: targetSetlistId,
          position,
          arrangementId: resolvedArrId,
          keyOverride: bEntry.keyOverride,
          capoOverride: bEntry.capoOverride,
          notes: bEntry.notes,
          arrangementName: bEntry.arrangementName,
          songTitle: bEntry.songTitle,
          updatedAt: bEntry.updatedAt,
        })
      }
    }

    for (const localEntry of existingLocalEntries) {
      if (!keptLocalEntryIds.has(localEntry.id)) {
        delEntries.push({ id: localEntry.id, expectedLocalRev: localRevOf(localEntry) })
      }
    }
  }

  const setlistIdMap = new Map<string, string>()
  for (const bSl of manifest.setlists) {
    setlistIdMap.set(bSl.id, bSl.id)
    const orderedBackup = [...(backupEntriesBySetlist.get(bSl.id) ?? [])].sort(byEntryOrder)
    const existingAll = local.setlists.get(bSl.id)
    const existingLive = liveSetlists.get(bSl.id)

    if (mode === 'replace') {
      if (existingLive !== undefined) {
        survivingSetlistIds.add(existingLive.id)
        if (!setlistMatches(existingLive, bSl)) {
          setlistsOut.push({
            kind: 'update',
            id: existingLive.id,
            expectedLocalRev: localRevOf(existingLive),
            name: bSl.name,
            date: bSl.date,
            notes: bSl.notes,
            isArchived: bSl.isArchived,
          })
        }
        const existingLocalEntries = [...(localEntriesBySetlist.get(existingLive.id) ?? [])].sort(
          byEntryOrder,
        )
        replaceEntriesInPlace(existingLive.id, orderedBackup, existingLocalEntries)
      } else if (existingAll !== undefined) {
        tombSetlists.add(bSl.id)
        const id = allocId(usedSetlistIds)
        setlistIdMap.set(bSl.id, id)
        survivingSetlistIds.add(id)
        setlistsOut.push({
          kind: 'create',
          id,
          expectedLocalRev: null,
          name: bSl.name,
          date: bSl.date,
          notes: bSl.notes,
          isArchived: bSl.isArchived,
          updatedAt: bSl.updatedAt,
        })
        writeFreshEntries(id, orderedBackup, true)
      } else {
        absentSetlists.add(bSl.id)
        usedSetlistIds.add(bSl.id)
        survivingSetlistIds.add(bSl.id)
        setlistsOut.push({
          kind: 'create',
          id: bSl.id,
          expectedLocalRev: null,
          name: bSl.name,
          date: bSl.date,
          notes: bSl.notes,
          isArchived: bSl.isArchived,
          updatedAt: bSl.updatedAt,
        })
        writeFreshEntries(bSl.id, orderedBackup, false)
      }
      continue
    }

    // Merge mode: cohesive unit check (setlist fields + ordered entries)
    if (existingLive !== undefined) {
      const existingLocalEntries = [...(localEntriesBySetlist.get(existingLive.id) ?? [])].sort(
        byEntryOrder,
      )
      // Record exact live entry membership so concurrent additions in another tab trip 'changed' (Sol R1 #2).
      setlistEntryIdsBySetlist.set(existingLive.id, {
        setlistId: existingLive.id,
        entryIds: existingLocalEntries.map((e) => e.id),
      })
      const sameLength = existingLocalEntries.length === orderedBackup.length
      const allEntriesMatch =
        sameLength &&
        orderedBackup.every((bEntry, idx) => {
          const localEntry = existingLocalEntries[idx]
          if (localEntry === undefined) return false
          const expectedArrId = arrIdMap.get(bEntry.arrangementId) ?? bEntry.arrangementId
          return entryMatches(localEntry, bEntry, expectedArrId, presence ? bEntry.position : idx)
        })

      if (setlistMatches(existingLive, bSl) && allEntriesMatch) {
        survivingSetlistIds.add(existingLive.id)
        for (const e of existingLocalEntries) survivingEntryIds.add(e.id)
        // Still record AM15 target checks for identical reused setlists (Sol R1 #2).
        for (const bEntry of orderedBackup) resolveEntryArrangement(bEntry)
      } else {
        setlistConflicts += 1
        conflictItems.push({
          kind: 'setlist',
          label: local.partialBackup ? bSl.name : existingLive.name,
        })
        if (strategy === 'keep-both') {
          survivingSetlistIds.add(existingLive.id)
          for (const e of existingLocalEntries) survivingEntryIds.add(e.id)
          const copyId = allocId(usedSetlistIds)
          setlistIdMap.set(bSl.id, copyId)
          survivingSetlistIds.add(copyId)
          setlistsOut.push({
            kind: 'create',
            id: copyId,
            expectedLocalRev: null,
            name: fitUtf16(`${bSl.name} ${options.copySuffix}`, LIMITS.setlistName),
            date: bSl.date,
            notes: bSl.notes,
            isArchived: bSl.isArchived,
            updatedAt: bSl.updatedAt,
          })
          writeFreshEntries(copyId, orderedBackup, true)
        } else if (strategy === 'keep-existing') {
          survivingSetlistIds.add(existingLive.id)
          for (const e of existingLocalEntries) survivingEntryIds.add(e.id)
        } else {
          survivingSetlistIds.add(existingLive.id)
          if (!setlistMatches(existingLive, bSl)) {
            setlistsOut.push({
              kind: 'update',
              id: existingLive.id,
              expectedLocalRev: localRevOf(existingLive),
              name: bSl.name,
              date: bSl.date,
              notes: bSl.notes,
              isArchived: bSl.isArchived,
            })
          }
          replaceEntriesInPlace(existingLive.id, orderedBackup, existingLocalEntries)
        }
      }
    } else if (existingAll !== undefined) {
      tombSetlists.add(bSl.id)
      const id = allocId(usedSetlistIds)
      setlistIdMap.set(bSl.id, id)
      survivingSetlistIds.add(id)
      setlistsOut.push({
        kind: 'create',
        id,
        expectedLocalRev: null,
        name: bSl.name,
        date: bSl.date,
        notes: bSl.notes,
        isArchived: bSl.isArchived,
        updatedAt: bSl.updatedAt,
      })
      writeFreshEntries(id, orderedBackup, true)
    } else {
      absentSetlists.add(bSl.id)
      usedSetlistIds.add(bSl.id)
      survivingSetlistIds.add(bSl.id)
      setlistsOut.push({
        kind: 'create',
        id: bSl.id,
        expectedLocalRev: null,
        name: bSl.name,
        date: bSl.date,
        notes: bSl.notes,
        isArchived: bSl.isArchived,
        updatedAt: bSl.updatedAt,
      })
      writeFreshEntries(bSl.id, orderedBackup, false)
    }
  }

  // 7. Replace mode soft-deletes across ALL 6 tables + surviving parent touchRev bumps (Sol R1 #5)
  if (mode === 'replace') {
    for (const song of liveSongs.values()) {
      if (!survivingSongIds.has(song.id)) {
        delSongs.push({ id: song.id, expectedLocalRev: localRevOf(song) })
      }
    }
    for (const arr of liveArrs.values()) {
      if (!survivingArrIds.has(arr.id)) {
        delArrs.push({ id: arr.id, expectedLocalRev: localRevOf(arr) })
        if (unchangedLiveSongs.has(arr.songId)) touchSongIds.add(arr.songId)
      }
    }
    for (const sl of liveSetlists.values()) {
      if (!survivingSetlistIds.has(sl.id)) {
        delSetlists.push({ id: sl.id, expectedLocalRev: localRevOf(sl) })
      }
    }
    const alreadyDeletingEntries = new Set(delEntries.map((d) => d.id))
    for (const entry of liveEntries.values()) {
      if (!survivingEntryIds.has(entry.id) && !alreadyDeletingEntries.has(entry.id)) {
        delEntries.push({ id: entry.id, expectedLocalRev: localRevOf(entry) })
      }
    }
    for (const tag of liveTags.values()) {
      if (!survivingTagIds.has(tag.id)) {
        delTags.push({ id: tag.id, expectedLocalRev: localRevOf(tag) })
      }
    }
    for (const link of liveSongTags.values()) {
      if (!survivingSongTagIds.has(link.id)) {
        delSongTags.push({ id: link.id, expectedLocalRev: localRevOf(link) })
        if (unchangedLiveSongs.has(link.songId)) touchSongIds.add(link.songId)
      } else if (renamedTagIds.has(link.tagId) && unchangedLiveSongs.has(link.songId)) {
        touchSongIds.add(link.songId)
      }
    }
    for (const link of songTagsOut) {
      if (renamedTagIds.has(link.tagId) && unchangedLiveSongs.has(link.songId)) {
        touchSongIds.add(link.songId)
      }
    }
  }

  const comparisons = archivedComparisons({ ...parsed, manifest }, mapComparisonId)
  const fresh =
    localEmpty &&
    !local.hasRecoveryWork &&
    local.conflictChecks.length === 0 &&
    [
      local.songs,
      local.arrangements,
      local.setlists,
      local.setlistEntries,
      local.tags,
      local.songTags,
    ].every((rows) => rows.size === 0)
  const includeArchivedConflicts = options.includeArchivedConflicts ?? fresh
  const archived = planArchivedConflicts({ manifest, chartsByArrangementId }, comparisons, local, {
    presence,
    songs: songsOut,
    arrangements: arrsOut,
    setlists: setlistsOut,
    tags: tagsOut,
    entries: entriesOut,
    deletedEntries: delEntries,
    deletedTags: delTags,
    songTags: songTagsOut,
    deletedSongTags: delSongTags,
    songIdMap,
    arrIdMap,
    setlistIdMap,
    mode,
    include: includeArchivedConflicts,
    suffix: options.recoveredSuffix ?? options.draftSuffix,
    newId,
  })
  const recovering = includeArchivedConflicts && archived.recoverableArchivedCount > 0
  const pinMembership = mode === 'replace' || (includeArchivedConflicts && comparisons.length > 0)
  if (comparisons.length > 0) {
    const checks = {
      song: [local.songs, absentSongs, tombSongs],
      arrangement: [local.arrangements, absentArrs, tombArrs],
      setlist: [local.setlists, absentSetlists, tombSetlists],
      setlistEntry: [local.setlistEntries, absentEntries, tombEntries],
      tag: [local.tags, absentTags, tombTags],
      songTag: [local.songTags, absentSongTags, tombSongTags],
    } as const
    function pin(type: keyof typeof checks, id: string): void {
      const [rows, absent, tombstones] = checks[type]
      const row = rows.get(id)
      if (!row) absent.add(id)
      else if (row.deletedAt !== null) tombstones.add(id)
    }
    for (const conflict of comparisons) {
      pin(conflict.entityType, conflict.entityId)
      if (conflict.entityType === 'arrangement') {
        if (conflict.local) pin('song', conflict.local.songId)
        if (conflict.remote) pin('song', conflict.remote.songId)
      }
    }
    for (const item of songsOut) if (item.kind === 'create') absentSongs.add(item.id)
    for (const item of arrsOut) if (item.kind === 'create') absentArrs.add(item.id)
    for (const item of setlistsOut) if (item.kind === 'create') absentSetlists.add(item.id)
    for (const item of tagsOut) if (item.kind === 'create') absentTags.add(item.id)
  }
  const prefCount = Object.keys(preferences).length
  const pendingDeletion = findPendingDeletion(
    local.tagDeletes,
    local.tags,
    local.songTags,
    tagsOut,
    songTagsOut,
  )
  let displacedTag: string | null = null
  let replaceBlocker: BackupRestorePreview['replaceBlocker'] = null
  if (mode === 'replace') {
    replaceBlocker = findTagDuplicate(liveTags.values(), liveSongTags.values(), {
      songs: liveSongs,
      tags: liveTags,
    })
    if (!replaceBlocker) {
      displacedTag = displacedTagLabel(liveTags.values(), tagsOut, local.tags)
      if (displacedTag !== null) replaceBlocker = 'tagIdentityConflict'
    }
  }
  const preview: BackupRestorePreview = {
    ...(local.fresh && comparisons.length ? { sourceIds } : {}),
    ...archived,
    replaceBlocker,
    displacedTag,
    pendingDeletion,
    includeArchivedConflicts,
    exportedAt: manifest.exportedAt,
    backupCounts: {
      songs: manifest.songs.length,
      arrangements: manifest.arrangements.length,
      setlists: manifest.setlists.length,
      tags: manifest.tags.length,
      unresolvedEdits: manifest.unresolvedEdits.length,
    },
    localEmpty,
    localCounts: {
      songs: liveSongs.size,
      arrangements: liveArrs.size,
      setlists: liveSetlists.size,
      tags: liveTags.size,
    },
    conflicts: {
      songs: songConflicts,
      arrangements: arrConflicts,
      setlists: setlistConflicts,
      total: songConflicts + arrConflicts + setlistConflicts,
      items: conflictItems,
    },
    effect: {
      songsAdded: songsOut.filter((s) => s.kind === 'create').length,
      songsUpdated: songsOut.filter((s) => s.kind === 'update').length,
      songsRemoved: delSongs.length,
      arrangementsAdded: arrsOut.filter((a) => a.kind === 'create').length,
      arrangementsUpdated: arrsOut.filter((a) => a.kind === 'update').length,
      arrangementsRemoved: delArrs.length,
      setlistsAdded: setlistsOut.filter((s) => s.kind === 'create').length,
      setlistsUpdated: setlistsOut.filter((s) => s.kind === 'update').length,
      setlistsRemoved: delSetlists.length,
      entriesAdded: entriesOut.filter((e) => e.kind === 'create').length,
      entriesUpdated: entriesOut.filter((e) => e.kind === 'update').length,
      entriesRemoved: delEntries.length,
      tagsAdded: tagsOut.filter((t) => t.kind === 'create').length,
      tagsUpdated: tagsOut.filter((t) => t.kind === 'update').length,
      tagsRemoved: delTags.length,
      songTagsAdded: songTagsOut.length,
      songTagsRemoved: delSongTags.length,
      unresolvedDraftsAdded,
    },
    preferenceCount: prefCount,
  }

  const selected = {
    song: survivingSongIds,
    arrangement: survivingArrIds,
    setlist: survivingSetlistIds,
    setlistEntry: survivingEntryIds,
    tag: survivingTagIds,
    songTag: survivingSongTagIds,
  }
  const survivors = ENTITY_TYPES.flatMap((type) =>
    [...selected[type]]
      .filter((id) => local[TABLE_OF[type]].get(id)?.deletedAt === null)
      .map((id) => ({ id, type })),
  )
  // Importing inert evidence again or changing preferences alone does not select
  // any live keeper and cannot displace pending associations.
  const changesEntities = Object.values(preview.effect).some((count) => count > 0)
  return {
    mode,
    ...((tagBlocked && changesEntities) ||
    unsettledRestore(local.tagDeletes, delTags, tagsOut, songTagsOut)
      ? { tagBlocked: true }
      : {}),
    ...(presence ? { presence } : {}),
    ...(activity ? { activity } : {}),
    ...(local.fresh ? { survivors } : {}),
    ...(parsed.recovery ? { evidence: parsed.recovery } : {}),
    ...(local.fresh && !parsed.recovery ? { additiveOnly: true } : {}),
    songs: songsOut,
    arrangements: arrsOut,
    setlists: setlistsOut,
    setlistEntries: entriesOut,
    tags: tagsOut,
    songTags: songTagsOut,
    touchSongIds: [...touchSongIds],
    deletes: {
      songs: delSongs,
      arrangements: delArrs,
      setlists: delSetlists,
      setlistEntries: delEntries,
      tags: delTags,
      songTags: delSongTags,
    },
    preferences: options.restorePreferences && prefCount > 0 ? preferences : null,
    preconditions: {
      partialBackup: mode === 'replace' && local.partialBackup === true,
      requireEmpty: recovering && fresh,
      conflictChecks: local.conflictChecks,
      blockedByDeletion: pendingDeletion !== null,
      liveSongs: revList(liveSongs),
      liveArrangements: revList(liveArrs),
      liveSetlists: revList(liveSetlists),
      liveSetlistEntries: revList(liveEntries),
      liveTags: revList(liveTags),
      liveSongTags: revList(liveSongTags),
      expectedAbsent: {
        songs: [...absentSongs],
        arrangements: [...absentArrs],
        setlists: [...absentSetlists],
        setlistEntries: [...absentEntries],
        tags: [...absentTags],
        songTags: [...absentSongTags],
      },
      expectedTombstoned: {
        songs: [...tombSongs],
        arrangements: [...tombArrs],
        setlists: [...tombSetlists],
        setlistEntries: [...tombEntries],
        tags: [...tombTags],
        songTags: [...tombSongTags],
      },
      setlistEntryIdsBySetlist: [...setlistEntryIdsBySetlist.values()],
      songTagPairsBySong: [...songTagPairsBySong.values()],
      linkedTargets: [...linkedTargets.values()],
      missingTargets: [...missingTargets.values()],
      fullLiveIds: {
        songs: pinMembership ? [...liveSongs.keys()] : null,
        arrangements: pinMembership ? [...liveArrs.keys()] : null,
        setlists: pinMembership ? [...liveSetlists.keys()] : null,
        setlistEntries: pinMembership ? [...liveEntries.keys()] : null,
        tags: [...liveTags.keys()],
        songTags: pinMembership ? [...liveSongTags.keys()] : null,
      },
    },
    preview,
  }
}

export function previewBackupRestore(
  parsed: ParsedBackup,
  local: BackupRestoreSnapshot,
  options: BackupRestoreOptions,
): BackupRestorePreview {
  return buildBackupRestorePlan(parsed, local, options).preview
}
