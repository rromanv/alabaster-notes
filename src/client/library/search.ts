import { foldKey } from '@/bootstrap/project'
import { lyricsOf, readHeader } from '@/music/light'

/**
 * The local song search (B2 PLAN.md §5, §17 AM4, LIB-03). One document per live song. Text is
 * normalised before it is split, on both the index and the query path, so `corazón` typed with or
 * without accents, composed or decomposed, finds `Corazón`, and `F♯` finds `F#`. Nothing stored or
 * shown changes. The MiniSearch index itself is in `song-index.ts`, loaded when it first builds.
 */
export interface SongInput {
  readonly id: string
  readonly title: string
  readonly alternateTitle: string | null
  readonly language: string | null
}

export interface ArrangementInput {
  readonly source: string
}

export interface RowSummary {
  readonly artist: string | null
  readonly key: string | null
  readonly arrangements: number
}

const LANGUAGE_TERMS: Readonly<Record<string, string>> = {
  en: 'english inglés',
  es: 'spanish español',
}

/** NFC, then folded (marks removed, lower-cased), with musical accidentals as ASCII. */
function normalise(text: string): string {
  return foldKey(text.normalize('NFC')).replace(/♯/g, '#').replace(/♭/g, 'b')
}

export function tokenize(text: string): string[] {
  return normalise(text)
    .split(/[^\p{L}\p{N}#]+/u)
    .filter((token) => token.length > 0)
}

export interface SongDocument {
  readonly id: string
  readonly title: string
  readonly alternateTitle: string
  readonly authors: string
  readonly tags: string
  readonly keys: string
  readonly language: string
  readonly lyrics: string
}

/** The document and the row summary for one song. */
export function describeSong(
  song: SongInput,
  arrangements: readonly ArrangementInput[],
  tags: readonly string[],
): { document: SongDocument; summary: RowSummary } {
  const headers = arrangements.map((arrangement) => readHeader(arrangement.source))
  const titleKey = normalise(song.title)
  const extraTitles = headers
    .flatMap((header) => [header.title, header.subtitle])
    .filter((title): title is string => title !== null && normalise(title) !== titleKey)
  const authors = headers.flatMap((header) => [
    ...header.artists,
    ...header.composers,
    ...header.lyricists,
  ])
  const keys = headers.map((header) => header.key).filter((key): key is string => key !== null)
  const language = song.language ?? ''
  const first = headers[0]
  return {
    document: {
      id: song.id,
      title: song.title,
      alternateTitle: [song.alternateTitle ?? '', ...extraTitles].join(' '),
      authors: authors.join(' '),
      tags: tags.join(' '),
      keys: keys.join(' '),
      language: `${language} ${LANGUAGE_TERMS[language.toLowerCase()] ?? ''}`,
      lyrics: arrangements.map((arrangement) => lyricsOf(arrangement.source)).join('\n'),
    },
    summary: {
      artist: first?.artists[0] ?? null,
      key: first?.key ?? null,
      arrangements: arrangements.length,
    },
  }
}

/** While the index builds: titles only, every query word must appear (prefix for the last). */
export function titleMatches(songs: readonly SongInput[], query: string): string[] {
  const terms = tokenize(query)
  if (terms.length === 0) return []
  const matches = (words: string[]) =>
    terms.every((term, index) =>
      index === terms.length - 1
        ? words.some((word) => word.startsWith(term))
        : words.includes(term),
    )
  const hits: { id: string; rank: number }[] = []
  const exact = terms.join(' ')
  for (const song of songs) {
    const title = tokenize(song.title)
    if (matches(title)) {
      hits.push({ id: song.id, rank: title.join(' ') === exact ? 0 : 1 })
    } else if (
      song.alternateTitle !== null &&
      matches([...title, ...tokenize(song.alternateTitle)])
    ) {
      hits.push({ id: song.id, rank: 2 })
    }
  }
  return hits.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).map((hit) => hit.id)
}
