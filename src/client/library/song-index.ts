import MiniSearch, { type SearchResult } from 'minisearch'

import {
  describeSong,
  tokenize,
  type ArrangementInput,
  type RowSummary,
  type SongDocument,
  type SongInput,
} from './search'

/**
 * The MiniSearch index (B2 PLAN.md §5). Loaded lazily, so the app's first screen doesn't carry it.
 */
const FIELDS = ['title', 'alternateTitle', 'authors', 'tags', 'keys', 'language', 'lyrics'] as const

function createIndex(): MiniSearch<SongDocument> {
  return new MiniSearch<SongDocument>({
    fields: [...FIELDS],
    storeFields: [],
    // Our tokenizer normalises; MiniSearch must not lower-case or split differently.
    tokenize,
    processTerm: (term) => term,
    searchOptions: {
      tokenize,
      processTerm: (term) => term,
      combineWith: 'AND',
      boost: { title: 3, alternateTitle: 2, authors: 1.5, tags: 1.5 },
      prefix: (_term, index, terms) => index === terms.length - 1,
      fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
    },
  })
}

export class SongIndex {
  readonly #index = createIndex()
  /** The change token each indexed song had (§17 AM3), to skip songs that haven't changed. */
  readonly #tokens = new Map<string, number>()
  readonly #summaries = new Map<string, RowSummary>()

  get size(): number {
    return this.#tokens.size
  }

  ids(): string[] {
    return [...this.#tokens.keys()]
  }

  tokenOf(id: string): number | undefined {
    return this.#tokens.get(id)
  }

  summaryOf(id: string): RowSummary | undefined {
    return this.#summaries.get(id)
  }

  upsert(
    song: SongInput,
    token: number,
    arrangements: readonly ArrangementInput[],
    tags: readonly string[],
  ): void {
    const { document, summary } = describeSong(song, arrangements, tags)
    if (this.#index.has(song.id)) this.#index.discard(song.id)
    this.#index.add(document)
    this.#tokens.set(song.id, token)
    this.#summaries.set(song.id, summary)
  }

  remove(id: string): void {
    if (this.#index.has(id)) this.#index.discard(id)
    this.#tokens.delete(id)
    this.#summaries.delete(id)
  }

  /** Song ids in score order. An empty query matches nothing (the list shows everything). */
  search(query: string): string[] {
    if (tokenize(query).length === 0) return []
    return this.#index.search(query).map((result: SearchResult) => String(result.id))
  }
}
