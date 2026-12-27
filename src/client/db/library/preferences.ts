import type { Dexie } from 'dexie'
import { z } from 'zod'

import { APP_LOCALES, type AppLocale } from '@/copy/locale'
import {
  DEFAULT_SWIPE_PREFERENCES,
  normalizeSwipePreferences,
  parseSwipePreferences,
  type SwipePreferences,
} from '@/library/swipe-preferences'
import {
  INSTRUMENTS,
  NOTATION_SYSTEMS,
  type InstrumentId,
  type NotationSystem,
} from '@/music/light'
import {
  DEFAULT_PEDAL_BINDINGS,
  PEDAL_ACTIONS,
  deduplicatePedalBindings,
  normalizeStoredPedalKey,
  type PedalAction,
  type PedalBindings,
} from '@/performance/pedals'
import { TUNER_PRESET_IDS, type TunerPresetId } from '@/performance/tuner-presets'

import { libraryTables } from '../records'

import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { ownsRecord } from './ownership'
import { checkIdentity, failureOf, type WriteResult } from './writes'

/**
 * Device preferences (B3 PLAN.md §6.4, C1 PLAN.md §2.2, E1 PLAN.md §3.5–3.6, MUS-07, PERF-03):
 * kept in the library's own `preferences` table, so each songbook on each device has its own,
 * and never written into a chart. They aren't synced entities, so a write has no outbox entry.
 * Every value is checked when read; anything else reads as the default.
 */
export const PERF_FONT_SIZES = [14, 16, 18, 20, 22, 24, 26, 28, 30, 32] as const
export type PerfFontSize = (typeof PERF_FONT_SIZES)[number]
export type PerfLineSpacing = 'compact' | 'normal' | 'relaxed'
export type PerfChordColor = 'default' | 'accent' | 'high-contrast'
export type PerfContrast = 'standard' | 'high'
export type AppTheme = 'system' | 'light' | 'dark'
export type PerfTheme = 'system' | 'light' | 'dark'
export type PerfDisplay = 'chordsAndLyrics' | 'lyricsOnly'
export type PerfLayout = 'sheets' | 'scroll'
export type PerfSongScrollMode = 'manual' | 'duration'

export interface SongStageOverride {
  readonly fontSize?: PerfFontSize
  readonly scrollSpeed?: number
  readonly scrollMode?: PerfSongScrollMode
  readonly updatedAt: number
}

export type SongStageOverrides = Readonly<Record<string, SongStageOverride>>

export const MAX_SONG_STAGE_OVERRIDES = 500

export interface PreferenceValues {
  'app.theme': AppTheme
  'app.language': AppLocale
  instrument: InstrumentId
  notation: NotationSystem
  'editor.mode': 'visual' | 'source'
  'perf.fontSize': PerfFontSize
  'perf.lineSpacing': PerfLineSpacing
  'perf.chordColor': PerfChordColor
  'perf.contrast': PerfContrast
  'perf.theme': PerfTheme
  'perf.display': PerfDisplay
  'perf.layout': PerfLayout
  'perf.scrollSpeed': number
  'perf.swipeNav': boolean
  /** Device-local Bluetooth HID pedal bindings (E1 PERF-10; excluded from backup ZIPs). */
  'perf.pedalBindings': PedalBindings
  /** Device-local per-song zoom & scroll overrides (E1; excluded from backup ZIPs). */
  'perf.songOverrides': SongStageOverrides
  /** Device-local offline tuner instrument preset (E2; excluded from backup ZIPs). */
  'perf.tunerPreset': TunerPresetId
  /** Device-local swipe actions across Library and Setlists (E7; excluded from backup ZIPs). */
  'ui.swipeActions': SwipePreferences
  /** Device-local epoch ms of last browser backup handoff (C2 BAK-05; excluded from backup ZIPs). */
  'backup.lastExportedAt': number | null
}

export type PreferenceKey = keyof PreferenceValues
export type PreferenceValue<K extends PreferenceKey> = PreferenceValues[K]

/**
 * Portable device preferences included in full backups (never includes device-specific keys
 * `backup.lastExportedAt`, `perf.pedalBindings`, `perf.songOverrides`, `perf.tunerPreset`,
 * or `ui.swipeActions`).
 */
