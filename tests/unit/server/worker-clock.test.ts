import { Hono } from 'hono'
import { importJWK } from 'jose'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { verifyAccessJwt } from '../../../src/server/auth/access-jwt'
import { createDb } from '../../../src/server/db/client'
import type { ApiEnv } from '../../../src/server/auth/middleware'
import { logEvent } from '../../../src/server/log'
import { deviceRoutes } from '../../../src/server/routes/devices'
import {
  createTestKey,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  type TestKey,
} from '../../worker/support/tokens'

/** The Worker's clock and logging (MR PLAN-MIDREVIEW.md F35, F37). */
vi.mock('../../../src/server/authz/library', () => ({
  requireOwnedLibrary: () => Promise.resolve({ id: 'library' }),
}))
vi.mock('../../../src/server/db/devices', () => ({
  registerDevice: (
    _db: unknown,
    _user: string,
    request: { deviceId: string; label: string },
    now: number,
  ) => Promise.resolve({ id: request.deviceId, label: request.label, registeredAt: now }),
}))

let key: TestKey

beforeAll(async () => {
  key = await createTestKey('k1')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the injected clock (F37)', () => {
  it('a token valid on the real clock is expired on an injected later one', async () => {
    const imported = await importJWK(key.publicJwk, 'RS256')
    if (!(imported instanceof CryptoKey)) throw new Error('expected a CryptoKey')
    const keys = { get: () => Promise.resolve({ status: 'key' as const, key: imported }) }
    const settings = { teamDomain: TEST_TEAM_DOMAIN, aud: TEST_AUD.production }
    const token = await signAccessToken(key, { expiresIn: 300 })
    expect((await verifyAccessJwt(token, keys, settings)).ok).toBe(true)
    const later = () => Date.now() + 60 * 60_000
    expect(await verifyAccessJwt(token, keys, settings, later)).toEqual({
      ok: false,
      code: 'AUTH_REQUIRED',
    })
  })

  it('a registered device carries the app clock’s time', async () => {
    const app = new Hono<ApiEnv>()
    app.use('*', async (c, next) => {
      // The ownership check and the write are stubbed above; the binding is never queried.
      c.set('db', createDb({} as unknown as D1Database))
      c.set('user', { id: 'user' } as ApiEnv['Variables']['user'])
      await next()
    })
    app.route(
      '/devices',
      deviceRoutes(() => 1_234_567),
    )
    const response = await app.request('/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        libraryId: '20000000-0000-4000-8000-000000000001',
        deviceId: '30000000-0000-4000-8000-000000000001',
        label: 'Test',
      }),
    })
    expect(response.status).toBe(200)
    expect((await response.json<{ device: { registeredAt: number } }>()).device.registeredAt).toBe(
      1_234_567,
    )
  })
})

describe('logEvent (F35)', () => {
  it('writes server faults to the error stream and everything else to the log', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    logEvent({ code: 'INTERNAL_ERROR', status: 500, method: 'GET', route: '/api/me' })
    logEvent({ code: 'SERVICE_UNAVAILABLE', status: 503, method: 'GET', route: '/api/me' })
    logEvent({ code: 'AUTH_REQUIRED', status: 401, method: 'GET', route: '/api/me' })
    expect(error).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      code: 'AUTH_REQUIRED',
      status: 401,
      method: 'GET',
      route: '/api/me',
    })
  })
})
