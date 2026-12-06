import { Hono } from 'hono'

import {
  DeviceRegisterRequestSchema,
  MAX_DEVICE_BODY_BYTES,
  type DeviceResponse,
} from '../../shared/api/devices'
import type { ApiEnv } from '../auth/middleware'
import { requireOwnedLibrary } from '../authz/library'
import { registerDevice } from '../db/devices'
import { readJsonBody } from '../http/json-body'

/**
 * `POST /api/devices` (A3 PLAN.md §3.2). Never links an identity (A2 §17 B11). Ownership of the
 * named library is checked before any write: someone else's library is `404 LIBRARY_NOT_FOUND`.
 * Timestamps come from the app's clock (MR F37).
 */
export function deviceRoutes(now: () => number): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>()
  routes.post('/', async (c) => {
    const request = await readJsonBody(
      c.req.raw,
      DeviceRegisterRequestSchema,
      MAX_DEVICE_BODY_BYTES,
    )
    await requireOwnedLibrary(c.var.db, c.var.user.id, request.libraryId)
    const device = await registerDevice(c.var.db, c.var.user.id, request, now())
    const body: DeviceResponse = { device }
    return c.json(body)
  })
  return routes
}
