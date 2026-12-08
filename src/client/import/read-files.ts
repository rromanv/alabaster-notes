import { LIMITS } from '../../shared/limits'

/**
 * Reading import files and multi-file ZIP archives (B2 PLAN.md §7.1, IMP-01, IMP-03).
 * Nothing here executes or renders what it reads. Loose charts and ZIP entries are decoded as
 * strict UTF-8 with any BOM kept so untouched ChordPro files are stored byte for byte (§17 AM13).
 * ZIP support loads `@/archive/zip` (and JSZip) dynamically ONLY when a `.zip` file is picked,
 * inspecting Central Directory headers and applying the chart cap BEFORE decompressing any bytes.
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
export const MAX_IMPORT_ZIPS = 20
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_CHART_CHARS = LIMITS.chartSource
/** The synced body limit, less room for the arrangement's other fields (64,512 bytes). */
export const MAX_SOURCE_BYTES = 65_536 - 1_024
export const IMPORT_ZIP_MAX_BYTES = 32 * 1024 * 1024
export const IMPORT_ZIP_MAX_ENTRIES = 10_000
export const IMPORT_ZIP_MAX_EXPANDED_BYTES = 20 * 1024 * 1024

export type RejectReason =
  | 'type'
  | 'unreadable'
  | 'tooLarge'
  | 'empty'
  | 'tooMany'
  | 'nestedZip'
  | 'zipEmpty'
  | 'zipTooLarge'
  | 'zipTooManyEntries'
  | 'zipEncrypted'
  | 'zipUnsafe'
  | 'zipCorrupted'
  | 'zipLoadFailed'
  | 'backupManifest'
  | 'setlistManifest'

export type ReadResult =
  | {
      readonly kind: 'text'
      /** Display name shown on the review card (loose filename or `<zip> / <path>`). */
      readonly name: string
      /** Optional NFC-normalized basename for title/arrangement stems when extracted from a ZIP. */
      readonly sourceName?: string
      readonly extension: ImportExtension | null
      readonly text: string
    }
  | { readonly kind: 'rejected'; readonly name: string; readonly reason: RejectReason }

export function extensionOf(name: string): ImportExtension | null {
  const lower = name.toLowerCase()
  return IMPORT_EXTENSIONS.find((extension) => lower.endsWith(extension)) ?? null
}

export function isZipFile(name: string): boolean {
  return name.toLowerCase().endsWith('.zip')
}

