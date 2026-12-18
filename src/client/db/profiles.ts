import type { Dexie } from 'dexie'
import { z } from 'zod'

import { IdSchema } from '../../shared/ids'
import { canonicalJson } from '../../shared/lossless-json'
import { activeUserIdRecord, deviceTables } from './records'
import type { WriteGeneration } from './write-generation'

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

/** Unlike a display lookup, a malformed pointer must never authorize new enrollment. */
export async function registryConsistent(db: Dexie): Promise<boolean> {
  const { profiles, deviceState } = deviceTables(db)
  return db.transaction('r', profiles, deviceState, async () => {
    const [pointer, paused, pending, rows] = await Promise.all([
      deviceState.get('activeUserId'),
      deviceState.get('enrollmentPaused'),
      deviceState.get('pendingLibraryDeletions'),
      profiles.toArray(),
    ])
    if (paused !== undefined && !EnrollmentPausedRecord.safeParse(paused).success) return false
    if (pending !== undefined && !PendingLibraryDeletionsRecord.safeParse(pending).success)
      return false
    if (rows.some((row) => !ProfileSchema.safeParse(row).success)) return false
    if (pointer === undefined) return rows.length === 0
    const parsed = activeUserIdRecord.safeParse(pointer)
    if (!parsed.success) return false
    return parsed.data.userId === null || rows.some((row) => row.userId === parsed.data.userId)
  })
}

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

const removalKey = (libraryId: string) => `removal:${libraryId}`
const RemovalIntentSchema = z.strictObject({
  key: z.string(),
  id: z.uuid(),
  libraryId: IdSchema,
  userId: IdSchema,
  deviceId: IdSchema,
  generation: z.strictObject({ incarnation: z.uuid(), sequence: Time }).nullable(),
})
export type RemovalIntent = z.infer<typeof RemovalIntentSchema>

export async function readRemovalIntent(
  db: Dexie,
  libraryId: string,
): Promise<RemovalIntent | null> {
  const row = RemovalIntentSchema.safeParse(
    await deviceTables(db).deviceState.get(removalKey(libraryId)),
  )
  return row.success && row.data.libraryId === libraryId ? row.data : null
}

export async function removePendingLibraryDeletion(
  db: Dexie,
  intent: RemovalIntent,
): Promise<boolean> {
  const { libraryId } = intent
  const { deviceState, profiles } = deviceTables(db)
  return db.transaction('rw', deviceState, profiles, async () => {
    if (
      !(await registryConsistent(db)) ||
      (await readAllProfileLibraryIds(db)).has(libraryId) ||
      (await readRemovalIntent(db, libraryId))?.id !== intent.id
    )
      return false
    const current = await readPendingLibraryDeletions(db)
    const next = current.filter((id) => id !== libraryId)
    if (next.length === current.length) return false
    await deviceState.delete(removalKey(libraryId))
    await deviceState.put({ key: 'pendingLibraryDeletions', libraryIds: next })
    return true
  })
}

/**
 * Durably records user-confirmed local device removal BEFORE `deleteDatabase` runs (C2 AUTH-06,
 * AM1): removes the profile, clears `activeUserId`, sets `enrollmentPaused = true`, and adds
 * `expectedLibraryId` to `pendingLibraryDeletions` in one atomic `alabaster-device` transaction.
 */
export async function commitRemovalIntent(
  db: Dexie,
  expected: Profile,
  generation: WriteGeneration | null,
  valid: () => boolean,
): Promise<RemovalIntent | null> {
  const { userId: expectedUserId, libraryId: expectedLibraryId, deviceId } = expected
  const intent = RemovalIntentSchema.parse({
    key: removalKey(expectedLibraryId),
    id: crypto.randomUUID(),
    libraryId: expectedLibraryId,
    userId: expectedUserId,
    deviceId,
    generation,
  })
  const { profiles, deviceState } = deviceTables(db)
  return db.transaction('rw', profiles, deviceState, async () => {
    if (!(await registryConsistent(db))) return null
    if ((await readActiveUserId(db)) !== expectedUserId) return null
    const active = await readProfile(db, expectedUserId)
    const pending = await readPendingLibraryDeletions(db)
    if (
      active?.libraryId !== expectedLibraryId ||
      active.deviceId !== deviceId ||
      active.enrolledAt !== expected.enrolledAt ||
      active.deviceRegisteredAt !== expected.deviceRegisteredAt ||
      pending.includes(expectedLibraryId) ||
      (await deviceState.get(intent.key)) ||
      !valid()
    )
      return null
    await deviceState.add(intent)
    await profiles.delete(expectedUserId)
    await deviceState.put({ key: 'activeUserId', userId: null })
    await deviceState.put({ key: 'enrollmentPaused', paused: true })
    await deviceState.put({
      key: 'pendingLibraryDeletions',
      libraryIds: [...pending, expectedLibraryId],
    })
    if (!valid()) throw new Error('Removal consent changed')
    return intent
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
  reviewed?: { outgoing: Profile | null; destination: Profile | null; valid: () => boolean },
): Promise<boolean> {
  const { profiles, deviceState } = deviceTables(db)
  return db.transaction('rw', profiles, deviceState, async () => {
    if (!(await registryConsistent(db))) return false
    if (await deviceState.get(removalKey(profile.libraryId))) return false
    if (expectedActive !== undefined && (await readActiveUserId(db)) !== expectedActive) {
      return false
    }
    const pending = await readPendingLibraryDeletions(db)
    if (pending.includes(profile.libraryId)) return false
    if (reviewed) {
      // The pointer alone cannot detect re-enrollment under the same user ID,
      // or a destination which appeared after the empty check.
      const current = await readActiveProfile(db)
      const destination = await readProfile(db, profile.userId)
      if (
        canonicalJson(current) !== canonicalJson(reviewed.outgoing) ||
        canonicalJson(destination) !== canonicalJson(reviewed.destination) ||
        !reviewed.valid()
      )
        return false
    }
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
