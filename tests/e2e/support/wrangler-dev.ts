/**
 * Starts real `wrangler dev` instances for E2E specs (PLAN.md §10.3). Clones a prebuilt D1
 * template prepared by `scripts/build-e2e.ts` when available (falling back to running Wrangler
 * D1 commands directly), and isolates persist dirs, HTTP ports, and inspector ports per worker.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BUILD_FRESH } from './builds.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')
const STATE = join(ROOT, '.e2e', 'wrangler')
export const D1_TEMPLATES_DIR = join(ROOT, '.e2e', 'wrangler-templates')
export const D1_TEMPLATE_READY = '.ready'

const E2E_TEAM_DOMAIN = 'https://alabaster-e2e.cloudflareaccess.com'
const E2E_AUD = 'e2'.repeat(32)

export interface WranglerDevOptions {
  readonly name: string
  readonly env: 'production' | 'preview'
  readonly assets: string
  readonly vars?: Readonly<Record<string, string>>
  /** Extra local-only seed files applied after seed-local.sql (A3: seed-content.sql). */
  readonly seeds?: readonly string[]
}

export interface WranglerDev {
  readonly origin: string
  readonly persist: string
  stop(): Promise<void>
}

export function d1TemplateDir(
  env: WranglerDevOptions['env'],
  seeds: readonly string[] = [],
): string {
  const digest = createHash('sha256')
    .update(env)
    .update('\0')
    .update(seeds.join('\0'))
    .digest('hex')
    .slice(0, 12)
  return join(D1_TEMPLATES_DIR, `${env}-${digest}`)
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  delete env.CLOUDFLARE_ENV
  return env
}

function envFlag(env: WranglerDevOptions['env']): string {
  return env === 'preview' ? '--env=preview' : '--env='
}

function run(args: readonly string[]): void {
  const result = spawnSync(WRANGLER, args, { cwd: ROOT, encoding: 'utf8', env: childEnv() })
  if (result.status !== 0) throw new Error(`wrangler ${args.join(' ')} failed:\n${result.stderr}`)
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port)
        else reject(new Error('no port'))
      })
    })
  })
}

async function killChildGroup(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve()
    })
  })
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    return
  }
  await exited
}

async function waitUntilServing(
  origin: string,
  child: ChildProcess,
  log: () => string,
): Promise<void> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited early:\n${log()}`)
    try {
      await fetch(`${origin}/api/me`)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error(`wrangler dev did not start:\n${log()}`)
}

function preparePersistDir(options: WranglerDevOptions): string {
  const persist = join(STATE, `${options.name}-${process.pid}-${randomUUID().slice(0, 8)}`)
  rmSync(persist, { recursive: true, force: true })
  const seeds = options.seeds ?? []
  const template = d1TemplateDir(options.env, seeds)
  if (existsSync(join(template, D1_TEMPLATE_READY))) {
    cpSync(template, persist, { recursive: true })
    rmSync(join(persist, D1_TEMPLATE_READY), { force: true })
    return persist
  }
  mkdirSync(persist, { recursive: true })
  const env = envFlag(options.env)
  run(['d1', 'migrations', 'apply', 'DB', '--local', env, '--persist-to', persist])
  run([
    'd1',
    'execute',
    'DB',
    '--local',
    env,
    '--persist-to',
    persist,
    '--file',
    'tests/fixtures/d1/seed-local.sql',
  ])
  for (const seed of seeds) {
    run(['d1', 'execute', 'DB', '--local', env, '--persist-to', persist, '--file', seed])
  }
  return persist
}

export async function startWranglerDev(options: WranglerDevOptions): Promise<WranglerDev> {
  const fresh = options.assets === BUILD_FRESH.dir
  if (fresh && (options.env !== 'production' || options.seeds?.length))
    throw new Error('Fresh E2E requires an empty library')
  const persist = preparePersistDir(options)
  const env = envFlag(options.env)
  if (fresh) {
    run([
      'd1',
      'execute',
      'DB',
      '--local',
      env,
      '--persist-to',
      persist,
      '--file',
      'tests/fixtures/d1/fresh-local.sql',
    ])
  }
  const vars = { ACCESS_TEAM_DOMAIN: E2E_TEAM_DOMAIN, ACCESS_AUD: E2E_AUD, ...options.vars }
  const maxAttempts = 3

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const port = await freePort()
    let inspectorPort = await freePort()
    while (inspectorPort === port) inspectorPort = await freePort()

    const args = [
      'dev',
      ...(fresh ? ['src/server/fresh.ts'] : []),
      '--local',
      env,
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspectorPort),
      '--persist-to',
      persist,
      '--assets',
      options.assets,
      '--show-interactive-dev-session=false',
      '--live-reload=false',
      '--log-level',
      'warn',
      ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
    ]
    const child = spawn(WRANGLER, args, {
      cwd: ROOT,
      env: childEnv(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))

    const origin = `http://127.0.0.1:${String(port)}`
    try {
      await waitUntilServing(origin, child, () => output)
      return {
        origin,
        persist,
        async stop() {
          await killChildGroup(child)
          rmSync(persist, { recursive: true, force: true })
        },
      }
    } catch (error) {
      await killChildGroup(child)
      const portConflict = /EADDRINUSE|address already in use|port.*in use/i.test(output)
      if (!portConflict || attempt === maxAttempts) {
        rmSync(persist, { recursive: true, force: true })
        throw error
      }
    }
  }
  rmSync(persist, { recursive: true, force: true })
  throw new Error('wrangler dev failed to bind a free port')
}
