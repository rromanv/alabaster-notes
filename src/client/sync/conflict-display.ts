import { format, formatCalendarDate, formatDateTime, t, type CopyKey } from '@/copy'
import type { ConflictRecord, OutboxEntry, SetlistRecord, SongRecord } from '@/db/records'
import type { ConflictLocalSnapshot } from '@/db/library/live'
import type { PinReview } from '@/db/library/recovery'
import { languageName } from '@/library/messages'

const PARENT_ORDER: Readonly<Record<string, number>> = {
  song: 0,
  setlist: 1,
  tag: 2,
  arrangement: 3,
  setlistEntry: 4,
  songTag: 5,
}

/** Orders parent conflicts (`song`, `setlist`, `tag`) before children so parent resolutions clean up first. */
export function orderConflicts(conflicts: readonly ConflictRecord[]): ConflictRecord[] {
  return [...conflicts].sort((a, b) => {
    const oa = PARENT_ORDER[a.entityType] ?? 9
    const ob = PARENT_ORDER[b.entityType] ?? 9
    if (oa !== ob) return oa - ob
    return a.createdAt - b.createdAt
  })
}

export function entityLabelKey(entityType: string): CopyKey {
  switch (entityType) {
    case 'song':
      return 'sync.entity.song'
    case 'arrangement':
      return 'sync.entity.arrangement'
    case 'setlist':
      return 'sync.entity.setlist'
    case 'setlistEntry':
      return 'sync.entity.setlistEntry'
    case 'tag':
      return 'sync.entity.tag'
    default:
      return 'sync.entity.songTag'
  }
}

export function keepEntityActionKey(entityType: string): CopyKey {
  switch (entityType) {
    case 'song':
      return 'action.keepSong'
    case 'setlist':
      return 'action.keepSetlist'
    case 'tag':
      return 'action.keepTag'
    default:
      return 'action.keepOtherDevice'
  }
}

function bodyObj(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
}

function strField(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key]
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null
}

/** Resolves the song ID a conflict belongs to (if `song`, `arrangement`, or `songTag`). */
export function conflictSongId(conflict: ConflictRecord): string | null {
  if (conflict.entityType === 'song') return conflict.entityId
  if (conflict.entityType === 'arrangement' || conflict.entityType === 'songTag') {
    const localSong = strField(bodyObj(conflict.local), 'songId')
    if (localSong !== null) return localSong
    return strField(bodyObj(conflict.remote), 'songId')
  }
  return null
}

/** True ONLY for a single live arrangement conflict whose parent song is live (exact COPY.md scope). */
export function isLiveArrangementConflict(
  conflict: ConflictRecord,
  songsById: ReadonlyMap<string, SongRecord>,
): boolean {
  if (conflict.entityType !== 'arrangement') return false
  if (conflict.localDeleted === true || conflict.remoteDeleted === true) return false
  if (conflict.conflictReason === 'parent-deleted') return false
  const songId = conflictSongId(conflict)
  if (songId === null) return false
  const parent = songsById.get(songId)
  return parent !== undefined && parent.deletedAt === null
}

/** Human-readable title for a conflict across all 6 entity types (zero hardcoded English strings). */
export function conflictDisplayTitle(
  conflict: ConflictRecord,
  songsById: ReadonlyMap<string, SongRecord>,
  setlistsById: ReadonlyMap<string, SetlistRecord>,
): string {
  const local = bodyObj(conflict.local)
  const remote = bodyObj(conflict.remote)
  switch (conflict.entityType) {
    case 'song':
      return (
        songsById.get(conflict.entityId)?.title ??
        strField(local, 'title') ??
        strField(remote, 'title') ??
        t('sync.entity.song')
      )
    case 'arrangement': {
      const songId = conflictSongId(conflict)
      const parentTitle = songId !== null ? songsById.get(songId)?.title : undefined
      const arrName = strField(local, 'name') ?? strField(remote, 'name')
      if (parentTitle !== undefined && arrName !== null) return `${parentTitle} — ${arrName}`
      return parentTitle ?? arrName ?? t('sync.entity.arrangement')
    }
    case 'setlist':
      return (
        setlistsById.get(conflict.entityId)?.name ??
        strField(local, 'name') ??
        strField(remote, 'name') ??
        t('sync.entity.setlist')
      )
    case 'setlistEntry': {
      const setlistId = strField(local, 'setlistId') ?? strField(remote, 'setlistId')
      return (
        (setlistId !== null ? setlistsById.get(setlistId)?.name : undefined) ??
        t('sync.entity.setlistEntry')
      )
    }
    case 'tag':
      return strField(local, 'label') ?? strField(remote, 'label') ?? t('sync.entity.tag')
    default: {
      const songId = conflictSongId(conflict)
      return (
        (songId !== null ? songsById.get(songId)?.title : undefined) ?? t('sync.entity.songTag')
      )
    }
  }
}

