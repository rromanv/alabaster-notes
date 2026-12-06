import { decodeProtectedHeader, errors, jwtVerify } from 'jose'
import { z } from 'zod'

import type { KeySource } from './jwks'

/** The header Access adds to every authenticated request (PLAN.md §5.3). */
export const ACCESS_JWT_HEADER = 'Cf-Access-Jwt-Assertion'
export const MAX_TOKEN_LENGTH = 8 * 1024
export const CLOCK_TOLERANCE_SECONDS = 30

/** Three non-empty base64url segments (a signed compact JWS). */
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export interface VerifiedIdentity {
  readonly issuer: string
  readonly subject: string
  /** Trimmed and lowercased. */
  readonly email: string
}

export type VerifyResult =
  | { readonly ok: true; readonly identity: VerifiedIdentity }
  | { readonly ok: false; readonly code: 'AUTH_REQUIRED' | 'AUTH_UNAVAILABLE' }

export interface AccessSettings {
  readonly teamDomain: string
  readonly aud: string
}

const finite = z.number().refine(Number.isFinite)

/** The documented Access identity-token payload, enforced exactly (PLAN.md §5.3, §17 B6). */
function payloadSchema(aud: string) {
  return z.object({
    aud: z.array(z.string()).refine((values) => values.includes(aud)),
    type: z.literal('app'),
    sub: z.string().min(1).max(255),
    email: z
      .string()
      .max(254)
      .transform((value) => value.trim().toLowerCase())
      .pipe(z.email()),
    exp: finite,
    nbf: finite,
    iat: finite,
  })
}

/** Errors that mean the token is wrong. Anything else thrown while verifying is the key's fault. */
const TOKEN_ERRORS = [
  errors.JWSSignatureVerificationFailed,
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JWTInvalid,
  errors.JWSInvalid,
] as const

function isTokenError(error: unknown): boolean {
  return TOKEN_ERRORS.some((type) => error instanceof type)
}

export async function verifyAccessJwt(
  token: string | null | undefined,
  keys: KeySource,
  settings: AccessSettings,
  /** The Worker's clock, injected so expiry is tested against a known time (MR F37). */
  now: () => number = () => Date.now(),
): Promise<VerifyResult> {
  // Anything that cannot be a compact JWS is a bad token: no key lookup, no retry hint.
  if (
    token === null ||
    token === undefined ||
    token.length > MAX_TOKEN_LENGTH ||
    !COMPACT_JWS.test(token) ||
    // Unpadded base64url never has length ≡ 1 (mod 4): such a segment cannot be decoded.
    token.split('.').some((segment) => segment.length % 4 === 1)
  ) {
    return { ok: false, code: 'AUTH_REQUIRED' }
  }

  let kid: unknown
  try {
    const header = decodeProtectedHeader(token)
    // Access never sends `crit`; rejecting it here means a later JOSENotSupported can only come
    // from the key, which keeps the 401/503 split honest (§17 B3).
    if (header.alg !== 'RS256' || header.crit !== undefined)
      return { ok: false, code: 'AUTH_REQUIRED' }
    kid = header.kid
  } catch {
    return { ok: false, code: 'AUTH_REQUIRED' }
  }
  if (typeof kid !== 'string' || kid === '' || kid.length > 256) {
    return { ok: false, code: 'AUTH_REQUIRED' }
  }

  const lookup = await keys.get(kid)
  if (lookup.status === 'unknown') return { ok: false, code: 'AUTH_REQUIRED' }
  if (lookup.status === 'unavailable') return { ok: false, code: 'AUTH_UNAVAILABLE' }

  let payload: unknown
  try {
    const result = await jwtVerify(token, lookup.key, {
      issuer: settings.teamDomain,
      audience: settings.aud,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'email'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: new Date(now()),
    })
    payload = result.payload
  } catch (error) {
    return { ok: false, code: isTokenError(error) ? 'AUTH_REQUIRED' : 'AUTH_UNAVAILABLE' }
  }

  const claims = payloadSchema(settings.aud).safeParse(payload)
  if (!claims.success) return { ok: false, code: 'AUTH_REQUIRED' }
  return {
    ok: true,
    identity: { issuer: settings.teamDomain, subject: claims.data.sub, email: claims.data.email },
  }
}
