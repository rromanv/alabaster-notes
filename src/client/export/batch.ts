import { arrangementBase, sanitizeFilename, uniqueNames } from './filename'

/**
 * Chart files for a batch export (B2 PLAN.md §8.3, BAK-01). Every live arrangement of each chosen
 * song becomes one file; songs with no chart are listed so the musician knows they were left out.
 */
export type ExportKind = 'chordpro' | 'text'

export interface ExportSong {
  readonly id: string
  readonly title: string
}

export interface ExportArrangement {
  readonly songId: string
  readonly name: string
  readonly source: string
}

export interface BatchFiles {
  readonly files: readonly { name: string; text: string }[]
  readonly leftOut: readonly string[]
}

export const EXTENSIONS: Readonly<Record<ExportKind, string>> = {
  chordpro: '.chordpro',
  text: '.txt',
}

export async function batchFiles(
  songs: readonly ExportSong[],
  arrangements: readonly ExportArrangement[],
  kind: ExportKind,
  untitled: string,
): Promise<BatchFiles> {
  const render =
    kind === 'text' ? (await import('./plain-text')).plainText : (source: string) => source
  const bases: string[] = []
  const texts: string[] = []
  const leftOut: string[] = []
  for (const song of songs) {
    const own = arrangements.filter((entry) => entry.songId === song.id)
    if (own.length === 0) {
      leftOut.push(song.title)
      continue
    }
    for (const arrangement of own) {
      bases.push(
        sanitizeFilename(arrangementBase(song.title, arrangement.name, own.length > 1), untitled),
      )
      texts.push(render(arrangement.source, song.title))
    }
  }
  const names = uniqueNames(bases, EXTENSIONS[kind])
  return { files: names.map((name, index) => ({ name, text: texts[index] ?? '' })), leftOut }
}