/** Unified truthful headline & body for any conflict list (AppShell, SongView, SyncSection, Dialog). */
export function conflictSummaryCopy(
  conflicts: readonly ConflictRecord[],
  songsById: ReadonlyMap<string, SongRecord>,
  setlistsById: ReadonlyMap<string, SetlistRecord>,
  snapshots?: ReadonlyMap<string, ConflictLocalSnapshot>,
): { readonly headline: string; readonly body: string } {
  const first = conflicts[0]
  if (conflicts.length !== 1 || first === undefined) {
    if (conflicts.some((item) => snapshots?.get(item.id)?.decision?.history.length))
      return { headline: t('sync.conflict.dialogTitle'), body: t('action.compareVersions') }
    return {
      headline: format('sync.conflict.multipleHeadline', { count: conflicts.length }),
      body: t('sync.conflict.multipleBody'),
    }
  }
  const title = conflictDisplayTitle(first, songsById, setlistsById)
  const decision = snapshots?.get(first.id)?.decision
  if (decision?.history.length)
    return {
      headline: format('sync.conflict.historyHeadline', { title }),
      body: t('sync.conflict.historyWarning'),
    }
  if (decision?.equal)
    return { headline: t('sync.conflict.equalHeadline'), body: t('sync.conflict.equalBody') }
  if (first.conflictReason === 'live-children') {
    return {
      headline: format('sync.conflict.liveChildrenHeadline', { title }),
      body: t('sync.conflict.liveChildrenBody'),
    }
  }
  if (first.remoteDeleted === true || first.conflictReason === 'parent-deleted') {
    return {
      headline: format('sync.conflict.remoteDeletedHeadline', { title }),
      body:
        first.localDeleted === true
          ? t('sync.conflict.bothDeletedBody')
          : first.entityType === 'songTag' && first.conflictReason === 'parent-deleted'
            ? t('sync.conflict.songTagParentDeletedBody')
            : t('sync.conflict.remoteDeletedBody'),
    }
  }
  if (first.localDeleted === true) {
    return {
      headline: format('sync.conflict.localDeletedHeadline', { title }),
      body: t('sync.conflict.localDeletedBody'),
    }
  }
  const liveArr = isLiveArrangementConflict(first, songsById)
  return {
    headline: format('sync.conflict.headline', { title }),
    body: liveArr
      ? t('sync.conflict.body')
      : first.entityType === 'song'
        ? t('sync.conflict.songBody')
        : t('sync.conflict.entityBody'),
  }
}

export interface RejectedItemDisplay {
  readonly title: string
  readonly editTo: string | null
}

/** Human-readable title and optional edit route for a rejected outbox item (Neon #4, AGENTS.md). */
export function rejectedItemInfo(
  entry: OutboxEntry,
  songsById: ReadonlyMap<string, SongRecord>,
  setlistsById: ReadonlyMap<string, SetlistRecord>,
): RejectedItemDisplay {
  const mutObj = bodyObj(entry.mutation)
  const body = bodyObj(mutObj.body)
  switch (entry.entityType) {
    case 'song': {
      const live = songsById.get(entry.entityId)
      return {
        title: live?.title ?? strField(body, 'title') ?? t('sync.entity.song'),
        editTo: live !== undefined ? `/songs/${live.id}` : null,
      }
    }
    case 'arrangement': {
      const songId = strField(body, 'songId')
      const song = songId !== null ? songsById.get(songId) : undefined
      const arrName = strField(body, 'name')
      const title =
        song !== undefined && arrName !== null
          ? `${song.title} — ${arrName}`
          : (song?.title ?? arrName ?? t('sync.entity.arrangement'))
      return {
        title,
        editTo: song !== undefined ? `/songs/${song.id}` : null,
      }
    }
    case 'setlist': {
      const live = setlistsById.get(entry.entityId)
      return {
        title: live?.name ?? strField(body, 'name') ?? t('sync.entity.setlist'),
        editTo: live !== undefined ? `/setlists/${live.id}` : null,
      }
    }
    case 'setlistEntry': {
      const setlistId = strField(body, 'setlistId')
      const setlist = setlistId !== null ? setlistsById.get(setlistId) : undefined
      return {
        title: setlist?.name ?? t('sync.entity.setlistEntry'),
        editTo: setlist !== undefined ? `/setlists/${setlist.id}` : null,
      }
    }
    case 'tag':
      return {
        title: strField(body, 'label') ?? t('sync.entity.tag'),
        editTo: null,
      }
    default: {
      const songId = strField(body, 'songId')
      const song = songId !== null ? songsById.get(songId) : undefined
      return {
        title: song?.title ?? t('sync.entity.songTag'),
        editTo: song !== undefined ? `/songs/${song.id}` : null,
      }
    }
  }
}

