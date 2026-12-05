import { foldKey } from '@/bootstrap/project'

import type { EntityBody, EntityType } from '../../../shared/entities'
import type {
  ArrangementRecord,
  Flag,
  SetlistEntryRecord,
  SetlistRecord,
  SongRecord,
  SongTagRecord,
  TagRecord,
} from '../records'

/**
 * Records ↔ synced bodies (B2 PLAN.md §3.5). `recordOf` matches A3's snapshot projection;
 * `bodyOf` is its inverse: it drops the envelope, the derived index fields and the local-only
 * counters, turns flags back into booleans, and keeps every unknown field as it was.
 */
export interface RecordOfType {
  song: SongRecord
  arrangement: ArrangementRecord
  setlist: SetlistRecord
  setlistEntry: SetlistEntryRecord
  tag: TagRecord
  songTag: SongTagRecord
}

export const TABLE_OF = {
  song: 'songs',
  arrangement: 'arrangements',
  setlist: 'setlists',
  setlistEntry: 'setlistEntries',
  tag: 'tags',
  songTag: 'songTags',
} as const satisfies Record<EntityType, string>

/** Fields a record has that its body never carries. */
const ENVELOPE = ['id', 'libraryId', 'revision', 'updatedAt', 'deletedAt'] as const
const LOCAL_ONLY = ['localRev', 'touchRev', 'touchedAt'] as const
const DERIVED: Readonly<Record<EntityType, readonly string[]>> = {
  song: ['titleSort'],
  arrangement: [],
  setlist: [],
  setlistEntry: [],
  tag: ['normalizedLabel'],
  songTag: [],
}

const FLAGS = ['isFavorite', 'isDraft', 'isArchived'] as const

const flag = (value: boolean): Flag => (value ? 1 : 0)

export function bodyOf<T extends EntityType>(type: T, record: RecordOfType[T]): EntityBody<T> {
  const dropped = new Set<string>([...ENVELOPE, ...LOCAL_ONLY, ...DERIVED[type]])
  const body = Object.fromEntries(Object.entries(record).filter(([key]) => !dropped.has(key)))
  if (type === 'song') for (const key of FLAGS) body[key] = body[key] === 1
  return body as EntityBody<T>
}

export interface Envelope {
  readonly id: string
  readonly libraryId: string
  readonly revision: number | null
  readonly updatedAt: number
  readonly deletedAt: number | null
}

/** A body plus its envelope, with the same derived fields A3 adds to snapshot records. */
export function recordOf<T extends EntityType>(
  type: T,
  body: EntityBody<T>,
  envelope: Envelope,
): RecordOfType[T] {
  const base = { ...body, ...envelope }
  switch (type) {
    case 'song': {
      const song = body as EntityBody<'song'>
      return {
        ...base,
        titleSort: foldKey(song.title),
        isFavorite: flag(song.isFavorite),
        isDraft: flag(song.isDraft),
        isArchived: flag(song.isArchived),
      } as RecordOfType[T]
    }
    case 'tag':
      return {
        ...base,
        normalizedLabel: foldKey((body as EntityBody<'tag'>).label),
      } as RecordOfType[T]
    default:
      return base as RecordOfType[T]
  }
}

/** A record's local change counter; records written before B2 read 0. */
export function localRevOf(record: { readonly localRev?: number }): number {
  return record.localRev ?? 0
}

/** A song's change token for the search index and lists (AM3). */
export function touchRevOf(song: SongRecord): number {
  return song.touchRev ?? 0
}

export function touchedAtOf(song: SongRecord): number {
  return song.touchedAt ?? song.updatedAt
}
