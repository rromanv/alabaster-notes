import { describe, expect, it } from 'vitest'

import { applyQuery, DEFAULT_QUERY, readQuery, writeQuery, type ListSong } from '@/library/filters'
import { normalise, titleMatches, tokenize } from '@/library/search'
import { SongIndex } from '@/library/song-index'

/** Search and list filtering (B2 PLAN.md §5, §6.1, §17 AM4). */
function song(id: string, title: string, extra: Partial<ListSong> = {}): ListSong {
  return {
    id,
    title,
    language: null,
    isFavorite: false,
    isDraft: false,
    isArchived: false,
    touchedAt: 0,
    ...extra,
  }
}

function indexOf(
  entries: { id: string; title: string; source: string; tags?: string[]; language?: string }[],
): SongIndex {
  const index = new SongIndex()
  for (const entry of entries) {
    index.upsert(
      { id: entry.id, title: entry.title, alternateTitle: null, language: entry.language ?? null },
      1,
      [{ source: entry.source }],
      entry.tags ?? [],
    )
  }
  return index
}

describe('normalise and tokenize', () => {
  it('folds case and accents, composed or decomposed, and keeps the stored text', () => {
    const composed = 'Corazón'
    const decomposed = 'Corazo\u0301n'
    expect(tokenize(composed)).toEqual(['corazon'])
    expect(tokenize(decomposed)).toEqual(['corazon'])
    expect(composed).toBe('Corazón')
  })

  it('reads musical accidentals as ASCII', () => {
    expect(tokenize('F♯ B♭m')).toEqual(['f#', 'bbm'])
    expect(normalise('Ñandú')).toBe('nandu')
  })
})

describe('SongIndex', () => {
  const index = indexOf([
    {
      id: 'a',
      title: 'Corazón Abierto',
      source: '{artist: Ana Ruiz}\n{key: F#}\n[F#]Te doy mi co[C#]razón\nA[G]mazing',
      tags: ['Adoración'],
      language: 'es',
    },
    { id: 'b', title: 'Morning Light', source: '{key: G}\n[G]Rise and shine', tags: ['Opening'] },
  ])

  it.each([
    ['title, no accents', 'corazon', ['a']],
    ['lyrics across a chord', 'corazon doy', ['a']],
    ['mid-word chord (AM17)', 'amazing', ['a']],
    ['author', 'ruiz', ['a']],
    ['tag, accent-free', 'adoracion', ['a']],
    ['key with sharp', 'F#', ['a']],
    ['key with ♯', 'F♯', ['a']],
    ['language name', 'spanish', ['a']],
    ['language name in Spanish', 'español', ['a']],
    ['prefix on the last word', 'morn', ['b']],
    ['fuzzy on long words', 'shinne', ['b']],
  ])('finds by %s', (_label, query, expected) => {
    expect(index.search(query)).toEqual(expected)
  })

  it('requires every word to match', () => {
    expect(index.search('corazon morning')).toEqual([])
  })

  it('replaces a song’s entry and forgets removed songs', () => {
    const local = indexOf([{ id: 'x', title: 'Old', source: 'words' }])
    local.upsert({ id: 'x', title: 'New Title', alternateTitle: null, language: null }, 2, [], [])
    expect(local.search('old')).toEqual([])
    expect(local.search('new')).toEqual(['x'])
    expect(local.tokenOf('x')).toBe(2)
    local.remove('x')
    expect(local.search('new')).toEqual([])
    expect(local.size).toBe(0)
  })

  it('indexes an arrangement’s own title as an alternate title', () => {
    const local = new SongIndex()
    local.upsert(
      { id: 'x', title: 'Grace', alternateTitle: null, language: null },
      1,
      [{ source: '{title: Grace}\n' }, { source: '{title: Gracia Sublime}\n' }],
      [],
    )
    expect(local.search('sublime')).toEqual(['x'])
    expect(local.summaryOf('x')).toEqual({ artist: null, key: null, arrangements: 2 })
  })

  it('matches titles only while the index is being built', () => {
    const songs = [
      { id: 'a', title: 'Corazón Abierto', alternateTitle: null, language: null },
      { id: 'b', title: 'Abide', alternateTitle: 'Stay', language: null },
    ]
    expect(titleMatches(songs, 'corazon ab')).toEqual(['a'])
    expect(titleMatches(songs, 'sta')).toEqual(['b'])
  })
})