export const BACKUP_PREFERENCE_KEYS = [
  'app.theme',
  'app.language',
  'instrument',
  'notation',
  'editor.mode',
  'perf.fontSize',
  'perf.lineSpacing',
  'perf.chordColor',
  'perf.contrast',
  'perf.theme',
  'perf.display',
  'perf.layout',
  'perf.scrollSpeed',
  'perf.swipeNav',
] as const satisfies readonly Exclude<
  PreferenceKey,
  | 'backup.lastExportedAt'
  | 'perf.pedalBindings'
  | 'perf.songOverrides'
  | 'perf.tunerPreset'
  | 'ui.swipeActions'
>[]

export type BackupPreferenceKey = (typeof BACKUP_PREFERENCE_KEYS)[number]
export type BackupPreferences = Partial<{ [K in BackupPreferenceKey]: PreferenceValues[K] }>

const FontSizeSchema = z
  .number()
  .int()
  .refine((n): n is PerfFontSize => (PERF_FONT_SIZES as readonly number[]).includes(n))

const ScrollSpeedSchema = z.number().int().min(1).max(10)

const PedalBindingsSchema: z.ZodType<PedalBindings> = z
  .record(z.string(), z.unknown())
  .transform((raw) => {
    const partial: Partial<Record<PedalAction, string | null>> = {}
    for (const action of PEDAL_ACTIONS) {
      if (!Object.hasOwn(raw, action)) continue
      const entry = raw[action]
      if (entry === null) {
        partial[action] = null
      } else if (typeof entry === 'string') {
        const normalized = normalizeStoredPedalKey(entry)
        if (normalized !== null) partial[action] = normalized
      }
    }
    return deduplicatePedalBindings(partial)
  })

