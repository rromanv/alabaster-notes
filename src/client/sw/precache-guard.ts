/**
 * Precache response guard (PLAN.md §7.3). Applied by the install and by every
 * repair. On top of it, the integrity hash makes the browser reject any body that
 * differs from the build.
 */
export interface GuardableResponse {
  readonly status: number
  readonly type: string
  readonly redirected: boolean
  readonly url: string
  readonly headers: { get(name: string): string | null }
}

export type GuardVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string }

const MEDIA_TYPES: Readonly<Record<string, readonly string[]>> = {
  '.html': ['text/html'],
  '.js': ['text/javascript', 'application/javascript'],
  '.mjs': ['text/javascript', 'application/javascript'],
  '.css': ['text/css'],
  '.svg': ['image/svg+xml'],
  '.png': ['image/png'],
  '.ico': ['image/x-icon', 'image/vnd.microsoft.icon'],
  '.webmanifest': ['application/manifest+json'],
  '.woff2': ['font/woff2'],
  '.wasm': ['application/wasm'],
  '.gz': ['application/gzip', 'application/x-gzip', 'application/octet-stream'],
}

/** Allowed media types for a pathname, or null for an unknown extension. */
export function allowedMediaTypes(pathname: string): readonly string[] | null {
  if (pathname.endsWith('/')) return MEDIA_TYPES['.html'] ?? null
  const name = pathname.slice(pathname.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return MEDIA_TYPES[name.slice(dot).toLowerCase()] ?? null
}

function reject(reason: string): GuardVerdict {
  return { ok: false, reason }
}

export function checkPrecacheResponse(
  requestUrl: string,
  response: GuardableResponse,
  origin: string,
): GuardVerdict {
  if (response.status !== 200) return reject(`status ${response.status}`)
  if (response.type !== 'basic') return reject(`response type ${response.type}`)
  if (response.redirected) return reject('redirected')

  const requested = new URL(requestUrl)
  let final: URL
  try {
    final = new URL(response.url)
  } catch {
    return reject('no final URL')
  }
  if (requested.origin !== origin || final.origin !== origin) return reject('cross-origin')
  if (final.pathname !== requested.pathname) return reject('final URL mismatch')

  const allowed = allowedMediaTypes(requested.pathname)
  if (allowed === null) return reject('unknown extension')
  const mediaType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  if (mediaType === undefined || !allowed.includes(mediaType)) {
    return reject(`media type ${mediaType ?? 'missing'}`)
  }
  return { ok: true }
}
