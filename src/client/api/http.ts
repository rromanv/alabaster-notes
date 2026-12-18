import type { z } from 'zod'

import { ErrorEnvelopeSchema, type ErrorCode } from '../../shared/errors'
import { canonicalJson, parsePortableJson } from '../../shared/lossless-json'

/**
 * The app's only network calls (A3 PLAN.md §4.1). Same-origin, `redirect: 'manual'` (so an Access
 * sign-in redirect is visible as `opaqueredirect`), `cache: 'no-store'`, never any identity
 * header. Responses are classified by one ordered table and never cached anywhere.
 */
export type ApiOutcome<T> =
  | { readonly kind: 'ok'; readonly data: T }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'retry'; readonly retryAfterMs: number | null }
  | { readonly kind: 'server-error' }
  | { readonly kind: 'auth-required' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'no-library' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'cursor-expired' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'validation' }
  | { readonly kind: 'invalid' }

export type ApiFailure = Exclude<ApiOutcome<unknown>, { kind: 'ok' }>

export interface HttpDeps {
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>
  readonly online: () => boolean
  readonly now: () => number
  readonly timeoutMs?: number
}

export interface RequestOptions {
  readonly portable?: boolean
  readonly method?: 'GET' | 'POST'
  readonly body?: unknown
  readonly signal?: AbortSignal
}

const DEFAULT_TIMEOUT_MS = 20_000

/** Retry-After as a delay in milliseconds: delta-seconds or an HTTP date; null when absent or garbage. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const date = Date.parse(trimmed)
  if (Number.isNaN(date) || !/[a-z]/i.test(trimmed)) return null
  return Math.max(0, date - now)
}

function isJson(response: Pick<Response, 'headers'>): boolean {
  const mediaType = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}

/**
 * The parsed body: a value, or `undefined` when it is not JSON or cannot be parsed. A body that
 * fails to arrive (a dropped connection, the timeout) rejects, so it is classified like a request
 * that produced no response (rules 1–3), never as invalid data.
 */
async function readJson(response: Response, portable = false): Promise<unknown> {
  if (!isJson(response)) return undefined
  if (portable) {
    const reader = response.body?.getReader()
    if (!reader) return undefined
    const bytes = new Uint8Array(512_000)
    let offset = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (offset + chunk.value.length > bytes.length) {
        await reader.cancel()
        return undefined
      }
      bytes.set(chunk.value, offset)
      offset += chunk.value.length
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, offset),
      )
      return parsePortableJson(text, bytes.length)
    } catch {
      return undefined
    }
  }
  const text = await response.text()
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function envelopeCode(body: unknown): ErrorCode | null {
  const parsed = ErrorEnvelopeSchema.safeParse(body)
  return parsed.success ? parsed.data.error.code : null
}

/** Rules 4–15 of A3 PLAN.md §4.1, in order. Status always wins over body shape. */
async function classifyResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
  now: number,
  portable = false,
): Promise<ApiOutcome<T>> {
  const { status } = response
  if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
    return { kind: 'auth-required' }
  }
  if (status === 429 || status === 503) {
    return {
      kind: 'retry',
      retryAfterMs: parseRetryAfter(response.headers.get('Retry-After'), now),
    }
  }
  if (status >= 500) return { kind: 'server-error' }
  if (status >= 200 && status < 300) {
    if (!isJson(response)) return { kind: 'auth-required' }
    const parsed = schema.safeParse(await readJson(response, portable))
    return parsed.success ? { kind: 'ok', data: parsed.data } : { kind: 'invalid' }
  }
  // Status wins over body shape (rule 8): a 401 is sign-in even if its body fails to arrive.
  // The body is still read, so the response is finished rather than left open.
  if (status === 401) {
    await readJson(response).catch(() => undefined)
    return { kind: 'auth-required' }
  }
  const code = envelopeCode(await readJson(response))
  if (status === 403 && code === null) return { kind: 'blocked' }
  switch (code) {
    case 'ACCESS_DENIED':
      return { kind: 'denied' }
    case 'LIBRARY_NOT_FOUND':
      return { kind: 'no-library' }
    case 'SNAPSHOT_EXPIRED':
      return { kind: 'expired' }
    case 'CURSOR_EXPIRED':
      return { kind: 'cursor-expired' }
    case 'CONFLICT':
      return { kind: 'conflict' }
    case 'VALIDATION_FAILED':
    case 'UNPROCESSABLE_ENTITY':
      return { kind: 'validation' }
    default:
      return { kind: 'invalid' }
  }
}

/** Rules 1–3: a request that produced no response. */
function classifyFailure(aborted: boolean, online: boolean): ApiFailure {
  if (aborted) return { kind: 'aborted' }
  return online ? { kind: 'retry', retryAfterMs: null } : { kind: 'offline' }
}

export async function apiRequest<T>(
  deps: HttpDeps,
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<ApiOutcome<T>> {
  const timeout = new AbortController()
  const timer = setTimeout(() => {
    timeout.abort()
  }, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const signals = [timeout.signal, ...(options.signal === undefined ? [] : [options.signal])]
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  try {
    const response = await deps.fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      headers,
      ...(options.body === undefined
        ? {}
        : { body: options.portable ? canonicalJson(options.body) : JSON.stringify(options.body) }),
      signal: AbortSignal.any(signals),
    })
    return await classifyResponse(response, schema, deps.now(), options.portable)
  } catch {
    return classifyFailure(options.signal?.aborted === true, deps.online())
  } finally {
    clearTimeout(timer)
  }
}

/** The browser's own fetch, bound so it is never called with a wrong `this`. */
export function browserHttp(win: Window): HttpDeps {
  return {
    fetch: (input, init) => win.fetch(input, init),
    online: () => win.navigator.onLine,
    now: () => Date.now(),
  }
}
