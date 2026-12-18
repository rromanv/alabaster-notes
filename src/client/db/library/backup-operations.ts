import type { Dexie } from 'dexie'

import {
  reviewedRestore,
  type BackupRestoreCommitPlan,
  type PlannedDelete,
  type PlannedEntityRevCheck,
} from '@/backup/plan'
import { remapEvidence } from '@/backup/evidence'
import { checkRestoreTags } from '@/backup/archived-conflicts'
import {
  displacedTagLabel,
  findPendingDeletion,
  findTagDuplicate,
  unsettledRestore,
} from '@/backup/tag-duplicates'
import { applyPresence } from '@/backup/schema'
import { utf8Bytes } from '@/bootstrap/snapshot'

import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES, type EntityType } from '../../../shared/entities'
import { libraryTables, type SongRecord } from '../records'

import { commitRecovery } from './recovery'
import { isReplica, pinSurvivors, queueRestore, replicaOwner, type ReplicaEdit } from './commands'
import { readBackupRestoreSnapshot } from './live'
import type { WriteDeps } from './operations'
import { entityKey, ownsRecord, readEditableWork, requireEnrollment } from './ownership'
import { BACKUP_PREFERENCE_KEYS, PREFERENCE_SCHEMAS } from './preferences'
import { bodyOf, localRevOf, recordOf, TABLE_OF, touchRevOf, type RecordOfType } from './records'
import { failureOf, writeQueuedEdit, type WriteResult } from './writes'

class RestoreChanged extends Error {
  override readonly name = 'Changed'
}

class PendingChild extends RestoreChanged {}

type RestoreResult =
  | Exclude<WriteResult<void>, { kind: 'changed' }>
  | { readonly kind: 'changed'; readonly reason?: 'pending-child' }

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
  T extends {
    readonly libraryId: string
    readonly deletedAt: number | null
    readonly localRev?: number
  },
