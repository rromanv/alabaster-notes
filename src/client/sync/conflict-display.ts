import type { CopyKey } from '@/copy/en'
import type { ConflictRecord, SetlistRecord, SongRecord } from '@/db/records'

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

/** Human-readable title for a conflict across all 6 entity types. */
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
        'Song'
      )
    case 'arrangement': {
      const songId = conflictSongId(conflict)
      const parentTitle = songId !== null ? songsById.get(songId)?.title : undefined
      const arrName = strField(local, 'name') ?? strField(remote, 'name')
      if (parentTitle !== undefined && arrName !== null) return `${parentTitle} — ${arrName}`
      return parentTitle ?? arrName ?? 'Arrangement'
    }
    case 'setlist':
      return (
        setlistsById.get(conflict.entityId)?.name ??
        strField(local, 'name') ??
        strField(remote, 'name') ??
        'Setlist'
      )
    case 'setlistEntry': {
      const setlistId = strField(local, 'setlistId') ?? strField(remote, 'setlistId')
      return (setlistId !== null ? setlistsById.get(setlistId)?.name : undefined) ?? 'Setlist song'
    }
    case 'tag':
      return strField(local, 'label') ?? strField(remote, 'label') ?? 'Tag'
    default: {
      const songId = conflictSongId(conflict)
      return (songId !== null ? songsById.get(songId)?.title : undefined) ?? 'Song tag'
    }
  }
}

export interface ComparisonRow {
  readonly label: string
  readonly localText: string
  readonly remoteText: string
  readonly differs: boolean
}

function formatVal(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—'
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  if (typeof val === 'string' || typeof val === 'number') return String(val)
  return JSON.stringify(val)
}

/** Builds structured field-by-field comparison rows with explicit `differs` highlighting. */
export function buildComparisonRows(conflict: ConflictRecord): ComparisonRow[] {
  const local = bodyObj(conflict.local)
  const remote = bodyObj(conflict.remote)
  const fieldsByType: Readonly<Record<string, readonly [string, string][]>> = {
    song: [
      ['title', 'Title'],
      ['alternateTitle', 'Alternate title'],
      ['language', 'Language'],
      ['sourceReference', 'Source'],
      ['notes', 'Notes'],
      ['isFavorite', 'Favorite'],
      ['isDraft', 'Draft'],
      ['isArchived', 'Archived'],
    ],
    arrangement: [
      ['name', 'Arrangement'],
      ['source', 'Chart'],
    ],
    setlist: [
      ['name', 'Name'],
      ['date', 'Date'],
      ['notes', 'Notes'],
    ],
    setlistEntry: [
      ['position', 'Order'],
      ['keyOverride', 'Key override'],
      ['capoOverride', 'Capo override'],
      ['notes', 'Notes'],
    ],
    tag: [['label', 'Tag']],
    songTag: [
      ['songId', 'Song'],
      ['tagId', 'Tag'],
    ],
  }
  const fields = fieldsByType[conflict.entityType] ?? []
  const rows: ComparisonRow[] = []
  for (const [key, label] of fields) {
    const localText = conflict.localDeleted === true ? '—' : formatVal(local[key])
    const remoteText = conflict.remoteDeleted === true ? '—' : formatVal(remote[key])
    if (localText === '—' && remoteText === '—') continue
    rows.push({ label, localText, remoteText, differs: localText !== remoteText })
  }
  return rows
}

export function formatSyncTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp))
}
