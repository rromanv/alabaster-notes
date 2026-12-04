import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkMigrationSql, createSchemaDatabase } from '../../scripts/check-deploy-config'
import { ROOT } from './support/paths'
import { checkUpgrade, type MigrationFile } from './support/upgrade'

/**
 * Upgrades, not just clean installs (PLAN.md §4, PRD §6.3). The static guard refuses SQL that
 * could remove data; this suite applies migrations with the Wrangler CLI to seeded databases and
 * requires every existing value to survive, whatever the SQL looks like.
 */
const MIGRATIONS_DIR = join(ROOT, 'drizzle')
const SEEDS_DIR = join(ROOT, 'tests/fixtures/d1/upgrade-seed')

const committed: MigrationFile[] = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), 'utf8') }))

function seedFor(migration: string): string {
  return readFileSync(join(SEEDS_DIR, migration), 'utf8')
}

const INIT = committed[0] ?? { name: '0000_init.sql', sql: '' }
const INIT_SEED = seedFor(INIT.name)
const REBUILD = readFileSync(join(ROOT, 'tests/fixtures/d1/rebuild-libraries.sql'), 'utf8')

/** The static guard's verdict on `next` after `previous`. */
function guard(previous: readonly MigrationFile[], next: MigrationFile): string[] {
  const schema = createSchemaDatabase()
  const out = [...previous, next].flatMap((file) => checkMigrationSql(file.name, file.sql, schema))
  schema.close()
  return out
}

const next = (sql: string): MigrationFile => ({ name: '0001_next.sql', sql })

describe('committed migrations keep every seeded value (PLAN.md §4)', () => {
  it('every committed migration has an upgrade seed for the schema it builds', () => {
    const seeds = readdirSync(SEEDS_DIR).filter((file) => file.endsWith('.sql'))
    expect(seeds.sort()).toEqual(committed.map((file) => file.name))
  })

  it.each(committed.slice(1).map((file, index) => [file.name, index + 1] as const))(
    '%s keeps every value seeded on the schema before it',
    (_name, index) => {
      const previous = committed.slice(0, index)
      const migration = committed[index]
      const seed = previous.at(-1)
      if (migration === undefined || seed === undefined) throw new Error('no migration')
      expect(checkUpgrade(previous, migration, seedFor(seed.name))).toEqual({
        applied: true,
        problems: [],
      })
    },
  )
})

