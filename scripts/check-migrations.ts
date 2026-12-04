/**
 * Migration drift check (PLAN.md §10.1, §17). Runs the pinned drizzle-kit `generate` against a
 * copy of the committed migrations in a gitignored scratch directory inside the repo, so
 * drizzle-kit and drizzle-orm resolve from the project's node_modules. Passes only on an
 * explicit no-change result: drizzle-kit can print an error and still exit 0.
 *
 * Usage: node scripts/check-migrations.ts
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const NO_CHANGES = 'No schema changes, nothing to migrate'

export interface DriftOptions {
  readonly root: string
  /** Schema source to compare; defaults to the committed src/server/db/schema.ts. */
  readonly schemaSource?: string
  /** Lets tests corrupt the copied migration metadata before generating. */
  readonly prepare?: (scratchMigrations: string) => void
}

export interface DriftResult {
  readonly ok: boolean
  readonly output: string
  readonly changedFiles: readonly string[]
}

function snapshot(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files.set(relative(dir, path), createHash('sha256').update(readFileSync(path)).digest('hex'))
  }
  return files
}

export function checkMigrationDrift(options: DriftOptions): DriftResult {
  const scratch = join(options.root, '.wrangler', 'drift', randomUUID())
  const migrations = join(scratch, 'drizzle')
  mkdirSync(scratch, { recursive: true })
  try {
    cpSync(join(options.root, 'drizzle'), migrations, { recursive: true })
    writeFileSync(
      join(scratch, 'schema.ts'),
      options.schemaSource ?? readFileSync(join(options.root, 'src/server/db/schema.ts'), 'utf8'),
    )
    options.prepare?.(migrations)
    const before = snapshot(migrations)

    const result = spawnSync(
      join(options.root, 'node_modules', '.bin', 'drizzle-kit'),
      ['generate', '--dialect', 'sqlite', '--schema', './schema.ts', '--out', './drizzle'],
      {
        cwd: scratch,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, CI: '1' },
      },
    )
    const output = `${result.stdout}${result.stderr}`
    const after = snapshot(migrations)
    const changedFiles = [...new Set([...before.keys(), ...after.keys()])].filter(
      (file) => before.get(file) !== after.get(file),
    )
    const ok = result.status === 0 && output.includes(NO_CHANGES) && changedFiles.length === 0
    return { ok, output, changedFiles }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const result = checkMigrationDrift({ root })
  if (!result.ok) {
    process.stderr.write(
      `check-migrations: the schema and committed migrations differ, or drizzle-kit failed.\n` +
        `Changed files: ${result.changedFiles.join(', ') || 'none'}\n${result.output}\n`,
    )
    process.exit(1)
  }
  process.stdout.write('check-migrations: OK (no schema changes)\n')
}
