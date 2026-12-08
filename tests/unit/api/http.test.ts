import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { apiRequest, parseRetryAfter } from '@/api/http'
import { MAX_ATTEMPTS, retryDelay } from '@/api/retry'

import { envelope, opaqueRedirect } from '../../support/fake-api'

/** classify(), in the order of A3 PLAN.md §4.1. Status always wins over body shape. */
const Schema = z.strictObject({ ok: z.literal(true) })

const html = (status: number, headers: Record<string, string> = {}) =>
  new Response('<html>Sign in</html>', {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  })
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Each response goes through `apiRequest`, the HTTP client's only interface. */
const request = (response: Response) =>
  apiRequest(
    { online: () => true, now: () => 0, fetch: () => Promise.resolve(response) },
    '/api/me',
    Schema,
  )
const kind = async (response: Response) => (await request(response)).kind

describe('classify (A3 PLAN.md §4.1)', () => {
  it.each<[string, () => Response, string]>([
    ['4 opaqueredirect (Access redirect)', opaqueRedirect, 'auth-required'],
    ['4 a 302 seen as a status', () => new Response(null, { status: 302 }), 'auth-required'],
    ['5 HTML 429 from Cloudflare', () => html(429, { 'Retry-After': '5' }), 'retry'],
    ['5 HTML 503 from Cloudflare', () => html(503), 'retry'],
    ['5 our 503 envelope', () => envelope('SERVICE_UNAVAILABLE', 503), 'retry'],
    ['6 HTML 500', () => html(500), 'server-error'],
    ['6 HTML 502', () => html(502), 'server-error'],
    ['6 our 500 envelope', () => envelope('INTERNAL_ERROR', 500), 'server-error'],
    ['7 200 text/html (a sign-in page)', () => html(200), 'auth-required'],
    ['8 401 without our envelope', () => json({ nope: true }, 401), 'auth-required'],
    ['8 HTML 401', () => html(401), 'auth-required'],
    ['8 envelope AUTH_REQUIRED', () => envelope('AUTH_REQUIRED', 401), 'auth-required'],
    ['9 HTML 403 (Access block page)', () => html(403), 'blocked'],
    ['10 envelope ACCESS_DENIED', () => envelope('ACCESS_DENIED', 403), 'denied'],
    ['11 envelope LIBRARY_NOT_FOUND', () => envelope('LIBRARY_NOT_FOUND', 404), 'no-library'],
    ['12 envelope SNAPSHOT_EXPIRED', () => envelope('SNAPSHOT_EXPIRED', 410), 'expired'],
    ['12 envelope CURSOR_EXPIRED', () => envelope('CURSOR_EXPIRED', 410), 'cursor-expired'],
    ['12 envelope CONFLICT', () => envelope('CONFLICT', 409), 'conflict'],
    ['12 envelope VALIDATION_FAILED', () => envelope('VALIDATION_FAILED', 400), 'validation'],
    ['12 envelope UNPROCESSABLE_ENTITY', () => envelope('UNPROCESSABLE_ENTITY', 422), 'validation'],
    ['13 envelope CROSS_SITE_REQUEST', () => envelope('CROSS_SITE_REQUEST', 403), 'invalid'],
    ['13 a 409 (no A3 route emits it)', () => json({ error: 'x' }, 409), 'invalid'],
    ['13 HTML 422', () => html(422), 'invalid'],
    ['14 200 JSON failing the schema', () => json({ ok: false }), 'invalid'],
    [
      '14 200 with a broken JSON body',
      () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
      'invalid',
    ],
    ['15 200 JSON passing the schema', () => json({ ok: true }), 'ok'],
  ])('%s → %s', async (_name, make, expected) => {
    expect(await kind(make())).toBe(expected)
  })

  it('carries Retry-After for retries', async () => {
    expect(await request(html(503, { 'Retry-After': '7' }))).toEqual({
      kind: 'retry',
      retryAfterMs: 7000,
    })
  })
})