describe('the data check catches what the static guard is for (PLAN.md §4)', () => {
  it('a drizzle-kit rebuild keeps every row, value and tombstone', () => {
    expect(guard([INIT], next(REBUILD))).toEqual([])
    expect(checkUpgrade([INIT], next(REBUILD), INIT_SEED)).toEqual({ applied: true, problems: [] })
  })

  it('a removal marked as reviewed is exempt from the comparison', () => {
    const sql =
      '-- reviewed-removal: libraries.updated_at\nALTER TABLE `libraries` DROP COLUMN `updated_at`;'
    expect(guard([INIT], next(sql))).toEqual([])
    expect(checkUpgrade([INIT], next(sql), INIT_SEED)).toEqual({ applied: true, problems: [] })
  })

  const omitDeletedAt = (sql: string) =>
    sql
      .replace(/"deleted_at", |, "deleted_at"/g, '')
      .replace('`deleted_at` integer,\n', '')
      .replace(/\nCREATE INDEX[^\n]*\n?$/, '')

  it.each<[string, string, RegExp]>([
    [
      'a rebuild without its copy (Round 3)',
      REBUILD.replace(/^INSERT INTO `__new_libraries`.*$/m, ''),
      /DROP TABLE libraries would erase its rows/,
    ],
    [
      'a rebuild that drops deleted_at and adds it back (Round 4)',
      `${omitDeletedAt(REBUILD)}\n--> statement-breakpoint\nALTER TABLE \`libraries\` ADD \`deleted_at\` integer;`,
      /does not copy deleted_at/,
    ],
    [
      'an ON CONFLICT IGNORE column added before the copy (Round 5)',
      REBUILD.replace('`deleted_at` integer,\n', '').replace(
        /^INSERT INTO/m,
        'ALTER TABLE `__new_libraries` ADD `deleted_at` integer NOT NULL ON CONFLICT IGNORE DEFAULT 0;--> statement-breakpoint\nINSERT INTO',
      ),
      /ON CONFLICT clauses are not allowed/,
    ],
    [
      'an ON CONFLICT clause split by a comment (Round 5)',
      REBUILD.replace(
        '`deleted_at` integer,',
        '`deleted_at` integer NOT NULL ON/**/CONFLICT IGNORE,',
      ),
      /ON CONFLICT clauses are not allowed/,
    ],
    [
      'a rebuild that turns name into a NUMERIC column (Round 5)',
      REBUILD.replace('`name` text NOT NULL,', '`name` numeric NOT NULL,'),
      /changes name from TEXT to NUMERIC affinity/,
    ],
  ])('%s: refused by the guard, and the data check sees the loss', (_name, sql, refusal) => {
    expect(guard([INIT], next(sql))).toContainEqual(expect.stringMatching(refusal))
    const result = checkUpgrade([INIT], next(sql), INIT_SEED)
    expect(result.applied).toBe(true)
    expect(result.problems).toContainEqual(expect.stringMatching(/libraries/))
  })

  it('compares values with their types, so text "42" becoming the integer 42 is a change', () => {
    // Only the storage type changes here, so a text-only comparison would miss it.
    const seed = [
      "INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('a1', 'n@example.test', 'active', 0, 0);",
      "INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at) VALUES ('b1', 'a1', '42', 0, 0);",
    ].join('\n')
    const sql = REBUILD.replace('`name` text NOT NULL,', '`name` numeric NOT NULL,')
    expect(checkUpgrade([INIT], next(sql), seed).problems).toEqual([
      expect.stringMatching(/1 libraries row\(s\) lost or changed/),
    ])
  })

  it('a parent rebuild that cascades into a child named in another case (Round 5)', () => {
    const child: MigrationFile = {
      name: '0001_notes.sql',
      sql: 'CREATE TABLE `notes` (`id` text PRIMARY KEY NOT NULL, `library_id` text NOT NULL, FOREIGN KEY (`library_id`) REFERENCES `LIBRARIES`(`id`) ON DELETE cascade);',
    }
    const seed = `${INIT_SEED}INSERT INTO notes (id, library_id) VALUES ('n1', 'b0000000-0000-4000-8000-000000000001'), ('n2', 'b0000000-0000-4000-8000-000000000002');\n`
    const rebuild = { name: '0002_next.sql', sql: REBUILD }
    expect(guard([INIT, child], rebuild)).toContainEqual(
      expect.stringMatching(/DROP TABLE libraries would cascade into notes/),
    )
    const result = checkUpgrade([INIT, child], rebuild, seed)
    expect(result.problems).toContainEqual(expect.stringMatching(/notes had 2 rows and now has 0/))
  })

  it('a users rebuild the guard accepts is refused by D1 on seeded data, so CI fails', () => {
    // Children reference users with RESTRICT; D1 enforces it at DROP TABLE and rolls back.
    const sql = [
      'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
      "CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `email` text NOT NULL, `status` text DEFAULT 'active' NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `nickname` text);--> statement-breakpoint",
      'INSERT INTO `__new_users`("id", "email", "status", "created_at", "updated_at") SELECT "id", "email", "status", "created_at", "updated_at" FROM `users`;--> statement-breakpoint',
      'DROP TABLE `users`;--> statement-breakpoint',
      'ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint',
      'PRAGMA foreign_keys=ON;',
    ].join('\n')
    expect(guard([INIT], next(sql))).toEqual([])
    const result = checkUpgrade([INIT], next(sql), INIT_SEED)
    expect(result.applied).toBe(false)
    expect(result.problems).toEqual([expect.stringMatching(/does not apply to the seeded data/)])
  })
})
