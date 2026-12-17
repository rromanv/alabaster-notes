import type { Table } from 'dexie'

import { checkRestoreTags } from '@/backup/archived-conflicts'
import type { BackupRestoreCommitPlan, PlannedDelete, PlannedEntityRevCheck } from '@/backup/plan'
import { displacedTagLabel, findPendingDeletion, findTagDuplicate } from '@/backup/tag-duplicates'
import { utf8Bytes } from '@/bootstrap/snapshot'

import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES, type EntityType } from '../../../shared/entities'
import type { Mutation } from '../../../shared/mutations'
import { libraryTables, type OutboxEntry, type SongRecord } from '../records'

import { ACCOUNT_LOCK } from './access'
import { readConflictChecks, readTagDeletes } from './live'
import type { WriteDeps } from './operations'
import { BACKUP_PREFERENCE_KEYS, PREFERENCE_SCHEMAS } from './preferences'
import { bodyOf, localRevOf, recordOf, TABLE_OF, touchRevOf, type RecordOfType } from './records'
import { checkIdentity, failureOf, type WriteResult } from './writes'

class RestoreChanged extends Error {
  override readonly name = 'Changed'
}

class RestoreInvalid extends Error {
  override readonly name = 'Invalid'
}

function sameIdSet(
  actual: readonly { readonly id: string }[],
  expected: readonly string[],
): boolean {
  if (actual.length !== expected.length) return false
  const set = new Set(expected)
  return actual.every((row) => set.has(row.id))
}

function verifyLiveRevs<
  T extends { readonly id: string; readonly deletedAt: number | null; readonly localRev?: number },
>(actualById: ReadonlyMap<string, T>, checks: readonly PlannedEntityRevCheck[]): void {
  for (const check of checks) {
    const row = actualById.get(check.id)
    if (row === undefined || row.deletedAt !== null || localRevOf(row) !== check.localRev) {
      throw new RestoreChanged('live rev mismatch')
    }
  }
}

function verifyAbsent<T>(actualById: ReadonlyMap<string, T>, ids: readonly string[]): void {
  for (const id of ids) {
    if (actualById.has(id)) throw new RestoreChanged(`expected absent: ${id}`)
  }
}

function verifyTombstoned<T extends { readonly deletedAt: number | null }>(
  actualById: ReadonlyMap<string, T>,
  ids: readonly string[],
): void {
  for (const id of ids) {
    const row = actualById.get(id)
    if (row === undefined || row.deletedAt === null) {
      throw new RestoreChanged(`expected tombstone: ${id}`)
    }
  }
}

/**
 * Commits a validated full-library backup restore plan in ONE atomic Dexie transaction across
 * all 6 entity tables, `outbox`, AND `preferences` (C2 PLAN.md §2.4, AM3, AM4, AM15, AM16).
 * Preserves existing `revision`, `localRev`, and `touchRev` on in-place updates; never resurrects
 * tombstones; rolls back completely on stale preview, validation error, or `QuotaExceededError`.
 */
