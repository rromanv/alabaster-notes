import { foldKey } from '@/bootstrap/project'
import { translationsOf } from '@/copy'
import type { BackupRestoreSnapshot, ConflictCheck } from '@/db/library/live'
import { fitUtf16, LIMITS } from '../../shared/limits'
import type {
  BackupRestoreMode,
  PlannedArrangementWrite,
  PlannedDelete,
  PlannedSetlistEntryWrite,
  PlannedSetlistWrite,
  PlannedSongTagWrite,
  PlannedSongWrite,
  PlannedTagWrite,
} from './plan'
import type { BackupOpenConflict, ParsedBackup } from './schema'

export type ArchivedOutcome =
  | 'included'
  | 'ordinaryCopy'
  | 'keptExisting'
  | 'skippedDeleted'
  | 'deleted'
  | 'relationship'
  | 'reserved'
  | 'spelling'
  | 'skipped'
  | 'duplicate'
  | 'copy'
  | 'draft'

export interface ArchivedPair {
  readonly conflict: BackupOpenConflict
  readonly local: ArchivedOutcome
  readonly remote: ArchivedOutcome
  readonly known?: ConflictCheck['status']
}

interface RecoveryPlan {
  songs: PlannedSongWrite[]
  arrangements: PlannedArrangementWrite[]
  setlists: PlannedSetlistWrite[]
  tags: PlannedTagWrite[]
  entries: readonly PlannedSetlistEntryWrite[]
  deletedEntries: readonly PlannedDelete[]
  deletedTags: readonly PlannedDelete[]
  songTags: readonly PlannedSongTagWrite[]
  deletedSongTags: readonly PlannedDelete[]
  songIdMap: ReadonlyMap<string, string>
  arrIdMap: ReadonlyMap<string, string>
  setlistIdMap: ReadonlyMap<string, string>
  mode: BackupRestoreMode
  include: boolean
  suffix: string
  newId: () => string
}

type SideBody<Kind extends BackupOpenConflict['entityType']> = Extract<
  BackupOpenConflict,
  { entityType: Kind }
>['local']

function songKey(body: SideBody<'song'>): string {
  return JSON.stringify([
    body.title,
    body.alternateTitle,
    body.language,
    body.notes,
    body.sourceReference,
    body.isFavorite,
    body.isDraft,
    body.isArchived,
  ])
}

function setlistKey(body: SideBody<'setlist'>): string {
  return JSON.stringify([body.name, body.date, body.notes, body.isArchived ?? false])
}

function arrangementKey(body: Omit<SideBody<'arrangement'>, 'songId'>): string {
  return JSON.stringify([body.name, body.source, body.createdAt])
}

export function recoveredTitle(base: string, suffix: string): string {
  const prefix = fitUtf16(base, Math.max(0, LIMITS.title - suffix.length - 1))
  return prefix ? `${prefix} ${suffix}` : fitUtf16(suffix, LIMITS.title)
}

function indexById<Row extends { id: string }>(rows: readonly Row[]): Map<string, Row> {
  return new Map(rows.map((row) => [row.id, row]))
}

function matchesSurvivor<Body>(
  rows: ReadonlyMap<string, Body>,
  sourceId: string,
  targetId: string | undefined,
  keyOf: (row: Body) => string,
  key: string,
): boolean {
  return [sourceId, targetId].some((id) => {
    const row = id && rows.get(id)
    return row ? keyOf(row) === key : false
  })
}

// A folded name can belong to multiple IDs after sync. No one ID can then claim it exclusively.
function claimLabel(owners: Map<string, string | null>, norm: string, id: string): void {
  const prior = owners.get(norm)
  owners.set(norm, prior === undefined || prior === id ? id : null)
}

