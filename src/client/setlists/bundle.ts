import { z } from 'zod'

import {
  buildHardenedZipBlob,
  MAX_EXPANDED_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  readHardenedZip,
  readHardenedZipFile,
  ZipError,
  type FileLikeForZip,
} from '@/archive/zip'
import { utf8Bytes } from '@/bootstrap/snapshot'
import type { LocalImportSnapshot, SetlistDetail } from '@/db/library/live'
import { localRevOf } from '@/db/library/records'
import type {
  PlannedArrangement,
  PlannedBundleEntry,
  PlannedMissingCheck,
  PlannedSong,
  SetlistImportCommitPlan,
} from '@/db/library/setlist-operations'
import type { PreparedFile } from '@/export/download'
import { arrangementBase, sanitizeFilename, uniqueNames } from '@/export/filename'
import { decodeText, fitsLimits, MAX_SOURCE_BYTES } from '@/import/read-files'
import { isKeyValue } from '@/music/light'

import {
  CalendarDateSchema,
  MAX_BODY_BYTES,
  SetlistBodySchema,
  SongBodySchema,
} from '../../shared/entities'
import { IdSchema } from '../../shared/ids'
import { fitUtf16, LIMITS } from '../../shared/limits'

export const SETLIST_BUNDLE_FORMAT = 'alabaster-setlist'
export const SETLIST_BUNDLE_SCHEMA_VERSION = 1
export const MAX_MANIFEST_BYTES = 1024 * 1024

const CONTROL_RE = /[\u0000-\u001f\u007f]/
const Text = (max: number) => z.string().min(1).max(max)

