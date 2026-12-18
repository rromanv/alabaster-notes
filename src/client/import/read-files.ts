import {
  CHARTS_MANIFEST_FILENAME,
  MAX_CHARTS_MANIFEST_BYTES,
  parseChartsManifest,
  type ChartsManifestEntry,
} from '../../shared/charts-manifest'
import { LIMITS } from '../../shared/limits'

import { isSetlistHelperFilename, scanHint } from './file-types'
import { splitMultiSong } from './split'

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
export const MAX_REJECTION_ITEMS = 25
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_CHART_CHARS = LIMITS.chartSource
/** The synced body limit, less room for the arrangement's other fields (64,512 bytes). */
export const MAX_SOURCE_BYTES = 65_536 - 1_024
export const IMPORT_ZIP_MAX_BYTES = 32 * 1024 * 1024
export const IMPORT_ZIP_MAX_ENTRIES = 10_000
export const IMPORT_ZIP_MAX_EXPANDED_BYTES = 20 * 1024 * 1024

export type RejectReason =
  | 'type'
  | 'setlistHelper'
  | 'unreadable'
  | 'tooLarge'
  | 'empty'
  | 'tooMany'
  | 'tooManyZips'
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
  | 'chartsManifest'
  | 'chartsManifestVersion'

export interface RejectedResult {
  readonly kind: 'rejected'
  readonly name: string
  readonly reason: RejectReason
  /** Present (>= 2) when additional rejections for this archive/reason were summarized. */
  readonly count?: number
}

export interface TextResult {
  readonly kind: 'text'
  /** Display name shown on the review card (loose filename or `<zip> / <path>`). */
  readonly name: string
  /** Optional NFC-normalized basename for title/arrangement stems when extracted from a ZIP. */
  readonly sourceName?: string
  /** Per-read-call & per-archive song group key when parsed from a valid `charts.json`. */
  readonly groupKey?: string
  /** Exact arrangement name from `charts.json` when present. */
  readonly suggestedArrangementName?: string
  /** Exact song title from `charts.json` when present (used without mutating `{title}`). */
  readonly songTitleHint?: string
  readonly extension: ImportExtension | null
  readonly text: string
}

export type ReadResult = TextResult | RejectedResult

let readBatchNonce = 0

export function extensionOf(name: string): ImportExtension | null {
  const lower = name.toLowerCase()
  return IMPORT_EXTENSIONS.find((extension) => lower.endsWith(extension)) ?? null
}

export function isZipFile(name: string): boolean {
  return name.toLowerCase().endsWith('.zip')
}

/** Only route loose picks. Archive members and all validation stay with their original readers. */
export function splitPicks(files: FileList | null, source: 'files' | 'scan') {
  const charts: File[] = []
  const scans: File[] = []
  for (const file of files ?? []) {
    const name = file.name
    if (isZipFile(name) || extensionOf(name) || isSetlistHelperFilename(name)) charts.push(file)
    else if (source === 'scan' || scanHint(file)) scans.push(file)
    else charts.push(file)
  }
  return { charts, scans }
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

function hasAcceptableControlChars(text: string): boolean {
  if (text.length === 0) return true
  let disallowed = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0) return false
    if (
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f)
    ) {
      disallowed += 1
    }
  }
  return disallowed / text.length < 0.02
}

function tryDecodeUtf16(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be'): string | null {
  if (bytes.length % 2 !== 0) return null
  try {
    const decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    return hasAcceptableControlChars(decoded) ? decoded : null
  } catch {
    return null
  }
}

/**
 * Decodes chart/setlist import files as UTF-16 (LE/BE with BOM or strict BOM-less text heuristic)
 * or strict UTF-8, while rejecting binary blobs. Backup & Alabaster bundle ZIPs keep `decodeText`.
 */
