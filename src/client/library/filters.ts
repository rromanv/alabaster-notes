import { z } from 'zod'

import { foldKey } from '@/bootstrap/project'
import { compareStrings } from '@/copy'

/**
 * Only structured filters and the browsing order travel in a link. Search text and the
 * result order belong to the open Library session, never to the route.
 */
const BROWSE_SORTS = ['title', 'recent'] as const
export const MAX_SEARCH_LENGTH = 200
export const SORTS = ['relevance', ...BROWSE_SORTS] as const
export const STATUSES = ['active', 'drafts', 'archived'] as const

export type Sort = (typeof SORTS)[number]
export type Status = (typeof STATUSES)[number]

export interface ListQuery {
  readonly sort: (typeof BROWSE_SORTS)[number]
  readonly favorites: boolean
  readonly language: string | null
  readonly tags: readonly string[]
  readonly status: Status
}

export const DEFAULT_QUERY: ListQuery = {
  sort: 'title',
  favorites: false,
  language: null,
  tags: [],
  status: 'active',
}

const one = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value)
const many = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]

/** Reads a route query, keeping each valid part and dropping the rest. */
export function readQuery(raw: Readonly<Record<string, unknown>>): ListQuery {
  const pick = <T>(schema: z.ZodType<T>, value: unknown, fallback: T): T => {
    const parsed = schema.safeParse(value)
    return parsed.success ? parsed.data : fallback
  }
  // In old search links `sort` described the results, not the underlying list.
  const legacy = one(raw.q)
  const searching = typeof legacy === 'string' && legacy.trim() !== ''
  return {
    sort: pick(z.enum(BROWSE_SORTS), one(searching ? raw.browse : raw.sort), 'title'),
    favorites: one(raw.fav) === '1',
    language: pick(z.string().min(1).max(35).nullable(), one(raw.lang) ?? null, null),
    tags: many(raw.tag).filter((tag): tag is string => typeof tag === 'string' && tag.length > 0),
    status: pick(z.enum(STATUSES), one(raw.status), 'active'),
  }
}

/** The URL query for a list query; defaults are left out. */
export function writeQuery(query: ListQuery): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  if (query.sort !== 'title') out.sort = query.sort
  if (query.favorites) out.fav = '1'
  if (query.language !== null) out.lang = query.language
  if (query.tags.length > 0) out.tag = [...query.tags]
  if (query.status !== 'active') out.status = query.status
  return out
}

export interface ListSong {
  readonly id: string
  readonly title: string
  readonly language: string | null
  readonly isFavorite: boolean
  readonly isDraft: boolean
  readonly isArchived: boolean
  readonly touchedAt: number
}

export function matchesStatus(song: ListSong, status: Status): boolean {
  switch (status) {
    case 'active':
      return !song.isArchived
    case 'drafts':
      return song.isDraft && !song.isArchived
    case 'archived':
      return song.isArchived
  }
}

/**
 * Hits determine membership for every search order; only relevance uses their rank.
 */
export function applyQuery(
  songs: readonly ListSong[],
  query: ListQuery,
  tagsOf: (songId: string) => readonly string[],
  hits: readonly string[] | null,
  searchSort: Sort = 'relevance',
): ListSong[] {
  const wanted = new Set(query.tags)
  const order = hits === null ? query.sort : searchSort
  const rank = hits === null ? null : new Map(hits.map((id, index) => [id, index]))
  const language = query.language === null ? null : foldKey(query.language)
  const filtered = songs.filter(
    (song) =>
      (rank === null || rank.has(song.id)) &&
      matchesStatus(song, query.status) &&
      (!query.favorites || song.isFavorite) &&
      (language === null || (song.language !== null && foldKey(song.language) === language)) &&
      [...wanted].every((tag) => tagsOf(song.id).includes(tag)),
  )
  if (order === 'relevance' && rank !== null) {
    return filtered.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  }
  return filtered.sort(
    (a, b) =>
      (order === 'recent' ? b.touchedAt - a.touchedAt : 0) ||
      compareStrings(a.title, b.title) ||
      a.id.localeCompare(b.id),
  )
}
