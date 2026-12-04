import { and, eq, isNull } from 'drizzle-orm'

import { IdSchema } from '../../shared/ids'
import { d1, type Db } from '../db/client'
import { libraries } from '../db/schema'
import { ApiError } from '../http/errors'

export interface OwnedLibrary {
  readonly id: string
  readonly name: string
  readonly createdAt: number
}

/**
 * Server-side library ownership (PLAN.md §5.5). "Missing", "deleted" and "someone else's" are
 * indistinguishable: all three are `404 LIBRARY_NOT_FOUND`. The user ID always comes from
 * authentication, never from the request.
 */
export async function requireOwnedLibrary(
  db: Db,
  userId: string,
  libraryId: string,
): Promise<OwnedLibrary> {
  const id = IdSchema.safeParse(libraryId)
  if (!id.success) throw new ApiError('VALIDATION_FAILED')
  const rows = await d1(() =>
    db
      .select({ id: libraries.id, name: libraries.name, createdAt: libraries.createdAt })
      .from(libraries)
      .where(
        and(
          eq(libraries.id, id.data),
          eq(libraries.ownerUserId, userId),
          isNull(libraries.deletedAt),
        ),
      )
      .limit(1),
  )
  const row = rows[0]
  if (row === undefined) throw new ApiError('LIBRARY_NOT_FOUND')
  return row
}