/** True for macOS / Windows OS metadata files inside ZIPs that should be ignored silently. */
export function isIgnoredZipEntry(path: string): boolean {
  const lowerPath = path.toLowerCase()
  if (lowerPath.startsWith('__macosx/')) return true
  const base = path.slice(path.lastIndexOf('/') + 1)
  if (base.startsWith('._')) return true
  const lowerBase = base.toLowerCase()
  return lowerBase === '.ds_store' || lowerBase === 'thumbs.db' || lowerBase === 'desktop.ini'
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

export interface FileLike {
  readonly name: string
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface ReadFilesOptions {
  /** Remaining review-queue capacity (defaults to `MAX_IMPORT_FILES` = 100). */
  readonly maxItems?: number
  /** Injectable archive module loader for unit tests. */
  readonly loadArchive?: () => Promise<typeof import('@/archive/zip')>
}

function mapZipErrorCode(code: string): RejectReason {
  switch (code) {
    case 'tooLarge':
      return 'zipTooLarge'
    case 'tooManyEntries':
      return 'zipTooManyEntries'
    case 'encrypted':
      return 'zipEncrypted'
    case 'unsafePath':
    case 'symlink':
    case 'duplicatePath':
      return 'zipUnsafe'
    default:
      return 'zipCorrupted'
  }
}

interface SelectedZipChart {
  readonly rawName: string
  readonly displayName: string
  readonly sourceName: string
  readonly extension: ImportExtension
}

export async function readFiles(
  files: readonly FileLike[],
  options: ReadFilesOptions = {},
): Promise<ReadResult[]> {
  const maxItems = Math.max(0, options.maxItems ?? MAX_IMPORT_FILES)
  const loadArchive = options.loadArchive ?? (() => import('@/archive/zip'))
  const results: ReadResult[] = []
  let processed = 0
  let zipCount = 0

  for (const file of files) {
    if (isZipFile(file.name)) {
      if (processed >= maxItems || zipCount >= MAX_IMPORT_ZIPS) {
        results.push({ kind: 'rejected', name: file.name, reason: 'tooMany' })
        continue
      }
      zipCount += 1

      let archiveMod: typeof import('@/archive/zip')
      try {
        archiveMod = await loadArchive()
      } catch {
        results.push({ kind: 'rejected', name: file.name, reason: 'zipLoadFailed' })
        continue
      }

      let handle: Awaited<ReturnType<typeof archiveMod.openHardenedZipFile>>
      try {
        handle = await archiveMod.openHardenedZipFile(file, {
          maxArchiveBytes: IMPORT_ZIP_MAX_BYTES,
          maxEntries: IMPORT_ZIP_MAX_ENTRIES,
        })
      } catch (error: unknown) {
        if (error instanceof archiveMod.ZipError) {
          results.push({ kind: 'rejected', name: file.name, reason: mapZipErrorCode(error.code) })
        } else if (error instanceof archiveMod.ZipChunkLoadError) {
          results.push({ kind: 'rejected', name: file.name, reason: 'zipLoadFailed' })
        } else {
          results.push({ kind: 'rejected', name: file.name, reason: 'zipCorrupted' })
        }
        continue
      }

      const fileEntries = handle.entries.filter(
        (entry) => !entry.isDir && !isIgnoredZipEntry(entry.name),
      )
      const hasBackupManifest = fileEntries.some(
        (entry) => entry.name.toLowerCase() === 'backup.json',
      )
      const filtered = hasBackupManifest
        ? fileEntries.filter((entry) => !entry.name.toLowerCase().startsWith('drafts/'))
        : fileEntries

      if (filtered.length === 0) {
        results.push({ kind: 'rejected', name: file.name, reason: 'zipEmpty' })
        continue
      }

      // Deterministic UTF-16 code-unit sort across devices and locales.
      const sorted = [...filtered].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

      const preflightRejections: ReadResult[] = []
      const selected: SelectedZipChart[] = []
      const processedBeforeZip = processed

      for (const entry of sorted) {
        const displayPath = entry.name.normalize('NFC')
        const displayName = `${file.name} / ${displayPath}`
        const basename = displayPath.slice(displayPath.lastIndexOf('/') + 1)
        const lowerPath = entry.name.toLowerCase()

        if (lowerPath === 'backup.json') {
          preflightRejections.push({
            kind: 'rejected',
            name: displayName,
            reason: 'backupManifest',
          })
          continue
        }
        if (lowerPath === 'setlist.json') {
          preflightRejections.push({
            kind: 'rejected',
            name: displayName,
            reason: 'setlistManifest',
          })
          continue
        }
        if (isZipFile(basename)) {
          preflightRejections.push({ kind: 'rejected', name: displayName, reason: 'nestedZip' })
          continue
        }
        const extension = extensionOf(basename)
        if (extension === null) {
          preflightRejections.push({ kind: 'rejected', name: displayName, reason: 'type' })
          continue
        }
        if (processed >= maxItems) {
          preflightRejections.push({ kind: 'rejected', name: displayName, reason: 'tooMany' })
          continue
        }
        processed += 1
        // Strict UTF-8 decoding keeps byte length unchanged, so header > MAX_SOURCE_BYTES can never fit.
        if (entry.uncompressedSize > MAX_SOURCE_BYTES) {
          preflightRejections.push({ kind: 'rejected', name: displayName, reason: 'tooLarge' })
          continue
        }
        selected.push({
          rawName: entry.name,
          displayName,
          sourceName: basename,
          extension,
        })
      }

      if (selected.length === 0) {
        results.push(...preflightRejections)
        continue
      }

      let extracted: Map<string, Uint8Array>
      try {
        extracted = await handle.extractSelected(new Set(selected.map((item) => item.rawName)), {
          maxEntryBytes: MAX_SOURCE_BYTES,
          maxExpandedBytes: IMPORT_ZIP_MAX_EXPANDED_BYTES,
        })
      } catch (error: unknown) {
        // Phase 2 failure (e.g. forged ZIP bomb or JSZip load failure): reject the whole archive cleanly
        // and refund slots that were tentatively claimed by this failed archive.
        processed = processedBeforeZip
        if (error instanceof archiveMod.ZipError) {
          results.push({ kind: 'rejected', name: file.name, reason: mapZipErrorCode(error.code) })
        } else if (error instanceof archiveMod.ZipChunkLoadError) {
          results.push({ kind: 'rejected', name: file.name, reason: 'zipLoadFailed' })
        } else {
          results.push({ kind: 'rejected', name: file.name, reason: 'zipCorrupted' })
        }
        continue
      }

      results.push(...preflightRejections)
      for (const item of selected) {
        const bytes = extracted.get(item.rawName) ?? null
        const text = bytes === null ? null : decodeText(bytes)
        if (text === null) {
          results.push({ kind: 'rejected', name: item.displayName, reason: 'unreadable' })
        } else if (isEmptyChart(text)) {
          results.push({ kind: 'rejected', name: item.displayName, reason: 'empty' })
        } else if (!fitsLimits(text)) {
          results.push({ kind: 'rejected', name: item.displayName, reason: 'tooLarge' })
        } else {
          results.push({
            kind: 'text',
            name: item.displayName,
            sourceName: item.sourceName,
            extension: item.extension,
            text,
          })
        }
      }
      continue
    }

    // Loose non-ZIP file (preserves exact existing slot accounting & checks).
    if (processed >= maxItems) {
      results.push({ kind: 'rejected', name: file.name, reason: 'tooMany' })
      continue
    }
    processed += 1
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
