/**
 * Access-shaped tokens and key sets for server tests (PLAN.md §10). Keys are real RSA keys made
 * with jose; nothing here mocks verification.
 */
import { base64url, exportJWK, SignJWT, type JWK, type JWTPayload } from 'jose'

export const TEST_TEAM_DOMAIN = 'https://alabaster-test.cloudflareaccess.com'
export const TEST_CERTS_URL = `${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`
export const TEST_AUD = {
  production: 'a1'.repeat(32),
  preview: 'b2'.repeat(32),
  local: 'c3'.repeat(32),
} as const

export interface TestKey {
  readonly kid: string
  readonly privateKey: CryptoKey
  readonly publicJwk: JWK
}

/** WebCrypto directly, because jose refuses to generate the sub-2048-bit keys some tests need. */
export async function createTestKey(kid: string, modulusLength = 2048): Promise<TestKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  if (!('privateKey' in pair)) throw new Error('expected a key pair')
  const exported = await exportJWK(pair.publicKey)
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: { kty: 'RSA', n: exported.n, e: exported.e, kid, alg: 'RS256', use: 'sig' },
  }
}

export function keySet(...keys: readonly TestKey[]): { keys: JWK[] } {
  return { keys: keys.map((key) => key.publicJwk) }
}

export interface TokenOptions {
  readonly aud?: string | string[]
  readonly email?: string
  readonly sub?: string
  readonly iss?: string
  readonly type?: string
  readonly expiresIn?: number
  readonly notBefore?: number | null
  readonly issuedAt?: number
  readonly extra?: JWTPayload
  readonly header?: Record<string, unknown>
  readonly omit?: readonly string[]
}

/** Signs an Access identity token (application token shape). Times are seconds from now. */
export async function signAccessToken(key: TestKey, options: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const payload: JWTPayload = {
    aud: options.aud ?? [TEST_AUD.production],
    email: options.email ?? 'judy@example.test',
    sub: options.sub ?? 'judy-sub',
    iss: options.iss ?? TEST_TEAM_DOMAIN,
    type: options.type ?? 'app',
    iat: options.issuedAt ?? now,
    exp: now + (options.expiresIn ?? 300),
    identity_nonce: 'nonce',
    country: 'US',
    ...options.extra,
  }
  if (options.notBefore !== null) payload.nbf = now + (options.notBefore ?? 0)
  for (const claim of options.omit ?? []) Reflect.deleteProperty(payload, claim)
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...options.header })
    .sign(key.privateKey)
}

function encodeJson(value: unknown): string {
  return base64url.encode(new TextEncoder().encode(JSON.stringify(value)))
}

/** An unsigned token (`alg: none`). */
export function unsignedToken(payload: JWTPayload, kid: string): string {
  return `${encodeJson({ alg: 'none', kid })}.${encodeJson(payload)}.`
}

/** HS256 signed with the public key bytes as the secret (algorithm-confusion attack). */
export async function hs256WithPublicKey(key: TestKey, payload: JWTPayload): Promise<string> {
  const secret = new TextEncoder().encode(JSON.stringify(key.publicJwk))
  return new SignJWT(payload).setProtectedHeader({ alg: 'HS256', kid: key.kid }).sign(secret)
}

/**
 * A correctly signed token whose payload JSON is written by hand (for values jose will not
 * produce, such as `1e309` or a `crit` header).
 */
export async function signRawPayload(
  key: TestKey,
  payloadJson: string,
  headerExtra: Record<string, unknown> = {},
): Promise<string> {
  const header = encodeJson({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...headerExtra })
  const body = base64url.encode(new TextEncoder().encode(payloadJson))
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key.privateKey,
    new TextEncoder().encode(`${header}.${body}`),
  )
  return `${header}.${body}.${base64url.encode(new Uint8Array(signature))}`
}

export function basePayload(overrides: JWTPayload = {}): JWTPayload {
  const now = Math.floor(Date.now() / 1000)
  return {
    aud: [TEST_AUD.production],
    email: 'judy@example.test',
    sub: 'judy-sub',
    iss: TEST_TEAM_DOMAIN,
    type: 'app',
    iat: now,
    nbf: now,
    exp: now + 300,
    ...overrides,
  }
}