const SongStageOverrideEntrySchema = z
  .object({
    fontSize: FontSizeSchema.optional(),
    scrollSpeed: ScrollSpeedSchema.optional(),
    scrollMode: z.enum(['manual', 'duration']).optional(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (entry) =>
      entry.fontSize !== undefined ||
      entry.scrollSpeed !== undefined ||
      entry.scrollMode !== undefined,
  )

const SongStageOverridesSchema: z.ZodType<SongStageOverrides> = z
  .record(z.string(), z.unknown())
  .transform((raw) => {
    const out: Record<string, SongStageOverride> = {}
    for (const [songId, value] of Object.entries(raw)) {
      if (
        songId.trim() === '' ||
        songId === '__proto__' ||
        songId === 'constructor' ||
        songId === 'prototype'
      ) {
        continue
      }
      const parsed = SongStageOverrideEntrySchema.safeParse(value)
      if (parsed.success) out[songId] = parsed.data
    }
    return pruneSongStageOverrides(out)
  })

/** Evicts oldest entries beyond `MAX_SONG_STAGE_OVERRIDES` so the preference record stays bounded. */
export function pruneSongStageOverrides(map: SongStageOverrides): SongStageOverrides {
  const entries = Object.entries(map)
  if (entries.length <= MAX_SONG_STAGE_OVERRIDES) return map
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  return Object.fromEntries(entries.slice(0, MAX_SONG_STAGE_OVERRIDES))
}

export interface SongStageOverridePatch {
  readonly fontSize?: PerfFontSize | null
  readonly scrollSpeed?: number | null
  readonly scrollMode?: PerfSongScrollMode | null
}

/**
 * Applies a partial patch for one song's device-local stage settings, dropping empty entries
 * and pruning beyond `MAX_SONG_STAGE_OVERRIDES`. Passing `null` for `patch` clears the song.
 */
export function setSongStageOverride(
  current: SongStageOverrides,
  songId: string,
  patch: SongStageOverridePatch | null,
  now: number = Date.now(),
): SongStageOverrides {
  if (patch === null) {
    return Object.fromEntries(Object.entries(current).filter(([id]) => id !== songId))
  }
  const existing = current[songId]
  const fontSize = patch.fontSize === undefined ? existing?.fontSize : (patch.fontSize ?? undefined)
  const scrollSpeed =
    patch.scrollSpeed === undefined ? existing?.scrollSpeed : (patch.scrollSpeed ?? undefined)
  const scrollMode =
    patch.scrollMode === undefined ? existing?.scrollMode : (patch.scrollMode ?? undefined)

  if (fontSize === undefined && scrollSpeed === undefined && scrollMode === undefined) {
    return Object.fromEntries(Object.entries(current).filter(([id]) => id !== songId))
  }

  return pruneSongStageOverrides({
    ...current,
    [songId]: {
      ...(fontSize === undefined ? {} : { fontSize }),
      ...(scrollSpeed === undefined ? {} : { scrollSpeed }),
      ...(scrollMode === undefined ? {} : { scrollMode }),
      updatedAt: Math.max(0, Math.round(now)),
    },
  })
}

const SwipePreferencesSchema: z.ZodType<SwipePreferences> = z
  .record(z.string(), z.unknown())
  .transform((raw) => parseSwipePreferences(raw))

export const PREFERENCE_SCHEMAS: {
  readonly [K in PreferenceKey]: z.ZodType<PreferenceValues[K]>
} = {
  'app.theme': z.enum(['system', 'light', 'dark']),
  'app.language': z.enum(APP_LOCALES),
  instrument: z.enum(INSTRUMENTS),
  notation: z.enum(NOTATION_SYSTEMS),
  'editor.mode': z.enum(['visual', 'source']),
  'perf.fontSize': FontSizeSchema,
  'perf.lineSpacing': z.enum(['compact', 'normal', 'relaxed']),
  'perf.chordColor': z.enum(['default', 'accent', 'high-contrast']),
  'perf.contrast': z.enum(['standard', 'high']),
  'perf.theme': z.enum(['system', 'light', 'dark']),
  'perf.display': z.enum(['chordsAndLyrics', 'lyricsOnly']),
  'perf.layout': z.enum(['sheets', 'scroll']),
  'perf.scrollSpeed': ScrollSpeedSchema,
  'perf.swipeNav': z.boolean(),
  'perf.pedalBindings': PedalBindingsSchema,
  'perf.songOverrides': SongStageOverridesSchema,
  'perf.tunerPreset': z.enum(TUNER_PRESET_IDS),
  'ui.swipeActions': SwipePreferencesSchema,
  'backup.lastExportedAt': z.number().int().nonnegative().nullable(),
}

export const PREFERENCE_DEFAULTS: Readonly<PreferenceValues> = {
  'app.theme': 'system',
  'app.language': 'en',
  instrument: 'guitar',
  notation: 'english',
  'editor.mode': 'visual',
  'perf.fontSize': 18,
  'perf.lineSpacing': 'normal',
  'perf.chordColor': 'default',
  'perf.contrast': 'standard',
  'perf.theme': 'system',
  'perf.display': 'chordsAndLyrics',
  'perf.layout': 'sheets',
  'perf.scrollSpeed': 3,
  'perf.swipeNav': true,
  'perf.pedalBindings': DEFAULT_PEDAL_BINDINGS,
  'perf.songOverrides': {},
  'perf.tunerPreset': 'chromatic',
  'ui.swipeActions': DEFAULT_SWIPE_PREFERENCES,
  'backup.lastExportedAt': null,
}

export async function readStoredPreference<K extends PreferenceKey>(
  db: Dexie,
  libraryId: string,
  key: K,
): Promise<PreferenceValue<K> | null> {
  const schema: z.ZodType<PreferenceValues[K]> = PREFERENCE_SCHEMAS[key]
  const record = await libraryTables(db).preferences.get(key)
  if (!record || !ownsRecord(record, libraryId)) return null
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
  const normalizedValue =
    key === 'ui.swipeActions'
      ? (normalizeSwipePreferences(value as SwipePreferences) as PreferenceValue<K>)
      : value
  const work = async (): Promise<WriteResult<void>> => {
    const db = await checkIdentity(access, session)
    const { preferences } = libraryTables(db)
    await db.transaction('rw', preferences, async () => {
      const existing = await preferences.get(key)
      if (existing && !ownsRecord(existing, session.libraryId))
        throw new Error('Preference ownership unavailable')
      await preferences.put({
        key,
        libraryId: session.libraryId,
        value: normalizedValue,
        updatedAt: now,
      })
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
