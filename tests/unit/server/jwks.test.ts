import { base64url } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import {
  createKeySource,
  hasUsableKeyMaterial,
  KEY_STALE_MAX_MS,
  KEY_TTL_MS,
  parseKeySet,
  REFETCH_COOLDOWN_MS,
  type KeyLookup,
} from '../../../src/server/auth/jwks'
import {
  createTestKey,
  keySet,
  TEST_CERTS_URL,
  TEST_TEAM_DOMAIN,
  type TestKey,
} from '../../worker/support/tokens'

type Reply = () => Response | Promise<Response>

/** A stub fetch that records every call and answers with the current reply. */
function stubFetch(initial: Reply) {
  let reply = initial
  const calls: { url: string; redirect: RequestInit['redirect'] }[] = []
  const signals: (AbortSignal | null | undefined)[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      redirect: init?.redirect,
    })
    signals.push(init?.signal)
    return reply()
  }
  return {
    fetch: fetchImpl,
    calls,
    signals,
    set(next: Reply) {
      reply = next
    },
  }
}

const json =
  (body: unknown, status = 200): Reply =>
  () =>
    Response.json(body, { status })
const fail: Reply = () => Promise.reject(new TypeError('network down'))

function clock(start = 1_000_000) {
  let now = start
  return {
    now: () => now,
    advance(ms: number) {
      now += ms
    },
  }
}

function statusOf(lookup: KeyLookup): string {
  return lookup.status
}

let current: TestKey
let previous: TestKey
let rotated: TestKey

beforeAll(async () => {
  ;[current, previous, rotated] = await Promise.all([
    createTestKey('current'),
    createTestKey('previous'),
    createTestKey('rotated'),
  ])
})

function source(reply: Reply) {
  const stub = stubFetch(reply)
  const time = clock()
  const keys = createKeySource({ teamDomain: TEST_TEAM_DOMAIN, fetch: stub.fetch, now: time.now })
  return { stub, time, keys }
}

/** A 256-byte modulus whose first byte sets its significant bit length. */
function bits(first: number): string {
  return base64url.encode(Uint8Array.from([first, ...new Uint8Array(255).fill(0xc1)]))
}

describe('hasUsableKeyMaterial (§17 B3)', () => {
  const e = 'AQAB'
  const n2048 = base64url.encode(new Uint8Array(256).fill(0xc1))

  it('accepts a 2048-bit modulus with exponent 65537', () => {
    expect(hasUsableKeyMaterial({ n: n2048, e })).toBe(true)
  })

  it('accepts exactly 2048 significant bits', () => {
    const n = base64url.encode(Uint8Array.from([0x80, ...new Uint8Array(255).fill(0xc1)]))
    expect(hasUsableKeyMaterial({ n, e })).toBe(true)
  })

  it.each([
    ['2047-bit modulus in 256 bytes', bits(0x7f), e],
    ['2041-bit modulus in 256 bytes', bits(0x01), e],
    ['empty-ish modulus', 'AA', e],
    ['short modulus', 'AAAA', e],
    ['1024-bit modulus', base64url.encode(new Uint8Array(128).fill(0xc1)), e],
    [
      'leading zero byte',
      base64url.encode(Uint8Array.from([0, ...new Uint8Array(256).fill(0xc1)])),
      e,
    ],
    ['even exponent', n2048, base64url.encode(Uint8Array.from([0x01, 0x00, 0x00]))],
    ['exponent 1', n2048, 'AQ'],
    ['empty exponent', n2048, ''],
    ['huge exponent', n2048, base64url.encode(new Uint8Array(9).fill(0xff))],
    ['not base64url', '!!!!', e],
  ])('rejects %s', (_name, n, exponent) => {
    expect(hasUsableKeyMaterial({ n, e: exponent })).toBe(false)
  })
})

