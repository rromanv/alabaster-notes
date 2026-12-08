import { Hono } from 'hono'

import { SnapshotQuerySchema, type SnapshotPage } from '../../shared/api/snapshot'
import {
  ChangesQuerySchema,
  PUSH_MAX_REQUEST_BYTES,
  PushRequestSchema,
  type ChangesResponse,
  type PushResponse,
} from '../../shared/api/sync'
import type { ApiEnv } from '../auth/middleware'
import { requireOwnedLibrary } from '../authz/library'
import { readFirstPage, readLaterPage } from '../db/snapshot'
import { pushSyncOperations, readSyncChanges } from '../db/sync'
import { ApiError } from '../http/errors'
import { readJsonBody } from '../http/json-body'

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

/** `GET /api/sync/snapshot`, `GET /api/sync/changes`, `POST /api/sync/push` (A3 §3.3, C3 §2.2). */
export function syncRoutes(now: () => number): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>()

  routes.get('/snapshot', async (c) => {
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

  routes.get('/changes', async (c) => {
    const values = singleValues(c.req.queries())
    const query = values === null ? null : ChangesQuerySchema.safeParse(values)
    if (query === null || !query.success) throw new ApiError('VALIDATION_FAILED')
    const { libraryId, cursor } = query.data
    const library = await requireOwnedLibrary(c.var.db, c.var.user.id, libraryId)
    const body: ChangesResponse = await readSyncChanges(c.var.db, library.id, Number(cursor))
    return c.json(body)
  })

  routes.post('/push', async (c) => {
    const request = await readJsonBody(c.req.raw, PushRequestSchema, PUSH_MAX_REQUEST_BYTES)
    await requireOwnedLibrary(c.var.db, c.var.user.id, request.libraryId)
    const body: PushResponse = await pushSyncOperations(c.var.db, c.var.user.id, request, now())
    return c.json(body)
  })

  return routes
}
