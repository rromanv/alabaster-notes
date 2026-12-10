import type { Dexie } from 'dexie'
import { z } from 'zod'

import { libraryTables } from '../records'

import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { checkIdentity, failureOf, type WriteResult } from './writes'

/**
 * Device preferences (B3 PLAN.md §6.4, C1 PLAN.md §2.2, MUS-07, PERF-03): kept in the library's
 * own `preferences` table, so each songbook on each device has its own, and never written into a
 * chart. They aren't synced entities, so a write has no outbox entry. Every value is checked when
 * read; anything else reads as the default.
 */
export const PERF_FONT_SIZES = [14, 16, 18, 20, 22, 24, 26, 28, 30, 32] as const
export type PerfFontSize = (typeof PERF_FONT_SIZES)[number]
export type PerfLineSpacing = 'compact' | 'normal' | 'relaxed'
export type PerfChordColor = 'default' | 'accent' | 'high-contrast'
export type PerfContrast = 'standard' | 'high'
export type AppTheme = 'system' | 'light' | 'dark'
export type PerfTheme = 'system' | 'light' | 'dark'
export type PerfDisplay = 'chordsAndLyrics' | 'lyricsOnly'

export interface PreferenceValues {
  'app.theme': AppTheme
  instrument: 'guitar' | 'piano'
  'editor.mode': 'visual' | 'source'
  'perf.fontSize': PerfFontSize
  'perf.lineSpacing': PerfLineSpacing
  'perf.chordColor': PerfChordColor
  'perf.contrast': PerfContrast
  'perf.theme': PerfTheme
  'perf.display': PerfDisplay
  'perf.scrollSpeed': number
  'perf.swipeNav': boolean
  /** Device-local epoch ms of last browser backup handoff (C2 BAK-05; excluded from backup ZIPs). */
  'backup.lastExportedAt': number | null
}

export type PreferenceKey = keyof PreferenceValues
export type PreferenceValue<K extends PreferenceKey> = PreferenceValues[K]

/** Portable device preferences included in full backups (never includes `backup.lastExportedAt`). */
export const BACKUP_PREFERENCE_KEYS = [
  'app.theme',
  'instrument',
  'editor.mode',
  'perf.fontSize',
  'perf.lineSpacing',
  'perf.chordColor',
  'perf.contrast',
  'perf.theme',
  'perf.display',
  'perf.scrollSpeed',
  'perf.swipeNav',
] as const satisfies readonly Exclude<PreferenceKey, 'backup.lastExportedAt'>[]

export type BackupPreferenceKey = (typeof BACKUP_PREFERENCE_KEYS)[number]
export type BackupPreferences = Partial<{ [K in BackupPreferenceKey]: PreferenceValues[K] }>

const FontSizeSchema = z
  .number()
  .int()
  .refine((n): n is PerfFontSize => (PERF_FONT_SIZES as readonly number[]).includes(n))

export const PREFERENCE_SCHEMAS: {
  readonly [K in PreferenceKey]: z.ZodType<PreferenceValues[K]>
} = {
  'app.theme': z.enum(['system', 'light', 'dark']),
  instrument: z.enum(['guitar', 'piano']),
  'editor.mode': z.enum(['visual', 'source']),
  'perf.fontSize': FontSizeSchema,
  'perf.lineSpacing': z.enum(['compact', 'normal', 'relaxed']),
  'perf.chordColor': z.enum(['default', 'accent', 'high-contrast']),
  'perf.contrast': z.enum(['standard', 'high']),
  'perf.theme': z.enum(['system', 'light', 'dark']),
  'perf.display': z.enum(['chordsAndLyrics', 'lyricsOnly']),
  'perf.scrollSpeed': z.number().int().min(1).max(10),
  'perf.swipeNav': z.boolean(),
  'backup.lastExportedAt': z.number().int().nonnegative().nullable(),
}

export const PREFERENCE_DEFAULTS: Readonly<PreferenceValues> = {
  'app.theme': 'system',
  instrument: 'guitar',
  'editor.mode': 'visual',
  'perf.fontSize': 18,
  'perf.lineSpacing': 'normal',
  'perf.chordColor': 'default',
  'perf.contrast': 'standard',
  'perf.theme': 'system',
  'perf.display': 'chordsAndLyrics',
  'perf.scrollSpeed': 3,
  'perf.swipeNav': true,
  'backup.lastExportedAt': null,
}

export async function readStoredPreference<K extends PreferenceKey>(
  db: Dexie,
  libraryId: string,
  key: K,
): Promise<PreferenceValue<K> | null> {
  const schema: z.ZodType<PreferenceValues[K]> = PREFERENCE_SCHEMAS[key]
  const record = await libraryTables(db).preferences.get(key)
  if (record?.libraryId !== libraryId) return null
  const parsed = schema.safeParse(record.value)
  return parsed.success ? parsed.data : null
}

export async function readPreference<K extends PreferenceKey>(
  db: Dexie,
  libraryId: string,
  key: K,
): Promise<PreferenceValue<K>> {
  return (await readStoredPreference(db, libraryId, key)) ?? PREFERENCE_DEFAULTS[key]
}

/** Saves one preference under the same identity check and account lock as every library write. */
export async function writePreference<K extends PreferenceKey>(
  access: LibraryAccess,
  session: LibrarySession,
  key: K,
  value: PreferenceValue<K>,
  now: number = Date.now(),
): Promise<WriteResult<void>> {
  const work = async (): Promise<WriteResult<void>> => {
    const db = await checkIdentity(access, session)
    await libraryTables(db).preferences.put({
      key,
      libraryId: session.libraryId,
      value,
      updatedAt: now,
    })
    return { kind: 'ok', value: undefined }
  }
  try {
    const locks = access.locks
    return await (locks === undefined
      ? work()
      : locks.request(ACCOUNT_LOCK, { mode: 'shared' }, work))
  } catch (error: unknown) {
    return failureOf(error)
  }
}