describe('parseKeySet', () => {
  it('keeps usable RS256 entries and skips non-RSA ones', async () => {
    const result = await parseKeySet({
      keys: [{ kty: 'EC', kid: 'ec', crv: 'P-256', x: 'AA', y: 'AA' }, current.publicJwk],
    })
    expect(result.ok && [...result.keys.keys()]).toEqual(['current'])
  })

  it.each<[string, unknown]>([
    ['not a key set', { keys: 'x' }],
    ['empty set', { keys: [] }],
    ['an empty entry', { keys: [{}] }],
    ['EC-only set', { keys: [{ kty: 'EC', kid: 'ec', crv: 'P-256', x: 'AA', y: 'AA' }] }],
    ['HS256-only set', { keys: [{ kty: 'oct', kid: 'h', k: 'AAAA', alg: 'HS256' }] }],
  ])('treats %s as malformed', async (_name, body) => {
    expect((await parseKeySet(body)).ok).toBe(false)
  })

  it('treats an RSA entry missing n as malformed when it is the only key', async () => {
    const withoutN: Record<string, unknown> = { ...current.publicJwk }
    delete withoutN.n
    expect((await parseKeySet({ keys: [withoutN] })).ok).toBe(false)
  })

  it('rejects a whole set with a short or broken modulus, even next to a good key', async () => {
    const short = { ...previous.publicJwk, n: 'AAAA' }
    expect((await parseKeySet({ keys: [current.publicJwk, short] })).ok).toBe(false)
  })

  it.each<[string, Record<string, unknown>]>([
    [
      'an RS256 entry with no modulus',
      { kty: 'RSA', kid: 'broken', alg: 'RS256', use: 'sig', e: 'AQAB' },
    ],
    [
      'an RSA entry with a non-base64url modulus',
      { kty: 'RSA', kid: 'broken', n: '***', e: 'AQAB' },
    ],
    [
      'an RS256 entry with the wrong key type',
      { kty: 'oct', kid: 'broken', alg: 'RS256', k: 'AA' },
    ],
    ['an RSA entry with an empty kid', { ...{ kty: 'RSA', n: 'AQAB', e: 'AQAB' }, kid: '' }],
  ])('treats %s next to a good key as a malformed set, not a skipped one', async (_name, entry) => {
    expect((await parseKeySet({ keys: [previous.publicJwk, entry] })).ok).toBe(false)
  })

  it('still skips RSA keys reserved for encryption and other algorithms', async () => {
    const result = await parseKeySet({
      keys: [
        previous.publicJwk,
        { kty: 'RSA', kid: 'enc', use: 'enc', n: 'AA', e: 'AQAB' },
        { kty: 'RSA', kid: 'ps', alg: 'PS256', n: 'AA', e: 'AQAB' },
      ],
    })
    expect(result.ok && [...result.keys.keys()]).toEqual(['previous'])
  })

  it('rejects a set holding a 2047-bit key next to a good one', async () => {
    const weak = { ...previous.publicJwk, n: bits(0x7f) }
    expect((await parseKeySet({ keys: [current.publicJwk, weak] })).ok).toBe(false)
  })

  it('rejects a 1024-bit key', async () => {
    const weak = await createTestKey('weak', 1024)
    expect((await parseKeySet(keySet(weak))).ok).toBe(false)
  })

  it('rejects duplicate kids', async () => {
    const twin = { ...previous.publicJwk, kid: 'current' }
    expect((await parseKeySet({ keys: [current.publicJwk, twin] })).ok).toBe(false)
  })
})

describe('createKeySource fetching', () => {
  it('passes an abort signal and reports a timed-out fetch as unavailable', async () => {
    const signals: (AbortSignal | null | undefined)[] = []
    const hanging: typeof fetch = (_input, init) => {
      signals.push(init?.signal)
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('timed out', 'TimeoutError'))
        })
      })
    }
    const keys = createKeySource({
      teamDomain: TEST_TEAM_DOMAIN,
      fetch: hanging,
      now: () => 0,
      timeoutMs: 20,
    })
    expect(statusOf(await keys.get('current'))).toBe('unavailable')
    expect(signals[0]).toBeInstanceOf(AbortSignal)
  })

  it('uses a timeout signal on every fetch', async () => {
    const { stub, keys } = source(json(keySet(current)))
    await keys.get('current')
    expect(stub.signals[0]).toBeInstanceOf(AbortSignal)
  })

  it('fetches the team certs URL without following redirects (§17 B2)', async () => {
    const { stub, keys } = source(json(keySet(current)))
    expect(statusOf(await keys.get('current'))).toBe('key')
    expect(stub.calls).toEqual([{ url: TEST_CERTS_URL, redirect: 'manual' }])
  })

  it.each<[string, Reply]>([
    [
      'a redirect',
      () => new Response(null, { status: 302, headers: { Location: 'https://evil.test/certs' } }),
    ],
    ['a non-200 status', () => json(keySet(current), 500)()],
    ['a non-JSON body', () => new Response('<html>login</html>', { status: 200 })],
    ['a network error', fail],
    ['a malformed set', json({ keys: [{}] })],
  ])(
    'reports %s as unavailable on a cold cache and contacts no second host',
    async (_name, reply) => {
      const { stub, keys } = source(reply)
      expect(statusOf(await keys.get('current'))).toBe('unavailable')
      expect(stub.calls.map((call) => call.url)).toEqual([TEST_CERTS_URL])
    },
  )

  it('cancels the body of a refused answer, so its connection is released (MR F34)', async () => {
    let cancelled = false
    const body = new ReadableStream({
      cancel() {
        cancelled = true
      },
    })
    const { keys } = source(() => new Response(body, { status: 503 }))
    expect(statusOf(await keys.get('current'))).toBe('unavailable')
    expect(cancelled).toBe(true)
  })

  it('verifies the usable kid in a set that also holds a skipped non-RSA entry', async () => {
    const { keys } = source(
      json({ keys: [{ kty: 'EC', kid: 'ec', crv: 'P-256', x: 'AA', y: 'AA' }, current.publicJwk] }),
    )
    expect(statusOf(await keys.get('current'))).toBe('key')
  })
})

