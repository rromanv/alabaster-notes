import type { Dexie } from 'dexie'
import { z } from 'zod'

import { libraryTables } from '../records'

import { ACCOUNT_LOCK, type LibraryAccess, type LibrarySession } from './access'
import { checkIdentity, failureOf, type WriteResult } from './writes'

/**
 * Device preferences (B3 PLAN.md §6.4, MUS-07): kept in the library's own `preferences` table, so
 * each songbook on each device has its own, and never written into a chart. They aren't synced
 * entities, so a write has no outbox entry. Every value is checked when read; anything else reads
 * as the default.
 */
export interface PreferenceValues {
  instrument: 'guitar' | 'piano'
  'editor.mode': 'visual' | 'source'
}

export type PreferenceKey = keyof PreferenceValues
export type PreferenceValue<K extends PreferenceKey> = PreferenceValues[K]

const SCHEMAS: { readonly [K in PreferenceKey]: z.ZodType<PreferenceValues[K]> } = {
  instrument: z.enum(['guitar', 'piano']),
  'editor.mode': z.enum(['visual', 'source']),
}

export const PREFERENCE_DEFAULTS: Readonly<PreferenceValues> = {
  instrument: 'guitar',
  'editor.mode': 'visual',
}

export async function readPreference<K extends PreferenceKey>(
  db: Dexie,
  libraryId: string,
  key: K,
): Promise<PreferenceValue<K>> {
  const schema: z.ZodType<PreferenceValues[K]> = SCHEMAS[key]
  const fallback = PREFERENCE_DEFAULTS[key]
  const record = await libraryTables(db).preferences.get(key)
  if (record?.libraryId !== libraryId) return fallback
  const parsed = schema.safeParse(record.value)
  return parsed.success ? parsed.data : fallback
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
