import { ERRORS, type ErrorCode, type ErrorEnvelope } from '../../shared/errors'
import { applyApiHeaders } from './headers'

/** Seconds clients should wait before retrying a 503 (PLAN.md §5.3, §6). */
export const RETRY_AFTER_SECONDS = 30

const RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  'RATE_LIMITED',
  'AUTH_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
])

/** A failure with a stable code. Thrown anywhere; answered by the app's error handler. */
export class ApiError extends Error {
  readonly code: ErrorCode
  /** Log-only detail code (for example `IDENTITY_CONFLICT`); never sent to the client. */
  readonly logCode: string | undefined

  constructor(code: ErrorCode, logCode?: string) {
    super(code)
    this.name = 'ApiError'
    this.code = code
    this.logCode = logCode
  }
}

export function errorResponse(code: ErrorCode): Response {
  const { status, message } = ERRORS[code]
  const body: ErrorEnvelope = { error: { code, message } }
  const headers = new Headers()
  applyApiHeaders(headers)
  if (RETRYABLE.has(code)) headers.set('Retry-After', String(RETRY_AFTER_SECONDS))
  return new Response(JSON.stringify(body), { status, headers })
}