export function checkRestoreTags(
  checks: readonly ConflictCheck[],
  tags: BackupRestoreSnapshot['tags'],
  writes: readonly PlannedTagWrite[],
  deletes: readonly PlannedDelete[],
) {
  const finalTags = new Map<string, string>()
  for (const tag of tags.values()) {
    if (tag.deletedAt === null) finalTags.set(tag.id, tag.label)
  }
  for (const tag of deletes) finalTags.delete(tag.id)
  for (const tag of writes) finalTags.set(tag.id, tag.label)
  const liveLabels = new Map<string, string | null>()
  for (const [id, label] of finalTags) claimLabel(liveLabels, foldKey(label), id)

  const reserved = new Map<string, string | null>()
  const blockedLabels = new Set<string>()
  if (!checks.length) return { finalTags, liveLabels, reserved, blockedLabels }
  const remote = new Set<string>()
  const copyNames = new Map<string, Set<string>>()
  const suffixes = translationsOf('sync.conflict.copySuffix')
  function copiesOf(label: string): Set<string> {
    return new Set(suffixes.map((suffix) => foldKey(fitUtf16(`${label} ${suffix}`, LIMITS.tag))))
  }
  for (const check of checks) {
    if (check.status !== 'open' || check.remoteDeleted || check.remoteLabel === null) continue
    const id = check.entityId
    const norm = foldKey(check.remoteLabel)
    remote.add(norm)
    claimLabel(reserved, norm, id)
    const label = finalTags.get(id)
    if (label === undefined) continue
    const names = copiesOf(label)
    copyNames.set(id, names)
    for (const name of names) claimLabel(reserved, name, id)
  }

  for (const tag of writes) {
    const norm = foldKey(tag.label)
    const owner = reserved.get(norm)
    if (owner !== undefined && owner !== tag.id) blockedLabels.add(norm)

    // Save as New Copy uses the post-restore name in either locale. The remote version
    // replaces the original ID, so even its own remote label can collide with the clone.
    const names = copyNames.get(tag.id)
    if (!names) continue
    const prior = tags.get(tag.id)
    const oldNames = prior?.deletedAt === null ? copiesOf(prior.label) : undefined
    for (const name of names) {
      if (oldNames?.has(name)) continue
      const survivor = liveLabels.get(name)
      if (
        remote.has(name) ||
        reserved.get(name) === null ||
        (survivor !== undefined && survivor !== tag.id)
      ) {
        blockedLabels.add(norm)
      }
    }
  }
  return { finalTags, liveLabels, reserved, blockedLabels }
}

// Matching the source before a keep-both rename is different from matching what survives locally.
function ordinaryOutcome(
  sourceId: string,
  targetId: string | undefined,
  matchesSource: boolean,
  matchesFinal: boolean,
): ArchivedOutcome | null {
  if (matchesSource) {
    if (!targetId) return 'skippedDeleted'
    if (targetId !== sourceId) return 'ordinaryCopy'
    return matchesFinal ? 'included' : 'keptExisting'
  }
  return matchesFinal ? 'included' : null
}

