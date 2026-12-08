/**
 * The HTTP status each error code must use, written out independently of src/shared/errors.ts
 * (PLAN.md §6, AGENTS.md "HTTP Error Envelope"), so a changed status cannot pass by matching
 * itself.
 */
export const EXPECTED_STATUS = {
  AUTH_REQUIRED: 401,
  ACCESS_DENIED: 403,
  CROSS_SITE_REQUEST: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  LIBRARY_NOT_FOUND: 404,
  CONFLICT: 409,
  SNAPSHOT_EXPIRED: 410,
  CURSOR_EXPIRED: 410,
  UNPROCESSABLE_ENTITY: 422,
  RATE_LIMITED: 429,
  AUTH_UNAVAILABLE: 503,
  SERVICE_UNAVAILABLE: 503,
  SERVER_MISCONFIGURED: 500,
  INTERNAL_ERROR: 500,
} as const
