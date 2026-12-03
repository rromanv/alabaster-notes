import { createHash } from 'node:crypto'

/**
 * Responses and an integrity-enforcing fetch for worker unit tests. Real browsers
 * reject a body whose bytes differ from `request.integrity`; this fake does too.
 */
export const ORIGIN = 'https://app.test'

export function sri(body: string): string {
  return `sha384-${createHash('sha384').update(body).digest('base64')}`
}

export interface ResponseShape {
  readonly status?: number
  readonly type?: ResponseType
  readonly redirected?: boolean
  readonly finalUrl?: string
  readonly contentType?: string
  readonly vary?: string
}

/** A Response whose read-only `type`, `url` and `redirected` are set like a browser's. */
export function browserResponse(url: string, body: string, shape: ResponseShape = {}): Response {
  const headers = new Headers()
  if (shape.contentType !== undefined) headers.set('content-type', shape.contentType)
  if (shape.vary !== undefined) headers.set('vary', shape.vary)
  const status = shape.status ?? 200
  const response = new Response(status === 204 ? null : body, { status, headers })
  Object.defineProperties(response, {
    type: { value: shape.type ?? 'basic' },
    url: { value: shape.finalUrl ?? url },
    redirected: { value: shape.redirected ?? false },
  })
  return response
}

export function mediaTypeFor(url: string): string {
  const { pathname } = new URL(url)
  if (pathname.endsWith('/') || pathname.endsWith('.html')) return 'text/html; charset=utf-8'
  if (pathname.endsWith('.js')) return 'text/javascript'
  if (pathname.endsWith('.css')) return 'text/css'
  if (pathname.endsWith('.svg')) return 'image/svg+xml'
  if (pathname.endsWith('.png')) return 'image/png'
  if (pathname.endsWith('.webmanifest')) return 'application/manifest+json'
  return 'application/octet-stream'
}

export interface FakeServer {
  readonly fetch: (request: Request) => Promise<Response>
  /** Every request URL, in order. */
  readonly requests: string[]
  /** The integrity value of every request, in order. */
  readonly integrities: (string | undefined)[]
  /** Replace the body served for a path (for substitution tests). */
  serve(pathname: string, body: string, shape?: ResponseShape): void
  /** Make a path fail at the network level. */
  fail(pathname: string): void
  offline: boolean
}

export function fakeServer(files: Readonly<Record<string, string>>): FakeServer {
  const bodies = new Map<string, { body: string; shape: ResponseShape }>(
    Object.entries(files).map(([path, body]) => [path, { body, shape: {} }]),
  )
  const failing = new Set<string>()
  const requests: string[] = []
  const integrities: (string | undefined)[] = []
  const server: FakeServer = {
    requests,
    integrities,
    offline: false,
    serve(pathname, body, shape = {}) {
      bodies.set(pathname, { body, shape })
    },
    fail(pathname) {
      failing.add(pathname)
    },
    fetch(request: Request): Promise<Response> {
      requests.push(request.url)
      const integrity = request.integrity === '' ? undefined : request.integrity
      integrities.push(integrity)
      const { pathname } = new URL(request.url)
      if (server.offline || failing.has(pathname)) {
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      const file = bodies.get(pathname)
      if (file === undefined) {
        return Promise.resolve(browserResponse(request.url, 'not found', { status: 404 }))
      }
      if (integrity !== undefined && integrity !== sri(file.body)) {
        return Promise.reject(new TypeError('Failed to fetch: integrity mismatch'))
      }
      return Promise.resolve(
        browserResponse(request.url, file.body, {
          contentType: mediaTypeFor(request.url),
          ...file.shape,
        }),
      )
    },
  }
  return server
}
