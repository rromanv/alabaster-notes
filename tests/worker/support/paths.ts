import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
export const TEST_ROOT = join(ROOT, '.wrangler', 'test')
export const BUILD_DIR = join(TEST_ROOT, 'build')
export const BUNDLE = join(BUILD_DIR, 'index.js')
export const BOOTSTRAP_BUILD_DIR = join(TEST_ROOT, 'bootstrap-build')
export const EMPTY_ASSETS_DIR = join(TEST_ROOT, 'assets')
export const INSTANCES_DIR = join(TEST_ROOT, 'instances')
export const TEMPLATE_DIRS = {
  production: join(TEST_ROOT, 'd1-production'),
  preview: join(TEST_ROOT, 'd1-preview'),
} as const

export type Environment = keyof typeof TEMPLATE_DIRS

/** Child-process env with CLOUDFLARE_ENV cleared, so `--env` alone picks the target (§17 B1). */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.CLOUDFLARE_ENV
  return env
}

export interface WranglerResult {
  readonly stdout: string
  readonly stderr: string
}

/** Runs the pinned Wrangler CLI from the repo root and throws on failure. */
export function wrangler(args: readonly string[]): WranglerResult {
  const result = spawnSync(join(ROOT, 'node_modules', '.bin', 'wrangler'), args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...cleanEnv(), WRANGLER_SEND_METRICS: 'false' },
  })
  if (result.status !== 0) {
    throw new Error(`wrangler ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

interface WranglerJson {
  compatibility_date: string
  vars: Record<string, string>
  d1_databases: { database_id: string }[]
  env: { preview: { vars: Record<string, string>; d1_databases: { database_id: string }[] } }
}

const config = JSON.parse(readFileSync(join(ROOT, 'wrangler.json'), 'utf8')) as WranglerJson

export const COMPATIBILITY_DATE = config.compatibility_date

/** The committed vars and D1 database_id for an environment, exactly as wrangler.json has them. */
export function environmentConfig(environment: Environment): {
  vars: Record<string, string>
  databaseId: string
} {
  const block = environment === 'preview' ? config.env.preview : config
  const databaseId = block.d1_databases[0]?.database_id
  if (databaseId === undefined)
    throw new Error(`wrangler.json has no D1 database for ${environment}`)
  return { vars: { ...block.vars }, databaseId }
}

export const MIGRATION_FILES = JSON.parse(
  readFileSync(join(ROOT, 'tests/fixtures/d1/migration-hashes.json'), 'utf8'),
) as Record<string, string>
