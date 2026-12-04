import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
/** Each test run gets its own directory here, so overlapping runs cannot clobber each other. */
export const RUNS_DIR = join(ROOT, '.wrangler', 'test')

export type Environment = 'production' | 'preview'

export interface RunPaths {
  readonly root: string
  readonly buildDir: string
  readonly bundle: string
  readonly bootstrapBuildDir: string
  readonly emptyAssetsDir: string
  readonly instancesDir: string
  readonly templateDirs: Readonly<Record<Environment, string>>
}

/** Every directory one test run uses, under its own root. */
export function runPaths(root: string): RunPaths {
  const buildDir = join(root, 'build')
  return {
    root,
    buildDir,
    bundle: join(buildDir, 'index.js'),
    bootstrapBuildDir: join(root, 'bootstrap-build'),
    emptyAssetsDir: join(root, 'assets'),
    instancesDir: join(root, 'instances'),
    templateDirs: { production: join(root, 'd1-production'), preview: join(root, 'd1-preview') },
  }
}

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
