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
  en: 'english',
  es: 'spanish español',
}

/** NFC, then folded (marks removed, lower-cased), with musical accidentals as ASCII. */
export function normalise(text: string): string {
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
  return songs
    .filter((song) => {
      const words = tokenize(`${song.title} ${song.alternateTitle ?? ''}`)
      return terms.every((term, index) =>
        index === terms.length - 1
          ? words.some((word) => word.startsWith(term))
          : words.includes(term),
      )
    })
    .map((song) => song.id)
}
