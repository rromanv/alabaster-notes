import { and, asc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'

import type { MeResponse } from '../../shared/api/me'
import type { ApiEnv } from '../auth/middleware'
import { d1 } from '../db/client'
import { libraries } from '../db/schema'

const MAX_LIBRARIES = 100

export const meRoutes = new Hono<ApiEnv>().get('/', async (c) => {
  const { db, user } = c.var
  const owned = await d1(() =>
    db
      .select({ id: libraries.id, name: libraries.name })
      .from(libraries)
      .where(and(eq(libraries.ownerUserId, user.id), isNull(libraries.deletedAt)))
      .orderBy(asc(libraries.createdAt), asc(libraries.id))
      .limit(MAX_LIBRARIES),
  )
  const body: MeResponse = { user: { id: user.id, email: user.email }, libraries: owned }
  return c.json(body)
})
