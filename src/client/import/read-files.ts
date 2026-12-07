import { LIMITS } from '../../shared/limits'

/**
 * Reading import files (B2 PLAN.md §7.1, IMP-01). Nothing here runs or renders what it reads.
 * A file is decoded as strict UTF-8 with any BOM kept, so an untouched ChordPro file is stored
 * byte for byte (§17 AM13). Files are rejected by name with one plain reason.
 */
export const IMPORT_EXTENSIONS = [
  '.chordpro',
  '.cho',
  '.chopro',
  '.crd',
  '.txt',
  '.onsong',
] as const

export type ImportExtension = (typeof IMPORT_EXTENSIONS)[number]

export const MAX_IMPORT_FILES = 100
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_CHART_CHARS = LIMITS.chartSource
/** The synced body limit, less room for the arrangement's other fields. */
export const MAX_SOURCE_BYTES = 65_536 - 1_024

export type RejectReason = 'type' | 'unreadable' | 'tooLarge' | 'empty' | 'tooMany'

export type ReadResult =
  | {
      readonly kind: 'text'
      readonly name: string
      readonly extension: ImportExtension | null
      readonly text: string
    }
  | { readonly kind: 'rejected'; readonly name: string; readonly reason: RejectReason }

export function extensionOf(name: string): ImportExtension | null {
  const lower = name.toLowerCase()
  return IMPORT_EXTENSIONS.find((extension) => lower.endsWith(extension)) ?? null
}

/** The file name without its import extension, for titles and arrangement names. */
export function stemOf(name: string): string {
  const extension = extensionOf(name)
  return (extension === null ? name : name.slice(0, -extension.length)).trim()
}

/** Strict UTF-8; null for anything that isn't readable text. A UTF-8 BOM stays in the text. */
export function decodeText(bytes: Uint8Array): string | null {
  // A UTF-16 BOM means the file was saved in another encoding.
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    return null
  }
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** Checks a decoded chart against the stored limits (characters and synced bytes). */
export function fitsLimits(text: string): boolean {
  return text.length <= MAX_CHART_CHARS && new TextEncoder().encode(text).length <= MAX_SOURCE_BYTES
}

export function isEmptyChart(text: string): boolean {
  return text.replace(/^\uFEFF/, '').trim() === ''
}

interface FileLike {
  readonly name: string
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export async function readFiles(files: readonly FileLike[]): Promise<ReadResult[]> {
  const results: ReadResult[] = []
  for (const [position, file] of files.entries()) {
    if (position >= MAX_IMPORT_FILES) {
      results.push({ kind: 'rejected', name: file.name, reason: 'tooMany' })
      continue
    }
    const extension = extensionOf(file.name)
    if (extension === null) {
      results.push({ kind: 'rejected', name: file.name, reason: 'type' })
      continue
    }
    // Checked before reading, so a huge file is never loaded.
    if (file.size > MAX_FILE_BYTES) {
      results.push({ kind: 'rejected', name: file.name, reason: 'tooLarge' })
      continue
    }
    // One file the browser can't read is that file's problem, not the whole selection's (MR F4).
    const bytes = await file.arrayBuffer().then(
      (buffer) => new Uint8Array(buffer),
      () => null,
    )
    const text = bytes === null ? null : decodeText(bytes)
    if (text === null) {
      results.push({ kind: 'rejected', name: file.name, reason: 'unreadable' })
    } else if (isEmptyChart(text)) {
      results.push({ kind: 'rejected', name: file.name, reason: 'empty' })
    } else if (!fitsLimits(text)) {
      results.push({ kind: 'rejected', name: file.name, reason: 'tooLarge' })
    } else {
      results.push({ kind: 'text', name: file.name, extension, text })
    }
  }
  return results
}
