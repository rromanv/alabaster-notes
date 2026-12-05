/**
 * Starts real `wrangler dev` instances for the API E2E spec (PLAN.md §10.3). Each instance gets
 * its own persist directory, migrated and seeded with the Wrangler CLI for the same `--env`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')
const STATE = join(ROOT, '.e2e', 'wrangler')

export const TEST_TEAM_DOMAIN = 'https://alabaster-e2e.cloudflareaccess.com'
export const TEST_AUD = 'e2'.repeat(32)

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
  stop(): Promise<void>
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
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error(`wrangler dev did not start:\n${log()}`)
}

export async function startWranglerDev(options: WranglerDevOptions): Promise<WranglerDev> {
  const persist = join(STATE, options.name)
  rmSync(persist, { recursive: true, force: true })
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
  for (const seed of options.seeds ?? []) {
    run(['d1', 'execute', 'DB', '--local', env, '--persist-to', persist, '--file', seed])
  }

  const port = await freePort()
  const vars = { ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN, ACCESS_AUD: TEST_AUD, ...options.vars }
  const args = [
    'dev',
    '--local',
    env,
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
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
  await waitUntilServing(origin, child, () => output)

  return {
    origin,
    async stop() {
      if (child.pid !== undefined && child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        process.kill(-child.pid, 'SIGTERM')
        await exited
      }
      rmSync(persist, { recursive: true, force: true })
    },
  }
}