function isSafeChartPath(path: string): boolean {
  if (
    !path.startsWith('charts/') ||
    !path.endsWith('.chordpro') ||
    path.includes('\\') ||
    CONTROL_RE.test(path)
  ) {
    return false
  }
  const segments = path.split('/')
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

const ChartPathSchema = z.string().min(1).max(240).refine(isSafeChartPath, {
  error: 'Chart path must live under charts/*.chordpro.',
})

const KeyOverrideSchema = z
  .string()
  .min(1)
  .max(12)
  .refine((value) => isKeyValue(value), { error: 'Invalid musical key override.' })

export const SetlistBundleManifestSchema = z.object({
  format: z.literal(SETLIST_BUNDLE_FORMAT),
  schemaVersion: z.literal(SETLIST_BUNDLE_SCHEMA_VERSION),
  exportedAt: z.string().min(1).max(64),
  setlist: z.object({
    id: IdSchema,
    name: Text(LIMITS.setlistName),
    date: CalendarDateSchema.nullable(),
    notes: Text(LIMITS.setlistNotes).nullable(),
    isArchived: z.boolean(),
  }),
  songs: z.array(
    z.object({
      id: IdSchema,
      title: Text(LIMITS.title),
      alternateTitle: Text(LIMITS.alternateTitle).nullable(),
      language: z.string().min(1).max(35).nullable(),
      notes: Text(LIMITS.notes).nullable(),
      sourceReference: Text(LIMITS.sourceReference).nullable(),
      isDraft: z.boolean(),
    }),
  ),
  arrangements: z.array(
    z.object({
      id: IdSchema,
      songId: IdSchema,
      name: Text(LIMITS.arrangementName),
      chart: ChartPathSchema,
    }),
  ),
  entries: z.array(
    z.object({
      id: IdSchema,
      position: z.number().int().nonnegative(),
      arrangementId: IdSchema,
      missing: z.boolean(),
      keyOverride: KeyOverrideSchema.nullable(),
      capoOverride: z.number().int().min(0).max(11).nullable(),
      notes: Text(LIMITS.entryNotes).nullable(),
      arrangementName: Text(LIMITS.arrangementName).nullable(),
      songTitle: Text(LIMITS.title).nullable(),
    }),
  ),
})

export type SetlistBundleManifest = z.infer<typeof SetlistBundleManifestSchema>

export interface ParsedSetlistBundle {
  readonly manifest: SetlistBundleManifest
  /** Chart source text keyed by `arrangement.id`. */
  readonly chartsByArrangementId: ReadonlyMap<string, string>
}

export type SetlistBundleErrorCode =
  | 'notZip'
  | 'tooLarge'
  | 'tooManyEntries'
  | 'unsafePath'
  | 'duplicatePath'
  | 'encrypted'
  | 'symlink'
  | 'corrupted'
  | 'invalidText'
  | 'invalidManifest'
  | 'invalidChart'

export class SetlistBundleError extends Error {
  override readonly name = 'SetlistBundleError'
  readonly code: SetlistBundleErrorCode
  constructor(code: SetlistBundleErrorCode, detail: string) {
    super(detail)
    this.code = code
  }
}

// Export (SET-05) ------------------------------------------------------------------------------

export interface ExportSetlistResult {
  readonly file: PreparedFile
  readonly songCount: number
  readonly arrangementCount: number
  readonly missingCount: number
}

export async function exportSetlistBundle(
  detail: SetlistDetail,
  fallbackName: string,
  now: Date = new Date(),
): Promise<ExportSetlistResult> {
  if (detail.setlist === null) {
    throw new SetlistBundleError('invalidManifest', 'Setlist is missing.')
  }
  const setlist = detail.setlist
  const songsMap = new Map<string, SetlistBundleManifest['songs'][number]>()
  const arrMeta = new Map<
    string,
    { id: string; songId: string; name: string; source: string; songTitle: string }
  >()
  const arrCountBySong = new Map<string, Set<string>>()

  let missingCount = 0
  const manifestEntries: SetlistBundleManifest['entries'][number][] = detail.entries.map(
    (resolved, position) => {
      const { entry, status, arrangement, song } = resolved
      const isMissing = status === 'missing' || arrangement === null || song === null
      if (isMissing) {
        missingCount += 1
      } else {
        if (!songsMap.has(song.id)) {
          songsMap.set(song.id, {
            id: song.id,
            title: song.title,
            alternateTitle: song.alternateTitle ?? null,
            language: song.language,
            notes: song.notes ?? null,
            sourceReference: song.sourceReference ?? null,
            isDraft: song.isDraft === 1,
          })
        }
        const set = arrCountBySong.get(song.id) ?? new Set<string>()
        set.add(arrangement.id)
        arrCountBySong.set(song.id, set)
        if (!arrMeta.has(arrangement.id)) {
          arrMeta.set(arrangement.id, {
            id: arrangement.id,
            songId: song.id,
            name: arrangement.name,
            source: arrangement.source,
            songTitle: song.title,
          })
        }
      }
      return {
        id: entry.id,
        position,
        arrangementId: entry.arrangementId,
        missing: isMissing,
        keyOverride:
          entry.keyOverride !== null && isKeyValue(entry.keyOverride) ? entry.keyOverride : null,
        capoOverride: entry.capoOverride,
        notes: entry.notes ?? null,
        arrangementName: arrangement?.name ?? entry.arrangementName ?? null,
        songTitle: song?.title ?? entry.songTitle ?? null,
      }
    },
  )

  const uniqueArrs = [...arrMeta.values()]
  const bases = uniqueArrs.map((arr, idx) => {
    const num = String(idx + 1).padStart(2, '0')
    const several = (arrCountBySong.get(arr.songId)?.size ?? 0) > 1
    const base = sanitizeFilename(arrangementBase(arr.songTitle, arr.name, several), fallbackName)
    return `${num}-${base}`
  })
  const chartFilenames = uniqueNames(bases, '.chordpro')
  const chartFiles: { name: string; text: string }[] = []
  const manifestArrs: SetlistBundleManifest['arrangements'][number][] = []

  let expandedBytes = 0
  for (const [idx, arr] of uniqueArrs.entries()) {
    const chartPath = `charts/${chartFilenames[idx] ?? `${idx + 1}.chordpro`}`
    if (!fitsLimits(arr.source)) {
      throw new SetlistBundleError('tooLarge', `Chart ${arr.name} exceeds export limits.`)
    }
    expandedBytes += utf8Bytes(arr.source)
    chartFiles.push({ name: chartPath, text: arr.source })
    manifestArrs.push({
      id: arr.id,
      songId: arr.songId,
      name: arr.name,
      chart: chartPath,
    })
  }

  const manifest: SetlistBundleManifest = {
    format: SETLIST_BUNDLE_FORMAT,
    schemaVersion: SETLIST_BUNDLE_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    setlist: {
      id: setlist.id,
      name: setlist.name,
      date: setlist.date ?? null,
      notes: setlist.notes ?? null,
      isArchived: setlist.isArchived ?? false,
    },
    songs: [...songsMap.values()],
    arrangements: manifestArrs,
    entries: manifestEntries,
  }

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  const manifestBytes = utf8Bytes(manifestText)
  expandedBytes += manifestBytes
  const allFiles = [{ name: 'setlist.json', text: manifestText }, ...chartFiles]

  if (allFiles.length > MAX_ZIP_ENTRIES) {
    throw new SetlistBundleError('tooManyEntries', 'Setlist has too many files to export.')
  }
  if (manifestBytes > MAX_MANIFEST_BYTES || expandedBytes > MAX_EXPANDED_BYTES) {
    throw new SetlistBundleError('tooLarge', 'Setlist bundle exceeds maximum size.')
  }

  let blob: Blob
  try {
    blob = await buildHardenedZipBlob(allFiles, MAX_ZIP_BYTES)
  } catch (error: unknown) {
    if (error instanceof ZipError) throw new SetlistBundleError(error.code, error.message)
    throw error
  }

  const zipName = `${sanitizeFilename(setlist.name, fallbackName)}-setlist.zip`
  return {
    file: { name: zipName, blob },
    songCount: manifest.songs.length,
    arrangementCount: manifest.arrangements.length,
    missingCount,
  }
}

// Parse & Validate (SET-05) --------------------------------------------------------------------

function parseBundleEntries(entries: Map<string, Uint8Array>): ParsedSetlistBundle {
  const manifestBytes = entries.get('setlist.json')
  if (manifestBytes === undefined) {
    throw new SetlistBundleError('invalidManifest', 'Bundle is missing setlist.json.')
  }
  const manifestText = decodeText(manifestBytes)
  if (manifestText === null) {
    throw new SetlistBundleError('invalidManifest', 'setlist.json is not valid UTF-8.')
  }
  let rawJson: unknown
  try {
    rawJson = JSON.parse(manifestText)
  } catch {
    throw new SetlistBundleError('invalidManifest', 'setlist.json is not valid JSON.')
  }

  const parsed = SetlistBundleManifestSchema.safeParse(rawJson)
  if (!parsed.success) {
    throw new SetlistBundleError('invalidManifest', 'setlist.json failed schema validation.')
  }
  const manifest = parsed.data

  const songIds = new Set<string>()
  for (const song of manifest.songs) {
    if (songIds.has(song.id)) {
      throw new SetlistBundleError('invalidManifest', `Duplicate song ID ${song.id}.`)
    }
    songIds.add(song.id)
    const body = {
      title: song.title,
      alternateTitle: song.alternateTitle,
      language: song.language,
      notes: song.notes,
      sourceReference: song.sourceReference,
      isFavorite: false,
      isDraft: song.isDraft,
      isArchived: false,
    }
    if (
      !SongBodySchema.safeParse(body).success ||
      utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES
    ) {
      throw new SetlistBundleError('invalidManifest', `Song ${song.title} exceeds storage limits.`)
    }
  }

  const setlistBody = {
    name: manifest.setlist.name,
    date: manifest.setlist.date,
    notes: manifest.setlist.notes,
    isArchived: manifest.setlist.isArchived,
  }
  if (
    !SetlistBodySchema.safeParse(setlistBody).success ||
    utf8Bytes(JSON.stringify(setlistBody)) > MAX_BODY_BYTES
  ) {
    throw new SetlistBundleError('invalidManifest', 'Setlist metadata exceeds storage limits.')
  }

  const arrIds = new Set<string>()
  const chartPaths = new Set<string>()
  const chartsByArrangementId = new Map<string, string>()

  for (const arr of manifest.arrangements) {
    if (arrIds.has(arr.id)) {
      throw new SetlistBundleError('invalidManifest', `Duplicate arrangement ID ${arr.id}.`)
    }
    if (!songIds.has(arr.songId)) {
      throw new SetlistBundleError(
        'invalidManifest',
        `Arrangement ${arr.id} references unknown song.`,
      )
    }
    if (chartPaths.has(arr.chart)) {
      throw new SetlistBundleError('duplicatePath', `Duplicate chart path ${arr.chart}.`)
    }
    arrIds.add(arr.id)
    chartPaths.add(arr.chart)

    const chartBytes = entries.get(arr.chart)
    if (chartBytes === undefined) {
      throw new SetlistBundleError('invalidChart', `Missing chart file ${arr.chart}.`)
    }
    const text = decodeText(chartBytes)
    if (text === null || !fitsLimits(text)) {
      throw new SetlistBundleError('invalidChart', `Unreadable or oversized chart ${arr.chart}.`)
    }
    const arrBody = { songId: arr.songId, name: arr.name, source: text }
    if (utf8Bytes(JSON.stringify(arrBody)) > MAX_BODY_BYTES) {
      throw new SetlistBundleError('invalidChart', `Arrangement ${arr.name} exceeds storage limit.`)
    }
    chartsByArrangementId.set(arr.id, text)
  }

  // Exact 1:1 file match: no stray unreferenced files allowed in the archive.
  if (entries.size !== 1 + chartPaths.size) {
    throw new SetlistBundleError('invalidManifest', 'Archive contains unreferenced files.')
  }

  const entryIds = new Set<string>()
  for (const entry of manifest.entries) {
    if (entryIds.has(entry.id)) {
      throw new SetlistBundleError('invalidManifest', `Duplicate entry ID ${entry.id}.`)
    }
    entryIds.add(entry.id)
    if (entry.missing) {
      if (arrIds.has(entry.arrangementId)) {
        throw new SetlistBundleError(
          'invalidManifest',
          `Entry ${entry.id} is marked missing but its arrangement is bundled.`,
        )
      }
    } else if (!arrIds.has(entry.arrangementId)) {
      throw new SetlistBundleError(
        'invalidManifest',
        `Entry ${entry.id} references missing bundled arrangement.`,
      )
    }
  }

  return { manifest, chartsByArrangementId }
}

const bundleZipLimits = {
  maxArchiveBytes: MAX_ZIP_BYTES,
  maxEntries: MAX_ZIP_ENTRIES,
  maxExpandedBytes: MAX_EXPANDED_BYTES,
  maxEntryBytes: (name: string) =>
    name === 'setlist.json' ? MAX_MANIFEST_BYTES : MAX_SOURCE_BYTES,
} as const

export async function parseSetlistBundleBytes(bytes: Uint8Array): Promise<ParsedSetlistBundle> {
  try {
    const entries = await readHardenedZip(bytes, bundleZipLimits)
    return parseBundleEntries(entries)
  } catch (error: unknown) {
    if (error instanceof SetlistBundleError) throw error
    if (error instanceof ZipError) throw new SetlistBundleError(error.code, error.message)
    throw new SetlistBundleError('corrupted', 'Could not read setlist bundle.')
  }
}

export async function parseSetlistBundleFile(file: FileLikeForZip): Promise<ParsedSetlistBundle> {
  try {
    const entries = await readHardenedZipFile(file, bundleZipLimits)
    return parseBundleEntries(entries)
  } catch (error: unknown) {
    if (error instanceof SetlistBundleError) throw error
    if (error instanceof ZipError) throw new SetlistBundleError(error.code, error.message)
    throw new SetlistBundleError('corrupted', 'Could not read setlist bundle.')
  }
}

// Import Preview & Planning (SET-05, AM4) ------------------------------------------------------

export type ConflictChoice = 'import-as-new' | 'use-existing'

export interface ArrangementPreviewItem {
  readonly bundleArrangementId: string
  readonly bundleSongId: string
  readonly songTitle: string
  readonly arrangementName: string
  readonly status: 'reuse' | 'conflict' | 'attach-to-song' | 'new-song'
  readonly localArrangementId: string | null
  readonly localSongId: string | null
}

export interface SetlistImportPreview {
  readonly setlistName: string
  readonly importedCopy: boolean
  readonly date: string | null
  readonly entryCount: number
  readonly missingEntries: number
  readonly resolvedMissingEntries: number
  readonly items: readonly ArrangementPreviewItem[]
}

export function previewSetlistImport(
  bundle: ParsedSetlistBundle,
  local: LocalImportSnapshot,
): SetlistImportPreview {
  const { manifest, chartsByArrangementId } = bundle
  const songById = new Map(manifest.songs.map((s) => [s.id, s]))
  const existingSetlist = local.setlists.get(manifest.setlist.id)
  const importedCopy = existingSetlist !== undefined

  const items: ArrangementPreviewItem[] = manifest.arrangements.map((arr) => {
    const song = songById.get(arr.songId)
    const source = chartsByArrangementId.get(arr.id) ?? ''
    const localSong = local.songs.get(arr.songId)
    const localSongLive = localSong !== undefined && localSong.deletedAt === null
    const localArr = local.arrangements.get(arr.id)
    const localArrLiveSameSong =
      localArr !== undefined &&
      localArr.deletedAt === null &&
      localSongLive &&
      localArr.songId === localSong.id

    if (localArrLiveSameSong) {
      return {
        bundleArrangementId: arr.id,
        bundleSongId: arr.songId,
        songTitle: song?.title ?? arr.name,
        arrangementName: arr.name,
        status: localArr.source === source ? 'reuse' : 'conflict',
        localArrangementId: localArr.id,
        localSongId: localSong.id,
      }
    }
    if (localSongLive) {
      return {
        bundleArrangementId: arr.id,
        bundleSongId: arr.songId,
        songTitle: song?.title ?? arr.name,
        arrangementName: arr.name,
        status: 'attach-to-song',
        localArrangementId: null,
        localSongId: localSong.id,
      }
    }
    return {
      bundleArrangementId: arr.id,
      bundleSongId: arr.songId,
      songTitle: song?.title ?? arr.name,
      arrangementName: arr.name,
      status: 'new-song',
      localArrangementId: null,
      localSongId: null,
    }
  })

  let missingEntries = 0
  let resolvedMissingEntries = 0
  for (const entry of manifest.entries) {
    if (!entry.missing) continue
    const localArr = local.arrangements.get(entry.arrangementId)
    const localSong =
      localArr !== undefined && localArr.deletedAt === null
        ? local.songs.get(localArr.songId)
        : undefined
    if (
      localArr !== undefined &&
      localArr.deletedAt === null &&
      localSong !== undefined &&
      localSong.deletedAt === null
    ) {
      resolvedMissingEntries += 1
    } else {
      missingEntries += 1
    }
  }

  return {
    setlistName: manifest.setlist.name,
    importedCopy,
    date: manifest.setlist.date,
    entryCount: manifest.entries.length,
    missingEntries,
    resolvedMissingEntries,
    items,
  }
}

export function buildSetlistImportPlan(
  bundle: ParsedSetlistBundle,
  local: LocalImportSnapshot,
  choices: ReadonlyMap<string, ConflictChoice>,
  importedSuffix: string,
  newId: () => string = () => crypto.randomUUID(),
): SetlistImportCommitPlan {
  const { manifest, chartsByArrangementId } = bundle
  const existingSetlist = local.setlists.get(manifest.setlist.id)
  const preserveSetlistId = existingSetlist === undefined
  const setlistTargetId = preserveSetlistId ? manifest.setlist.id : newId()
  const setlistName = preserveSetlistId
    ? manifest.setlist.name
    : fitUtf16(`${manifest.setlist.name} ${importedSuffix}`, LIMITS.setlistName)

  const songs: PlannedSong[] = manifest.songs.map((song) => {
    const existing = local.songs.get(song.id)
    if (existing !== undefined && existing.deletedAt === null) {
      return {
        kind: 'existing',
        bundleSongId: song.id,
        songId: existing.id,
        expectedLocalRev: localRevOf(existing),
      }
    }
    const preserveId = existing === undefined
    return {
      kind: 'create',
      bundleSongId: song.id,
      targetId: preserveId ? song.id : newId(),
      preserveId,
      body: {
        title: song.title,
        alternateTitle: song.alternateTitle,
        language: song.language,
        notes: song.notes,
        sourceReference: song.sourceReference,
        isFavorite: false,
        isDraft: song.isDraft,
        isArchived: false,
      },
    }
  })

  const arrangements: PlannedArrangement[] = manifest.arrangements.map((arr) => {
    const source = chartsByArrangementId.get(arr.id) ?? ''
    const existingSong = local.songs.get(arr.songId)
    const liveSong =
      existingSong !== undefined && existingSong.deletedAt === null ? existingSong : null
    const existingArr = local.arrangements.get(arr.id)
    const liveSameSong =
      existingArr !== undefined &&
      existingArr.deletedAt === null &&
      liveSong !== null &&
      existingArr.songId === liveSong.id

    if (liveSameSong) {
      if (existingArr.source === source) {
        return {
          kind: 'reuse',
          bundleArrangementId: arr.id,
          arrangementId: existingArr.id,
          expectedSongId: liveSong.id,
          expectedLocalRev: localRevOf(existingArr),
          expectedSource: existingArr.source,
        }
      }
      const choice = choices.get(arr.id) ?? 'import-as-new'
      if (choice === 'use-existing') {
        return {
          kind: 'use-existing',
          bundleArrangementId: arr.id,
          arrangementId: existingArr.id,
          expectedSongId: liveSong.id,
          expectedLocalRev: localRevOf(existingArr),
          expectedSource: existingArr.source,
        }
      }
      const copyName = fitUtf16(`${arr.name} ${importedSuffix}`, LIMITS.arrangementName)
      return {
        kind: 'create',
        bundleArrangementId: arr.id,
        bundleSongId: arr.songId,
        targetId: newId(),
        preserveId: false,
        name: copyName,
        source,
      }
    }

    // Absent, tombstoned, or colliding under a different songId: preserve ID only when completely absent.
    const preserveId = existingArr === undefined
    return {
      kind: 'create',
      bundleArrangementId: arr.id,
      bundleSongId: arr.songId,
      targetId: preserveId ? arr.id : newId(),
      preserveId,
      name: arr.name,
      source,
    }
  })

  const sortedEntries = [...manifest.entries].sort((a, b) =>
    a.position !== b.position ? a.position - b.position : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )

  const entries: PlannedBundleEntry[] = sortedEntries.map((entry, position) => {
    const existingEntry = local.setlistEntries.get(entry.id)
    const preserveId = preserveSetlistId && existingEntry === undefined
    let missingCheck: PlannedMissingCheck | null = null
    if (entry.missing) {
      const localArr = local.arrangements.get(entry.arrangementId)
      const localSong =
        localArr !== undefined && localArr.deletedAt === null
          ? local.songs.get(localArr.songId)
          : undefined
      if (
        localArr !== undefined &&
        localArr.deletedAt === null &&
        localSong !== undefined &&
        localSong.deletedAt === null
      ) {
        missingCheck = {
          kind: 'link-existing',
          arrangementId: localArr.id,
          expectedSongId: localSong.id,
          expectedLocalRev: localRevOf(localArr),
        }
      } else {
        missingCheck = {
          kind: 'keep-missing',
          arrangementId: entry.arrangementId,
        }
      }
    }
    return {
      targetId: preserveId ? entry.id : newId(),
      preserveId,
      position,
      bundleArrangementId: entry.missing ? null : entry.arrangementId,
      missingCheck,
      keyOverride: entry.keyOverride,
      capoOverride: entry.capoOverride,
      notes: entry.notes,
      arrangementName: entry.arrangementName,
      songTitle: entry.songTitle,
    }
  })

  return {
    setlistTargetId,
    preserveSetlistId,
    setlistBody: {
      name: setlistName,
      date: manifest.setlist.date,
      notes: manifest.setlist.notes,
      isArchived: false,
    },
    songs,
    arrangements,
    entries,
  }
}