export function planArchivedConflicts(
  parsed: ParsedBackup,
  local: BackupRestoreSnapshot,
  plan: RecoveryPlan,
) {
  const { manifest, chartsByArrangementId } = parsed
  const { finalTags, liveLabels, reserved, blockedLabels } = checkRestoreTags(
    local.conflictChecks,
    local.tags,
    plan.tags,
    plan.deletedTags,
  )
  const blockedByTagConflict = blockedLabels.size > 0
  if (!manifest.openConflicts.length) {
    return { archived: [], recoverableArchivedCount: 0, blockedByTagConflict }
  }
  const songs = indexById(manifest.songs)
  const arrangements = indexById(manifest.arrangements)
  const setlists = indexById(manifest.setlists)
  const tags = indexById(manifest.tags)
  const used = new Set<string>()
  for (const rows of [
    local.songs,
    local.arrangements,
    local.tags,
    local.setlists,
    local.setlistEntries,
    local.songTags,
  ]) {
    for (const id of rows.keys()) used.add(id)
  }
  for (const rows of [
    manifest.songs,
    manifest.arrangements,
    manifest.tags,
    manifest.setlists,
    manifest.setlistEntries,
    manifest.songTags,
    manifest.unresolvedEdits,
    manifest.openConflicts,
    plan.songs,
    plan.arrangements,
    plan.setlists,
    plan.tags,
    plan.entries,
    plan.songTags,
    local.conflictChecks,
  ]) {
    for (const row of rows) used.add(row.id)
  }
  for (const entry of manifest.setlistEntries) used.add(entry.arrangementId)
  for (const check of local.conflictChecks) used.add(check.entityId)
  for (const edit of manifest.unresolvedEdits) {
    used.add(edit.songId)
    if (edit.arrangementId) used.add(edit.arrangementId)
  }
  for (const pair of manifest.openConflicts) {
    used.add(pair.entityId)
    for (const body of [pair.local, pair.remote]) {
      if ('songId' in body) used.add(body.songId)
      if ('tagId' in body) used.add(body.tagId)
      if ('setlistId' in body) used.add(body.setlistId)
      if ('arrangementId' in body) used.add(body.arrangementId)
    }
  }
  function allocate(): string {
    let id = plan.newId()
    while (used.has(id)) id = plan.newId()
    used.add(id)
    return id
  }

  const history = indexById(local.conflictChecks)
  const active = new Set<string>()
  for (const check of local.conflictChecks) {
    if (check.status !== 'open') continue
    active.add(`${check.entityType}:${check.entityId}`)
  }

  // Replace drops every original that was not retained. Copy the ordinary plan into indexes
  // once, so recovered versions can never change a later decision about ordinary rows.
  const finalSongs = new Map<string, SideBody<'song'>>()
  const finalSets = new Map<string, SideBody<'setlist'>>()
  const finalArrangements = new Map<string, SideBody<'arrangement'>>()
  const merge = plan.mode === 'merge'
  for (const row of local.songs.values()) {
    if (row.deletedAt === null && (merge || plan.songIdMap.get(row.id) === row.id)) {
      finalSongs.set(row.id, {
        ...row,
        isDraft: !!row.isDraft,
        isFavorite: !!row.isFavorite,
        isArchived: !!row.isArchived,
      })
    }
  }
  for (const row of local.setlists.values()) {
    if (row.deletedAt === null && (merge || plan.setlistIdMap.get(row.id) === row.id))
      finalSets.set(row.id, row)
  }
  for (const row of plan.songs) finalSongs.set(row.id, row)
  for (const row of plan.setlists) finalSets.set(row.id, row)
  for (const row of local.arrangements.values()) {
    if (
      row.deletedAt === null &&
      finalSongs.has(row.songId) &&
      (merge || plan.arrIdMap.get(row.id) === row.id)
    ) {
      finalArrangements.set(row.id, row)
    }
  }
  for (const row of plan.arrangements) finalArrangements.set(row.id, row)

  // Only a surviving, childless local item can stand in for a previous metadata copy.
  // A normal backup parent is compared by its original and remapped IDs instead.
  const standaloneSongs = new Map<string, number>()
  const standaloneSets = new Map<string, number>()
  const priorDrafts = new Map<string, Map<string, number>>()
  // A shorter suffix retains more of the parent title. Use that more specific match
  // before consuming a truncated title that could also cover another parent.
  const suffixes = [
    ...new Set([plan.suffix, ...translationsOf('backup.archived.recoveredSuffix')]),
  ].sort((left, right) => left.length - right.length)
  function countCopy(copies: Map<string, number>, key: string): void {
    copies.set(key, (copies.get(key) ?? 0) + 1)
  }
  if (merge) {
    // An archived entity can survive locally even if its ordinary backup row was deleted.
    // Keep source and remapped IDs out of the copy pool regardless of pair order.
    const direct = new Set<string>()
    const mappings = {
      song: plan.songIdMap,
      setlist: plan.setlistIdMap,
      arrangement: plan.arrIdMap,
    }
    for (const { entityType, entityId } of manifest.openConflicts) {
      if (entityType !== 'song' && entityType !== 'setlist' && entityType !== 'arrangement')
        continue
      direct.add(`${entityType}:${entityId}`)
      const mapped = mappings[entityType].get(entityId)
      if (mapped) direct.add(`${entityType}:${mapped}`)
    }
    const linkedSongs = new Set(plan.songTags.map((link) => link.songId))
    const deletedLinks = new Set(plan.deletedSongTags.map((link) => link.id))
    for (const link of local.songTags.values()) {
      if (link.deletedAt === null && !deletedLinks.has(link.id) && finalTags.has(link.tagId)) {
        linkedSongs.add(link.songId)
      }
    }
    for (const [id, row] of finalArrangements) {
      linkedSongs.add(row.songId)
      const parent = finalSongs.get(row.songId)
      if (
        !parent?.isDraft ||
        !local.arrangements.has(id) ||
        arrangements.has(id) ||
        direct.has(`arrangement:${id}`)
      )
        continue
      const key = arrangementKey(row)
      const titles = priorDrafts.get(key) ?? new Map<string, number>()
      countCopy(titles, parent.title)
      priorDrafts.set(key, titles)
    }
    for (const [id, row] of finalSongs) {
      if (
        local.songs.has(id) &&
        !songs.has(id) &&
        !direct.has(`song:${id}`) &&
        !linkedSongs.has(id)
      ) {
        countCopy(standaloneSongs, songKey(row))
      }
    }
    const populatedSets = new Set(plan.entries.map((entry) => entry.setlistId))
    const removed = new Set(plan.deletedEntries.map((entry) => entry.id))
    for (const entry of local.setlistEntries.values()) {
      if (entry.deletedAt === null && !removed.has(entry.id)) populatedSets.add(entry.setlistId)
    }
    for (const [id, row] of finalSets) {
      if (
        local.setlists.has(id) &&
        !setlists.has(id) &&
        !direct.has(`setlist:${id}`) &&
        !populatedSets.has(id)
      ) {
        countCopy(standaloneSets, setlistKey(row))
      }
    }
  }
  const exactLabels = new Set(finalTags.values())
  const newLabels = new Map<string, string>()
  const added = new Set<string>()
  const reused = new Set<string>()
  let recoverableArchivedCount = 0

  // Each previous recovery covers at most one source entity, including both identical sides.
  function reuse(identity: string, copies: Map<string, number>, key: string): boolean {
    if (reused.has(identity)) return true
    const available = copies.get(key) ?? 0
    if (!available) return false
    copies.set(key, available - 1)
    reused.add(identity)
    return true
  }

  function recover(key: string, outcome: 'copy' | 'draft', write: () => void): ArchivedOutcome {
    if (added.has(key)) return plan.include ? 'duplicate' : 'skipped'
    added.add(key)
    recoverableArchivedCount++
    if (!plan.include) return 'skipped'
    write()
    return outcome
  }

  function decide(pair: BackupOpenConflict, side: 'local' | 'remote'): ArchivedOutcome {
    if (side === 'local' ? pair.localDeleted : pair.remoteDeleted) return 'deleted'
    const id = pair.entityId
    switch (pair.entityType) {
      case 'setlistEntry':
      case 'songTag':
        return 'relationship'
      case 'song': {
        const body = pair[side]
        const key = songKey(body)
        const source = songs.get(id)
        const target = plan.songIdMap.get(id)
        const result = ordinaryOutcome(
          id,
          target,
          source !== undefined && songKey(source) === key,
          matchesSurvivor(finalSongs, id, target, songKey, key),
        )
        if (result) return result
        const identity = `song:${id}:${key}`
        if (reuse(identity, standaloneSongs, key)) return 'included'
        return recover(identity, 'copy', () => {
          plan.songs.push({
            ...body,
            kind: 'create',
            expectedLocalRev: null,
            id: allocate(),
            alternateTitle: body.alternateTitle ?? null,
            notes: body.notes ?? null,
            sourceReference: body.sourceReference ?? null,
          })
        })
      }
      case 'setlist': {
        const body = pair[side]
        const key = setlistKey(body)
        const source = setlists.get(id)
        const target = plan.setlistIdMap.get(id)
        const result = ordinaryOutcome(
          id,
          target,
          source !== undefined && setlistKey(source) === key,
          matchesSurvivor(finalSets, id, target, setlistKey, key),
        )
        if (result) return result
        const identity = `setlist:${id}:${key}`
        if (reuse(identity, standaloneSets, key)) return 'included'
        return recover(identity, 'copy', () => {
          plan.setlists.push({
            kind: 'create',
            expectedLocalRev: null,
            id: allocate(),
            name: body.name,
            date: body.date ?? null,
            notes: body.notes ?? null,
            isArchived: body.isArchived ?? false,
          })
        })
      }
      case 'arrangement': {
        const body = pair[side]
        const key = arrangementKey(body)
        const source = arrangements.get(id)
        const target = plan.arrIdMap.get(id)
        const matchesSource =
          source !== undefined &&
          source.songId === body.songId &&
          source.name === body.name &&
          (source.createdAt ?? undefined) === body.createdAt &&
          chartsByArrangementId.get(id) === body.source
        const matchesFinal = [id, target].some((candidate) => {
          const row = candidate && finalArrangements.get(candidate)
          return (
            row &&
            (row.songId === body.songId || row.songId === plan.songIdMap.get(body.songId)) &&
            arrangementKey(row) === key
          )
        })
        const result = ordinaryOutcome(id, target, matchesSource, matchesFinal)
        if (result) return result
        const identity = `arrangement:${id}:${body.songId}:${key}`
        const base = songs.get(body.songId)?.title ?? body.name
        const titles = priorDrafts.get(key)
        if (titles) {
          for (const suffix of suffixes) {
            if (reuse(identity, titles, recoveredTitle(base, suffix))) return 'included'
          }
        }
        return recover(identity, 'draft', () => {
          const songId = allocate()
          plan.songs.push({
            kind: 'create',
            expectedLocalRev: null,
            id: songId,
            title: recoveredTitle(base, plan.suffix),
            alternateTitle: null,
            language: null,
            sourceReference: null,
            notes: null,
            isFavorite: false,
            isArchived: false,
            isDraft: true,
          })
          plan.arrangements.push({
            ...body,
            kind: 'create',
            expectedLocalRev: null,
            songId,
            id: allocate(),
          })
        })
      }
      case 'tag': {
        const { label } = pair[side]
        const norm = foldKey(label)
        if (blockedLabels.has(norm)) return 'reserved'
        if (exactLabels.has(label)) return 'included'
        if (liveLabels.has(norm)) return 'spelling'
        if (tags.get(id)?.label === label) return 'keptExisting'
        if (reserved.has(norm)) return 'reserved'
        if (newLabels.has(norm) && newLabels.get(norm) !== label)
          return plan.include ? 'spelling' : 'skipped'
        newLabels.set(norm, label)
        return recover(`tag:${norm}`, 'copy', () => {
          plan.tags.push({ kind: 'create', expectedLocalRev: null, id: allocate(), label })
        })
      }
    }
  }

  const archived = manifest.openConflicts.map((conflict): ArchivedPair => ({
    conflict,
    known: active.has(`${conflict.entityType}:${conflict.entityId}`)
      ? 'open'
      : history.get(conflict.id)?.status,
    local: decide(conflict, 'local'),
    remote: decide(conflict, 'remote'),
  }))
  return { archived, recoverableArchivedCount, blockedByTagConflict }
}
