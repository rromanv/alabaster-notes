import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http'
import type { Socket } from 'node:net'

/**
 * A stand-in for Cloudflare Access in front of a real `wrangler dev` (A3 PLAN.md §9.4). Every
 * request — page, service worker, `/api/*` — goes through it, so it sees what Access would see.
 *
 * - signed in as `<subject>`: forwards to the Worker and adds `X-Test-Identity` itself (the app
 *   never sends it); strips any client-sent identity header; rewrites `Host`, and a same-origin
 *   `Origin`, to the upstream origin as Cloudflare's edge would present them;
 * - signed out: `302` to a separate loopback "Access login" origin;
 * - html: a same-origin `200 text/html` sign-in page;
 * - block: `403 text/html`;
 * - outage: `503 text/html` with `Retry-After: 1`.
 */
export type Mode =
  | { readonly kind: 'signed-in'; readonly subject: string }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'html' }
  | { readonly kind: 'block' }
  | { readonly kind: 'outage' }

export const signedIn = (subject: string): Mode => ({ kind: 'signed-in', subject })
export const SIGNED_OUT: Mode = { kind: 'signed-out' }
export const HTML_PAGE: Mode = { kind: 'html' }
export const BLOCK: Mode = { kind: 'block' }
export const OUTAGE: Mode = { kind: 'outage' }

export interface ProxyEntry {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly mode: Mode['kind']
  /** `Sec-Fetch-Dest`, so service-worker fetches can be told apart from page loads. */
  readonly dest: string
  readonly at: number
}

export interface Override {
  readonly match: (path: string) => boolean
  readonly mode: Mode
}

/** A one-shot (or repeating) answer for matching requests, checked before the mode. */
export interface Fault {
  readonly match: (path: string) => boolean
  readonly respond: () => { status: number; headers: Record<string, string>; body: string }
  remaining: number
}

const IDENTITY_HEADERS = [
  'x-test-identity',
  'cf-access-jwt-assertion',
  'cf-access-authenticated-user-email',
]

const LOGIN_PAGE = '<!doctype html><title>Access login</title><h1>Access login</h1>'

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address !== 'object') throw new Error('no port')
  return address.port
}

function trackSockets(server: Server): Set<Socket> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  return sockets
}

async function close(server: Server, sockets: Set<Socket>): Promise<void> {
  for (const socket of sockets) socket.destroy()
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve()
    })
  })
}

export class AccessProxy {
  readonly log: ProxyEntry[] = []
  mode: Mode = signedIn('alice')
  overrides: Override[] = []
  faults: Fault[] = []
  /** Holds matching requests until `release()`; used to watch progress deterministically. */
  #held: { match: (path: string) => boolean; waiters: (() => void)[] } | null = null

  readonly #upstream: URL
  readonly #proxy: Server
  readonly #login: Server
  readonly #proxySockets: Set<Socket>
  readonly #loginSockets: Set<Socket>
  #port = 0
  #loginPort = 0
  #running = false

