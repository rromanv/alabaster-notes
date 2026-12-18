import { spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
/** Each test run gets its own directory here, so overlapping runs cannot clobber each other. */
export const RUNS_DIR = join(ROOT, '.wrangler', 'test')

export type Environment = 'production' | 'preview'

export interface RunPaths {
  readonly root: string
  readonly buildDir: string
  readonly bundle: string
  readonly freshBundle: string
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
    freshBundle: join(root, 'fresh', 'fresh.js'),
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

/** Async Wrangler CLI runner for concurrent setup and independent migration checks. */
export function wranglerAsync(args: readonly string[]): Promise<WranglerResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(join(ROOT, 'node_modules', '.bin', 'wrangler'), args, {
      cwd: ROOT,
      env: { ...cleanEnv(), WRANGLER_SEND_METRICS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`wrangler ${args.join(' ')} failed:\n${stdout}\n${stderr}`))
      } else {
        resolvePromise({ stdout, stderr })
      }
    })
  })
}

/** Locates Wrangler's local Miniflare D1 SQLite file containing `d1_migrations`. */
export function localD1SqlitePath(persistDir: string): string {
  const d1Dir = join(persistDir, 'v3', 'd1', 'miniflare-D1DatabaseObject')
  const matches: string[] = []
  for (const file of readdirSync(d1Dir)) {
    if (!file.endsWith('.sqlite')) continue
    const candidate = join(d1Dir, file)
    const db = new DatabaseSync(candidate)
    try {
      const row = db
        .prepare(
          "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'",
        )
        .get() as { ok?: number } | undefined
      if (row?.ok === 1) matches.push(candidate)
    } finally {
      db.close()
    }
  }
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(
      `Expected 1 D1 database with d1_migrations in ${d1Dir}, found ${matches.length}`,
    )
  }
  return matches[0]
}

/** Opens the local D1 SQLite file directly via `node:sqlite`, runs `fn`, and closes cleanly. */
export function withLocalD1<T>(persistDir: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(localD1SqlitePath(persistDir))
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

/** Runs a read-only SQL query against a Wrangler-persisted local D1 database. */
export function queryLocalD1<T>(persistDir: string, sql: string): T[] {
  return withLocalD1(persistDir, (db) => db.prepare(sql).all() as T[])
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
