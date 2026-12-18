import {
  buildHardenedZipBlob,
  readHardenedZip,
  readHardenedZipFile,
  ZipError,
  type FileLikeForZip,
} from '@/archive/zip'
import { utf8Bytes } from '@/bootstrap/snapshot'
import type { FullBackupSnapshot } from '@/db/library/live'
import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_SCHEMAS,
  type BackupPreferenceKey,
  type BackupPreferences,
} from '@/db/library/preferences'
import { bodyOf } from '@/db/library/records'
import type { ArrangementRecord, SetlistEntryRecord } from '@/db/records'
import type { PreparedFile } from '@/export/download'
import { arrangementBase, sanitizeFilename, uniqueNames } from '@/export/filename'
import { decodeText } from '@/import/read-files'
import { isKeyValue } from '@/music/light'

import { MAX_CHARTS_MANIFEST_BYTES } from '../../shared/charts-manifest'
import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES, type EntityType } from '../../shared/entities'
import { fitUtf16, LIMITS } from '../../shared/limits'
import { parsePortableJson, portableText } from '../../shared/lossless-json'
import { buildEvidenceZip, decodeEvidenceZip, RECORD_PAGE_BYTES } from './evidence'
import type { FormInput } from './forms'

import {
  BACKUP_FORMAT,
  BACKUP_SCHEMA_VERSION,
  BACKUP_ZIP_LIMITS,
  BackupError,
  BackupManifestSchema,
  applyPresence,
  type FieldPresence,
  draftFitsArrangementBody,
  MAX_BACKUP_CHART_BYTES,
  MAX_BACKUP_MANIFEST_BYTES,
  PORTABLE_CONFLICT_BODY_SCHEMAS,
  type BackupArrangement,
  type BackupManifest,
  type BackupOpenConflict,
  type BackupSetlist,
  type BackupSetlistEntry,
  type BackupSong,
  type BackupSongTag,
  type BackupTag,
  type BackupUnresolvedEdit,
  type ParsedBackup,
} from './schema'
import { findTagDuplicate } from './tag-duplicates'

export interface UnresolvedDraftInput {
  readonly baseRev?: number | null
  readonly baseText?: string | null
  readonly arrangementName?: string | null
  readonly kind: 'unsaved' | 'conflict' | 'recovery'
  readonly songId: string
  readonly songTitle: string
  readonly arrangementId: string | null
  readonly text: string
}

export interface ExportBackupResult {
  readonly file: PreparedFile
  readonly songCount: number
  readonly arrangementCount: number
  readonly setlistCount: number
  readonly tagCount: number
  readonly unresolvedCount: number
}

function backupFilename(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `alabaster-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`
}