>(
  actualById: ReadonlyMap<string, T>,
  checks: readonly PlannedEntityRevCheck[],
  libraryId: string,
): void {
  for (const check of checks) {
    const row = actualById.get(check.id)
    if (row === undefined || row.deletedAt !== null || localRevOf(row) !== check.localRev) {
      throw new RestoreChanged('live rev mismatch')
    }
    // Check the original row before recordOf can replace its envelope with the active one.
    if (!ownsRecord(row, libraryId)) throw new Error('Restore ownership unavailable')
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
  reviewed: BackupRestoreCommitPlan,
): Promise<RestoreResult> {
  const now = (deps.now ?? Date.now)()
  const newId = deps.newId ?? (() => crypto.randomUUID())

  const work = async (db: Dexie): Promise<WriteResult<void>> => {
    const tables = libraryTables(db)
    const entityTables = Object.values(TABLE_OF).map((name) => db.table(name))
    const fresh = isReplica(db)
    const edits: ReplicaEdit[] = []

    await db.transaction(
      'rw',
      fresh
        ? db.tables
        : [...entityTables, tables.outbox, tables.preferences, tables.conflicts, tables.meta],
      async (transaction) => {
        await requireEnrollment(db, deps.session)
        const snapshot = await readBackupRestoreSnapshot(db, deps.session)
        const plan = reviewedRestore(reviewed, snapshot)
        if (plan === 'invalid') throw new RestoreInvalid('Unreviewed restore')
        if (!plan || deps.access.library()?.db !== db) throw new RestoreChanged('Preview changed')
        if (fresh && plan.tagBlocked) throw new PendingChild('Pending tag or association')
        if ((plan.additiveOnly && plan.mode === 'replace') || (plan.evidence && !fresh))
          throw new RestoreInvalid('Unsupported recovery target')
        const {
          songs: songsById,
          arrangements: arrsById,
          setlists: setlistsById,
          setlistEntries: entriesById,
          tags: tagsById,
          songTags: songTagsById,
          conflictChecks: checks,
          tagDeletes,
        } = snapshot
        const songsAll = [...songsById.values()]
        const arrsAll = [...arrsById.values()]
        const setlistsAll = [...setlistsById.values()]
        const entriesAll = [...entriesById.values()]
        const tagsAll = [...tagsById.values()]
        const songTagsAll = [...songTagsById.values()]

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
        const { libraryId } = deps.session
        if (
          pre.requireEmpty &&
          (snapshot.hasRecoveryWork ||
            [songsAll, arrsAll, setlistsAll, entriesAll, tagsAll, songTagsAll].some(
              (rows) => rows.length,
            ))
        )
          throw new RestoreChanged('target no longer empty')
        if (JSON.stringify(checks) !== JSON.stringify(pre.conflictChecks))
          throw new RestoreChanged('conflict history changed')
        verifyLiveRevs(songsById, pre.liveSongs, libraryId)
        verifyLiveRevs(arrsById, pre.liveArrangements, libraryId)
        verifyLiveRevs(setlistsById, pre.liveSetlists, libraryId)
        verifyLiveRevs(entriesById, pre.liveSetlistEntries, libraryId)
        verifyLiveRevs(tagsById, pre.liveTags, libraryId)
        verifyLiveRevs(songTagsById, pre.liveSongTags, libraryId)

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
          tagDeletes,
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
        const deleting = new Set<string>()
        for (const type of Object.keys(TABLE_OF) as EntityType[]) {
          for (const item of plan.deletes[TABLE_OF[type]]) deleting.add(entityKey(type, item.id))
        }
        if (
          plan.tagBlocked ||
          unsettledRestore(tagDeletes, plan.deletes.tags, plan.tags, plan.songTags)
        )
          throw new PendingChild('Tag work still settling')
        const editable = await readEditableWork(transaction, deps.session, undefined, deleting)
        if (plan.mode === 'replace' && editable.partialBackup !== pre.partialBackup) {
          throw new RestoreChanged('Backup coverage changed')
        }
        if (!fresh && editable.losesPrerequisite) throw new PendingChild('Pending child work')

        if (plan.evidence?.length) {
          const records = remapEvidence(plan.evidence)
          const group = crypto.randomUUID()
          await db.table('archiveEvidence').add({
            id: group,
            group,
            libraryId: deps.session.libraryId,
            owner: await replicaOwner(db, deps.session),
            records,
          })
        }

        const presence = plan.presence
        const activity = plan.activity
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
          if (!ownsRecord(record, libraryId)) {
            throw new RestoreInvalid('library mismatch')
          }
          if (type === 'song') {
            const song = record as SongRecord
            record = {
              ...song,
              touchRev: touchRevOf(song) + 1,
              touchedAt: kind === 'put' ? (activity?.[base.id] ?? preserveUpdatedAt ?? now) : now,
            } as RecordOfType[T]
          }
          const included = presence?.[base.id]
          if (kind === 'put' && included) applyPresence(type, record, included)
          if (kind !== 'touch') {
            const body = bodyOf(type, record as never)
            const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(body)
            if (!parsed.success || utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES) {
              throw new RestoreInvalid(`${type} body`)
            }
          }
          if (fresh && kind !== 'touch')
            edits.push({
              id: record.id,
              type,
              prior: await db.table<RecordOfType[T], string>(TABLE_OF[type]).get(record.id),
              desired: record,
              kind,
            })
          await db.table(TABLE_OF[type]).put(record)
          if (fresh) return
          if (kind === 'touch') return
          await writeQueuedEdit(tables, deps.session, editable, type, record, kind, now, newId)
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

        if (fresh && edits.length) {
          await pinSurvivors(db, deps.session, plan.survivors ?? [], edits, now, plan.mode)
          await queueRestore(db, deps.session, edits, now)
        }
        // 6. Write selected portable preferences atomically inside the SAME transaction (AM3; zero outbox).
        if (plan.preferences !== null) {
          for (const key of BACKUP_PREFERENCE_KEYS) {
            if (!Object.hasOwn(plan.preferences, key)) continue
            const rawVal = plan.preferences[key]
            const parsed = PREFERENCE_SCHEMAS[key].safeParse(rawVal)
            if (!parsed.success) continue
            const existing = await tables.preferences.get(key)
            if (existing && !ownsRecord(existing, deps.session.libraryId)) {
              throw new Error('Restore ownership unavailable')
            }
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
    return await commitRecovery(deps, work)
  } catch (error: unknown) {
    const inner = (error as { inner?: unknown } | null)?.inner
    if (error instanceof PendingChild || inner instanceof PendingChild) {
      return { kind: 'changed', reason: 'pending-child' }
    }
    if (error instanceof RestoreChanged || inner instanceof RestoreChanged)
      return { kind: 'changed' }
    if (error instanceof RestoreInvalid || inner instanceof RestoreInvalid)
      return { kind: 'invalid' }
    return failureOf(error)
  }
}