export interface ComparisonRow {
  readonly label: string
  readonly localText: string
  readonly remoteText: string
  readonly differs: boolean
}

function formatVal(
  key: string,
  val: unknown,
  songsById: ReadonlyMap<string, SongRecord>,
  tagLabels: ReadonlyMap<string, string>,
): string {
  if (val === null || val === undefined || val === '') return '—'
  if (typeof val === 'boolean') return val ? t('sync.value.yes') : t('sync.value.no')
  if (key === 'language' && typeof val === 'string') return languageName(val)
  if (key === 'date' && typeof val === 'string') return formatCalendarDate(val)
  if (key === 'position' && typeof val === 'number') return String(val + 1)
  if (key === 'songId' && typeof val === 'string') {
    return songsById.get(val)?.title ?? t('sync.entity.song')
  }
  if (key === 'tagId' && typeof val === 'string') {
    return tagLabels.get(val) ?? t('sync.entity.tag')
  }
  if (typeof val === 'string' || typeof val === 'number') return String(val)
  return JSON.stringify(val)
}

const fieldsByType: Readonly<Record<string, readonly [string, CopyKey][]>> = {
  song: [
    ['title', 'sync.field.title'],
    ['alternateTitle', 'sync.field.alternateTitle'],
    ['language', 'sync.field.language'],
    ['sourceReference', 'sync.field.sourceReference'],
    ['notes', 'sync.field.notes'],
    ['isFavorite', 'sync.field.isFavorite'],
    ['isDraft', 'sync.field.isDraft'],
    ['isArchived', 'sync.field.isArchived'],
  ],
  arrangement: [
    ['name', 'sync.field.arrangement'],
    ['source', 'sync.field.chart'],
  ],
  setlist: [
    ['name', 'sync.field.name'],
    ['date', 'sync.field.date'],
    ['notes', 'sync.field.notes'],
    ['isArchived', 'sync.field.isArchived'],
  ],
  setlistEntry: [
    ['songTitle', 'sync.field.title'],
    ['arrangementName', 'sync.field.arrangement'],
    ['position', 'sync.field.order'],
    ['keyOverride', 'sync.field.keyOverride'],
    ['capoOverride', 'sync.field.capoOverride'],
    ['notes', 'sync.field.notes'],
  ],
  tag: [['label', 'sync.field.tag']],
  songTag: [
    ['songId', 'sync.field.song'],
    ['tagId', 'sync.field.tag'],
  ],
}

/** Pins contain their own historical endpoints. Substituting today's linked labels
 * here would show a different item on a renamed or displaced association. */
export function protectedItem(review: PinReview) {
  const versions = review.versions.map(({ type, body, updatedAt }) => {
    const fields = (fieldsByType[type] ?? []).flatMap(([key, label]) => {
      if (key === 'songId' || key === 'tagId' || body[key] == null || body[key] === '') return []
      return [{ label: t(label), text: formatVal(key, body[key], new Map(), new Map()) }]
    })
    return { kind: t(entityLabelKey(type)), date: formatDateTime(updatedAt), fields }
  })
  const title =
    review.versions
      .map(
        ({ body }) => strField(body, 'title') ?? strField(body, 'name') ?? strField(body, 'label'),
      )
      .find((value) => value !== null) ??
    versions[0]?.kind ??
    t('sync.protected.heading')
  return { title, versions, review }
}

/** Builds structured field-by-field comparison rows with human labels (zero raw UUIDs) and diff highlighting. */
export function buildComparisonRows(
  conflict: ConflictRecord,
  songsById: ReadonlyMap<string, SongRecord>,
  tagLabels: ReadonlyMap<string, string>,
): ComparisonRow[] {
  const local = bodyObj(conflict.local)
  const remote = bodyObj(conflict.remote)
  const fields = fieldsByType[conflict.entityType] ?? []
  const rows: ComparisonRow[] = []
  for (const [key, labelKey] of fields) {
    const localText =
      conflict.localDeleted === true ? '—' : formatVal(key, local[key], songsById, tagLabels)
    const remoteText =
      conflict.remoteDeleted === true ? '—' : formatVal(key, remote[key], songsById, tagLabels)
    if (localText === '—' && remoteText === '—') continue
    rows.push({
      label: t(labelKey),
      localText,
      remoteText,
      differs: localText !== remoteText,
    })
  }
  return rows
}

export function formatSyncTimestamp(timestamp: number): string {
  return formatDateTime(timestamp)
}
