import { Hono, type Handler } from 'hono'

import { SnapshotQuerySchema, type SnapshotPage } from '../../shared/api/snapshot'
import {
  ChangesQuerySchema,
  PUSH_MAX_REQUEST_BYTES,
  PushRequestSchema,
  type ChangesResponse,
  type PushResponse,
} from '../../shared/api/sync'
import { V2_HARD_LIMIT, V2PushSchema, V2ReadSchema } from '../../shared/api/sync-v2'
import type { ApiEnv } from '../auth/middleware'
import { requireOwnedLibrary } from '../authz/library'
import { readFirstPage, readLaterPage } from '../db/snapshot'
import { pushSyncOperations, readSyncChanges } from '../db/sync'
import { pushV2, readV2, statusV2 } from '../db/sync-v2'
import { ApiError, errorResponse } from '../http/errors'
import { d1 } from '../db/client'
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

export function freshSyncRoutes(now: () => number): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>()

  const retired: Handler<ApiEnv> = async (c) => {
    const eligible = await d1(() =>
      c.env.DB.prepare(
        'SELECT 1 FROM libraries WHERE owner_user_id=? AND deleted_at IS NULL LIMIT 1',
      )
        .bind(c.var.user.id)
        .first(),
    )
    return errorResponse(eligible ? 'SERVICE_UNAVAILABLE' : 'ACCESS_DENIED')
  }
  routes.get('/snapshot', retired)
  routes.get('/changes', retired)
  routes.post('/push', retired)

  routes.post('/v2/push', async (c) => {
    const request = await readJsonBody(c.req.raw, V2PushSchema, V2_HARD_LIMIT, true)
    await requireOwnedLibrary(c.var.db, c.var.user.id, request.libraryId)
    return c.json(await pushV2(c.var.db, c.var.user.id, request, now()))
  })
  routes.post('/v2/status', async (c) => {
    const request = await readJsonBody(c.req.raw, V2PushSchema, V2_HARD_LIMIT, true)
    await requireOwnedLibrary(c.var.db, c.var.user.id, request.libraryId)
    return c.json(await statusV2(c.var.db, c.var.user.id, request))
  })
  routes.post('/v2/page', async (c) => {
    const request = await readJsonBody(c.req.raw, V2ReadSchema, 1024, true)
    await requireOwnedLibrary(c.var.db, c.var.user.id, request.libraryId)
    return c.json(await readV2(c.var.db, c.var.user.id, request, now()))
  })
  return routes
}

/** Existing installations remain on their own entry point and have no access to v2. */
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
