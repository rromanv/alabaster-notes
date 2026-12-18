import { z } from 'zod'

import { CalendarDateSchema, MAX_BODY_BYTES } from '../../shared/entities'
import { IdSchema } from '../../shared/ids'
import { LIMITS } from '../../shared/limits'
import { isKeyValue } from '@/music/light'

import {
  DEFAULT_DRAFT_SUFFIX,
  draftFitsArrangementBody,
  fitArrangementNameForBody,
} from '@/db/library/fit-name'
import type { BackupPreferences } from '@/db/library/preferences'

export { DEFAULT_DRAFT_SUFFIX, draftFitsArrangementBody, fitArrangementNameForBody }

export const BACKUP_FORMAT = 'alabaster-backup'
export const BACKUP_SCHEMA_VERSION = 1

/** Symmetric archive limits for full library backups (C2 PLAN.md §2.3, AM2, AM11). */
export const BACKUP_ZIP_LIMITS = {
  maxArchiveBytes: 32 * 1024 * 1024,
  maxEntries: 10_000,
  maxExpandedBytes: 64 * 1024 * 1024,
} as const

export const MAX_BACKUP_MANIFEST_BYTES = 16 * 1024 * 1024
/** Matches `MAX_BODY_BYTES` so every valid persisted arrangement can export and restore (AM11). */
export const MAX_BACKUP_CHART_BYTES = MAX_BODY_BYTES

export type BackupErrorCode =
  | 'notZip'
  | 'tooLarge'
  | 'tooManyEntries'
  | 'unsafePath'
  | 'duplicatePath'
  | 'encrypted'
  | 'symlink'
  | 'corrupted'
  | 'setlistBundle'
  | 'chartsExport'
  | 'unsupportedVersion'
  | 'invalidManifest'
  | 'invalidChart'
  | 'invalidText'
  | 'invalidConflict'
  | 'duplicateTags'
  | 'duplicateTagLinks'
  | 'draftTooLarge'

export class BackupError extends Error {
  override readonly name = 'BackupError'
  readonly code: BackupErrorCode
  constructor(code: BackupErrorCode, detail: string) {
    super(detail)
    this.code = code
  }
}

const CONTROL_RE = /[\u0000-\u001f\u007f]/
const Text = (max: number) => z.string().min(1).max(max)
const Timestamp = z.number().int().nonnegative()

export function isSafeBackupPath(path: string, prefix: 'charts/' | 'drafts/'): boolean {
  if (
    !path.startsWith(prefix) ||
    !path.endsWith('.chordpro') ||
    path.includes('\\') ||
    CONTROL_RE.test(path)
  ) {
    return false
  }
  const segments = path.split('/')
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

const ChartPathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine((p) => isSafeBackupPath(p, 'charts/'), {
    error: 'Chart path must live under charts/*.chordpro.',
  })

const DraftPathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine((p) => isSafeBackupPath(p, 'drafts/'), {
    error: 'Draft path must live under drafts/*.chordpro.',
  })

const KeyOverrideSchema = z
  .string()
  .min(1)
  .max(12)
  .refine((value) => isKeyValue(value), { error: 'Invalid musical key override.' })

// Strict portable entity schemas (AM5: no opaque objects, no account/envelope/credential keys) ---

export const BackupSongSchema = z.strictObject({
  id: IdSchema,
  title: Text(LIMITS.title),
  alternateTitle: Text(LIMITS.alternateTitle).nullable(),
  language: z.string().min(1).max(35).nullable(),
  notes: Text(LIMITS.notes).nullable(),
  sourceReference: Text(LIMITS.sourceReference).nullable(),
  isFavorite: z.boolean(),
  isDraft: z.boolean(),
  isArchived: z.boolean(),
  updatedAt: Timestamp,
})

export const BackupArrangementSchema = z.strictObject({
  id: IdSchema,
  songId: IdSchema,
  name: Text(LIMITS.arrangementName),
  chart: ChartPathSchema,
  createdAt: Timestamp.nullable().optional(),
  updatedAt: Timestamp,
})

export const BackupSetlistSchema = z.strictObject({
  id: IdSchema,
  name: Text(LIMITS.setlistName),
  date: CalendarDateSchema.nullable(),
  notes: Text(LIMITS.setlistNotes).nullable(),
  isArchived: z.boolean(),
  updatedAt: Timestamp,
})

export const BackupSetlistEntrySchema = z.strictObject({
  id: IdSchema,
  setlistId: IdSchema,
  position: z.number().int().nonnegative(),
  arrangementId: IdSchema,
  missing: z.boolean(),
  keyOverride: KeyOverrideSchema.nullable(),
  capoOverride: z.number().int().min(0).max(11).nullable(),
  notes: Text(LIMITS.entryNotes).nullable(),
  arrangementName: Text(LIMITS.arrangementName).nullable(),
  songTitle: Text(LIMITS.title).nullable(),
  updatedAt: Timestamp,
})

export const BackupTagSchema = z.strictObject({
  id: IdSchema,
  label: Text(LIMITS.tag),
  updatedAt: Timestamp,
})

export const BackupSongTagSchema = z.strictObject({
  id: IdSchema,
  songId: IdSchema,
  tagId: IdSchema,
  updatedAt: Timestamp,
})

export const BackupUnresolvedEditSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['unsaved', 'conflict', 'recovery']),
  songId: IdSchema,
  songTitle: Text(LIMITS.title),
  arrangementId: IdSchema.nullable(),
  draft: DraftPathSchema,
})

// Strict portable entity-body projections for open conflicts (AM5, AM13) -----------------------

