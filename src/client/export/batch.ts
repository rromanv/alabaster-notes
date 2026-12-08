import {
  CHARTS_MANIFEST_FILENAME,
  CHARTS_MANIFEST_FORMAT,
  CHARTS_MANIFEST_SCHEMA_VERSION,
  ChartsManifestSchema,
  MAX_CHARTS_MANIFEST_BYTES,
  type ChartsManifest,
  type ChartsManifestEntry,
} from '../../shared/charts-manifest'
import { fitUtf16, LIMITS } from '../../shared/limits'

import { arrangementBase, sanitizeFilename, uniqueNames } from './filename'

/**
 * Chart files for a batch export (B2 PLAN.md §8.3, BAK-01). Every live arrangement of each chosen
 * song becomes one file; songs with no chart are listed so the musician knows they were left out.
 * Batch ZIPs also include a lightweight `charts.json` manifest (Option A, v0.5.0) preserving exact
 * song grouping, arrangement order, and arrangement names on re-import without touching chart text.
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
  readonly manifest: ChartsManifest | null
  readonly leftOut: readonly string[]
}

export const EXTENSIONS: Readonly<Record<ExportKind, string>> = {
  chordpro: '.chordpro',
  text: '.txt',
}

const utf8Encoder = new TextEncoder()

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
  const meta: { songIndex: number; songTitle: string; arrangementName: string }[] = []
  const leftOut: string[] = []
  let songIndex = 0
  for (const song of songs) {
    const own = arrangements.filter((entry) => entry.songId === song.id)
    if (own.length === 0) {
      leftOut.push(song.title)
      continue
    }
    const cleanTitle = fitUtf16(song.title.trim() || untitled, LIMITS.title)
    for (const arrangement of own) {
      bases.push(
        sanitizeFilename(arrangementBase(song.title, arrangement.name, own.length > 1), untitled),
      )
      texts.push(render(arrangement.source, song.title))
      meta.push({
        songIndex,
        songTitle: cleanTitle,
        arrangementName: fitUtf16(arrangement.name.trim() || untitled, LIMITS.arrangementName),
      })
    }
    songIndex += 1
  }
  const names = uniqueNames(bases, EXTENSIONS[kind])
  const files = names.map((name, index) => ({ name, text: texts[index] ?? '' }))
  if (files.length === 0) {
    return { files, manifest: null, leftOut }
  }
  const entries: ChartsManifestEntry[] = files.map((file, index) => ({
    file: file.name,
    songIndex: meta[index]?.songIndex ?? 0,
    songTitle: meta[index]?.songTitle ?? untitled,
    arrangementName: meta[index]?.arrangementName ?? untitled,
  }))
  const manifest: ChartsManifest = {
    format: CHARTS_MANIFEST_FORMAT,
    schemaVersion: CHARTS_MANIFEST_SCHEMA_VERSION,
    kind,
    entries,
  }
  return { files, manifest, leftOut }
}

/**
 * Returns the files to bundle in a batch export ZIP: every exported chart plus `charts.json` when
 * the serialized manifest fits within `MAX_CHARTS_MANIFEST_BYTES` (1 MiB).
 */
export function batchZipFiles(batch: BatchFiles): readonly { name: string; text: string }[] {
  if (batch.manifest === null) return batch.files
  if (!ChartsManifestSchema.safeParse(batch.manifest).success) return batch.files
  const text = JSON.stringify(batch.manifest, null, 2)
  if (utf8Encoder.encode(text).byteLength > MAX_CHARTS_MANIFEST_BYTES) {
    return batch.files
  }
  return [...batch.files, { name: CHARTS_MANIFEST_FILENAME, text }]
}