function byEntryOrder(a: SetlistEntryRecord, b: SetlistEntryRecord): number {
  if (a.position !== b.position) return a.position - b.position
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function projectConflictSide(entityType: EntityType, raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  // Strict portable projection strips any unknown/envelope/account keys (AM5, AM13).
  const source = raw as Record<string, unknown>
  let candidate: Record<string, unknown>
  switch (entityType) {
    case 'song':
      candidate = {
        title: source.title,
        ...(source.alternateTitle === undefined ? {} : { alternateTitle: source.alternateTitle }),
        language: source.language,
        ...(source.notes === undefined ? {} : { notes: source.notes }),
        ...(source.sourceReference === undefined
          ? {}
          : { sourceReference: source.sourceReference }),
        isFavorite:
          source.isFavorite === 1 ? true : source.isFavorite === 0 ? false : source.isFavorite,
        isDraft: source.isDraft === 1 ? true : source.isDraft === 0 ? false : source.isDraft,
        isArchived:
          source.isArchived === 1 ? true : source.isArchived === 0 ? false : source.isArchived,
      }
      break
    case 'arrangement':
      candidate = {
        songId: source.songId,
        name: source.name,
        source: source.source,
        ...(source.createdAt === undefined ? {} : { createdAt: source.createdAt }),
      }
      break
    case 'setlist':
      candidate = {
        name: source.name,
        ...(source.date === undefined ? {} : { date: source.date }),
        ...(source.notes === undefined ? {} : { notes: source.notes }),
        ...(source.isArchived === undefined ? {} : { isArchived: source.isArchived }),
      }
      break
    case 'setlistEntry':
      candidate = {
        setlistId: source.setlistId,
        position: source.position,
        arrangementId: source.arrangementId,
        keyOverride: source.keyOverride,
        capoOverride: source.capoOverride,
        ...(source.notes === undefined ? {} : { notes: source.notes }),
        ...(source.arrangementName === undefined
          ? {}
          : { arrangementName: source.arrangementName }),
        ...(source.songTitle === undefined ? {} : { songTitle: source.songTitle }),
      }
      break
    case 'tag':
      candidate = { label: source.label }
      break
    case 'songTag':
      candidate = { songId: source.songId, tagId: source.tagId }
      break
  }
  const parsed = PORTABLE_CONFLICT_BODY_SCHEMAS[entityType].safeParse(candidate)
  return parsed.success ? parsed.data : null
}

function projectPortablePreferences(
  rawPrefs: readonly { readonly key: string; readonly value: unknown }[],
): BackupPreferences {
  const out: Record<string, unknown> = {}
  const allowed = new Set<string>(BACKUP_PREFERENCE_KEYS)
  for (const row of rawPrefs) {
    if (!allowed.has(row.key)) continue
    const key = row.key as BackupPreferenceKey
    const parsed = PREFERENCE_SCHEMAS[key].safeParse(row.value)
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

export function extractValidBackupPreferences(
  raw: Readonly<Record<string, unknown>>,
): BackupPreferences {
  const out: Record<string, unknown> = {}
  for (const key of BACKUP_PREFERENCE_KEYS) {
    if (!Object.hasOwn(raw, key)) continue
    const parsed = PREFERENCE_SCHEMAS[key].safeParse(raw[key])
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

function fitsBackupChart(source: string): boolean {
  return source.length <= LIMITS.chartSource && utf8Bytes(source) <= MAX_BACKUP_CHART_BYTES
}

const encoder = new TextEncoder()

function validateConflicts(conflicts: readonly BackupOpenConflict[]): void {
  const ids = new Set<string>()
  const entities = new Set<string>()
  for (const pair of conflicts) {
    const entity = `${pair.entityType}:${pair.entityId}`
    if (ids.has(pair.id) || entities.has(entity)) {
      throw new BackupError('invalidConflict', 'Duplicate archived conflict.')
    }
    ids.add(pair.id)
    entities.add(entity)
    for (const body of [pair.local, pair.remote]) {
      if ('source' in body && decodeText(encoder.encode(body.source)) !== body.source) {
        throw new BackupError('invalidConflict', 'Invalid archived text.')
      }
      // The writer omits optional nulls, but keeps required nullable fields.
      const stored = Object.fromEntries(
        Object.entries(body).filter(
          ([key, value]) =>
            value !== null || key === 'language' || key === 'keyOverride' || key === 'capoOverride',
        ),
      )
      if (pair.entityType === 'setlist') stored.isArchived ??= false
      if (
        !ENTITY_BODY_SCHEMAS[pair.entityType].safeParse(stored).success ||
        utf8Bytes(JSON.stringify(stored)) > MAX_BODY_BYTES
      ) {
        throw new BackupError('invalidConflict', 'Invalid archived body.')
      }
    }
  }
}

// Export (BAK-02) ------------------------------------------------------------------------------

export async function exportFullBackup(
  snapshot: FullBackupSnapshot,
  options: {
    readonly fallbackName: string
    readonly appVersion: string
    readonly unresolvedDrafts?: readonly UnresolvedDraftInput[]
    readonly forms?: readonly FormInput[]
    readonly draftSuffix?: string
    readonly now?: Date
    readonly newId?: () => string
  },
): Promise<ExportBackupResult> {
  const now = options.now ?? new Date()
  const newId = options.newId ?? (() => crypto.randomUUID())

  const liveSongs = [...snapshot.songs.values()]
    .filter((row) => row.deletedAt === null)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const liveSongIds = new Set(liveSongs.map((s) => s.id))
  const songTitleById = new Map(liveSongs.map((s) => [s.id, s.title]))

  const liveArrs = [...snapshot.arrangements.values()]
    .filter((row) => row.deletedAt === null && liveSongIds.has(row.songId))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const liveArrById = new Map<string, ArrangementRecord>(liveArrs.map((a) => [a.id, a]))

  const arrCountBySong = new Map<string, number>()
  for (const arr of liveArrs) {
    arrCountBySong.set(arr.songId, (arrCountBySong.get(arr.songId) ?? 0) + 1)
  }

  const liveTags = [...snapshot.tags.values()]
    .filter((row) => row.deletedAt === null)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const liveTagIds = new Set(liveTags.map((t) => t.id))

  const liveSongTags = [...snapshot.songTags.values()]
    .filter(
      (row) => row.deletedAt === null && liveSongIds.has(row.songId) && liveTagIds.has(row.tagId),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const liveSetlists = [...snapshot.setlists.values()]
    .filter((row) => row.deletedAt === null)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const liveSetlistIds = new Set(liveSetlists.map((s) => s.id))

  const entriesBySetlist = new Map<string, SetlistEntryRecord[]>()
  for (const entry of snapshot.setlistEntries.values()) {
    if (entry.deletedAt !== null || !liveSetlistIds.has(entry.setlistId)) continue
    const list = entriesBySetlist.get(entry.setlistId) ?? []
    list.push(entry)
    entriesBySetlist.set(entry.setlistId, list)
  }

  // Strict portable entity projections (AM5)
  const manifestSongs: BackupSong[] = liveSongs.map((song) => ({
    id: song.id,
    title: song.title,
    alternateTitle: song.alternateTitle ?? null,
    language: song.language,
    notes: song.notes ?? null,
    sourceReference: song.sourceReference ?? null,
    isFavorite: song.isFavorite === 1,
    isDraft: song.isDraft === 1,
    isArchived: song.isArchived === 1,
    updatedAt: song.updatedAt,
  }))

  const chartBases = liveArrs.map((arr) => {
    const title = songTitleById.get(arr.songId) ?? options.fallbackName
    const several = (arrCountBySong.get(arr.songId) ?? 0) > 1
    return sanitizeFilename(arrangementBase(title, arr.name, several), options.fallbackName)
  })
  const chartFilenames = uniqueNames(chartBases, '.chordpro')

  const chartFiles: { name: string; text: string }[] = []
  const manifestArrs: BackupArrangement[] = []
  let expandedBytes = 0

  for (const [idx, arr] of liveArrs.entries()) {
    if (decodeText(encoder.encode(arr.source)) !== arr.source) {
      throw new BackupError('invalidChart', 'Invalid chart text.')
    }
    if (!fitsBackupChart(arr.source)) {
      throw new BackupError(
        'tooLarge',
        `Arrangement "${arr.name}" exceeds backup chart size limit.`,
      )
    }
    const chartPath = `charts/${chartFilenames[idx] ?? `${idx + 1}.chordpro`}`
    expandedBytes += utf8Bytes(arr.source)
    chartFiles.push({ name: chartPath, text: arr.source })
    manifestArrs.push({
      id: arr.id,
      songId: arr.songId,
      name: arr.name,
      chart: chartPath,
      ...(arr.createdAt === undefined ? {} : { createdAt: arr.createdAt }),
      updatedAt: arr.updatedAt,
    })
  }

  const manifestSetlists: BackupSetlist[] = liveSetlists.map((sl) => ({
    id: sl.id,
    name: sl.name,
    date: sl.date ?? null,
    notes: sl.notes ?? null,
    isArchived: sl.isArchived ?? false,
    updatedAt: sl.updatedAt,
  }))

  const manifestEntries: BackupSetlistEntry[] = []
  for (const sl of liveSetlists) {
    const ordered = (entriesBySetlist.get(sl.id) ?? []).sort(byEntryOrder)
    for (const [position, entry] of ordered.entries()) {
      const liveArr = liveArrById.get(entry.arrangementId)
      const missing = liveArr === undefined
      const songTitle =
        liveArr !== undefined
          ? (songTitleById.get(liveArr.songId) ?? entry.songTitle ?? null)
          : (entry.songTitle ?? null)
      manifestEntries.push({
        id: entry.id,
        setlistId: entry.setlistId,
        position: snapshot.fresh ? entry.position : position,
        arrangementId: entry.arrangementId,
        missing,
        keyOverride:
          entry.keyOverride !== null && isKeyValue(entry.keyOverride) ? entry.keyOverride : null,
        capoOverride: entry.capoOverride,
        notes: entry.notes ?? null,
        arrangementName: snapshot.fresh
          ? (entry.arrangementName ?? null)
          : (liveArr?.name ?? entry.arrangementName ?? null),
        songTitle: snapshot.fresh ? (entry.songTitle ?? null) : songTitle,
        updatedAt: entry.updatedAt,
      })
    }
  }

  const manifestTags: BackupTag[] = liveTags.map((tag) => ({
    id: tag.id,
    label: tag.label,
    updatedAt: tag.updatedAt,
  }))
  const manifestSongTags: BackupSongTag[] = liveSongTags.map((link) => ({
    id: link.id,
    songId: link.songId,
    tagId: link.tagId,
    updatedAt: link.updatedAt,
  }))
  const duplicate = findTagDuplicate(manifestTags, manifestSongTags)
  if (duplicate) throw new BackupError(duplicate, 'Duplicate tag name or songTag pair.')

  const unresolved = options.unresolvedDrafts ?? []
  const drafts = unresolved.filter(
    (draft) => !snapshot.excludesDraft?.(draft.songId, draft.arrangementId),
  )
  if (!snapshot.fresh && options.forms?.length)
    throw new BackupError('invalidManifest', 'Incomplete draft coverage.')
  const draftBases = drafts.map((draft) =>
    sanitizeFilename(`${draft.songTitle} (${draft.kind})`, options.fallbackName),
  )
  const draftFilenames = uniqueNames(draftBases, '.chordpro')
  const draftFiles: { name: string; text: string }[] = []
  const manifestUnresolved: BackupUnresolvedEdit[] = []

  for (const [idx, draft] of drafts.entries()) {
    const title = fitUtf16(draft.songTitle, LIMITS.title) || options.fallbackName
    if (decodeText(encoder.encode(draft.text)) !== draft.text) {
      throw new BackupError('invalidChart', 'Invalid draft text.')
    }
    if (snapshot.fresh && title !== draft.songTitle)
      throw new BackupError('invalidManifest', 'Draft title cannot be represented.')
    if (!draftFitsArrangementBody(draft.text, title, options.draftSuffix)) {
      throw new BackupError(
        'draftTooLarge',
        `Unresolved draft "${draft.songTitle}" exceeds backup chart size limit.`,
      )
    }
    const draftPath = `drafts/${draftFilenames[idx] ?? `${idx + 1}.chordpro`}`
    expandedBytes += utf8Bytes(draft.text)
    draftFiles.push({ name: draftPath, text: draft.text })
    manifestUnresolved.push({
      id: newId(),
      kind: draft.kind,
      songId: draft.songId,
      songTitle: title,
      arrangementId: draft.arrangementId,
      draft: draftPath,
    })
  }

  // Strict portable body projections for open conflicts (C2 AM5/AM13, C3 AM3/AM10)
  const manifestConflicts: BackupOpenConflict[] = []
  // V2 inventories the actual historical sides, not a projection of today's live row.
  for (const conflict of snapshot.fresh ? [] : snapshot.openConflicts) {
    const type = conflict.entityType
    if (
      type !== 'song' &&
      type !== 'arrangement' &&
      type !== 'setlist' &&
      type !== 'setlistEntry' &&
      type !== 'tag' &&
      type !== 'songTag'
    ) {
      throw new BackupError('invalidConflict', 'Unsupported conflict type.')
    }
    const liveLocalRecord =
      type === 'song'
        ? snapshot.songs.get(conflict.entityId)
        : type === 'arrangement'
          ? snapshot.arrangements.get(conflict.entityId)
          : type === 'setlist'
            ? snapshot.setlists.get(conflict.entityId)
            : type === 'setlistEntry'
              ? snapshot.setlistEntries.get(conflict.entityId)
              : type === 'tag'
                ? snapshot.tags.get(conflict.entityId)
                : snapshot.songTags.get(conflict.entityId)
    const rawLocal =
      liveLocalRecord !== undefined ? bodyOf(type, liveLocalRecord as never) : conflict.local
    const local = projectConflictSide(type, rawLocal)
    const remote = projectConflictSide(type, conflict.remote)
    if (local === null || remote === null) {
      throw new BackupError('invalidConflict', 'Invalid conflict side.')
    }
    const localDeleted =
      liveLocalRecord !== undefined ? liveLocalRecord.deletedAt !== null : conflict.localDeleted
    manifestConflicts.push({
      id: conflict.id,
      entityType: type,
      entityId: conflict.entityId,
      createdAt: conflict.createdAt,
      local,
      remote,
      ...(localDeleted === true ? { localDeleted: true } : {}),
      ...(conflict.remoteDeleted === true ? { remoteDeleted: true } : {}),
    } as BackupOpenConflict)
  }

  validateConflicts(manifestConflicts)
  const manifest: BackupManifest = BackupManifestSchema.parse({
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    appVersion: options.appVersion,
    songs: manifestSongs,
    arrangements: manifestArrs,
    setlists: manifestSetlists,
    setlistEntries: manifestEntries,
    tags: manifestTags,
    songTags: manifestSongTags,
    preferences: projectPortablePreferences(snapshot.preferences),
    unresolvedEdits: manifestUnresolved,
    openConflicts: manifestConflicts,
  })

  const manifestText = snapshot.fresh ? '' : `${JSON.stringify(manifest, null, 2)}\n`
  const manifestBytes = utf8Bytes(manifestText)
  if (manifestBytes > MAX_BACKUP_MANIFEST_BYTES) {
    throw new BackupError('tooLarge', 'Backup manifest exceeds maximum size.')
  }
  expandedBytes += manifestBytes
  if (expandedBytes > BACKUP_ZIP_LIMITS.maxExpandedBytes) {
    throw new BackupError('tooLarge', 'Backup exceeds maximum expanded size.')
  }

  const files = [{ name: 'backup.json', text: manifestText }, ...chartFiles, ...draftFiles]
  try {
    if (snapshot.fresh && drafts.length !== unresolved.length)
      throw new BackupError('invalidManifest', 'Draft coverage changed.')
    const blob = snapshot.fresh
      ? await buildEvidenceZip(
          snapshot,
          manifest,
          [...chartFiles, ...draftFiles],
          validateLibrary,
          drafts,
          options.forms ?? [],
        )
      : await buildHardenedZipBlob(files, BACKUP_ZIP_LIMITS)
    // V2 verifies its encoded graph in buildEvidenceZip. Check the actual v1
    // members with the same strict reader before offering a download, too.
    if (!snapshot.fresh) await parseBackupBytes(new Uint8Array(await blob.arrayBuffer()))
    return {
      file: {
        name: backupFilename(now),
        blob,
        ...(snapshot.partial || drafts.length !== unresolved.length
          ? { partialBackup: true as const }
          : {}),
      },
      songCount: manifestSongs.length,
      arrangementCount: manifestArrs.length,
      setlistCount: manifestSetlists.length,
      tagCount: manifestTags.length,
      unresolvedCount: manifestUnresolved.length + (options.forms?.length ?? 0),
    }
  } catch (error: unknown) {
    if (error instanceof ZipError) {
      throw new BackupError(error.code, error.message)
    }
    throw error
  }
}

// Parse & Validate (BAK-03) --------------------------------------------------------------------

function mapZipError(error: unknown): never {
  if (error instanceof BackupError) throw error
  if (error instanceof ZipError) throw new BackupError(error.code, error.message)
  throw new BackupError('corrupted', 'Could not read backup archive.')
}

function entryByteLimit(name: string): number {
  if (name === 'backup.json') return MAX_BACKUP_MANIFEST_BYTES
  if (/^records\/\d{4}\.json$/.test(name)) return RECORD_PAGE_BYTES
  if (name === 'charts.json') return MAX_CHARTS_MANIFEST_BYTES
  if (name.startsWith('charts/') || name.startsWith('drafts/')) return MAX_BACKUP_CHART_BYTES
  return MAX_BACKUP_CHART_BYTES
}

function validateEntityBody(type: EntityType, body: Record<string, unknown>, label: string): void {
  const parsed = ENTITY_BODY_SCHEMAS[type].safeParse(body)
  if (!parsed.success || utf8Bytes(JSON.stringify(body)) > MAX_BODY_BYTES) {
    throw new BackupError('invalidManifest', `Invalid ${type} body for ${label}.`)
  }
}

async function parseMembers(members: ReadonlyMap<string, Uint8Array>): Promise<ParsedBackup> {
  const manifestBytes = members.get('backup.json')
  if (manifestBytes === undefined) {
    if (members.has('setlist.json')) {
      throw new BackupError(
        'setlistBundle',
        'This file is a portable setlist bundle, not a full library backup.',
      )
    }
    if (members.has('charts.json')) {
      throw new BackupError(
        'chartsExport',
        'This file is a set of exported charts, not a full library backup.',
      )
    }
    throw new BackupError('invalidManifest', 'Backup is missing backup.json.')
  }
  if (manifestBytes.byteLength > MAX_BACKUP_MANIFEST_BYTES) {
    throw new BackupError('tooLarge', 'backup.json exceeds maximum manifest size.')
  }

  const manifestText = decodeText(manifestBytes)
  if (manifestText === null) {
    throw new BackupError('invalidManifest', 'backup.json is not valid UTF-8.')
  }
  let rawJson: unknown
  try {
    rawJson = parsePortableJson(manifestText, MAX_BACKUP_MANIFEST_BYTES)
  } catch {
    throw new BackupError('invalidManifest', 'backup.json is not valid UTF-8 JSON.')
  }

  // Distinct message for newer-version backups before strict v1 schema validation.
  if (rawJson !== null && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
    const obj = rawJson as Record<string, unknown>
    if (obj.format === BACKUP_FORMAT && obj.schemaVersion === 2) {
      const {
        members: ordinary,
        manifest,
        presence,
        activity,
        records,
      } = await decodeEvidenceZip(rawJson, members)
      return {
        ...validateLibrary(manifest, ordinary, presence),
        presence,
        activity,
        recovery: records,
      }
    }
    if (
      obj.format === BACKUP_FORMAT &&
      typeof obj.schemaVersion === 'number' &&
      obj.schemaVersion > BACKUP_SCHEMA_VERSION
    ) {
      throw new BackupError(
        'unsupportedVersion',
        `Unsupported backup schemaVersion ${obj.schemaVersion}.`,
      )
    }
  }

  const parsedManifest = BackupManifestSchema.safeParse(rawJson)
  if (!parsedManifest.success) {
    throw new BackupError('invalidManifest', 'backup.json failed schema validation.')
  }
  return validateLibrary(parsedManifest.data, members)
}

function validateLibrary(
  manifest: BackupManifest,
  members: ReadonlyMap<string, Uint8Array>,
  presence?: FieldPresence,
): ParsedBackup {
  const validateOptional = (
    type: 'song' | 'setlist' | 'setlistEntry',
    body: Record<string, unknown>,
    row: { id: string },
  ) => {
    const included = presence?.[row.id]
    if (included) applyPresence(type, body, included)
    validateEntityBody(type, body, row.id)
  }

  validateConflicts(manifest.openConflicts)
  const pairs = new Set<string>()
  for (const pair of manifest.openConflicts) {
    if (pairs.has(pair.entityId)) throw new BackupError('invalidManifest', 'Duplicate comparison.')
    pairs.add(pair.entityId)
    if (
      pair.entityType === 'arrangement' &&
      (!portableText(pair.local.source) || !portableText(pair.remote.source))
    )
      throw new BackupError('invalidChart', 'Invalid comparison text.')
  }
  // 1. Validate unique IDs & bodies for songs
  const songIds = new Set<string>()
  for (const song of manifest.songs) {
    if (songIds.has(song.id)) {
      throw new BackupError('invalidManifest', `Duplicate song ID ${song.id}.`)
    }
    songIds.add(song.id)
    validateOptional(
      'song',
      {
        title: song.title,
        language: song.language,
        isFavorite: song.isFavorite,
        isDraft: song.isDraft,
        isArchived: song.isArchived,
        ...(song.alternateTitle === null ? {} : { alternateTitle: song.alternateTitle }),
        ...(song.notes === null ? {} : { notes: song.notes }),
        ...(song.sourceReference === null ? {} : { sourceReference: song.sourceReference }),
      },
      song,
    )
  }

  // 2. Validate arrangements, chart paths, and UTF-8 chart bytes
  const arrIds = new Set<string>()
  const referencedFiles = new Set<string>(['backup.json'])
  const chartsByArrangementId = new Map<string, string>()

  for (const arr of manifest.arrangements) {
    if (arrIds.has(arr.id)) {
      throw new BackupError('invalidManifest', `Duplicate arrangement ID ${arr.id}.`)
    }
    if (!songIds.has(arr.songId)) {
      throw new BackupError('invalidManifest', `Arrangement ${arr.id} references unknown song.`)
    }
    if (referencedFiles.has(arr.chart)) {
      throw new BackupError('invalidManifest', `Duplicate chart file reference ${arr.chart}.`)
    }
    const rawChart = members.get(arr.chart)
    if (rawChart === undefined) {
      throw new BackupError('invalidChart', `Missing chart file ${arr.chart}.`)
    }
    if (rawChart.byteLength > MAX_BACKUP_CHART_BYTES) {
      throw new BackupError('tooLarge', `Chart file ${arr.chart} exceeds maximum size.`)
    }
    const text = decodeText(rawChart)
    if (text === null) {
      throw new BackupError('invalidChart', `Chart file ${arr.chart} is not valid UTF-8.`)
    }
    if (!fitsBackupChart(text)) {
      throw new BackupError('tooLarge', `Chart file ${arr.chart} exceeds chart length/byte limit.`)
    }
    validateEntityBody(
      'arrangement',
      {
        songId: arr.songId,
        name: arr.name,
        source: text,
        ...(arr.createdAt === undefined || arr.createdAt === null
          ? {}
          : { createdAt: arr.createdAt }),
      },
      arr.id,
    )
    arrIds.add(arr.id)
    referencedFiles.add(arr.chart)
    chartsByArrangementId.set(arr.id, text)
  }

  // 3. Validate tags (unique ID & normalizedLabel) and songTags (unique ID & pair)
  if (findTagDuplicate(manifest.tags, manifest.songTags)) {
    throw new BackupError('invalidManifest', 'Duplicate tag name or songTag pair.')
  }
  const tagIds = new Set<string>()
  for (const tag of manifest.tags) {
    if (tagIds.has(tag.id)) {
      throw new BackupError('invalidManifest', `Duplicate tag ID ${tag.id}.`)
    }
    validateEntityBody('tag', { label: tag.label }, tag.id)
    tagIds.add(tag.id)
  }

  const songTagIds = new Set<string>()
  for (const link of manifest.songTags) {
    if (songTagIds.has(link.id)) {
      throw new BackupError('invalidManifest', `Duplicate songTag ID ${link.id}.`)
    }
    if (!songIds.has(link.songId) || !tagIds.has(link.tagId)) {
      throw new BackupError('invalidManifest', `SongTag ${link.id} has broken reference.`)
    }
    validateEntityBody('songTag', { songId: link.songId, tagId: link.tagId }, link.id)
    songTagIds.add(link.id)
  }

  // 4. Validate setlists and setlistEntries
  const setlistIds = new Set<string>()
  for (const sl of manifest.setlists) {
    if (setlistIds.has(sl.id)) {
      throw new BackupError('invalidManifest', `Duplicate setlist ID ${sl.id}.`)
    }
    validateOptional(
      'setlist',
      {
        name: sl.name,
        ...(sl.date === null ? {} : { date: sl.date }),
        ...(sl.notes === null ? {} : { notes: sl.notes }),
        isArchived: sl.isArchived,
      },
      sl,
    )
    setlistIds.add(sl.id)
  }

  const entryIds = new Set<string>()
  const positionsBySetlist = new Map<string, Set<number>>()
  for (const entry of manifest.setlistEntries) {
    if (entryIds.has(entry.id)) {
      throw new BackupError('invalidManifest', `Duplicate setlist entry ID ${entry.id}.`)
    }
    if (!setlistIds.has(entry.setlistId)) {
      throw new BackupError('invalidManifest', `Entry ${entry.id} references unknown setlist.`)
    }
    const posSet = positionsBySetlist.get(entry.setlistId) ?? new Set<number>()
    if (posSet.has(entry.position)) {
      throw new BackupError('invalidManifest', `Duplicate position ${entry.position} in setlist.`)
    }
    posSet.add(entry.position)
    positionsBySetlist.set(entry.setlistId, posSet)

    if (
      (!entry.missing && !arrIds.has(entry.arrangementId)) ||
      (presence && entry.missing && arrIds.has(entry.arrangementId))
    ) {
      throw new BackupError(
        'invalidManifest',
        `Entry ${entry.id} references missing arrangement ${entry.arrangementId}.`,
      )
    }
    validateOptional(
      'setlistEntry',
      {
        setlistId: entry.setlistId,
        position: entry.position,
        arrangementId: entry.arrangementId,
        keyOverride: entry.keyOverride,
        capoOverride: entry.capoOverride,
        ...(entry.notes === null ? {} : { notes: entry.notes }),
        ...(entry.arrangementName === null ? {} : { arrangementName: entry.arrangementName }),
        ...(entry.songTitle === null ? {} : { songTitle: entry.songTitle }),
      },
      entry,
    )
    entryIds.add(entry.id)
  }

  // 5. Validate unresolvedEdits & draft files
  const editIds = new Set<string>()
  const draftsByEditId = new Map<string, string>()
  for (const edit of manifest.unresolvedEdits) {
    if (editIds.has(edit.id)) {
      throw new BackupError('invalidManifest', `Duplicate unresolvedEdit ID ${edit.id}.`)
    }
    if (referencedFiles.has(edit.draft)) {
      throw new BackupError('invalidManifest', `Duplicate draft file reference ${edit.draft}.`)
    }
    const rawDraft = members.get(edit.draft)
    if (rawDraft === undefined) {
      throw new BackupError('invalidChart', `Missing draft file ${edit.draft}.`)
    }
    if (rawDraft.byteLength > MAX_BACKUP_CHART_BYTES) {
      throw new BackupError('tooLarge', `Draft file ${edit.draft} exceeds maximum size.`)
    }
    const text = decodeText(rawDraft)
    if (text === null) {
      throw new BackupError('invalidChart', `Draft file ${edit.draft} is not valid UTF-8.`)
    }
    if (!draftFitsArrangementBody(text, edit.songTitle)) {
      throw new BackupError('tooLarge', `Draft file ${edit.draft} exceeds chart size limit.`)
    }
    editIds.add(edit.id)
    referencedFiles.add(edit.draft)
    draftsByEditId.set(edit.id, text)
  }

  // 6. Reject any unreferenced non-directory smuggled files in the ZIP (AM2)
  for (const name of members.keys()) {
    if (!referencedFiles.has(name)) {
      throw new BackupError('unsafePath', `Unexpected unreferenced file in backup: ${name}`)
    }
  }

  return {
    manifest,
    chartsByArrangementId,
    draftsByEditId,
    preferences: extractValidBackupPreferences(manifest.preferences),
  }
}

export async function parseBackupBytes(bytes: Uint8Array): Promise<ParsedBackup> {
  try {
    const members = await readHardenedZip(bytes, {
      ...BACKUP_ZIP_LIMITS,
      maxEntryBytes: entryByteLimit,
    })
    return await parseMembers(members)
  } catch (error: unknown) {
    mapZipError(error)
  }
}

export async function parseBackupFile(file: FileLikeForZip): Promise<ParsedBackup> {
  try {
    const members = await readHardenedZipFile(file, {
      ...BACKUP_ZIP_LIMITS,
      maxEntryBytes: entryByteLimit,
    })
    return await parseMembers(members)
  } catch (error: unknown) {
    mapZipError(error)
  }
}
