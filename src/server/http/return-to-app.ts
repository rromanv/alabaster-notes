import type { ErrorCode } from '../../shared/errors'
import { applyApiHeaders } from './headers'
import { isDocumentNavigation } from './same-origin'

/** The only path `/api/me` navigations return to: fixed, so it can never be an open redirect. */
export const APP_RETURN_PATH = '/library'

const SIGN_IN_RETURN = '/api/me'

/** Whether a request is a browser navigation to `/api/me` that should return to the app. */
export function returnsToApp(request: Request): boolean {
  const url = new URL(request.url)
  return (
    url.pathname === SIGN_IN_RETURN && isDocumentNavigation(request.method, url, request.headers)
  )
}

/**
 * Whether an error on such a navigation returns to the app too (A3 PLAN.md §15 C2): every code
 * except a cross-site refusal. The app then calls `/api/me` itself and shows the calm line.
 */
export function errorReturnsToApp(code: ErrorCode): boolean {
  return code !== 'CROSS_SITE_REQUEST'
}

export function returnToApp(): Response {
  const headers = new Headers({ Location: APP_RETURN_PATH })
  applyApiHeaders(headers)
  return new Response(null, { status: 303, headers })
}
