import MiniSearch from 'minisearch'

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
    // MiniSearch removal warnings include the indexed term and document ID.
    logger: () => undefined,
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
  // MiniSearch.discard cleans postings while scoring, changing the first query after an edit.
  // Keep the exact indexed fields (not the source records) for synchronous removal instead.
  readonly #entries = new Map<
    string,
    { document: SongDocument; token: number; summary: RowSummary }
  >()

  get size(): number {
    return this.#entries.size
  }

  ids(): string[] {
    return [...this.#entries.keys()]
  }

  tokenOf(id: string): number | undefined {
    return this.#entries.get(id)?.token
  }

  summaryOf(id: string): RowSummary | undefined {
    return this.#entries.get(id)?.summary
  }

  upsert(
    song: SongInput,
    token: number,
    arrangements: readonly ArrangementInput[],
    tags: readonly string[],
  ): void {
    const { document, summary } = describeSong(song, arrangements, tags)
    const previous = this.#entries.get(song.id)
    if (previous) this.#index.remove(previous.document)
    this.#index.add(document)
    this.#entries.set(song.id, { document, token, summary })
  }

  remove(id: string): void {
    const previous = this.#entries.get(id)
    if (!previous) return
    this.#index.remove(previous.document)
    this.#entries.delete(id)
  }

  /** Song ids in score order. An empty query matches nothing (the list shows everything). */
  search(query: string): string[] {
    if (tokenize(query).length === 0) return []
    return this.#index
      .search(query)
      .sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)))
      .map((result) => String(result.id))
  }
}
