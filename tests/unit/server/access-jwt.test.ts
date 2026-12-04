import { beforeAll, describe, expect, it } from 'vitest'

import { MAX_TOKEN_LENGTH, verifyAccessJwt } from '../../../src/server/auth/access-jwt'
import type { KeyLookup, KeySource } from '../../../src/server/auth/jwks'
import {
  basePayload,
  createTestKey,
  hs256WithPublicKey,
  signAccessToken,
  signRawPayload,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  unsignedToken,
  type TestKey,
} from '../../worker/support/tokens'

const settings = { teamDomain: TEST_TEAM_DOMAIN, aud: TEST_AUD.production }

let key: TestKey
let other: TestKey

beforeAll(async () => {
  ;[key, other] = await Promise.all([createTestKey('k1'), createTestKey('k1')])
})

/** A key source holding exactly `key` (real CryptoKey import, no mocking of verification). */
function sourceWith(lookup: (kid: string) => Promise<KeyLookup>): KeySource {
  return { get: lookup }
}

async function healthy(): Promise<KeySource> {
  const { importJWK } = await import('jose')
  const imported = await importJWK(key.publicJwk, 'RS256')
  if (!(imported instanceof CryptoKey)) throw new Error('expected a CryptoKey')
  return sourceWith((kid) =>
    Promise.resolve(kid === 'k1' ? { status: 'key', key: imported } : { status: 'unknown' }),
  )
}

async function verify(token: string | null): Promise<string> {
  const result = await verifyAccessJwt(token, await healthy(), settings)
  return result.ok ? `ok:${result.identity.email}:${result.identity.subject}` : result.code
}

describe('verifyAccessJwt', () => {
  it('accepts a valid Access identity token and normalizes the email', async () => {
    const token = await signAccessToken(key, { email: '  Judy@Example.TEST ' })
    expect(await verify(token)).toBe('ok:judy@example.test:judy-sub')
  })

  it('returns the configured team domain as the issuer', async () => {
    const result = await verifyAccessJwt(await signAccessToken(key), await healthy(), settings)
    expect(result.ok && result.identity.issuer).toBe(TEST_TEAM_DOMAIN)
  })

  it.each<[string, () => Promise<string | null>]>([
    ['missing token', () => Promise.resolve(null)],
    ['empty token', () => Promise.resolve('')],
    ['malformed token', () => Promise.resolve('not.a.jwt')],
    ['oversize token', () => Promise.resolve('a'.repeat(MAX_TOKEN_LENGTH + 1))],
    ['forged signature', () => signAccessToken(other)],
    ['wrong issuer', () => signAccessToken(key, { iss: 'https://evil.cloudflareaccess.com' })],
    ['wrong audience', () => signAccessToken(key, { aud: [TEST_AUD.preview] })],
    ['scalar audience equal to the tag', () => signAccessToken(key, { aud: TEST_AUD.production })],
    ['expired beyond tolerance', () => signAccessToken(key, { expiresIn: -60 })],
    ['not yet valid', () => signAccessToken(key, { notBefore: 120 })],
    ['missing nbf', () => signAccessToken(key, { notBefore: null })],
    ['missing exp', () => signAccessToken(key, { omit: ['exp'] })],
    ['missing sub', () => signAccessToken(key, { omit: ['sub'] })],
    ['missing email', () => signAccessToken(key, { omit: ['email'] })],
    ['org token type', () => signAccessToken(key, { type: 'org' })],
    [
      'service token',
      () => signAccessToken(key, { sub: '', omit: ['email'], extra: { common_name: 'x.access' } }),
    ],
    ['invalid email', () => signAccessToken(key, { email: 'not-an-email' })],
    ['crit header', () => signRawPayload(key, JSON.stringify(basePayload()), { crit: ['exp'] })],
    ['alg none', () => Promise.resolve(unsignedToken(basePayload(), 'k1'))],
    ['HS256 with the public key as secret', () => hs256WithPublicKey(key, basePayload())],
    ['unknown kid', () => signAccessToken({ ...key, kid: 'k2' })],
    [
      'non-finite exp (1e309)',
      () => {
        const p = basePayload()
        return signRawPayload(key, JSON.stringify(p).replace(/"exp":\d+/, '"exp":1e309'))
      },
    ],
  ])('rejects %s with AUTH_REQUIRED', async (_name, make) => {
    expect(await verify(await make())).toBe('AUTH_REQUIRED')
  })

  it.each<[string, () => Promise<string>]>([
    ['a five-segment token', () => signAccessToken(key).then((token) => `${token}.x.y`)],
    [
      'an empty signature segment',
      () => signAccessToken(key).then((token) => token.replace(/\.[^.]+$/, '.')),
    ],
    [
      'an undecodable one-character payload segment',
      () => signAccessToken(key).then((token) => token.replace(/\.[^.]+\./, '.x.')),
    ],
    [
      'an undecodable signature segment length',
      () => signAccessToken(key).then((token) => `${token.slice(0, token.lastIndexOf('.'))}.abcde`),
    ],
    ['a numeric kid', () => signRawPayload(key, JSON.stringify(basePayload()), { kid: 123 })],
    ['an empty kid', () => signRawPayload(key, JSON.stringify(basePayload()), { kid: '' })],
    [
      'an over-long kid',
      () => signRawPayload(key, JSON.stringify(basePayload()), { kid: 'k'.repeat(257) }),
    ],
  ])('rejects %s with AUTH_REQUIRED before any key lookup', async (_name, make) => {
    let lookups = 0
    const counting: KeySource = {
      get: () => {
        lookups += 1
        return Promise.resolve({ status: 'unavailable' })
      },
    }
    const result = await verifyAccessJwt(await make(), counting, settings)
    expect(result).toEqual({ ok: false, code: 'AUTH_REQUIRED' })
    expect(lookups).toBe(0)
  })

  it('accepts tokens within the clock tolerance', async () => {
    expect(await verify(await signAccessToken(key, { expiresIn: -10 }))).toMatch(/^ok:/)
  })

  it('reports an unavailable key source as AUTH_UNAVAILABLE', async () => {
    const result = await verifyAccessJwt(
      await signAccessToken(key),
      sourceWith(() => Promise.resolve({ status: 'unavailable' })),
      settings,
    )
    expect(result).toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' })
  })

  it('classifies a key that cannot verify (not a token problem) as AUTH_UNAVAILABLE', async () => {
    // An HMAC CryptoKey makes jose throw a key-type TypeError, never a token error.
    const hmac = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
      'verify',
    ])
    if (!(hmac instanceof CryptoKey)) throw new Error('expected a CryptoKey')
    const result = await verifyAccessJwt(
      await signAccessToken(key),
      sourceWith(() => Promise.resolve({ status: 'key', key: hmac })),
      settings,
    )
    expect(result).toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' })
  })
})
