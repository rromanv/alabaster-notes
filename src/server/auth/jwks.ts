import { base64url, importJWK } from 'jose'
import { z } from 'zod'

/**
 * Access signing-key source (PLAN.md §5.3, §17 B2–B4). It fetches and validates the key set
 * itself; jose only verifies. Per isolate, keyed by team domain.
 */

export const KEY_TTL_MS = 10 * 60 * 1000
/** A cached set may still answer known `kid`s this long when refetching fails (§17 B4). */
export const KEY_STALE_MAX_MS = 60 * 60 * 1000
export const REFETCH_COOLDOWN_MS = 30 * 1000
export const FETCH_TIMEOUT_MS = 5000
const MIN_MODULUS_BITS = 2048

export type KeyLookup =
  | { readonly status: 'key'; readonly key: CryptoKey }
  /** The set is healthy and does not contain this `kid`: the token is bad (401). */
  | { readonly status: 'unknown' }
  /** No usable key set can answer: the key service is the problem (503). */
  | { readonly status: 'unavailable' }

export interface KeySource {
  get(kid: string): Promise<KeyLookup>
}

export interface KeySourceOptions {
  readonly teamDomain: string
  readonly fetch: typeof fetch
  readonly now: () => number
  /** Abort the certs fetch after this long; defaults to FETCH_TIMEOUT_MS. */
  readonly timeoutMs?: number
}

const BASE64URL = /^[A-Za-z0-9_-]+$/

const KeySetSchema = z.object({ keys: z.array(z.unknown()).min(1) })

/** An entry is a candidate only if it is an RSA signing key for RS256; others are skipped. */
const RsaJwkSchema = z.object({
  kty: z.literal('RSA'),
  kid: z.string().min(1).max(256),
  n: z.string().regex(BASE64URL),
  e: z.string().regex(BASE64URL),
  alg: z.literal('RS256').optional(),
  use: z.literal('sig').optional(),
})

type RsaJwk = z.infer<typeof RsaJwkSchema>

/** Significant bits in a big-endian unsigned integer with no leading zero byte. */
function bitLength(bytes: Uint8Array): number {
  const first = bytes[0]
  if (first === undefined || first === 0) return 0
  return (bytes.length - 1) * 8 + (32 - Math.clz32(first))
}

/** Modulus ≥ 2048 significant bits with no leading zero byte; exponent odd and ≥ 3 (§17 B3). */
export function hasUsableKeyMaterial(jwk: Pick<RsaJwk, 'n' | 'e'>): boolean {
  let n: Uint8Array
  let e: Uint8Array
  try {
    n = base64url.decode(jwk.n)
    e = base64url.decode(jwk.e)
  } catch {
    return false
  }
  if (bitLength(n) < MIN_MODULUS_BITS) return false
  if (e.length === 0 || e.length > 8 || e[0] === 0) return false
  let exponent = 0n
  for (const byte of e) exponent = (exponent << 8n) | BigInt(byte)
  return exponent >= 3n && exponent % 2n === 1n
}

type LoadResult =
  { readonly ok: true; readonly keys: Map<string, CryptoKey> } | { readonly ok: false }

/** An entry that claims to be an RS256 signing key: RS256, or RSA not reserved for encryption. */
function isAdvertisedSigningKey(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false
  const { kty, alg, use } = entry as Record<string, unknown>
  if (alg === 'RS256') return true
  return kty === 'RSA' && use !== 'enc' && (alg === undefined || alg === 'RS256')
}

/** Parses a key-set body. Malformed material anywhere it matters makes the whole set unusable. */
export async function parseKeySet(body: unknown): Promise<LoadResult> {
  const set = KeySetSchema.safeParse(body)
  if (!set.success) return { ok: false }
  const candidates: RsaJwk[] = []
  for (const entry of set.data.keys) {
    const jwk = RsaJwkSchema.safeParse(entry)
    if (jwk.success) candidates.push(jwk.data)
    // A malformed signing key is a key-service fault, not an unsupported key: skipping it
    // would turn tokens signed by it into sign-in failures instead of a retryable 503.
    else if (isAdvertisedSigningKey(entry)) return { ok: false }
  }
  if (candidates.length === 0) return { ok: false }
  const keys = new Map<string, CryptoKey>()
  for (const jwk of candidates) {
    if (keys.has(jwk.kid)) return { ok: false }
    if (!hasUsableKeyMaterial(jwk)) return { ok: false }
    try {
      const key = await importJWK({ kty: 'RSA', n: jwk.n, e: jwk.e }, 'RS256')
      if (!(key instanceof CryptoKey)) return { ok: false }
      keys.set(jwk.kid, key)
    } catch {
      return { ok: false }
    }
  }
  return { ok: true, keys }
}

export function createKeySource(options: KeySourceOptions): KeySource {
  const url = new URL('/cdn-cgi/access/certs', options.teamDomain)
  let keys: Map<string, CryptoKey> | null = null
  let fetchedAt = 0
  let lastAttemptAt: number | null = null
  let lastAttemptFailed = false
  /** Refreshes in flight (owned by the requests that started them; never awaited by others). */
  let refreshing = 0

  async function load(): Promise<LoadResult> {
    try {
      const response = await options.fetch(url, {
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
      })
      if (response.status !== 200) {
        // An unread body holds its connection open until the Worker ends (MR F34).
        await response.body?.cancel()
        return { ok: false }
      }
      const body: unknown = await response.json()
      return await parseKeySet(body)
    } catch {
      return { ok: false }
    }
  }

  function answer(kid: string): KeyLookup {
    if (keys === null) return { status: 'unavailable' }
    const age = options.now() - fetchedAt
    const key = keys.get(kid)
    if (age < KEY_TTL_MS && !lastAttemptFailed) {
      if (key !== undefined) return { status: 'key', key }
      // While a refresh is in flight the cached set is not conclusive: the missing kid may be
      // a newly rotated key, so answer retryably instead of asking the user to sign in again.
      return refreshing > 0 ? { status: 'unavailable' } : { status: 'unknown' }
    }
    // Either the last refresh failed, or the set is past its TTL: known keys may still answer
    // within the stale bound; nothing else can be decided until a refresh succeeds.
    if (key !== undefined && age < KEY_STALE_MAX_MS) return { status: 'key', key }
    return { status: 'unavailable' }
  }

  return {
    async get(kid: string): Promise<KeyLookup> {
      const now = options.now()
      const fresh = keys !== null && now - fetchedAt < KEY_TTL_MS
      if (fresh && keys?.has(kid) === true) return answer(kid)

      const coolingDown = lastAttemptAt !== null && now - lastAttemptAt < REFETCH_COOLDOWN_MS
      if (!coolingDown) {
        // Set before awaiting, so concurrent requests see the cooldown immediately. The pending
        // fetch belongs to this request only; it is never shared across requests (§17 B4).
        lastAttemptAt = now
        refreshing += 1
        let result: LoadResult
        try {
          result = await load()
        } finally {
          refreshing -= 1
        }
        if (result.ok) {
          keys = result.keys
          fetchedAt = options.now()
          lastAttemptFailed = false
        } else {
          lastAttemptFailed = true
        }
      }
      return answer(kid)
    },
  }
}

const shared = new Map<string, KeySource>()

/** The per-isolate key source for a team domain, using the runtime's fetch and clock. */
export function sharedKeySource(teamDomain: string): KeySource {
  let source = shared.get(teamDomain)
  if (source === undefined) {
    source = createKeySource({
      teamDomain,
      fetch: (input, init) => fetch(input, init),
      now: () => Date.now(),
    })
    shared.set(teamDomain, source)
  }
  return source
}
