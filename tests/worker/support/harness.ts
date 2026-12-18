import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'

import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

import { COMPATIBILITY_DATE, environmentConfig, MIGRATION_FILES, type Environment } from './paths'
import { currentRun } from './run'
import { TEST_AUD, TEST_CERTS_URL, TEST_TEAM_DOMAIN } from './tokens'

export type CertsReply = () => Response | Promise<Response>

/** Miniflare's Node-side D1 proxy for the Worker's DB binding. */
export type TestDb = Awaited<ReturnType<Miniflare['getD1Database']>>

export const REMOTE_ORIGIN = 'https://alabaster-notes.example.workers.dev'
export const LOCAL_ORIGIN = 'http://localhost'

export interface WorkerOptions {
  readonly environment: Environment
  readonly fresh?: boolean
  /** Overrides on top of the environment's committed vars (tests only change Access values and mock flags). */
  readonly vars?: Record<string, string>
  readonly certs: CertsReply
}

export interface TestWorker {
  readonly db: TestDb
  fetch(url: string, init?: RequestInit): Promise<Response>
  setCerts(reply: CertsReply): void
  /** Number of requests to the Access certs URL. */
  certsFetches(): number
  /** Any other outbound request the Worker attempted (must stay empty). */
  readonly unexpectedOutbound: string[]
  dispose(): Promise<void>
}

/** Test Access values for each environment, plus the committed vars for everything else. */
export function testVars(
  environment: Environment,
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    ...environmentConfig(environment).vars,
    ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    ACCESS_AUD: environment === 'preview' ? TEST_AUD.preview : TEST_AUD.production,
    ...overrides,
  }
}

/**
 * Sends a request to Miniflare's own listener with a raw HTTP client. Miniflare's dispatchFetch
 * goes through undici, which rewrites `Sec-Fetch-Mode` to `cors`; browsers' Fetch Metadata must
 * reach the Worker unchanged (§5.4). `MF-Original-URL` is how Miniflare carries the URL the
 * Worker sees (dispatchFetch sets the same header).
 */
async function rawFetch(listener: URL, target: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(target)
  const headers = new Headers(init.headers)
  headers.set('MF-Original-URL', url.href)
  const body = typeof init.body === 'string' ? init.body : undefined
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      new URL(`${url.pathname}${url.search}`, listener).href,
      { method: init.method ?? 'GET', headers: Object.fromEntries(headers) },
      (incoming) => {
        const chunks: Buffer[] = []
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
        incoming.on('end', () => {
          const responseHeaders = new Headers()
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value === undefined) continue
            for (const item of Array.isArray(value) ? value : [value])
              responseHeaders.append(name, item)
          }
          const status = incoming.statusCode ?? 0
          const noBody = init.method === 'HEAD' || status === 204 || status === 304
          resolve(
            new Response(noBody ? null : Buffer.concat(chunks), {
              status,
              headers: responseHeaders,
            }),
          )
        })
        incoming.on('error', reject)
      },
    )
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

export async function startWorker(options: WorkerOptions): Promise<TestWorker> {
  const { databaseId } = environmentConfig(options.environment)
  const run = currentRun()
  const dir = join(run.instancesDir, randomUUID())
  mkdirSync(run.instancesDir, { recursive: true })
  if (options.fresh && options.environment !== 'production')
    throw new Error('No fresh preview fixture')
  cpSync(options.fresh ? join(run.root, 'fresh-db') : run.templateDirs[options.environment], dir, {
    recursive: true,
  })

  let certs = options.certs
  let certsCount = 0
  const unexpectedOutbound: string[] = []

  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      workers: [
        {
          name: 'alabaster-notes-test',
          modules: true,
          scriptPath: options.fresh ? run.freshBundle : run.bundle,
          compatibilityDate: COMPATIBILITY_DATE,
          bindings: testVars(options.environment, options.vars),
          d1Databases: { DB: databaseId },
          outboundService: async (request: Request) => {
            const url = new URL(request.url)
            if (`${url.origin}${url.pathname}` === TEST_CERTS_URL) {
              certsCount += 1
              return certs()
            }
            unexpectedOutbound.push(request.url)
            return new Response('unexpected outbound request', { status: 599 })
          },
        },
      ],
    }),
    // Miniflare 5 ignores d1Persist; this is the option that opens Wrangler's local D1 files.
    resourcePersistencePath: join(dir, 'v3'),
  })

  const listener = await mf.ready
  const db = await mf.getD1Database('DB')
  // A silently ignored persistence option would test an empty database: fail loudly instead.
  const ledger = await db
    .prepare('SELECT name FROM d1_migrations ORDER BY id')
    .all<{ name: string }>()
  const applied = ledger.results.map((row) => row.name)
  if (applied.join(',') !== Object.keys(MIGRATION_FILES).sort().join(',')) {
    await mf.dispose()
    throw new Error(
      `The test D1 is not the Wrangler-migrated database (ledger: ${applied.join(',') || 'empty'}).`,
    )
  }
  const seeded = await db.prepare('SELECT count(*) AS n FROM users').first<{ n: number }>()
  if (seeded?.n !== 10) {
    await mf.dispose()
    throw new Error('The test D1 does not hold the seed users.')
  }

  return {
    db,
    fetch: (url, init) => rawFetch(listener, url, init),
    setCerts(reply) {
      certs = reply
    },
    certsFetches: () => certsCount,
    unexpectedOutbound,
    async dispose() {
      await mf.dispose()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Identity rows for a seeded user, by email. */
export async function identityCount(db: TestDb, email: string): Promise<number> {
  const row = await db
    .prepare(
      'SELECT count(*) AS n FROM user_identities i JOIN users u ON u.id = i.user_id WHERE u.email = ?',
    )
    .bind(email)
    .first<{ n: number }>()
  return row?.n ?? 0
}
