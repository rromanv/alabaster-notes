/**
 * Request-origin rules (PLAN.md §5.4, §6, §17 B5, B11). Pure functions over the method, the
 * request URL and the headers, so they are unit-testable without a Worker.
 */

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

function hasAnyFetchMetadata(headers: Headers): boolean {
  for (const name of headers.keys()) if (name.startsWith('sec-fetch-')) return true
  return false
}

function sameOrigin(origin: string, url: URL): boolean {
  return origin === url.origin
}

/**
 * Cross-site guard for unsafe methods. Anything other than GET, HEAD and OPTIONS must carry
 * `Sec-Fetch-Site: same-origin` (and a matching `Origin` when one is sent), or, without
 * Fetch Metadata, a matching `Origin`.
 */
export function isCrossSiteBlocked(method: string, url: URL, headers: Headers): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false
  const site = headers.get('Sec-Fetch-Site')
  const origin = headers.get('Origin')
  if (site !== null) {
    if (site !== 'same-origin') return true
    return origin !== null && !sameOrigin(origin, url)
  }
  return origin === null || !sameOrigin(origin, url)
}

/**
 * Whether this request may write the one-time identity link (PLAN.md §5.4 step 3). Only
 * `GET /api/me` calls this. Allowed:
 * - the app's own requests (`Sec-Fetch-Site: same-origin`, including `fetch` with `cors`/`empty`);
 * - typed URLs and bookmarks (`none`);
 * - top-level navigations from any site (`navigate` + `document`), which covers the redirect
 *   back from Access sign-in (owner decision (b); the only GET that may write, §17 B11);
 * - non-browser clients that send no `Sec-Fetch-*` header at all and no `Origin`.
 * A present `Origin` must always match.
 */
export function mayLink(method: string, url: URL, headers: Headers): boolean {
  if (method.toUpperCase() !== 'GET') return false
  const origin = headers.get('Origin')
  if (origin !== null && !sameOrigin(origin, url)) return false

  const site = headers.get('Sec-Fetch-Site')
  const mode = headers.get('Sec-Fetch-Mode')
  const dest = headers.get('Sec-Fetch-Dest')
  // The non-browser fallback needs no Fetch Metadata at all: partial metadata is refused.
  if (site === null) return origin === null && !hasAnyFetchMetadata(headers)

  switch (site) {
    case 'same-origin':
    case 'none':
      return true
    case 'same-site':
    case 'cross-site':
      return mode === 'navigate' && dest === 'document'
    default:
      return false
  }
}

/**
 * A top-level browser navigation to this URL (A3 PLAN.md §3.4, §15 C2): `navigate` + `document`,
 * with no `Origin` or a matching one. Only `GET /api/me` uses it, to send the browser back to the
 * app instead of showing JSON.
 */
export function isDocumentNavigation(method: string, url: URL, headers: Headers): boolean {
  if (method.toUpperCase() !== 'GET') return false
  const origin = headers.get('Origin')
  if (origin !== null && !sameOrigin(origin, url)) return false
  return (
    headers.get('Sec-Fetch-Mode') === 'navigate' && headers.get('Sec-Fetch-Dest') === 'document'
  )
}
