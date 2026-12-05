import { z } from 'zod'

import { foldKey } from '@/bootstrap/project'

/**
 * Library sorting and filtering (B2 PLAN.md §6.1, LIB-04). The query lives in the URL, so Back
 * and reload keep it; anything invalid in the URL is dropped, never an error.
 */
export const SORTS = ['title', 'recent'] as const
export const STATUSES = ['active', 'drafts', 'archived'] as const

export type Sort = (typeof SORTS)[number]
export type Status = (typeof STATUSES)[number]

export interface ListQuery {
  readonly q: string
  readonly sort: Sort
  readonly favorites: boolean
  readonly language: string | null
  readonly tags: readonly string[]
  readonly status: Status
}

export const DEFAULT_QUERY: ListQuery = {
  q: '',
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
export function readQuery(raw: Readonly<Record<string, unknown>>, locked?: Status): ListQuery {
  const pick = <T>(schema: z.ZodType<T>, value: unknown, fallback: T): T => {
    const parsed = schema.safeParse(value)
    return parsed.success ? parsed.data : fallback
  }
  return {
    q: pick(z.string().max(200), one(raw.q), ''),
    sort: pick(z.enum(SORTS), one(raw.sort), 'title'),
    favorites: one(raw.fav) === '1',
    language: pick(z.string().min(1).max(35).nullable(), one(raw.lang) ?? null, null),
    tags: many(raw.tag).filter((tag): tag is string => typeof tag === 'string' && tag.length > 0),
    status: locked ?? pick(z.enum(STATUSES), one(raw.status), 'active'),
  }
}

/** The URL query for a list query; defaults are left out. */
export function writeQuery(query: ListQuery, locked?: Status): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  if (query.q !== '') out.q = query.q
  if (query.sort !== 'title') out.sort = query.sort
  if (query.favorites) out.fav = '1'
  if (query.language !== null) out.lang = query.language
  if (query.tags.length > 0) out.tag = [...query.tags]
  if (locked === undefined && query.status !== 'active') out.status = query.status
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

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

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
 * Filters and orders songs. `hits` is the search result in score order (null without a query):
 * with a query, results keep score order; ties never reorder silently.
 */
export function applyQuery(
  songs: readonly ListSong[],
  query: ListQuery,
  tagsOf: (songId: string) => readonly string[],
  hits: readonly string[] | null,
): ListSong[] {
  const wanted = new Set(query.tags)
  const language = query.language === null ? null : foldKey(query.language)
  const filtered = songs.filter(
    (song) =>
      matchesStatus(song, query.status) &&
      (!query.favorites || song.isFavorite) &&
      (language === null || (song.language !== null && foldKey(song.language) === language)) &&
      [...wanted].every((tag) => tagsOf(song.id).includes(tag)),
  )
  if (hits !== null) {
    const rank = new Map(hits.map((id, index) => [id, index]))
    return filtered
      .filter((song) => rank.has(song.id))
      .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  }
  return filtered.sort((a, b) =>
    query.sort === 'recent'
      ? b.touchedAt - a.touchedAt || collator.compare(a.title, b.title)
      : collator.compare(a.title, b.title) || a.id.localeCompare(b.id),
  )
}