describe('filters', () => {
  const songs = [
    song('1', 'beta', { touchedAt: 3, isFavorite: true, language: 'es' }),
    song('2', 'Álamo', { touchedAt: 9, isDraft: true }),
    song('3', 'Gamma', { touchedAt: 5, isArchived: true }),
  ]
  const tags: Record<string, string[]> = { '1': ['t1'], '2': ['t1', 't2'] }
  const tagsOf = (id: string) => tags[id] ?? []

  it('sorts by title without regard to case or accents, or by recent edits', () => {
    expect(applyQuery(songs, DEFAULT_QUERY, tagsOf, null).map((s) => s.id)).toEqual(['2', '1'])
    expect(
      applyQuery(songs, { ...DEFAULT_QUERY, sort: 'recent' }, tagsOf, null).map((s) => s.id),
    ).toEqual(['2', '1'])
  })

  it('filters by status, favorites, language and every chosen tag', () => {
    const ids = (query: Partial<typeof DEFAULT_QUERY>) =>
      applyQuery(songs, { ...DEFAULT_QUERY, ...query }, tagsOf, null).map((s) => s.id)
    expect(ids({ status: 'drafts' })).toEqual(['2'])
    expect(ids({ status: 'archived' })).toEqual(['3'])
    expect(ids({ favorites: true })).toEqual(['1'])
    expect(ids({ language: 'ES' })).toEqual(['1'])
    expect(ids({ tags: ['t1', 't2'] })).toEqual(['2'])
  })

  it('keeps search score order', () => {
    expect(applyQuery(songs, DEFAULT_QUERY, tagsOf, ['1', '2']).map((s) => s.id)).toEqual([
      '1',
      '2',
    ])
  })

  it('reads a URL query, dropping what is invalid, and writes only what differs', () => {
    const query = readQuery({
      q: 'luz',
      sort: 'sideways',
      fav: '1',
      tag: ['a', ''],
      status: 'archived',
    })
    expect(query).toEqual({
      ...DEFAULT_QUERY,
      q: 'luz',
      favorites: true,
      tags: ['a'],
      status: 'archived',
    })
    expect(writeQuery(query)).toEqual({ q: 'luz', fav: '1', tag: ['a'], status: 'archived' })
    expect(readQuery({ status: 'archived' }, 'drafts').status).toBe('drafts')
    expect(writeQuery(DEFAULT_QUERY)).toEqual({})
  })
})

describe('search at library scale (PRD §7)', () => {
  const WORDS = (
    'gracia amor luz corazón cielo tierra mar noche día fuego agua paz gloria santo señor ' +
    'grace love light heart sky earth sea night day fire water peace glory holy lord rise ' +
    'sing praise canta alaba alma spirit espíritu eterno forever siempre nunca never camino way'
  ).split(' ')

  function chart(seed: number): string {
    let state = seed
    const next = () => {
      state = (state * 1103515245 + 12345) % 2147483648
      return state
    }
    const lines = [
      `{title: Song ${seed}}`,
      `{artist: Artist ${seed % 97}}`,
      `{key: ${['G', 'D', 'A', 'E', 'C', 'F#'][seed % 6]}}`,
    ]
    while (lines.join('\n').length < 5000) {
      const words = Array.from({ length: 8 }, () => WORDS[next() % WORDS.length])
      lines.push(`[G]${words.slice(0, 4).join(' ')} [C]${words.slice(4).join(' ')}`)
    }
    return lines.join('\n')
  }

  it('answers a typical query over 5,000 songs in under 300 ms', () => {
    const index = new SongIndex()
    const buildStart = performance.now()
    for (let i = 0; i < 5000; i += 1) {
      index.upsert(
        { id: `s${i}`, title: `Song ${i}`, alternateTitle: null, language: 'es' },
        1,
        [{ source: chart(i) }],
        [],
      )
    }
    const buildMs = performance.now() - buildStart
    const queryStart = performance.now()
    const hits = index.search('corazon gloria')
    const queryMs = performance.now() - queryStart
    console.info(`search benchmark: build ${buildMs.toFixed(0)} ms, query ${queryMs.toFixed(1)} ms`)
    expect(hits.length).toBeGreaterThan(0)
    expect(queryMs).toBeLessThan(300)
    expect(buildMs).toBeLessThan(20_000)
  }, 60_000)
})
