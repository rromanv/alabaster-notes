import { Hono } from 'hono'

import {
  DeviceRegisterRequestSchema,
  MAX_DEVICE_BODY_BYTES,
  type DeviceResponse,
} from '../../shared/api/devices'
import type { ApiEnv } from '../auth/middleware'
import { registerDevice } from '../db/devices'
import { readJsonBody } from '../http/json-body'

/** `POST /api/devices` (A3 PLAN.md §3.2). Never links an identity (A2 §17 B11). */
export const deviceRoutes = new Hono<ApiEnv>().post('/', async (c) => {
  const request = await readJsonBody(c.req.raw, DeviceRegisterRequestSchema, MAX_DEVICE_BODY_BYTES)
  const device = await registerDevice(c.var.db, c.var.user.id, request, Date.now())
  const body: DeviceResponse = { device }
  return c.json(body)
})