export const PortableSongBodySchema = z.strictObject({
  title: Text(LIMITS.title),
  alternateTitle: Text(LIMITS.alternateTitle).nullable().optional(),
  language: z.string().min(1).max(35).nullable(),
  notes: Text(LIMITS.notes).nullable().optional(),
  sourceReference: Text(LIMITS.sourceReference).nullable().optional(),
  isFavorite: z.boolean(),
  isDraft: z.boolean(),
  isArchived: z.boolean(),
})

export const PortableArrangementBodySchema = z.strictObject({
  songId: IdSchema,
  name: Text(LIMITS.arrangementName),
  source: z.string().max(LIMITS.chartSource),
  createdAt: Timestamp.optional(),
})

export const PortableSetlistBodySchema = z.strictObject({
  name: Text(LIMITS.setlistName),
  date: CalendarDateSchema.nullable().optional(),
  notes: Text(LIMITS.setlistNotes).nullable().optional(),
  isArchived: z.boolean().optional(),
})

export const PortableSetlistEntryBodySchema = z.strictObject({
  setlistId: IdSchema,
  position: z.number().int().nonnegative(),
  arrangementId: IdSchema,
  keyOverride: KeyOverrideSchema.nullable(),
  capoOverride: z.number().int().min(0).max(11).nullable(),
  notes: Text(LIMITS.entryNotes).nullable().optional(),
  arrangementName: Text(LIMITS.arrangementName).nullable().optional(),
  songTitle: Text(LIMITS.title).nullable().optional(),
})

export const PortableTagBodySchema = z.strictObject({
  label: Text(LIMITS.tag),
})

export const PortableSongTagBodySchema = z.strictObject({
  songId: IdSchema,
  tagId: IdSchema,
})

export const PORTABLE_CONFLICT_BODY_SCHEMAS = {
  song: PortableSongBodySchema,
  arrangement: PortableArrangementBodySchema,
  setlist: PortableSetlistBodySchema,
  setlistEntry: PortableSetlistEntryBodySchema,
  tag: PortableTagBodySchema,
  songTag: PortableSongTagBodySchema,
} as const

export const BackupOpenConflictSchema = z.discriminatedUnion('entityType', [
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('song'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableSongBodySchema,
    remote: PortableSongBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('arrangement'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableArrangementBodySchema,
    remote: PortableArrangementBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('setlist'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableSetlistBodySchema,
    remote: PortableSetlistBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('setlistEntry'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableSetlistEntryBodySchema,
    remote: PortableSetlistEntryBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('tag'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableTagBodySchema,
    remote: PortableTagBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
  z.strictObject({
    id: IdSchema,
    entityType: z.literal('songTag'),
    entityId: IdSchema,
    createdAt: Timestamp,
    local: PortableSongTagBodySchema,
    remote: PortableSongTagBodySchema,
    localDeleted: z.boolean().optional(),
    remoteDeleted: z.boolean().optional(),
  }),
])

export const BackupManifestSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  schemaVersion: z.literal(BACKUP_SCHEMA_VERSION),
  exportedAt: z.string().min(1).max(64),
  appVersion: z.string().min(1).max(64),
  songs: z.array(BackupSongSchema),
  arrangements: z.array(BackupArrangementSchema),
  setlists: z.array(BackupSetlistSchema),
  setlistEntries: z.array(BackupSetlistEntrySchema),
  tags: z.array(BackupTagSchema),
  songTags: z.array(BackupSongTagSchema),
  preferences: z.record(z.string(), z.unknown()),
  unresolvedEdits: z.array(BackupUnresolvedEditSchema).optional().default([]),
  openConflicts: z.array(BackupOpenConflictSchema).optional().default([]),
})

export type BackupSong = z.infer<typeof BackupSongSchema>
export type BackupArrangement = z.infer<typeof BackupArrangementSchema>
export type BackupSetlist = z.infer<typeof BackupSetlistSchema>
export type BackupSetlistEntry = z.infer<typeof BackupSetlistEntrySchema>
export type BackupTag = z.infer<typeof BackupTagSchema>
export type BackupSongTag = z.infer<typeof BackupSongTagSchema>
export type BackupUnresolvedEdit = z.infer<typeof BackupUnresolvedEditSchema>
export type BackupOpenConflict = z.infer<typeof BackupOpenConflictSchema>
export type BackupManifest = z.infer<typeof BackupManifestSchema>

/** V1 uses null/false defaults. V2 distinguishes omitted fields from those
 * defaults. Keep this information through alias allocation and reviewed writes. */
export const optionalFields = {
  song: ['alternateTitle', 'notes', 'sourceReference'],
  setlist: ['date', 'notes', 'isArchived'],
  setlistEntry: ['notes', 'arrangementName', 'songTitle'],
} as const
export type FieldPresence = Readonly<Record<string, readonly string[]>>

export function applyPresence(type: string, body: object, included: readonly string[]) {
  if (type !== 'song' && type !== 'setlist' && type !== 'setlistEntry') return
  for (const key of optionalFields[type]) {
    if (!included.includes(key)) Reflect.deleteProperty(body, key)
    else if (!Object.hasOwn(body, key)) Reflect.set(body, key, null)
  }
}

export interface ParsedBackup {
  readonly presence?: FieldPresence
  readonly activity?: Readonly<Record<string, number>>
  readonly recovery?: readonly import('./evidence').Evidence[]
  readonly manifest: BackupManifest
  /** Validated UTF-8 ChordPro source text keyed by `arrangement.id`. */
  readonly chartsByArrangementId: ReadonlyMap<string, string>
  /** Validated UTF-8 draft text keyed by `unresolvedEdit.id`. */
  readonly draftsByEditId: ReadonlyMap<string, string>
  /** Validated portable preferences extracted per-key (never includes `backup.lastExportedAt`). */
  readonly preferences: BackupPreferences
}
