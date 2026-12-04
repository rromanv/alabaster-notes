import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { checkMigrationSql, createSchemaDatabase } from '../../scripts/check-deploy-config'
import { COMPATIBILITY_DATE, ROOT, wrangler } from './support/paths'
import { currentRun } from './support/run'

/**
 * Upgrades, not just clean installs (PLAN.md §4, PRD §6.3): a database seeded on the committed
 * schema keeps every library row and tombstone through a drizzle-kit table rebuild, applied by
 * the Wrangler CLI exactly as `d1 migrations apply` would on a remote database.
 */
const INIT = readFileSync(join(ROOT, 'drizzle/0000_init.sql'), 'utf8')
const REBUILD = readFileSync(join(ROOT, 'tests/fixtures/d1/rebuild-libraries.sql'), 'utf8')
const COPYLESS = REBUILD.replace(/^INSERT INTO `__new_libraries`.*$/m, '')
/** Round 4: leave deleted_at out of the rebuild, then add it back empty afterwards. */
const OMIT_AND_READD =
  REBUILD.replace(/"deleted_at", |, "deleted_at"/g, '')
    .replace('`deleted_at` integer,\n', '')
    .replace(/\nCREATE INDEX[^\n]*\n?$/, '') +
  '\n--> statement-breakpoint\nALTER TABLE `libraries` ADD `deleted_at` integer;' +
  '\n--> statement-breakpoint\nCREATE INDEX `libraries_owner_deleted_idx` ON `libraries` (`owner_user_id`,`deleted_at`);'
const SEED = join(ROOT, 'tests/fixtures/d1/seed-local.sql')

interface Library {
  id: string
  owner_user_id: string
  name: string
  deleted_at: number | null
}

const dirs: string[] = []

/** A throwaway Wrangler project whose only migration so far is the committed 0000_init.sql. */
function project(): { dir: string; run: (args: string[]) => string } {
  const dir = join(currentRun().instancesDir, `upgrade-${randomUUID()}`)
  dirs.push(dir)
  mkdirSync(join(dir, 'migrations'), { recursive: true })
  copyFileSync(join(ROOT, 'drizzle/0000_init.sql'), join(dir, 'migrations/0000_init.sql'))
  writeFileSync(
    join(dir, 'wrangler.json'),
    JSON.stringify({
      name: 'upgrade-test',
      compatibility_date: COMPATIBILITY_DATE,
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'upgrade-test',
          database_id: randomUUID(),
          migrations_dir: 'migrations',
        },
      ],
    }),
  )
  const base = ['-c', join(dir, 'wrangler.json'), '--local', '--persist-to', join(dir, 'd1')]
  return {
    dir,
    run: (args) => wrangler(['d1', ...args, ...base]).stdout,
  }
}

function libraries(run: (args: string[]) => string): Library[] {
  const out = run([
    'execute',
    'DB',
    '--json',
    '--command',
    'SELECT id, owner_user_id, name, deleted_at FROM libraries ORDER BY id',
  ])
  return (JSON.parse(out) as { results: Library[] }[])[0]?.results ?? []
}

/** Builds 0000_init, seeds it, adds `next` as 0001, applies it, and returns rows before/after. */
function upgrade(next: string): { before: Library[]; after: Library[] } {
  const { dir, run } = project()
  run(['migrations', 'apply', 'DB'])
  run(['execute', 'DB', '--file', SEED])
  const before = libraries(run)
  writeFileSync(join(dir, 'migrations/0001_rebuild_libraries.sql'), next)
  run(['migrations', 'apply', 'DB'])
  return { before, after: libraries(run) }
}

function guard(next: string): string[] {
  const schema = createSchemaDatabase()
  const out = [
    ...checkMigrationSql('0000_init.sql', INIT, schema),
    ...checkMigrationSql('0001_rebuild_libraries.sql', next, schema),
  ]
  schema.close()
  return out
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe('upgrading a seeded database (PLAN.md §4)', () => {
  it('a drizzle-kit rebuild passes the guard and keeps every library and tombstone', () => {
    expect(guard(REBUILD)).toEqual([])
    const { before, after } = upgrade(REBUILD)
    expect(before.length).toBeGreaterThan(0)
    expect(before.some((library) => library.deleted_at !== null)).toBe(true)
    expect(after).toEqual(before)
  })

  it('the same rebuild without its copy is refused by the guard, and would erase the rows', () => {
    expect(guard(COPYLESS)).toContainEqual(
      expect.stringMatching(/DROP TABLE libraries would erase its rows/),
    )
    // What the guard prevents: Wrangler applies it without complaint and every row is gone.
    const { before, after } = upgrade(COPYLESS)
    expect(before.length).toBeGreaterThan(0)
    expect(after).toEqual([])
  })

  it('a rebuild that drops deleted_at and adds it back is refused, and would revive tombstones', () => {
    expect(guard(OMIT_AND_READD)).toEqual([
      expect.stringMatching(/the rebuild of libraries does not copy deleted_at/),
    ])
    // What the guard prevents: every row survives, but every tombstone is gone (PRD §6.3).
    const { before, after } = upgrade(OMIT_AND_READD)
    expect(after.map((library) => library.id)).toEqual(before.map((library) => library.id))
    expect(before.filter((library) => library.deleted_at !== null)).not.toEqual([])
    expect(after.filter((library) => library.deleted_at !== null)).toEqual([])
  })
})
