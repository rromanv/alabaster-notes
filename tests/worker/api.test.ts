import { base64url } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LibraryResponseSchema } from '../../src/shared/api/library'
import { MeResponseSchema } from '../../src/shared/api/me'
import { ErrorEnvelopeSchema } from '../../src/shared/errors'
import { expectApiHeaders } from './support/api-headers'
import { identityCount, REMOTE_ORIGIN, startWorker, type TestWorker } from './support/harness'
import type { Environment } from './support/paths'
import { EXPECTED_STATUS } from './support/statuses'
import {
  basePayload,
  createTestKey,
  hs256WithPublicKey,
  keySet,
  signAccessToken,
  TEST_AUD,
  unsignedToken,
  type TestKey,
  type TokenOptions,
} from './support/tokens'

const JUDY_LIBRARY = '20000000-0000-4000-8000-000000000010'
const JUDY_DELETED_LIBRARY = '20000000-0000-4000-8000-000000000099'
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const RANDOM_ID = 'ffffffff-0000-4000-8000-000000000000'

/** The header shapes browsers send (§5.4, §10.2). */
const ACCESS_REDIRECT = {
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
}
const APP_FETCH = {
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
}
const CROSS_SITE_FETCH = {
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
}
const CROSS_SITE_IMAGE = {
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'no-cors',
  'Sec-Fetch-Dest': 'image',
}

/** A base64url modulus of `length` bytes whose first byte is `first`. */
function modulus(first: number, length: number): string {
  return base64url.encode(Uint8Array.from([first, ...new Uint8Array(length - 1).fill(0xc1)]))
}

/** The envelope's code, after checking the headers and that the status matches the code. */
async function errorCode(response: Response): Promise<string> {
  expectApiHeaders(response)
  const { code } = ErrorEnvelopeSchema.parse(await response.json()).error
  expect(response.status, code).toBe(EXPECTED_STATUS[code])
  return code
}

let current: TestKey
let previous: TestKey
let forger: TestKey

beforeAll(async () => {
  ;[current, previous, forger] = await Promise.all([
    createTestKey('current'),
    createTestKey('previous'),
    createTestKey('current'),
  ])
})