export function decodeImportText(bytes: Uint8Array): string | null {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return tryDecodeUtf16(bytes.subarray(2), 'utf-16le')
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return tryDecodeUtf16(bytes.subarray(2), 'utf-16be')
    }
  }
  if (bytes.length >= 4 && bytes.length % 2 === 0 && bytes.includes(0)) {
    const pairs = bytes.length / 2
    let evenZeros = 0
    let oddZeros = 0
    for (let i = 0; i < bytes.length; i += 2) {
      if (bytes[i] === 0) evenZeros += 1
      if (bytes[i + 1] === 0) oddZeros += 1
    }
    if (oddZeros / pairs >= 0.8 && evenZeros / pairs < 0.05) {
      return tryDecodeUtf16(bytes, 'utf-16le')
    }
    if (evenZeros / pairs >= 0.8 && oddZeros / pairs < 0.05) {
      return tryDecodeUtf16(bytes, 'utf-16be')
    }
    return null
  }
  return decodeText(bytes)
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
  readonly isManifestEntry?: boolean
  readonly groupKey?: string
  readonly suggestedArrangementName?: string
  readonly songTitleHint?: string
}

interface OmittedBucket {
  readonly first: RejectedResult
  count: number
}

function addOmitted(buckets: Map<RejectReason, OmittedBucket>, entry: RejectedResult): void {
  const existing = buckets.get(entry.reason)
  if (existing !== undefined) {
    existing.count += 1
  } else {
    buckets.set(entry.reason, { first: entry, count: 1 })
  }
}

function flushOmitted(
  target: ReadResult[],
  summaryName: string,
  buckets: Map<RejectReason, OmittedBucket>,
): void {
  for (const [reason, bucket] of buckets) {
    if (bucket.count === 1) {
      target.push(bucket.first)
    } else {
      target.push({ kind: 'rejected', name: summaryName, reason, count: bucket.count })
    }
  }
}

interface ValidatedManifestGroups {
  readonly groups: readonly {
    readonly groupKey: string
    readonly entries: readonly {
      readonly zipEntry: { readonly name: string; readonly uncompressedSize: number }
      readonly meta: ChartsManifestEntry
    }[]
  }[]
  readonly listedRawNames: ReadonlySet<string>
}

function validateManifestAgainstEntries(
  manifestEntries: readonly ChartsManifestEntry[],
  manifestKind: 'chordpro' | 'text',
  nonManifestEntries: readonly { readonly name: string; readonly uncompressedSize: number }[],
  batchNonce: number,
  archiveIndex: number,
): ValidatedManifestGroups | null {
  const byRawName = new Map(nonManifestEntries.map((entry) => [entry.name, entry]))
  const requiredExt = manifestKind === 'chordpro' ? '.chordpro' : '.txt'
  const listedRawNames = new Set<string>()
  const groupsBySongIndex = new Map<
    number,
    {
      readonly groupKey: string
      readonly entries: {
        readonly zipEntry: { readonly name: string; readonly uncompressedSize: number }
        readonly meta: ChartsManifestEntry
      }[]
    }
  >()
  const orderedGroups: {
    readonly groupKey: string
    readonly entries: {
      readonly zipEntry: { readonly name: string; readonly uncompressedSize: number }
      readonly meta: ChartsManifestEntry
    }[]
  }[] = []

  for (const meta of manifestEntries) {
    const zipEntry = byRawName.get(meta.file)
    if (zipEntry === undefined) return null
    if (!meta.file.toLowerCase().endsWith(requiredExt)) return null
    listedRawNames.add(meta.file)

    let group = groupsBySongIndex.get(meta.songIndex)
    if (group === undefined) {
      group = {
        groupKey: `${batchNonce}:${archiveIndex}:${meta.songIndex}`,
        entries: [],
      }
      groupsBySongIndex.set(meta.songIndex, group)
      orderedGroups.push(group)
    }
    group.entries.push({ zipEntry, meta })
  }

  return { groups: orderedGroups, listedRawNames }
}

