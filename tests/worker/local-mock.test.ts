import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MeResponseSchema } from '../../src/shared/api/me'
import { ErrorEnvelopeSchema } from '../../src/shared/errors'
import { LOCAL_ORIGIN, REMOTE_ORIGIN, startWorker, type TestWorker } from './support/harness'
import { createTestKey, keySet, signAccessToken, TEST_AUD } from './support/tokens'

const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const BOB_LIBRARY = '20000000-0000-4000-8000-000000000002'

async function code(response: Response): Promise<string> {
  return ErrorEnvelopeSchema.parse(await response.json()).error.code
}

async function tableCounts(worker: TestWorker): Promise<string> {
  const users = await worker.db.prepare('SELECT count(*) AS n FROM users').first<{ n: number }>()
  const identities = await worker.db
    .prepare('SELECT count(*) AS n FROM user_identities')
    .first<{ n: number }>()
  return `${String(users?.n)}/${String(identities?.n)}`
}

describe('local mock auth (ENVIRONMENT=local, ALLOW_MOCK_AUTH=true)', () => {
  let worker: TestWorker
  let before: string

  beforeAll(async () => {
    const key = await createTestKey('local')
    worker = await startWorker({
      environment: 'production',
      vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true', ACCESS_AUD: TEST_AUD.local },
      certs: () => Response.json(keySet(key)),
    })
    before = await tableCounts(worker)
  })

  afterAll(async () => {
    await worker.dispose()
  })

  const mock = (subject: string, path = '/api/me', origin = LOCAL_ORIGIN) =>
    worker.fetch(`${origin}${path}`, { headers: { 'X-Test-Identity': subject } })

  it('alice on localhost → 200 with only her library', async () => {
    const response = await mock('alice')
    expect(response.status).toBe(200)
    const me = MeResponseSchema.parse(await response.json())
    expect(me.user.email).toBe('alice@example.test')
    expect(me.libraries.map((library) => library.id)).toEqual([ALICE_LIBRARY])
  })

  it('alice → bob’s library is 404', async () => {
    expect(await code(await mock('alice', `/api/libraries/${BOB_LIBRARY}`))).toBe(
      'LIBRARY_NOT_FOUND',
    )
  })

  it('disabled carol → 403', async () => {
    expect(await code(await mock('carol'))).toBe('ACCESS_DENIED')
  })

  it.each(['dave', 'nobody', 'Not Valid!'])(
    'an identity that is not a seeded mock (%s) → 401',
    async (subject) => {
      expect(await code(await mock(subject))).toBe('AUTH_REQUIRED')
    },
  )

  it('no header falls back to JWT validation → 401', async () => {
    expect(await code(await worker.fetch(`${LOCAL_ORIGIN}/api/me`))).toBe('AUTH_REQUIRED')
  })

  it.each(['127.0.0.1', '[::1]'])('works on %s too', async (host) => {
    expect((await mock('alice', '/api/me', `http://${host}`)).status).toBe(200)
  })

  it('the same flags on a non-loopback host ignore the mock header → 401', async () => {
    expect(await code(await mock('alice', '/api/me', REMOTE_ORIGIN))).toBe('AUTH_REQUIRED')
  })

  it('a request without the mock header still goes through JWT validation', async () => {
    // Signed by a key the stub never published, so the JWT path answers 401.
    const key = await createTestKey('local')
    const response = await worker.fetch(`${LOCAL_ORIGIN}/api/me`, {
      headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(key, { aud: [TEST_AUD.local] }) },
    })
    expect(await code(response)).toBe('AUTH_REQUIRED')
    expect(worker.certsFetches()).toBe(1)
  })

  it('the mock path wrote nothing', async () => {
    expect(await tableCounts(worker)).toBe(before)
  })
})
