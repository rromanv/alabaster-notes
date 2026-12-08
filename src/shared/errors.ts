import { z } from 'zod'

/**
 * Stable API error codes and their HTTP statuses (PLAN.md §6). Messages are plain English for
 * logs and developers; the client maps codes to COPY.md strings and never shows them raw.
 */
export const ERRORS = {
  AUTH_REQUIRED: { status: 401, message: 'Sign-in required.' },
  ACCESS_DENIED: { status: 403, message: 'This account does not have access.' },
  CROSS_SITE_REQUEST: { status: 403, message: 'This request must come from the app itself.' },
  VALIDATION_FAILED: { status: 400, message: 'The request is not valid.' },
  NOT_FOUND: { status: 404, message: 'Not found.' },
  LIBRARY_NOT_FOUND: { status: 404, message: 'Library not found.' },
  CONFLICT: { status: 409, message: 'A newer version exists on the server.' },
  SNAPSHOT_EXPIRED: {
    status: 410,
    message: 'The library changed while its snapshot was read. Start again.',
  },
  CURSOR_EXPIRED: {
    status: 410,
    message: 'Sync history expired. A full refresh is required.',
  },
  UNPROCESSABLE_ENTITY: {
    status: 422,
    message: 'The submitted data could not be processed.',
  },
  RATE_LIMITED: {
    status: 429,
    message: 'Too many requests. Try again shortly.',
  },
  AUTH_UNAVAILABLE: {
    status: 503,
    message: 'Sign-in cannot be checked right now. Try again shortly.',
  },
  SERVICE_UNAVAILABLE: { status: 503, message: 'The service is unavailable. Try again shortly.' },
  SERVER_MISCONFIGURED: { status: 500, message: 'The server is not set up correctly.' },
  INTERNAL_ERROR: { status: 500, message: 'Something went wrong.' },
} as const satisfies Record<string, { status: number; message: string }>

export type ErrorCode = keyof typeof ERRORS

export const ERROR_CODES = Object.keys(ERRORS) as [ErrorCode, ...ErrorCode[]]

export const ErrorEnvelopeSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum(ERROR_CODES),
    message: z.string().min(1),
  }),
})

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>