export async function readFiles(
  files: readonly FileLike[],
  options: ReadFilesOptions = {},
): Promise<ReadResult[]> {
  const maxItems = Math.max(0, options.maxItems ?? MAX_IMPORT_FILES)
  const loadArchive = options.loadArchive ?? (() => import('@/archive/zip'))
  const batchNonce = ++readBatchNonce
  const results: ReadResult[] = []
  const looseOmitted = new Map<RejectReason, OmittedBucket>()
  let processed = 0
  let zipCount = 0
  let shownRejections = 0

  const pushLooseRejection = (name: string, reason: RejectReason): void => {
    const entry: RejectedResult = { kind: 'rejected', name, reason }
    if (shownRejections < MAX_REJECTION_ITEMS) {
      shownRejections += 1
      results.push(entry)
    } else {
      addOmitted(looseOmitted, entry)
    }
  }

  for (const file of files) {
    if (isZipFile(file.name)) {
      if (processed >= maxItems) {
        pushLooseRejection(file.name, 'tooMany')
        continue
      }
      if (zipCount >= MAX_IMPORT_ZIPS) {
        pushLooseRejection(file.name, 'tooManyZips')
        continue
      }
      const archiveIndex = zipCount
      zipCount += 1

      let archiveMod: typeof import('@/archive/zip')
      try {
        archiveMod = await loadArchive()
      } catch {
        pushLooseRejection(file.name, 'zipLoadFailed')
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
          pushLooseRejection(file.name, mapZipErrorCode(error.code))
        } else if (error instanceof archiveMod.ZipChunkLoadError) {
          pushLooseRejection(file.name, 'zipLoadFailed')
        } else {
          pushLooseRejection(file.name, 'zipCorrupted')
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
        pushLooseRejection(file.name, 'zipEmpty')
        continue
      }

      const processedBeforeZip = processed
      const shownBeforeZip = shownRejections
      const archiveRejections: ReadResult[] = []
      const archiveOmitted = new Map<RejectReason, OmittedBucket>()

      const pushArchiveRejection = (name: string, reason: RejectReason): void => {
        const entry: RejectedResult = { kind: 'rejected', name, reason }
        if (shownRejections < MAX_REJECTION_ITEMS) {
          shownRejections += 1
          archiveRejections.push(entry)
        } else {
          addOmitted(archiveOmitted, entry)
        }
      }

      // Inspect root `charts.json` when no `backup.json` is present.
      const manifestEntry = hasBackupManifest
        ? undefined
        : filtered.find((entry) => entry.name.toLowerCase() === CHARTS_MANIFEST_FILENAME)
      const nonManifestEntries =
        manifestEntry === undefined ? filtered : filtered.filter((entry) => entry !== manifestEntry)

      let validatedManifest: ValidatedManifestGroups | null = null
      let manifestNotice: 'chartsManifest' | 'chartsManifestVersion' | null = null
      let treatManifestAsForeign = false
      let manifestPhase2Failed = false

      if (manifestEntry !== undefined) {
        if (manifestEntry.uncompressedSize > MAX_CHARTS_MANIFEST_BYTES) {
          manifestNotice = 'chartsManifest'
        } else {
          try {
            const manifestMap = await handle.extractSelected(new Set([manifestEntry.name]), {
              maxEntryBytes: MAX_CHARTS_MANIFEST_BYTES,
              maxExpandedBytes: IMPORT_ZIP_MAX_EXPANDED_BYTES,
            })
            const rawBytes = manifestMap.get(manifestEntry.name) ?? null
            const text = rawBytes === null ? null : decodeText(rawBytes)
            if (text === null) {
              manifestNotice = 'chartsManifest'
            } else {
              const parsed = parseChartsManifest(text)
              if (parsed.kind === 'foreign') {
                treatManifestAsForeign = true
              } else if (parsed.kind === 'unsupportedVersion') {
                manifestNotice = 'chartsManifestVersion'
              } else if (parsed.kind === 'invalid') {
                manifestNotice = 'chartsManifest'
              } else {
                const validated = validateManifestAgainstEntries(
                  parsed.manifest.entries,
                  parsed.manifest.kind,
                  nonManifestEntries,
                  batchNonce,
                  archiveIndex,
                )
                if (validated === null) {
                  manifestNotice = 'chartsManifest'
                } else {
                  validatedManifest = validated
                }
              }
            }
          } catch (error: unknown) {
            manifestPhase2Failed = true
            processed = processedBeforeZip
            shownRejections = shownBeforeZip
            if (error instanceof archiveMod.ZipError) {
              pushLooseRejection(file.name, mapZipErrorCode(error.code))
            } else if (error instanceof archiveMod.ZipChunkLoadError) {
              pushLooseRejection(file.name, 'zipLoadFailed')
            } else {
              pushLooseRejection(file.name, 'zipCorrupted')
            }
          }
        }
      }

      if (manifestPhase2Failed) continue

      // A ZIP containing ONLY `charts.json` (and no other files) is still empty of charts.
      if (
        manifestEntry !== undefined &&
        !treatManifestAsForeign &&
        nonManifestEntries.length === 0
      ) {
        pushLooseRejection(file.name, 'zipEmpty')
        continue
      }

      if (manifestNotice !== null) {
        pushArchiveRejection(file.name, manifestNotice)
      }

      const selected: SelectedZipChart[] = []
      const failedGroupKeys = new Set<string>()

      // 1. Process manifest-listed groups in exact manifest order, keeping multi-chart groups intact.
      if (validatedManifest !== null) {
        for (const group of validatedManifest.groups) {
          const isMulti = group.entries.length >= 2
          if (isMulti && processed + group.entries.length > maxItems) {
            for (const { zipEntry } of group.entries) {
              const displayPath = zipEntry.name.normalize('NFC')
              pushArchiveRejection(`${file.name} / ${displayPath}`, 'tooMany')
            }
            continue
          }
          for (const { zipEntry, meta } of group.entries) {
            const displayPath = zipEntry.name.normalize('NFC')
            const displayName = `${file.name} / ${displayPath}`
            const basename = displayPath.slice(displayPath.lastIndexOf('/') + 1)
            const extension = extensionOf(basename)
            if (extension === null) {
              if (isMulti) failedGroupKeys.add(group.groupKey)
              pushArchiveRejection(displayName, 'type')
              continue
            }
            if (processed >= maxItems) {
              if (isMulti) failedGroupKeys.add(group.groupKey)
              pushArchiveRejection(displayName, 'tooMany')
              continue
            }
            processed += 1
            if (zipEntry.uncompressedSize > MAX_SOURCE_BYTES) {
              if (isMulti) failedGroupKeys.add(group.groupKey)
              pushArchiveRejection(displayName, 'tooLarge')
              continue
            }
            selected.push({
              rawName: zipEntry.name,
              displayName,
              sourceName: basename,
              extension,
              isManifestEntry: true,
              groupKey: group.groupKey,
              suggestedArrangementName: meta.arrangementName,
              songTitleHint: meta.songTitle,
            })
          }
        }
      }

      // 2. Process unlisted / non-manifest entries in deterministic UTF-16 code-unit order.
      const remainingEntries = (treatManifestAsForeign ? filtered : nonManifestEntries).filter(
        (entry) => !(validatedManifest?.listedRawNames.has(entry.name) ?? false),
      )
      const sorted = [...remainingEntries].sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )

      let selectedNonManifestCount = 0
      for (const entry of sorted) {
        const displayPath = entry.name.normalize('NFC')
        const displayName = `${file.name} / ${displayPath}`
        const basename = displayPath.slice(displayPath.lastIndexOf('/') + 1)
        const lowerPath = entry.name.toLowerCase()

        if (lowerPath === 'backup.json') {
          pushArchiveRejection(displayName, 'backupManifest')
          continue
        }
        if (lowerPath === 'setlist.json') {
          pushArchiveRejection(displayName, 'setlistManifest')
          continue
        }
        if (isZipFile(basename)) {
          pushArchiveRejection(displayName, 'nestedZip')
          continue
        }
        const extension = extensionOf(basename)
        if (extension === null) {
          pushArchiveRejection(displayName, 'type')
          continue
        }
        // Keep a pre-extraction selection ceiling so huge archives stop extracting at `maxItems`;
        // post-split per-segment counting increments `processed` without double-counting.
        if (processed + selectedNonManifestCount >= maxItems) {
          pushArchiveRejection(displayName, 'tooMany')
          continue
        }
        if (entry.uncompressedSize > MAX_FILE_BYTES) {
          processed += 1
          pushArchiveRejection(displayName, 'tooLarge')
          continue
        }
        selectedNonManifestCount += 1
        selected.push({
          rawName: entry.name,
          displayName,
          sourceName: basename,
          extension,
        })
      }

      if (selected.length === 0) {
        results.push(...archiveRejections)
        flushOmitted(results, file.name, archiveOmitted)
        continue
      }

      let extracted: Map<string, Uint8Array>
      try {
        extracted = await handle.extractSelected(new Set(selected.map((item) => item.rawName)), {
          maxEntryBytes: selectedNonManifestCount > 0 ? MAX_FILE_BYTES : MAX_SOURCE_BYTES,
          maxExpandedBytes: IMPORT_ZIP_MAX_EXPANDED_BYTES,
        })
      } catch (error: unknown) {
        // Phase 2 failure (e.g. forged ZIP bomb or JSZip load failure): reject the whole archive cleanly
        // and refund slots and rejection-row budget claimed by this failed archive.
        processed = processedBeforeZip
        shownRejections = shownBeforeZip
        if (error instanceof archiveMod.ZipError) {
          pushLooseRejection(file.name, mapZipErrorCode(error.code))
        } else if (error instanceof archiveMod.ZipChunkLoadError) {
          pushLooseRejection(file.name, 'zipLoadFailed')
        } else {
          pushLooseRejection(file.name, 'zipCorrupted')
        }
        continue
      }

      const decodedTexts: TextResult[] = []
      for (const item of selected) {
        const bytes = extracted.get(item.rawName) ?? null
        if (item.isManifestEntry === true) {
          const text = bytes === null || bytes.length > MAX_SOURCE_BYTES ? null : decodeText(bytes)
          if (text === null) {
            if (item.groupKey !== undefined) failedGroupKeys.add(item.groupKey)
            pushArchiveRejection(
              item.displayName,
              bytes !== null && bytes.length > MAX_SOURCE_BYTES ? 'tooLarge' : 'unreadable',
            )
          } else if (isEmptyChart(text)) {
            if (item.groupKey !== undefined) failedGroupKeys.add(item.groupKey)
            pushArchiveRejection(item.displayName, 'empty')
          } else if (!fitsLimits(text)) {
            if (item.groupKey !== undefined) failedGroupKeys.add(item.groupKey)
            pushArchiveRejection(item.displayName, 'tooLarge')
          } else {
            decodedTexts.push({
              kind: 'text',
              name: item.displayName,
              sourceName: item.sourceName,
              ...(item.groupKey === undefined ? {} : { groupKey: item.groupKey }),
              ...(item.suggestedArrangementName === undefined
                ? {}
                : { suggestedArrangementName: item.suggestedArrangementName }),
              ...(item.songTitleHint === undefined ? {} : { songTitleHint: item.songTitleHint }),
              extension: item.extension,
              text,
            })
          }
          continue
        }

        const text = bytes === null ? null : decodeImportText(bytes)
        if (text === null) {
          if (processed >= maxItems) {
            pushArchiveRejection(item.displayName, 'tooMany')
          } else {
            processed += 1
            pushArchiveRejection(item.displayName, 'unreadable')
          }
          continue
        }

        const { split, segments } = splitMultiSong(text)
        if (segments.length === 0) {
          if (processed >= maxItems) {
            pushArchiveRejection(item.displayName, 'tooMany')
          } else {
            processed += 1
            pushArchiveRejection(item.displayName, 'empty')
          }
          continue
        }

        for (let idx = 0; idx < segments.length; idx += 1) {
          const segment = segments[idx]
          if (segment === undefined) continue
          const segmentName =
            split && segments.length > 1 ? `${item.displayName} (#${idx + 1})` : item.displayName
          if (processed >= maxItems) {
            pushArchiveRejection(segmentName, 'tooMany')
            continue
          }
          processed += 1
          if (isEmptyChart(segment)) {
            pushArchiveRejection(segmentName, 'empty')
          } else if (!fitsLimits(segment)) {
            pushArchiveRejection(segmentName, 'tooLarge')
          } else {
            decodedTexts.push({
              kind: 'text',
              name: segmentName,
              sourceName: item.sourceName,
              extension: item.extension,
              text: segment,
            })
          }
        }
      }

      // Incomplete multi-arrangement groups drop `groupKey` so survivors review individually (AM/Sol B3).
      const finalizedTexts =
        failedGroupKeys.size === 0
          ? decodedTexts
          : decodedTexts.map((entry): TextResult => {
              if (entry.groupKey === undefined || !failedGroupKeys.has(entry.groupKey)) {
                return entry
              }
              return {
                kind: 'text',
                name: entry.name,
                ...(entry.sourceName === undefined ? {} : { sourceName: entry.sourceName }),
                ...(entry.suggestedArrangementName === undefined
                  ? {}
                  : { suggestedArrangementName: entry.suggestedArrangementName }),
                ...(entry.songTitleHint === undefined
                  ? {}
                  : { songTitleHint: entry.songTitleHint }),
                extension: entry.extension,
                text: entry.text,
              }
            })

      results.push(...archiveRejections)
      flushOmitted(results, file.name, archiveOmitted)
      results.push(...finalizedTexts)
      continue
    }

    // Loose non-ZIP file (UTF-16 aware, `{new_song}` multi-song aware, per-segment slot accounting).
    if (processed >= maxItems) {
      pushLooseRejection(file.name, 'tooMany')
      continue
    }
    const extension = extensionOf(file.name)
    if (extension === null) {
      processed += 1
      pushLooseRejection(file.name, isSetlistHelperFilename(file.name) ? 'setlistHelper' : 'type')
      continue
    }
    // Checked before reading, so a huge file is never loaded.
    if (file.size > MAX_FILE_BYTES) {
      processed += 1
      pushLooseRejection(file.name, 'tooLarge')
      continue
    }
    // One file the browser can't read is that file's problem, not the whole selection's (MR F4).
    const bytes = await file.arrayBuffer().then(
      (buffer) => new Uint8Array(buffer),
      () => null,
    )
    const text = bytes === null ? null : decodeImportText(bytes)
    if (text === null) {
      processed += 1
      pushLooseRejection(file.name, 'unreadable')
      continue
    }
    const { split, segments } = splitMultiSong(text)
    if (segments.length === 0) {
      processed += 1
      pushLooseRejection(file.name, 'empty')
      continue
    }
    for (let idx = 0; idx < segments.length; idx += 1) {
      const segment = segments[idx]
      if (segment === undefined) continue
      const segmentName = split && segments.length > 1 ? `${file.name} (#${idx + 1})` : file.name
      if (processed >= maxItems) {
        pushLooseRejection(segmentName, 'tooMany')
        continue
      }
      processed += 1
      if (isEmptyChart(segment)) {
        pushLooseRejection(segmentName, 'empty')
      } else if (!fitsLimits(segment)) {
        pushLooseRejection(segmentName, 'tooLarge')
      } else {
        results.push({ kind: 'text', name: segmentName, extension, text: segment })
      }
    }
  }

  flushOmitted(results, '', looseOmitted)
  return results
}