export async function restoreBackup(
  deps: WriteDeps,
  plan: BackupRestoreCommitPlan,
): Promise<WriteResult<void>> {
  const now = (deps.now ?? Date.now)()
  const newId = deps.newId ?? (() => crypto.randomUUID())

  const work = async (): Promise<WriteResult<void>> => {
    const db = await checkIdentity(deps.access, deps.session)
    const tables = libraryTables(db)
    const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))

    await db.transaction(
      'rw',
      [...entityTables, tables.outbox, tables.preferences, tables.conflicts],
      async () => {
        // 1. Read current state of all 6 entity tables inside the transaction.
        const [songsAll, arrsAll, setlistsAll, entriesAll, tagsAll, songTagsAll] =
          await Promise.all([
            tables.songs.toArray(),
            tables.arrangements.toArray(),
            tables.setlists.toArray(),
            tables.setlistEntries.toArray(),
            tables.tags.toArray(),
            tables.songTags.toArray(),
          ])

        const songsById = new Map(songsAll.map((r) => [r.id, r]))
        const arrsById = new Map(arrsAll.map((r) => [r.id, r]))
        const setlistsById = new Map(setlistsAll.map((r) => [r.id, r]))
        const entriesById = new Map(entriesAll.map((r) => [r.id, r]))
        const tagsById = new Map(tagsAll.map((r) => [r.id, r]))
        const songTagsById = new Map(songTagsAll.map((r) => [r.id, r]))

        const liveSongs = songsAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )
        const liveArrs = arrsAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )
        const liveSetlists = setlistsAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )
        const liveEntries = entriesAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )
        const liveTags = tagsAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )
        const liveSongTags = songTagsAll.filter(
          (r) => r.deletedAt === null && r.libraryId === deps.session.libraryId,
        )

        // 2. Verify bidirectional preconditions before writing any row (AM4, AM15, AM16).
        const pre = plan.preconditions
        if (
          pre.requireEmpty &&
          [songsAll, arrsAll, setlistsAll, entriesAll, tagsAll, songTagsAll].some(
            (rows) => rows.length > 0,
          )
        ) {
          throw new RestoreChanged('target no longer empty')
        }
        const checks = await readConflictChecks(db, pre.conflictTargets, pre.hasOrdinaryTags)
        if (JSON.stringify(checks) !== JSON.stringify(pre.conflictChecks)) {
          throw new RestoreChanged('conflict history or reserved tags changed')
        }
        verifyLiveRevs(songsById, pre.liveSongs)
        verifyLiveRevs(arrsById, pre.liveArrangements)
        verifyLiveRevs(setlistsById, pre.liveSetlists)
        verifyLiveRevs(entriesById, pre.liveSetlistEntries)
        verifyLiveRevs(tagsById, pre.liveTags)
        verifyLiveRevs(songTagsById, pre.liveSongTags)

        verifyAbsent(songsById, pre.expectedAbsent.songs)
        verifyAbsent(arrsById, pre.expectedAbsent.arrangements)
        verifyAbsent(setlistsById, pre.expectedAbsent.setlists)
        verifyAbsent(entriesById, pre.expectedAbsent.setlistEntries)
        verifyAbsent(tagsById, pre.expectedAbsent.tags)
        verifyAbsent(songTagsById, pre.expectedAbsent.songTags)

        verifyTombstoned(songsById, pre.expectedTombstoned.songs)
        verifyTombstoned(arrsById, pre.expectedTombstoned.arrangements)
        verifyTombstoned(setlistsById, pre.expectedTombstoned.setlists)
        verifyTombstoned(entriesById, pre.expectedTombstoned.setlistEntries)
        verifyTombstoned(tagsById, pre.expectedTombstoned.tags)
        verifyTombstoned(songTagsById, pre.expectedTombstoned.songTags)

        if (!sameIdSet(liveTags, pre.fullLiveIds.tags)) {
          throw new RestoreChanged('live tags changed')
        }
        const { blockedLabels } = checkRestoreTags(checks, tagsById, plan.tags, plan.deletes.tags)
        if (blockedLabels.size > 0) {
          throw new RestoreInvalid('reserved tag label')
        }
        if (pre.fullLiveIds.songs !== null && !sameIdSet(liveSongs, pre.fullLiveIds.songs)) {
          throw new RestoreChanged('live songs changed')
        }
        if (
          pre.fullLiveIds.arrangements !== null &&
          !sameIdSet(liveArrs, pre.fullLiveIds.arrangements)
        ) {
          throw new RestoreChanged('live arrangements changed')
        }
        if (
          pre.fullLiveIds.setlists !== null &&
          !sameIdSet(liveSetlists, pre.fullLiveIds.setlists)
        ) {
          throw new RestoreChanged('live setlists changed')
        }
        if (
          pre.fullLiveIds.setlistEntries !== null &&
          !sameIdSet(liveEntries, pre.fullLiveIds.setlistEntries)
        ) {
          throw new RestoreChanged('live setlistEntries changed')
        }
        if (
          pre.fullLiveIds.songTags !== null &&
          !sameIdSet(liveSongTags, pre.fullLiveIds.songTags)
        ) {
          throw new RestoreChanged('live songTags changed')
        }
        if (plan.mode !== 'replace' && plan.deletes.tags.length > 0) {
          throw new RestoreInvalid('merge cannot delete tags')
        }
        const tombstones = new Set(pre.expectedTombstoned.tags)
        for (const tag of plan.tags) {
          if (tag.kind === 'create' && tagsById.has(tag.id)) throw new RestoreChanged('tag arrived')
          if (
            tag.tombstoneId !== undefined &&
            (tag.kind !== 'create' ||
              !tombstones.has(tag.tombstoneId) ||
              tagsById.get(tag.tombstoneId)?.libraryId !== deps.session.libraryId)
          ) {
            throw new RestoreInvalid('invalid tag copy source')
          }
        }
        const deletedLinks = new Set(pre.expectedTombstoned.songTags)
        for (const link of plan.songTags) {
          if (songTagsById.has(link.id)) throw new RestoreChanged('tag link arrived')
          if (
            link.tombstoneId !== undefined &&
            (!deletedLinks.has(link.tombstoneId) ||
              songTagsById.get(link.tombstoneId)?.libraryId !== deps.session.libraryId)
          ) {
            throw new RestoreInvalid('invalid tag link copy source')
          }
        }
        const pendingDeletion = findPendingDeletion(
          await readTagDeletes(db, deps.session),
          tagsById,
          songTagsById,
          plan.tags,
          plan.songTags,
        )
        if ((pendingDeletion !== null) !== pre.blockedByDeletion) {
          throw new RestoreChanged('outstanding tag deletion changed')
        }
        if (pendingDeletion) throw new RestoreInvalid('outstanding tag deletion')
        if (plan.mode === 'replace') {
          const duplicate = findTagDuplicate(liveTags, liveSongTags, {
            songs: new Set(liveSongs.map((song) => song.id)),
            tags: new Set(liveTags.map((tag) => tag.id)),
          })
          if (duplicate) throw new RestoreInvalid(duplicate)
          if (displacedTagLabel(liveTags, plan.tags, tagsById) !== null) {
            throw new RestoreInvalid('tag identity conflict')
          }
        }

        const liveEntriesBySetlist = new Map<string, { readonly id: string }[]>()
        for (const entry of liveEntries) {
          const list = liveEntriesBySetlist.get(entry.setlistId) ?? []
          list.push(entry)
          liveEntriesBySetlist.set(entry.setlistId, list)
        }
        for (const check of pre.setlistEntryIdsBySetlist) {
          const actual = liveEntriesBySetlist.get(check.setlistId) ?? []
          if (!sameIdSet(actual, check.entryIds)) {
            throw new RestoreChanged(`setlist entries changed: ${check.setlistId}`)
          }
        }

        const liveTagIdsBySong = new Map<string, Set<string>>()
        for (const link of liveSongTags) {
          const set = liveTagIdsBySong.get(link.songId) ?? new Set<string>()
          set.add(link.tagId)
          liveTagIdsBySong.set(link.songId, set)
        }
        for (const check of pre.songTagPairsBySong) {
          const actual = liveTagIdsBySong.get(check.songId) ?? new Set<string>()
          if (actual.size !== check.tagIds.length || !check.tagIds.every((id) => actual.has(id))) {
            throw new RestoreChanged(`song tag links changed: ${check.songId}`)
          }
        }

        for (const link of pre.linkedTargets) {
          const arr = arrsById.get(link.arrangementId)
          const song = songsById.get(link.songId)
          if (
            arr === undefined ||
            arr.deletedAt !== null ||
            localRevOf(arr) !== link.arrangementLocalRev ||
            song === undefined ||
            song.deletedAt !== null ||
            localRevOf(song) !== link.songLocalRev ||
            arr.songId !== song.id
          ) {
            throw new RestoreChanged('linked target changed')
          }
        }

        const plannedSoftDeleteArrIds = new Set(plan.deletes.arrangements.map((d) => d.id))
        for (const target of pre.missingTargets) {
          const arr = arrsById.get(target.arrangementId)
          const song = arr === undefined ? undefined : songsById.get(arr.songId)
          const bothLive =
            arr !== undefined &&
            arr.deletedAt === null &&
            song !== undefined &&
            song.deletedAt === null
          if (target.kind === 'not-both-live') {
            if (bothLive) throw new RestoreChanged('expected missing target became live')
          } else {
            // Replace mode (AM16): either already absent/tombstoned OR live at expectedLiveRev & soft-deleted now.
            if (target.expectedLiveRev !== null) {
              if (
                arr === undefined ||
                arr.deletedAt !== null ||
                localRevOf(arr) !== target.expectedLiveRev ||
                !plannedSoftDeleteArrIds.has(arr.id)
              ) {
                throw new RestoreChanged('expected soft-deleted live target changed')
              }
            } else if (arr !== undefined && arr.deletedAt === null) {
              throw new RestoreChanged('expected absent/tombstoned target became live')
            }
          }
        }

        // 3. Shared writer matching `writes.ts` validation, lineage, and outbox coalescing.
        async function writeOutbox(
          outbox: Table<OutboxEntry, number>,
          type: EntityType,
          record: RecordOfType[EntityType],
          mutation: Mutation,
        ): Promise<void> {
          const waiting = await outbox
            .where('[entityType+entityId]')
            .equals([type, record.id])
            .filter(
              (entry) =>
                entry.status === 'pending' &&
                entry.attempts === 0 &&
                entry.userId === deps.session.userId &&
                entry.libraryId === deps.session.libraryId,
            )
            .first()
          if (waiting?.seq !== undefined) {
            await outbox.update(waiting.seq, { opId: newId(), mutation })
            return
          }
          await outbox.add({
            opId: newId(),
            userId: deps.session.userId,
            libraryId: deps.session.libraryId,
            entityType: type,
            entityId: record.id,
            baseRevision: record.revision,
            mutation,
            status: 'pending',
            attempts: 0,
            createdAt: now,
          })
        }

        async function commitEntity<T extends EntityType>(
          type: T,
          base: RecordOfType[T],
          kind: 'put' | 'delete' | 'touch',
          preserveUpdatedAt?: number,
        ): Promise<void> {
          const stamp = kind === 'put' && preserveUpdatedAt !== undefined ? preserveUpdatedAt : now
          let record = {
            ...base,
            localRev: localRevOf(base) + 1,
            ...(kind === 'touch' ? {} : { updatedAt: stamp }),
            ...(kind === 'delete' ? { deletedAt: now } : {}),
          } as RecordOfType[T]
          if (record.libraryId !== deps.session.libraryId) {
            throw new RestoreInvalid('library mismatch')
          }
          if (type === 'song') {
            const song = record as SongRecord
            record = {
              ...song,
              touchRev: touchRevOf(song) + 1,
              touchedAt:
                kind === 'put' && preserveUpdatedAt !== undefined ? preserveUpdatedAt : now,
            } as RecordOfType[T]
          }
          if (kind !== 'touch') {
            const body = bodyOf(type, record as never)
            const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(body)
            if (!parsed.success || utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES) {
              throw new RestoreInvalid(`${type} body`)
            }
          }
          await db.table(TABLE_OF[type]).put(record)
          if (kind === 'touch') return
          const body = bodyOf(type, record as never)
          const mutation: Mutation = kind === 'delete' ? { op: 'delete' } : { op: 'put', body }
          await writeOutbox(tables.outbox, type, record, mutation)
          const openConflict = await tables.conflicts
            .where('[entityType+entityId]')
            .equals([type, record.id])
            .filter((entry) => entry.status === 'open')
            .first()
          if (openConflict !== undefined) {
            await tables.conflicts.put({
              ...openConflict,
              local: body,
              localDeleted: kind === 'delete',
              localUpdatedAt: now,
            })
          }
        }

        async function applyDeletes<T extends EntityType>(
          type: T,
          map: ReadonlyMap<string, RecordOfType[T]>,
          items: readonly PlannedDelete[],
        ): Promise<void> {
          for (const item of items) {
            const existing = map.get(item.id)
            if (
              existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== item.expectedLocalRev
            ) {
              throw new RestoreChanged(`delete target changed: ${type}:${item.id}`)
            }
            await commitEntity(type, existing, 'delete')
          }
        }

        // 4. Execute soft-deletes first (Replace mode / setlist replace-existing).
        await applyDeletes('setlistEntry', entriesById, plan.deletes.setlistEntries)
        await applyDeletes('setlist', setlistsById, plan.deletes.setlists)
        await applyDeletes('songTag', songTagsById, plan.deletes.songTags)
        await applyDeletes('arrangement', arrsById, plan.deletes.arrangements)
        await applyDeletes('song', songsById, plan.deletes.songs)
        await applyDeletes('tag', tagsById, plan.deletes.tags)

        // 5. Upsert tags, songs, arrangements, songTags, setlists, setlistEntries.
        for (const tag of plan.tags) {
          const existing = tag.kind === 'update' ? tagsById.get(tag.id) : undefined
          if (
            tag.kind === 'update' &&
            (existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== tag.expectedLocalRev)
          ) {
            throw new RestoreChanged(`tag changed: ${tag.id}`)
          }
          const rec = recordOf(
            'tag',
            { label: tag.label },
            {
              id: tag.id,
              libraryId: deps.session.libraryId,
              revision: existing?.revision ?? null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity(
            'tag',
            existing === undefined ? rec : { ...rec, localRev: localRevOf(existing) },
            'put',
            tag.kind === 'create' ? tag.updatedAt : undefined,
          )
        }

        for (const song of plan.songs) {
          const existing = song.kind === 'update' ? songsById.get(song.id) : undefined
          if (
            song.kind === 'update' &&
            (existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== song.expectedLocalRev)
          ) {
            throw new RestoreChanged(`song changed: ${song.id}`)
          }
          const rec = recordOf(
            'song',
            {
              title: song.title,
              language: song.language,
              isFavorite: song.isFavorite,
              isDraft: song.isDraft,
              isArchived: song.isArchived,
              ...(song.alternateTitle === null ? {} : { alternateTitle: song.alternateTitle }),
              ...(song.notes === null ? {} : { notes: song.notes }),
              ...(song.sourceReference === null ? {} : { sourceReference: song.sourceReference }),
            },
            {
              id: song.id,
              libraryId: deps.session.libraryId,
              revision: existing?.revision ?? null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity(
            'song',
            existing === undefined
              ? rec
              : { ...rec, localRev: localRevOf(existing), touchRev: touchRevOf(existing) },
            'put',
            song.kind === 'create' ? song.updatedAt : undefined,
          )
        }

        for (const arr of plan.arrangements) {
          const existing = arr.kind === 'update' ? arrsById.get(arr.id) : undefined
          if (
            arr.kind === 'update' &&
            (existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== arr.expectedLocalRev)
          ) {
            throw new RestoreChanged(`arrangement changed: ${arr.id}`)
          }
          const rec = recordOf(
            'arrangement',
            {
              songId: arr.songId,
              name: arr.name,
              source: arr.source,
              ...(arr.createdAt === undefined ? {} : { createdAt: arr.createdAt }),
            },
            {
              id: arr.id,
              libraryId: deps.session.libraryId,
              revision: existing?.revision ?? null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity(
            'arrangement',
            existing === undefined ? rec : { ...rec, localRev: localRevOf(existing) },
            'put',
            arr.kind === 'create' ? arr.updatedAt : undefined,
          )
        }

        for (const link of plan.songTags) {
          const rec = recordOf(
            'songTag',
            { songId: link.songId, tagId: link.tagId },
            {
              id: link.id,
              libraryId: deps.session.libraryId,
              revision: null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity('songTag', rec, 'put', link.updatedAt)
        }

        // Touch unchanged live songs affected by child adds/deletes or tag renames (MiniSearch).
        for (const songId of plan.touchSongIds) {
          const existing = songsById.get(songId)
          if (existing === undefined || existing.deletedAt !== null) {
            throw new RestoreChanged(`touch target changed: ${songId}`)
          }
          await commitEntity('song', existing, 'touch')
        }

        for (const sl of plan.setlists) {
          const existing = sl.kind === 'update' ? setlistsById.get(sl.id) : undefined
          if (
            sl.kind === 'update' &&
            (existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== sl.expectedLocalRev)
          ) {
            throw new RestoreChanged(`setlist changed: ${sl.id}`)
          }
          const rec = recordOf(
            'setlist',
            {
              name: sl.name,
              ...(sl.date === null ? {} : { date: sl.date }),
              ...(sl.notes === null ? {} : { notes: sl.notes }),
              isArchived: sl.isArchived,
            },
            {
              id: sl.id,
              libraryId: deps.session.libraryId,
              revision: existing?.revision ?? null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity(
            'setlist',
            existing === undefined ? rec : { ...rec, localRev: localRevOf(existing) },
            'put',
            sl.kind === 'create' ? sl.updatedAt : undefined,
          )
        }

        for (const entry of plan.setlistEntries) {
          const existing = entry.kind === 'update' ? entriesById.get(entry.id) : undefined
          if (
            entry.kind === 'update' &&
            (existing === undefined ||
              existing.deletedAt !== null ||
              localRevOf(existing) !== entry.expectedLocalRev)
          ) {
            throw new RestoreChanged(`setlist entry changed: ${entry.id}`)
          }
          const rec = recordOf(
            'setlistEntry',
            {
              setlistId: entry.setlistId,
              position: entry.position,
              arrangementId: entry.arrangementId,
              keyOverride: entry.keyOverride,
              capoOverride: entry.capoOverride,
              ...(entry.notes === null ? {} : { notes: entry.notes }),
              ...(entry.arrangementName === null ? {} : { arrangementName: entry.arrangementName }),
              ...(entry.songTitle === null ? {} : { songTitle: entry.songTitle }),
            },
            {
              id: entry.id,
              libraryId: deps.session.libraryId,
              revision: existing?.revision ?? null,
              updatedAt: now,
              deletedAt: null,
            },
          )
          await commitEntity(
            'setlistEntry',
            existing === undefined ? rec : { ...rec, localRev: localRevOf(existing) },
            'put',
            entry.kind === 'create' ? entry.updatedAt : undefined,
          )
        }

        // 6. Write selected portable preferences atomically inside the SAME transaction (AM3; zero outbox).
        if (plan.preferences !== null) {
          for (const key of BACKUP_PREFERENCE_KEYS) {
            if (!Object.hasOwn(plan.preferences, key)) continue
            const rawVal = plan.preferences[key]
            const parsed = PREFERENCE_SCHEMAS[key].safeParse(rawVal)
            if (!parsed.success) continue
            await tables.preferences.put({
              key,
              libraryId: deps.session.libraryId,
              value: parsed.data,
              updatedAt: now,
            })
          }
        }
      },
    )
    return { kind: 'ok', value: undefined }
  }

  try {
    const locks = deps.access.locks
    return await (locks === undefined
      ? work()
      : locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work))
  } catch (error: unknown) {
    if (error instanceof RestoreChanged) return { kind: 'changed' }
    if (error instanceof RestoreInvalid) return { kind: 'invalid' }
    const inner = (error as { inner?: unknown } | null)?.inner
    if (inner instanceof RestoreChanged) return { kind: 'changed' }
    if (inner instanceof RestoreInvalid) return { kind: 'invalid' }
    return failureOf(error)
  }
}
