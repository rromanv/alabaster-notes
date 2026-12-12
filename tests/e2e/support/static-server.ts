import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { extname, join, normalize, sep } from 'node:path'

import { STATIC_HEADERS } from '../../../scripts/csp.ts'
import { RESERVED } from '../../../src/client/sw/reserved.ts'

/**
 * A static server that mimics Cloudflare static assets (PLAN.md §12 E2E; G1 AM5/Opus Minor 5):
 * - `/index.html` answers 307 → `/`;
 * - SPA fallback for navigations, except RESERVED paths, which always get a
 *   distinct response (`/api/*` a signed-out 401 envelope, `/cdn-cgi/*` a fixture) and
 *   are logged;
 * - correct media types and `STATIC_HEADERS` (including CSP on scripts/workers);
 * - `Cache-Control: no-cache` on `/`, `sw.js` and the manifest;
 * - `Vary: Accept` on every file response, so offline tests prove the worker's
 *   lookups ignore request headers;
 * - per-path fault injection.
 */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
}

export const SIGNED_OUT_API = '{"error":{"code":"AUTH_REQUIRED","message":"Sign-in required."}}'

const NO_CACHE = new Set(['/', '/index.html', '/sw.js', '/manifest.webmanifest'])

export type FaultHandler = (
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
) => boolean | Promise<boolean>

export interface LoggedRequest {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly navigate: boolean
}

function mediaType(pathname: string): string {
  return (
    MEDIA_TYPES[extname(pathname === '/' ? '/index.html' : pathname)] ?? 'application/octet-stream'
  )
}

function sendBody(
  response: ServerResponse,
  status: number,
  pathname: string,
  body: Buffer | string,
  extra: Record<string, string> = {},
): void {
  response.writeHead(status, {
    ...STATIC_HEADERS,
    'content-type': mediaType(pathname),
    'cache-control': NO_CACHE.has(pathname)
      ? 'no-cache'
      : pathname.startsWith('/assets/') || pathname.startsWith('/ocr/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    vary: 'Accept',
    ...extra,
  })
  response.end(body)
}

export class StaticServer {
  readonly log: LoggedRequest[] = []
  #root: string
  readonly #fileRoots = new Map<string, string>()
  readonly #faults = new Map<string, FaultHandler>()
  readonly #sockets = new Set<Socket>()
  #server: Server | null = null
  #port = 0

  private constructor(root: string) {
    this.#root = root
  }

  static async start(root: string): Promise<StaticServer> {
    const server = new StaticServer(root)
    await server.start()
    return server
  }

  get origin(): string {
    return `http://127.0.0.1:${this.#port}`
  }

  get root(): string {
    return this.#root
  }

  /** Switches the deployment (for example A → B). */
  setRoot(root: string): void {
    this.#root = root
  }

  /** Serves one path from another build's directory (null restores the current root). */
  serveFileFrom(pathname: string, root: string | null): void {
    if (root === null) this.#fileRoots.delete(pathname)
    else this.#fileRoots.set(pathname, root)
  }

  fault(pathname: string, handler: FaultHandler | null): void {
    if (handler === null) this.#faults.delete(pathname)
    else this.#faults.set(pathname, handler)
  }

  clearFaults(): void {
    this.#faults.clear()
  }

  reservedRequests(): LoggedRequest[] {
    return this.log.filter((entry) => RESERVED.test(new URL(entry.path, this.origin).pathname))
  }

  /** Reads a file of the current deployment (or of an explicit build directory). */
  async readFile(pathname: string, root = this.#root): Promise<Buffer> {
    const file = this.#resolve(root, pathname === '/' ? '/index.html' : pathname)
    if (file === null) throw new Error(`Refusing to read ${pathname}`)
    return readFile(file)
  }

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        response.writeHead(500)
        response.end(String(error))
      })
    })
    server.on('connection', (socket: Socket) => {
      this.#sockets.add(socket)
      socket.on('close', () => this.#sockets.delete(socket))
    })
    await new Promise<void>((resolve) => {
      server.listen(this.#port, '127.0.0.1', () => {
        resolve()
      })
    })
    const address = server.address()
    if (address !== null && typeof address === 'object') this.#port = address.port
    this.#server = server
  }

  /** Stops listening and drops open connections, so the browser truly cannot reach it. */
  async stop(): Promise<void> {
    const server = this.#server
    this.#server = null
    if (server === null) return
    for (const socket of this.#sockets) socket.destroy()
    this.#sockets.clear()
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
  }

  #resolve(root: string, pathname: string): string | null {
    const relativePath = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '')
    const file = join(root, relativePath)
    return file.startsWith(root + sep) ? file : null
  }

  async #readOptional(root: string, pathname: string): Promise<Buffer | null> {
    const file = this.#resolve(root, pathname)
    if (file === null) return null
    return readFile(file).catch(() => null)
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.origin)
    const navigate = request.headers['sec-fetch-mode'] === 'navigate'
    const record = (): void => {
      this.log.push({
        method: request.method ?? 'GET',
        path: `${url.pathname}${url.search}`,
        status: response.statusCode,
        navigate,
      })
    }
    response.on('finish', record)

    const fault = this.#faults.get(url.pathname)
    if (fault !== undefined && (await fault(request, url, response))) return

    // `/api/*` answers like a signed-out API (A3 PLAN.md §15 C7): the A3 app calls `/api/me`
    // at launch, and a fixed 401 envelope keeps these specs about the shell, not sign-in.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      response.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(SIGNED_OUT_API)
      return
    }
    if (RESERVED.test(url.pathname)) {
      response.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      })
      response.end('{"fixture":"reserved"}')
      return
    }

    if (url.pathname === '/index.html') {
      response.writeHead(307, { location: '/' })
      response.end()
      return
    }

    const root = this.#fileRoots.get(url.pathname) ?? this.#root
    const filePath = url.pathname === '/' ? '/index.html' : url.pathname
    const body = filePath.endsWith('/') ? null : await this.#readOptional(root, filePath)
    if (body !== null) {
      sendBody(response, 200, url.pathname, body)
      return
    }

    const accept = request.headers.accept ?? ''
    if (navigate || accept.includes('text/html')) {
      const shell = await this.#readOptional(this.#fileRoots.get('/') ?? this.#root, '/index.html')
      if (shell !== null) {
        sendBody(response, 200, '/', shell)
        return
      }
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('Not found')
  }
}

/** A fault that answers a path with a 307 to the same pathname plus `?r=1`. */
export function redirectOnce(): FaultHandler {
  return (_request, url, response) => {
    if (url.searchParams.has('r')) return false
    response.writeHead(307, { location: `${url.pathname}?r=1` })
    response.end()
    return true
  }
}

/**
 * A fault that serves different bytes with a 200 and the right media type.
 * Extension-less paths (navigations) are served as HTML.
 */
export function substitute(body: Buffer | string): FaultHandler {
  return (_request, url, response) => {
    const asPath = extname(url.pathname) === '' ? '/' : url.pathname
    sendBody(response, 200, asPath, body)
    return true
  }
}
