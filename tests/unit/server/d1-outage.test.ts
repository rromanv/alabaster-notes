import { importJWK } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { createApp } from '../../../src/server/app'
import type { KeySource } from '../../../src/server/auth/jwks'
import { createDb, d1 } from '../../../src/server/db/client'
import { ApiError } from '../../../src/server/http/errors'
import {
  createTestKey,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  type TestKey,
} from '../../worker/support/tokens'

/**
 * A D1 binding whose every database call rejects, covering the prepared-statement chain
 * drizzle-orm actually uses (§17 B7). `reached` counts the injected rejections.
 */
function failingD1() {
  const state = { reached: 0 }
  const reject = (): Promise<never> => {
    state.reached += 1
    return Promise.reject(new Error('D1_ERROR: database unavailable'))
  }
  const statement = {
    bind: () => statement,
    raw: reject,
    all: reject,
    run: reject,
    first: reject,
  }
  const database = {
    prepare: () => statement,
    batch: reject,
    exec: reject,
    dump: reject,
    withSession: () => database,
  }
  return { database: database as unknown as D1Database, state }
}

let key: TestKey
let keys: KeySource

beforeAll(async () => {
  key = await createTestKey('k1')
  const imported = await importJWK(key.publicJwk, 'RS256')
  if (!(imported instanceof CryptoKey)) throw new Error('expected a CryptoKey')
  keys = { get: () => Promise.resolve({ status: 'key', key: imported }) }
})

const env = (database: D1Database) => ({
  DB: database,
  ENVIRONMENT: 'production',
  ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
  ACCESS_AUD: TEST_AUD.production,
})

describe('D1 failures are retryable (PLAN.md §6, §17 B7)', () => {
  it('answers 503 SERVICE_UNAVAILABLE with Retry-After when the database rejects', async () => {
    const { database, state } = failingD1()
    const app = createApp({ keySourceFor: () => keys })
    const response = await app.request(
      'https://alabaster-notes.example.workers.dev/api/me',
      { headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(key) } },
      env(database),
    )
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('30')
    expect(await response.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } })
    expect(state.reached).toBeGreaterThan(0)
  })

  it('d1() wraps database rejections and passes ApiErrors through', async () => {
    await expect(d1(() => Promise.reject(new Error('quota')))).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    })
    await expect(d1(() => Promise.reject(new ApiError('ACCESS_DENIED')))).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
    })
  })

  it('reads through drizzle reach the injected rejection, not a missing method', async () => {
    const { database, state } = failingD1()
    const db = createDb(database)
    const { users } = await import('../../../src/server/db/schema')
    await expect(d1(() => db.select().from(users).limit(1))).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    })
    expect(state.reached).toBe(1)
  })

  it('a bug outside a database call is still a 500 INTERNAL_ERROR', async () => {
    const app = createApp({ keySourceFor: () => keys })
    app.get('/boom', () => {
      throw new TypeError('route bug')
    })
    const response = await app.request(
      'https://alabaster-notes.example.workers.dev/boom',
      {},
      env(failingD1().database),
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } })
  })
})
