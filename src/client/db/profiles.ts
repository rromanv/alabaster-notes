import type { Dexie } from 'dexie'
import { z } from 'zod'

import { IdSchema } from '../../shared/ids'
import { activeUserIdRecord, deviceTables } from './records'

/**
 * Enrollment records in the device registry (A3 PLAN.md §4.2). A profile is keyed by the server's
 * internal user ID, never by email; its library ID is unique across profiles, so two accounts can
 * never share a library database. Stored records are validated on every read: anything invalid
 * counts as absent and is never rewritten.
 */
const Time = z.number().int().nonnegative()

// Loose: a profile rewritten by this build keeps fields a newer build added (PR #5 review).
export const ProfileSchema = z.looseObject({
  userId: IdSchema,
  libraryId: IdSchema,
  /** For display only. */
  email: z.string().min(3).max(254),
  libraryName: z.string().min(1).max(120),
  deviceId: IdSchema,
  enrolledAt: Time,
  deviceRegisteredAt: Time.nullable(),
  lastActiveAt: Time,
})

export type Profile = z.infer<typeof ProfileSchema>

const EnrollmentPausedRecord = z.object({
  key: z.literal('enrollmentPaused'),
  paused: z.boolean(),
})

const PendingLibraryDeletionsRecord = z.object({
  key: z.literal('pendingLibraryDeletions'),
  libraryIds: z.array(IdSchema),
})

export async function readActiveUserId(db: Dexie): Promise<string | null> {
  const raw: unknown = await deviceTables(db).deviceState.get('activeUserId')
  const parsed = activeUserIdRecord.safeParse(raw)
  return parsed.success ? parsed.data.userId : null
}

export async function readEnrollmentPaused(db: Dexie): Promise<boolean> {
  const raw: unknown = await deviceTables(db).deviceState.get('enrollmentPaused')
  const parsed = EnrollmentPausedRecord.safeParse(raw)
  return parsed.success ? parsed.data.paused : false
}

export async function setEnrollmentPaused(db: Dexie, paused: boolean): Promise<void> {
  await deviceTables(db).deviceState.put({ key: 'enrollmentPaused', paused })
}

export async function readPendingLibraryDeletions(db: Dexie): Promise<string[]> {
  const raw: unknown = await deviceTables(db).deviceState.get('pendingLibraryDeletions')
  const parsed = PendingLibraryDeletionsRecord.safeParse(raw)
  return parsed.success ? parsed.data.libraryIds : []
}

export async function removePendingLibraryDeletion(db: Dexie, libraryId: string): Promise<void> {
  const { deviceState } = deviceTables(db)
  await db.transaction('rw', deviceState, async () => {
    const current = await readPendingLibraryDeletions(db)
    const next = current.filter((id) => id !== libraryId)
    if (next.length === current.length) return
    await deviceState.put({ key: 'pendingLibraryDeletions', libraryIds: next })
  })
}

/**
 * Durably records user-confirmed local device removal BEFORE `deleteDatabase` runs (C2 AUTH-06,
 * AM1): removes the profile, clears `activeUserId`, sets `enrollmentPaused = true`, and adds
 * `expectedLibraryId` to `pendingLibraryDeletions` in one atomic `alabaster-device` transaction.
 */
export async function commitRemovalIntent(
  db: Dexie,
  expectedUserId: string,
  expectedLibraryId: string,
): Promise<boolean> {
  const { profiles, deviceState } = deviceTables(db)
  return db.transaction('rw', profiles, deviceState, async () => {
    if ((await readActiveUserId(db)) !== expectedUserId) return false
    const active = await readProfile(db, expectedUserId)
    if (active?.libraryId !== expectedLibraryId) return false
    await profiles.delete(expectedUserId)
    await deviceState.put({ key: 'activeUserId', userId: null })
    await deviceState.put({ key: 'enrollmentPaused', paused: true })
    const pending = await readPendingLibraryDeletions(db)
    if (!pending.includes(expectedLibraryId)) {
      await deviceState.put({
        key: 'pendingLibraryDeletions',
        libraryIds: [...pending, expectedLibraryId],
      })
    }
    return true
  })
}

export async function readProfile(db: Dexie, userId: string): Promise<Profile | null> {
  const raw: unknown = await deviceTables(db).profiles.get(userId)
  const parsed = ProfileSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** The active profile, or null when none is active or its record is invalid. */
export async function readActiveProfile(db: Dexie): Promise<Profile | null> {
  const userId = await readActiveUserId(db)
  return userId === null ? null : readProfile(db, userId)
}

/** Library IDs referenced by any persisted profile (active or inactive) in `alabaster-device`. */
export async function readAllProfileLibraryIds(db: Dexie): Promise<Set<string>> {
  const rows: unknown[] = await deviceTables(db).profiles.toArray()
  const ids = new Set<string>()
  for (const raw of rows) {
    const parsed = ProfileSchema.safeParse(raw)
    if (parsed.success) ids.add(parsed.data.libraryId)
  }
  return ids
}

/**
 * Makes `profile` active: the profile and the pointer change in one transaction (A3 PLAN.md §4.3).
 * When `expectedActive` is given, nothing changes unless the pointer still names that user, so a
 * switch another tab already made is never undone. Refuses to activate any `libraryId` still
 * queued in `pendingLibraryDeletions` (C2 AUTH-06) and clears `enrollmentPaused`.
 */
export async function activateProfile(
  db: Dexie,
  profile: Profile,
  expectedActive?: string | null,
): Promise<boolean> {
  const { profiles, deviceState } = deviceTables(db)
  return db.transaction('rw', profiles, deviceState, async () => {
    if (expectedActive !== undefined && (await readActiveUserId(db)) !== expectedActive) {
      return false
    }
    const pending = await readPendingLibraryDeletions(db)
    if (pending.includes(profile.libraryId)) return false
    await profiles.put(ProfileSchema.parse(profile))
    await deviceState.put({ key: 'activeUserId', userId: profile.userId })
    await deviceState.put({ key: 'enrollmentPaused', paused: false })
    return true
  })
}

/** Records that the server accepted this profile's device registration. */
export async function markDeviceRegistered(db: Dexie, userId: string, at: number): Promise<void> {
  const { profiles } = deviceTables(db)
  await db.transaction('rw', profiles, async () => {
    const current = await readProfile(db, userId)
    if (current === null) return
    await profiles.put({ ...current, deviceRegisteredAt: at })
  })
}