  private constructor(upstream: string) {
    this.#upstream = new URL(upstream)
    this.#proxy = createServer((request, response) => {
      void this.#handle(request, response)
    })
    this.#login = createServer((_request, response) => {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(LOGIN_PAGE)
    })
    this.#proxySockets = trackSockets(this.#proxy)
    this.#loginSockets = trackSockets(this.#login)
  }

  static async start(upstream: string): Promise<AccessProxy> {
    const proxy = new AccessProxy(upstream)
    proxy.#port = await listen(proxy.#proxy)
    proxy.#loginPort = await listen(proxy.#login)
    proxy.#running = true
    return proxy
  }

  get origin(): string {
    return `http://127.0.0.1:${String(this.#port)}`
  }

  /** A different origin (another port), like `<team>.cloudflareaccess.com`. */
  get loginOrigin(): string {
    return `http://127.0.0.1:${String(this.#loginPort)}`
  }

  /** Requests whose path matches, optionally with a given status. */
  requests(match: (path: string) => boolean, status?: number): ProxyEntry[] {
    return this.log.filter(
      (entry) => match(entry.path) && (status === undefined || entry.status === status),
    )
  }

  hold(match: (path: string) => boolean): void {
    this.#held = { match, waiters: [] }
  }

  release(): void {
    const held = this.#held
    this.#held = null
    for (const resume of held?.waiters ?? []) resume()
  }

  /** Answers the next `times` matching requests with `respond()`. */
  fault(match: (path: string) => boolean, respond: Fault['respond'], times = 1): void {
    this.faults.push({ match, respond, remaining: times })
  }

  async stop(): Promise<void> {
    if (!this.#running) return
    this.#running = false
    this.release()
    await close(this.#proxy, this.#proxySockets)
    await close(this.#login, this.#loginSockets)
  }

  #modeFor(path: string): Mode {
    return this.overrides.find((override) => override.match(path))?.mode ?? this.mode
  }

  async #handle(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
  ): Promise<void> {
    const path = request.url ?? '/'
    const method = request.method ?? 'GET'
    const mode = this.#modeFor(path)
    const dest = request.headers['sec-fetch-dest'] ?? ''
    const record = (status: number) => {
      this.log.push({ method, path, status, mode: mode.kind, dest, at: Date.now() })
    }

    const held = this.#held
    if (held?.match(path) === true) {
      await new Promise<void>((resolve) => held.waiters.push(resolve))
    }

    const fault = this.faults.find((entry) => entry.remaining > 0 && entry.match(path))
    if (fault !== undefined) {
      fault.remaining -= 1
      const { status, headers, body } = fault.respond()
      response.writeHead(status, headers)
      response.end(body)
      record(status)
      return
    }

    // Cloudflare Access logout endpoint (C2 AUTH-06): clears the session without touching local data.
    if (path === '/cdn-cgi/access/logout' || path.startsWith('/cdn-cgi/access/logout?')) {
      this.mode = SIGNED_OUT
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end('<!doctype html><title>Access logout</title><h1>Signed out</h1>')
      record(200)
      return
    }

    switch (mode.kind) {
      case 'signed-out': {
        const target = `${this.loginOrigin}/cdn-cgi/access/login?redirect_url=${encodeURIComponent(path)}`
        response.writeHead(302, { location: target, 'cache-control': 'no-store' })
        response.end()
        record(302)
        return
      }
      case 'html':
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end(LOGIN_PAGE)
        record(200)
        return
      case 'block':
        response.writeHead(403, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end('<!doctype html><title>Blocked</title><p>You do not have access.</p>')
        record(403)
        return
      case 'outage':
        response.writeHead(503, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'retry-after': '1',
        })
        response.end(
          '<!doctype html><title>Error 1102</title><p>Worker exceeded resource limits.</p>',
        )
        record(503)
        return
      case 'signed-in':
        await this.#forward(request, response, mode.subject, record)
        return
    }
  }

  #forward(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    subject: string,
    record: (status: number) => void,
  ): Promise<void> {
    const headers: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || IDENTITY_HEADERS.includes(name)) continue
      headers[name] = value
    }
    headers.host = this.#upstream.host
    if (headers.origin === this.origin) headers.origin = this.#upstream.origin
    headers['x-test-identity'] = subject

    return new Promise((resolve) => {
      const upstream = httpRequest(
        new URL(request.url ?? '/', this.#upstream),
        { method: request.method ?? 'GET', headers },
        (incoming) => {
          const status = incoming.statusCode ?? 502
          response.writeHead(status, incoming.headers)
          incoming.pipe(response)
          incoming.on('end', () => {
            record(status)
            resolve()
          })
        },
      )
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502)
        response.end()
        record(502)
        resolve()
      })
      request.pipe(upstream)
    })
  }
}

export const isApi = (path: string): boolean => path === '/api' || path.startsWith('/api/')
export const isSnapshot = (path: string): boolean => path.startsWith('/api/sync/snapshot')
export const isLaterSnapshotPage = (path: string): boolean =>
  isSnapshot(path) && path.includes('after=')

/** Our JSON error envelope, as the Worker would send it. */
export function envelopeResponse(
  code: string,
  status: number,
  headers: Record<string, string> = {},
): ReturnType<Fault['respond']> {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
    body: JSON.stringify({ error: { code, message: code } }),
  }
}