describe.each<Environment>(['production', 'preview'])('Worker with %s bindings', (environment) => {
  const aud = environment === 'preview' ? TEST_AUD.preview : TEST_AUD.production
  const otherAud = environment === 'preview' ? TEST_AUD.production : TEST_AUD.preview
  let worker: TestWorker

  beforeAll(async () => {
    worker = await startWorker({
      environment,
      certs: () => Response.json(keySet(current, previous)),
    })
  })

  afterAll(async () => {
    expect(worker.unexpectedOutbound).toEqual([])
    await worker.dispose()
  })

  const token = (options: TokenOptions = {}, key: TestKey = current) =>
    signAccessToken(key, { aud: [aud], ...options })
  const forUser = (name: string, options: TokenOptions = {}) =>
    token({ email: `${name}@example.test`, sub: `${name}-sub`, ...options })

  async function get(
    path: string,
    jwt?: string,
    headers: Record<string, string> = {},
    method = 'GET',
  ) {
    return worker.fetch(`${REMOTE_ORIGIN}${path}`, {
      method,
      headers: { ...(jwt === undefined ? {} : { 'Cf-Access-Jwt-Assertion': jwt }), ...headers },
    })
  }

  describe('1. invalid tokens', () => {
    // Only the audience comes from this environment's bindings; the other rows run once.
    const audienceCases: [string, () => Promise<string | undefined>][] = [
      ['wrong audience', () => token({ aud: ['f'.repeat(64)] })],
      ['the other environment’s audience', () => token({ aud: [otherAud] })],
      ['scalar audience', () => token({ aud })],
    ]
    const sharedCases: [string, () => Promise<string | undefined>][] = [
      ['no token', () => Promise.resolve(undefined)],
      ['malformed token', () => Promise.resolve('abc.def.ghi')],
      ['forged signature', () => token({}, forger)],
      ['wrong issuer', () => token({ iss: 'https://evil.cloudflareaccess.com' })],
      ['expired', () => token({ expiresIn: -120 })],
      ['nbf in the future', () => token({ notBefore: 120 })],
      ['missing nbf', () => token({ notBefore: null })],
      ['alg none', () => Promise.resolve(unsignedToken(basePayload({ aud: [aud] }), 'current'))],
      ['HS256 confusion', () => hs256WithPublicKey(current, basePayload({ aud: [aud] }))],
      ['org token', () => token({ type: 'org' })],
      [
        'service token',
        () => token({ sub: '', omit: ['email'], extra: { common_name: 'svc.access' } }),
      ],
    ]
    const cases = environment === 'production' ? [...sharedCases, ...audienceCases] : audienceCases
    it.each(cases)('%s → 401', async (_name, make) => {
      expect(await errorCode(await get('/api/me', await make()))).toBe('AUTH_REQUIRED')
    })
  })

  describe('2. identity headers are never trusted', () => {
    it('X-Test-Identity alone → 401', async () => {
      expect(await errorCode(await get('/api/me', undefined, { 'X-Test-Identity': 'alice' }))).toBe(
        'AUTH_REQUIRED',
      )
    })

    it('Cf-Access-Authenticated-User-Email alone → 401', async () => {
      const headers = { 'Cf-Access-Authenticated-User-Email': 'alice@example.test' }
      expect(await errorCode(await get('/api/me', undefined, headers))).toBe('AUTH_REQUIRED')
    })

    it('a valid JWT for judy plus a header naming alice acts as judy', async () => {
      const response = await get('/api/me', await forUser('judy'), {
        'X-Test-Identity': 'alice',
        'Cf-Access-Authenticated-User-Email': 'alice@example.test',
      })
      expect(response.status).toBe(200)
      expect(MeResponseSchema.parse(await response.json()).user.email).toBe('judy@example.test')
    })
  })

  describe('3. mock auth needs both local flags (tested on loopback, where the host gate passes)', () => {
    it.each<[string, Record<string, string>]>([
      [`ALLOW_MOCK_AUTH=true with ENVIRONMENT=${environment}`, { ALLOW_MOCK_AUTH: 'true' }],
      ['ENVIRONMENT=local without the flag', { ENVIRONMENT: 'local' }],
    ])('%s ignores the mock header and still validates JWTs', async (_name, vars) => {
      const variant = await startWorker({
        environment,
        vars,
        certs: () => Response.json(keySet(current)),
      })
      try {
        for (const origin of ['http://localhost', 'http://127.0.0.1', REMOTE_ORIGIN]) {
          const mock = await variant.fetch(`${origin}/api/me`, {
            headers: { 'X-Test-Identity': 'alice' },
          })
          expect(await errorCode(mock)).toBe('AUTH_REQUIRED')
        }
        const jwt = await signAccessToken(current, { aud: [aud] })
        for (const origin of ['http://localhost', REMOTE_ORIGIN]) {
          const real = await variant.fetch(`${origin}/api/me`, {
            headers: { 'Cf-Access-Jwt-Assertion': jwt },
          })
          expect(real.status).toBe(200)
        }
      } finally {
        await variant.dispose()
      }
    })

    it('positive control: both flags on loopback do honor the mock header', async () => {
      const variant = await startWorker({
        environment,
        vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
        certs: () => Response.json(keySet(current)),
      })
      try {
        const mock = await variant.fetch('http://localhost/api/me', {
          headers: { 'X-Test-Identity': 'alice' },
        })
        expect(mock.status).toBe(200)
      } finally {
        await variant.dispose()
      }
    })
  })

  describe('4–6. first link', () => {
    it('dave links on the Access sign-in redirect, then reuses the link without writing', async () => {
      expect(await identityCount(worker.db, 'dave@example.test')).toBe(0)
      // A3 PLAN.md §3.4: the sign-in redirect's navigation now returns to the app with 303
      // after linking; the app then reads the same JSON with fetch.
      const first = await get('/api/me', await forUser('dave'), ACCESS_REDIRECT)
      expect(first.status).toBe(303)
      expect(first.headers.get('Location')).toBe('/library')
      expect(first.headers.get('Cache-Control')).toBe('no-store')
      expect(await identityCount(worker.db, 'dave@example.test')).toBe(1)
      const fetched = await get('/api/me', await forUser('dave'), APP_FETCH)
      expect(fetched.status).toBe(200)
      expectApiHeaders(fetched)
      const me = MeResponseSchema.parse(await fetched.json())
      expect(me.user.email).toBe('dave@example.test')
      expect(await identityCount(worker.db, 'dave@example.test')).toBe(1)
      const again = await get('/api/me', await forUser('dave'), CROSS_SITE_FETCH)
      expect(again.status).toBe(200)
      expect(MeResponseSchema.parse(await again.json()).user.id).toBe(me.user.id)
      expect(await identityCount(worker.db, 'dave@example.test')).toBe(1)
    })

    it('erin: identical concurrent first logins share one row', async () => {
      expect(await identityCount(worker.db, 'erin@example.test')).toBe(0)
      const jwt = await forUser('erin')
      const responses = await Promise.all([
        get('/api/me', jwt, APP_FETCH),
        get('/api/me', jwt, APP_FETCH),
      ])
      const ids = await Promise.all(
        responses.map(async (response) => {
          expect(response.status).toBe(200)
          return MeResponseSchema.parse(await response.json()).user.id
        }),
      )
      expect(new Set(ids).size).toBe(1)
      expect(await identityCount(worker.db, 'erin@example.test')).toBe(1)
    })

    it('grace: refused shapes write nothing, and do not block a later app request', async () => {
      expect(await identityCount(worker.db, 'grace@example.test')).toBe(0)
      const jwt = await forUser('grace')
      const refused = [
        await get('/api/libraries/20000000-0000-4000-8000-000000000007', jwt, APP_FETCH),
        await get('/api/me', jwt, APP_FETCH, 'HEAD'),
        await get('/api/me', jwt, CROSS_SITE_FETCH),
        await get('/api/me', jwt, CROSS_SITE_IMAGE),
        await get('/api/me', jwt, { ...ACCESS_REDIRECT, Origin: 'https://evil.test' }),
      ]
      for (const response of refused) expect(response.status).toBe(403)
      expect(await identityCount(worker.db, 'grace@example.test')).toBe(0)
      const linked = await get('/api/me', jwt, APP_FETCH)
      expect(linked.status).toBe(200)
      expect(await identityCount(worker.db, 'grace@example.test')).toBe(1)
    })

    it('frank: competing subjects give one 200 and one 403, one row, no 500', async () => {
      expect(await identityCount(worker.db, 'frank@example.test')).toBe(0)
      const [a, b] = await Promise.all([
        get('/api/me', await forUser('frank', { sub: 'frank-a' }), APP_FETCH),
        get('/api/me', await forUser('frank', { sub: 'frank-b' }), APP_FETCH),
      ])
      expect([a.status, b.status].sort()).toEqual([200, 403])
      expect(await identityCount(worker.db, 'frank@example.test')).toBe(1)
    })
  })

  describe('7–9. who may sign in', () => {
    it('an unprovisioned email and a disabled user get identical 403 bodies', async () => {
      const stranger = await get('/api/me', await forUser('stranger'), APP_FETCH)
      const carol = await get('/api/me', await forUser('carol'), APP_FETCH)
      expect(stranger.status).toBe(403)
      expect(carol.status).toBe(403)
      expect(await stranger.text()).toBe(await carol.text())
    })

    it('heidi: disabling a linked user denies the next request; enabling restores it', async () => {
      const jwt = await forUser('heidi')
      expect((await get('/api/me', jwt, APP_FETCH)).status).toBe(200)
      await worker.db
        .prepare("UPDATE users SET status = 'disabled' WHERE email = 'heidi@example.test'")
        .run()
      expect(await errorCode(await get('/api/me', jwt, APP_FETCH))).toBe('ACCESS_DENIED')
      await worker.db
        .prepare("UPDATE users SET status = 'active' WHERE email = 'heidi@example.test'")
        .run()
      expect((await get('/api/me', jwt, APP_FETCH)).status).toBe(200)
    })

    it('ivan: a linked row whose user email changed is refused, and no new row appears', async () => {
      const jwt = await forUser('ivan')
      expect((await get('/api/me', jwt, APP_FETCH)).status).toBe(200)
      await worker.db
        .prepare("UPDATE users SET email = 'ivan2@example.test' WHERE email = 'ivan@example.test'")
        .run()
      expect(await errorCode(await get('/api/me', jwt, APP_FETCH))).toBe('ACCESS_DENIED')
      expect(await identityCount(worker.db, 'ivan2@example.test')).toBe(1)
    })
  })

  describe('10. library ownership (judy, pre-linked)', () => {
    it('/api/me lists exactly her active library', async () => {
      const response = await get('/api/me', await forUser('judy'))
      const me = MeResponseSchema.parse(await response.json())
      expect(me.libraries).toEqual([{ id: JUDY_LIBRARY, name: 'Judy songbook' }])
    })

    it('her library → 200', async () => {
      const response = await get(`/api/libraries/${JUDY_LIBRARY}`, await forUser('judy'))
      expect(response.status).toBe(200)
      expectApiHeaders(response)
      expect(LibraryResponseSchema.parse(await response.json()).library.id).toBe(JUDY_LIBRARY)
    })

    it.each([
      ['alice’s library', ALICE_LIBRARY],
      ['her deleted library', JUDY_DELETED_LIBRARY],
      ['a random UUID', RANDOM_ID],
    ])('%s → 404 LIBRARY_NOT_FOUND', async (_name, id) => {
      expect(await errorCode(await get(`/api/libraries/${id}`, await forUser('judy')))).toBe(
        'LIBRARY_NOT_FOUND',
      )
    })

    it('a malformed ID → 400 VALIDATION_FAILED', async () => {
      expect(await errorCode(await get('/api/libraries/not-a-uuid', await forUser('judy')))).toBe(
        'VALIDATION_FAILED',
      )
    })
  })

  describe('11. Access signing keys', () => {
    it('tokens signed by the current or the previous key verify with one fetch, and an unknown kid inside the cooldown is 401 with no refetch', async () => {
      const keys = await startWorker({
        environment,
        certs: () => Response.json(keySet(current, previous)),
      })
      try {
        const viaCurrent = await keys.fetch(`${REMOTE_ORIGIN}/api/me`, {
          headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(current, { aud: [aud] }) },
        })
        const viaPrevious = await keys.fetch(`${REMOTE_ORIGIN}/api/me`, {
          headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(previous, { aud: [aud] }) },
        })
        expect([viaCurrent.status, viaPrevious.status]).toEqual([200, 200])
        const stranger = await createTestKey('stranger')
        const unknown = await keys.fetch(`${REMOTE_ORIGIN}/api/me`, {
          headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(stranger, { aud: [aud] }) },
        })
        expect(await errorCode(unknown)).toBe('AUTH_REQUIRED')
        expect(keys.certsFetches()).toBe(1)
      } finally {
        await keys.dispose()
      }
    })

    // The key source doesn't depend on the environment's bindings, so these run once.
    if (environment === 'production') {
      it.each<[string, () => Response]>([
        ['an outage', () => new Response('unavailable', { status: 503 })],
        ['an Access login page', () => new Response('<html>Sign in</html>', { status: 200 })],
        [
          'a redirect',
          () =>
            new Response(null, { status: 302, headers: { Location: 'https://evil.test/certs' } }),
        ],
        ['an empty key entry', () => Response.json({ keys: [{}] })],
        ['a short modulus', () => Response.json({ keys: [{ ...current.publicJwk, n: 'AAAA' }] })],
        [
          // Skipping the broken entry would turn a correctly signed token into a sign-in failure.
          'a malformed entry for the signing key next to a good key',
          () =>
            Response.json({
              keys: [previous.publicJwk, { kty: 'RSA', kid: current.kid, alg: 'RS256', e: 'AQAB' }],
            }),
        ],
        [
          // workerd reports this 2047-bit key as modulusLength 2048, so only the validator stops it.
          'a 2047-bit key next to the signing key',
          () =>
            Response.json({
              keys: [current.publicJwk, { ...previous.publicJwk, n: modulus(0x7f, 256) }],
            }),
        ],
        [
          // Passes the validator but fails import in workerd (BoringSSL caps the modulus size).
          'a modulus workerd cannot import',
          () => Response.json({ keys: [{ ...current.publicJwk, n: modulus(0xc1, 4096) }] }),
        ],
        [
          // Passes the validator (odd, ≥ 3, ≤ 8 bytes) but workerd accepts only 3 or 65537.
          'an exponent workerd cannot import',
          () => Response.json({ keys: [{ ...current.publicJwk, e: 'AQAAAAE' }] }),
        ],
      ])('%s on a cold cache → 503 AUTH_UNAVAILABLE with Retry-After', async (_name, reply) => {
        const keys = await startWorker({ environment, certs: reply })
        try {
          const response = await keys.fetch(`${REMOTE_ORIGIN}/api/me`, {
            headers: { 'Cf-Access-Jwt-Assertion': await signAccessToken(current, { aud: [aud] }) },
          })
          expect(await errorCode(response)).toBe('AUTH_UNAVAILABLE')
          expect(response.headers.get('Retry-After')).toBe('30')
          expect(keys.unexpectedOutbound).toEqual([])
        } finally {
          await keys.dispose()
        }
      })
    }

    it('ten concurrent requests on a cold instance all finish with 200 or 503', async () => {
      const keys = await startWorker({ environment, certs: () => Response.json(keySet(current)) })
      try {
        const jwt = await signAccessToken(current, { aud: [aud] })
        const statuses = await Promise.all(
          Array.from({ length: 10 }, async () => {
            const response = await keys.fetch(`${REMOTE_ORIGIN}/api/me`, {
              headers: { 'Cf-Access-Jwt-Assertion': jwt },
            })
            await response.arrayBuffer()
            return response.status
          }),
        )
        for (const status of statuses) expect([200, 503]).toContain(status)
        expect(statuses).toContain(200)
      } finally {
        await keys.dispose()
      }
    })
  })

  describe('13. committed Access values are empty → fail closed', () => {
    it('every /api route answers 500 SERVER_MISCONFIGURED, whatever the headers', async () => {
      const unset = await startWorker({
        environment,
        vars: { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' },
        certs: () => Response.json(keySet(current)),
      })
      const mockFlags = await startWorker({
        environment,
        vars: {
          ACCESS_TEAM_DOMAIN: '',
          ACCESS_AUD: '',
          ENVIRONMENT: 'local',
          ALLOW_MOCK_AUTH: 'true',
        },
        certs: () => Response.json(keySet(current)),
      })
      try {
        const jwt = await signAccessToken(current, { aud: [aud] })
        for (const path of ['/api', '/api/me', `/api/libraries/${JUDY_LIBRARY}`, '/api/nope']) {
          const variants: Record<string, string>[] = [
            {},
            { 'Cf-Access-Jwt-Assertion': jwt },
            { 'X-Test-Identity': 'alice' },
          ]
          for (const headers of variants) {
            expect(await errorCode(await unset.fetch(`${REMOTE_ORIGIN}${path}`, { headers }))).toBe(
              'SERVER_MISCONFIGURED',
            )
          }
          const local = await mockFlags.fetch(`http://localhost${path}`, {
            headers: { 'X-Test-Identity': 'alice' },
          })
          expect(await errorCode(local)).toBe('SERVER_MISCONFIGURED')
        }
        expect(unset.certsFetches()).toBe(0)
      } finally {
        await unset.dispose()
        await mockFlags.dispose()
      }
    })
  })

  describe('14–15. routing and headers', () => {
    it('an unknown API route is 401 unauthenticated and 404 authenticated', async () => {
      expect(await errorCode(await get('/api/nope'))).toBe('AUTH_REQUIRED')
      expect(await errorCode(await get('/api/nope', await forUser('judy')))).toBe('NOT_FOUND')
    })

    it.each(['/cdn-cgi', '/cdn-cgi/x', '/somewhere-else'])(
      '%s reaching the Worker is a JSON 404',
      async (path) => {
        expect(await errorCode(await get(path))).toBe('NOT_FOUND')
      },
    )

    it('POST from another site → 403 CROSS_SITE_REQUEST; same-origin → 404', async () => {
      const jwt = await forUser('judy')
      const cross = await get(
        '/api/me',
        jwt,
        { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.test' },
        'POST',
      )
      expect(await errorCode(cross)).toBe('CROSS_SITE_REQUEST')
      const same = await get(
        '/api/me',
        jwt,
        { 'Sec-Fetch-Site': 'same-origin', Origin: REMOTE_ORIGIN },
        'POST',
      )
      expect(await errorCode(same)).toBe('NOT_FOUND')
    })
  })
})

describe('11. key recovery after the cooldown (real clock)', () => {
  // Kept at 31 s on purpose (MR OD7): the only proof that the Workers runtime clock drives the
  // cooldown. The unit tests in jwks.test.ts advance a fake clock instead.
  it(
    'a cold-cache outage recovers once the 30 s cooldown has passed',
    { timeout: 90_000 },
    async () => {
      let up = false
      const keys = await startWorker({
        environment: 'production',
        certs: () => (up ? Response.json(keySet(current)) : new Response('down', { status: 503 })),
      })
      try {
        const jwt = await signAccessToken(current, { aud: [TEST_AUD.production] })
        const request = () =>
          keys.fetch(`${REMOTE_ORIGIN}/api/me`, { headers: { 'Cf-Access-Jwt-Assertion': jwt } })
        expect((await request()).status).toBe(503)
        up = true
        // Inside the cooldown the failed refresh is remembered: still 503, no refetch.
        expect((await request()).status).toBe(503)
        expect(keys.certsFetches()).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 31_000))
        expect((await request()).status).toBe(200)
        expect(keys.certsFetches()).toBe(2)
      } finally {
        await keys.dispose()
      }
    },
  )
})
