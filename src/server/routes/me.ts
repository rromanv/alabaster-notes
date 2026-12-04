import { and, asc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'

import type { MeResponse } from '../../shared/api/me'
import type { ApiEnv } from '../auth/middleware'
import { d1 } from '../db/client'
import { libraries } from '../db/schema'
import { returnsToApp, returnToApp } from '../http/return-to-app'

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
  // A browser arriving from Access sign-in goes back to the app (A3 PLAN.md §3.4); the app then
  // reads this same response with fetch.
  if (returnsToApp(c.req.raw)) return returnToApp()
  const body: MeResponse = { user: { id: user.id, email: user.email }, libraries: owned }
  return c.json(body)
})