describe('createKeySource cache, cooldown and rotation (§17 B4)', () => {
  it('answers both current and previous keys from one fetch', async () => {
    const { stub, keys } = source(json(keySet(current, previous)))
    expect(statusOf(await keys.get('current'))).toBe('key')
    expect(statusOf(await keys.get('previous'))).toBe('key')
    expect(stub.calls).toHaveLength(1)
  })

  it('answers an unknown kid inside the cooldown with unknown and no fetch', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    time.advance(REFETCH_COOLDOWN_MS - 1)
    expect(statusOf(await keys.get('stranger'))).toBe('unknown')
    expect(stub.calls).toHaveLength(1)
  })

  it('refetches once after the cooldown and picks up a rotated key', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    stub.set(json(keySet(rotated, current)))
    time.advance(REFETCH_COOLDOWN_MS)
    expect(statusOf(await keys.get('rotated'))).toBe('key')
    expect(stub.calls).toHaveLength(2)
  })

  it('stays unknown after an allowed refetch that succeeds without the kid', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    time.advance(REFETCH_COOLDOWN_MS)
    expect(statusOf(await keys.get('stranger'))).toBe('unknown')
    expect(stub.calls).toHaveLength(2)
  })

  it('limits a burst of unknown kids to at most one fetch per cooldown', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    time.advance(REFETCH_COOLDOWN_MS)
    await Promise.all(
      Array.from({ length: 50 }, (_, index) => keys.get(`stranger-${String(index)}`)),
    )
    expect(stub.calls).toHaveLength(2)
  })

  it('answers unavailable after an allowed refetch fails, and again on an immediate retry', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    stub.set(fail)
    time.advance(REFETCH_COOLDOWN_MS)
    expect(statusOf(await keys.get('rotated'))).toBe('unavailable')
    time.advance(1)
    expect(statusOf(await keys.get('rotated'))).toBe('unavailable')
    expect(stub.calls).toHaveLength(2)
    // Known keys keep working while the refresh is failing.
    expect(statusOf(await keys.get('current'))).toBe('key')
  })

  it('recovers once a later refetch succeeds', async () => {
    const { stub, keys, time } = source(fail)
    expect(statusOf(await keys.get('current'))).toBe('unavailable')
    stub.set(json(keySet(current)))
    time.advance(REFETCH_COOLDOWN_MS)
    expect(statusOf(await keys.get('current'))).toBe('key')
  })

  it('refetches after the TTL and uses the new set', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    stub.set(json(keySet(rotated)))
    time.advance(KEY_TTL_MS)
    expect(statusOf(await keys.get('current'))).toBe('unknown')
    expect(stub.calls).toHaveLength(2)
  })

  it('serves known keys from a stale set within the bound when refetch fails', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    stub.set(fail)
    time.advance(KEY_STALE_MAX_MS - 1)
    expect(statusOf(await keys.get('current'))).toBe('key')
    expect(statusOf(await keys.get('stranger'))).toBe('unavailable')
  })

  it('answers unavailable beyond the stale bound when refetch fails', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    stub.set(fail)
    time.advance(KEY_STALE_MAX_MS)
    expect(statusOf(await keys.get('current'))).toBe('unavailable')
  })

  it('answers a rotated kid retryably, not as a bad token, while a refresh is in flight', async () => {
    const { stub, keys, time } = source(json(keySet(current)))
    await keys.get('current')
    let release: (() => void) | undefined
    stub.set(
      () =>
        new Promise<Response>((resolve) => {
          release = () => {
            resolve(Response.json(keySet(rotated, current)))
          }
        }),
    )
    time.advance(REFETCH_COOLDOWN_MS)
    const initiating = keys.get('rotated')
    expect(statusOf(await keys.get('rotated'))).toBe('unavailable')
    // Known keys keep answering during the refresh.
    expect(statusOf(await keys.get('current'))).toBe('key')
    release?.()
    expect(statusOf(await initiating)).toBe('key')
    expect(statusOf(await keys.get('rotated'))).toBe('key')
  })

  it('never makes a second request wait on another request’s fetch', async () => {
    let release: (() => void) | undefined
    const { stub, keys } = source(
      () =>
        new Promise<Response>((resolve) => {
          release = () => {
            resolve(Response.json(keySet(current)))
          }
        }),
    )
    const first = keys.get('current')
    // Started while the first fetch is still pending: answered at once from state.
    expect(statusOf(await keys.get('current'))).toBe('unavailable')
    release?.()
    expect(statusOf(await first)).toBe('key')
    expect(stub.calls).toHaveLength(1)
  })
})