describe('parseRetryAfter', () => {
  it.each<[string | null, number | null]>([
    ['5', 5000],
    ['0', 0],
    [' 12 ', 12000],
    ['Thu, 01 Jan 1970 00:00:10 GMT', 10000],
    ['Thu, 01 Jan 1970 00:00:00 GMT', 0],
    ['soon', null],
    ['-1', null],
    ['1.5', null],
    ['', null],
    [null, null],
  ])('%j → %j', (value, expected) => {
    expect(parseRetryAfter(value, 0)).toBe(expected)
  })
})

describe('retryDelay', () => {
  it(`allows ${MAX_ATTEMPTS} attempts per run`, () => {
    expect(retryDelay(0, null, () => 0.5)).toBe(500)
    expect(retryDelay(1, null, () => 0.5)).toBe(1000)
    expect(retryDelay(MAX_ATTEMPTS - 1, null, () => 0.5)).toBeNull()
  })

  it('uses full jitter under an exponential cap', () => {
    expect(retryDelay(0, null, () => 0)).toBe(0)
    expect(retryDelay(1, null, () => 0.999)).toBeLessThan(2000)
  })

  it('honours Retry-After, and ends the run when it is over a minute', () => {
    expect(retryDelay(0, 3000, () => 0.5)).toBe(3000)
    expect(retryDelay(0, 60_000, () => 0.5)).toBe(60_000)
    expect(retryDelay(0, 60_001, () => 0.5)).toBeNull()
  })
})

describe('apiRequest', () => {
  it('sends same-origin, manual-redirect, no-store requests with no identity headers', async () => {
    const seen: [string, RequestInit][] = []
    const outcome = await apiRequest(
      {
        online: () => true,
        now: () => 0,
        fetch: (input, init) => {
          seen.push([input, init])
          return Promise.resolve(json({ ok: true }))
        },
      },
      '/api/devices',
      Schema,
      { method: 'POST', body: { a: 1 } },
    )
    expect(outcome).toEqual({ kind: 'ok', data: { ok: true } })
    const [input, init] = seen[0] ?? ['', {}]
    expect(input).toBe('/api/devices')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      body: '{"a":1}',
    })
    expect(init.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json' })
  })

  it('a network error is retry online and offline offline; an abort is aborted', async () => {
    let online = true
    const deps = {
      online: () => online,
      now: () => 0,
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
    }
    expect((await apiRequest(deps, '/api/me', Schema)).kind).toBe('retry')
    online = false
    expect((await apiRequest(deps, '/api/me', Schema)).kind).toBe('offline')
    const abort = new AbortController()
    abort.abort()
    expect((await apiRequest(deps, '/api/me', Schema, { signal: abort.signal })).kind).toBe(
      'aborted',
    )
  })

  it('a body that fails to arrive is classified like no response, never as invalid data', async () => {
    let online = true
    const broken = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('connection dropped'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const deps = { online: () => online, now: () => 0, fetch: () => Promise.resolve(broken()) }
    expect((await apiRequest(deps, '/api/me', Schema)).kind).toBe('retry')
    online = false
    expect((await apiRequest(deps, '/api/me', Schema)).kind).toBe('offline')
    const abort = new AbortController()
    const aborting = {
      online: () => true,
      now: () => 0,
      fetch: () => {
        abort.abort()
        return Promise.resolve(broken())
      },
    }
    expect((await apiRequest(aborting, '/api/me', Schema, { signal: abort.signal })).kind).toBe(
      'aborted',
    )
  })

  it('a 401 is sign-in even when its body never arrives', async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError('connection dropped'))
        },
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
    const deps = { online: () => true, now: () => 0, fetch: () => Promise.resolve(response) }
    expect((await apiRequest(deps, '/api/me', Schema)).kind).toBe('auth-required')
  })

  it('times out a request that never answers', async () => {
    const outcome = await apiRequest(
      {
        online: () => true,
        now: () => 0,
        timeoutMs: 10,
        fetch: (_input, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new DOMException('timeout', 'AbortError'))
            })
          }),
      },
      '/api/me',
      Schema,
    )
    expect(outcome.kind).toBe('retry')
  })
})
