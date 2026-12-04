import { Hono } from 'hono'

import { SnapshotQuerySchema, type SnapshotPage } from '../../shared/api/snapshot'
import type { ApiEnv } from '../auth/middleware'
import { requireOwnedLibrary } from '../authz/library'
import { readFirstPage, readLaterPage } from '../db/snapshot'
import { ApiError } from '../http/errors'

/** Each query parameter at most once; a repeated one is refused rather than silently picked. */
function singleValues(queries: Record<string, string[]>): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (const [name, values] of Object.entries(queries)) {
    const [value, ...rest] = values
    if (value === undefined || rest.length > 0) return null
    out[name] = value
  }
  return out
}

/** `GET /api/sync/snapshot` (A3 PLAN.md §3.3). */
export const syncRoutes = new Hono<ApiEnv>().get('/snapshot', async (c) => {
  const values = singleValues(c.req.queries())
  const query = values === null ? null : SnapshotQuerySchema.safeParse(values)
  if (query === null || !query.success) throw new ApiError('VALIDATION_FAILED')
  const { libraryId, cursor, after } = query.data
  const library = await requireOwnedLibrary(c.var.db, c.var.user.id, libraryId)
  const body: SnapshotPage =
    cursor === undefined || after === undefined
      ? await readFirstPage(c.var.db, library.id)
      : await readLaterPage(c.var.db, library.id, Number(cursor), after)
  return c.json(body)
})
