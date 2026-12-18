/**
 * Builds the E2E production builds (A, B, and C — or A only for WebKit), the isolated fresh build and
 * prepares reusable local Wrangler D1 templates concurrently so every E2E spec clones a ready
 * D1 database in milliseconds instead of re-running `wrangler d1` CLI commands.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { BUILD_A, BUILD_FRESH, E2E_BUILDS, type E2eBuild } from '../tests/e2e/support/builds.ts'
import {
  D1_TEMPLATE_READY,
  D1_TEMPLATES_DIR,
  d1TemplateDir,
  type WranglerDevOptions,
} from '../tests/e2e/support/wrangler-dev.ts'

const onlyA = process.argv.includes('--only-a')
const WRANGLER = join(process.cwd(), 'node_modules', '.bin', 'wrangler')

function runAsync(
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  quiet = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env, WRANGLER_SEND_METRICS: 'false' }
    delete childEnv.CLOUDFLARE_ENV
    const child = spawn(command, args, {
      stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env: childEnv,
      shell: process.platform === 'win32',
    })
    let output = ''
    if (quiet) {
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
    }
    child.once('error', reject)
    child.once('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `build-e2e: ${command} ${args.join(' ')} failed (${String(code)})${output ? `\n${output}` : ''}`,
          ),
        )
      } else {
        resolve()
      }
    })
  })
}

async function buildVariant(build: E2eBuild): Promise<void> {
  const outDir = relative(process.cwd(), build.dir)
  const env = { BUILD_ID: build.id, OUT_DIR: outDir }
  const mode = build.name === 'fresh' ? ['--mode', 'fresh-e2e'] : []
  await runAsync(
    'pnpm',
    ['exec', 'vite', 'build', ...mode, '--logLevel', 'warn', '--bypass-lock'],
    env,
  )
  await runAsync('node', ['scripts/verify-build.ts', outDir], env)
}

interface D1TemplateSpec {
  readonly env: WranglerDevOptions['env']
  readonly seeds: readonly string[]
}

async function buildD1Template(spec: D1TemplateSpec): Promise<void> {
  const persist = d1TemplateDir(spec.env, spec.seeds)
  rmSync(persist, { recursive: true, force: true })
  mkdirSync(persist, { recursive: true })
  const envFlag = spec.env === 'preview' ? '--env=preview' : '--env='
  await runAsync(
    WRANGLER,
    ['d1', 'migrations', 'apply', 'DB', '--local', envFlag, '--persist-to', persist],
    {},
    true,
  )
  await runAsync(
    WRANGLER,
    [
      'd1',
      'execute',
      'DB',
      '--local',
      envFlag,
      '--persist-to',
      persist,
      '--file',
      'tests/fixtures/d1/seed-local.sql',
    ],
    {},
    true,
  )
  for (const seed of spec.seeds) {
    await runAsync(
      WRANGLER,
      ['d1', 'execute', 'DB', '--local', envFlag, '--persist-to', persist, '--file', seed],
      {},
      true,
    )
  }
  writeFileSync(join(persist, D1_TEMPLATE_READY), 'ok\n')
}

const builds = onlyA ? [BUILD_A] : E2E_BUILDS
const templates: readonly D1TemplateSpec[] = onlyA
  ? [{ env: 'production', seeds: ['tests/fixtures/d1/seed-content.sql'] }]
  : [
      { env: 'production', seeds: [] },
      { env: 'production', seeds: ['tests/fixtures/d1/seed-content.sql'] },
      { env: 'preview', seeds: [] },
    ]

mkdirSync(D1_TEMPLATES_DIR, { recursive: true })

await Promise.all([
  ...[...builds, BUILD_FRESH].map((build) => buildVariant(build)),
  ...templates.map((spec) => buildD1Template(spec)),
])
