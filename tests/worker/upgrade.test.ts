import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { ROOT } from './support/paths'
import { checkUpgrade, seedCoverage, type MigrationFile } from './support/upgrade'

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

const next = (sql: string): MigrationFile => ({ name: '0001_next.sql', sql })

describe('committed migrations keep every seeded value (PLAN.md §4)', () => {
  it('every committed migration has an upgrade seed for the schema it builds', () => {
    const seeds = readdirSync(SEEDS_DIR).filter((file) => file.endsWith('.sql'))
    expect(seeds.sort()).toEqual(committed.map((file) => file.name))
  })

  it.concurrent(
    'the seed for the latest committed migration fills every table and column',
    async () => {
      const latest = committed.at(-1)
      if (latest === undefined) throw new Error('no migrations')
      expect(await seedCoverage(committed, seedFor(latest.name))).toEqual([])
    },
  )

  it.concurrent.each(committed.slice(1).map((file, index) => [file.name, index + 1] as const))(
    '%s keeps every value seeded on the schema before it',
    async (_name, index) => {
      const previous = committed.slice(0, index)
      const migration = committed[index]
      const seed = previous.at(-1)
      if (migration === undefined || seed === undefined) throw new Error('no migration')
      expect(await checkUpgrade(previous, migration, seedFor(seed.name))).toEqual({
        applied: true,
        problems: [],
      })
    },
  )
})

// The static guard's verdict on each migration here is in deploy-config.test.ts, on the same SQL.
describe('the data check catches what the static guard is for (PLAN.md §4)', () => {
  it.concurrent('a drizzle-kit rebuild keeps every row, value and tombstone', async () => {
    expect(await checkUpgrade([INIT], next(REBUILD), INIT_SEED)).toEqual({
      applied: true,
      problems: [],
    })
  })

  it.concurrent('a removal marked as reviewed is exempt from the comparison', async () => {
    const sql =
      '-- reviewed-removal: libraries.updated_at\nALTER TABLE `libraries` DROP COLUMN `updated_at`;'
    expect(await checkUpgrade([INIT], next(sql), INIT_SEED)).toEqual({
      applied: true,
      problems: [],
    })
  })

  const omitDeletedAt = (sql: string) =>
    sql
      .replace(/"deleted_at", |, "deleted_at"/g, '')
      .replace('`deleted_at` integer,\n', '')
      .replace(/\nCREATE INDEX[^\n]*\n?$/, '')

  // Lost rows and changed values: every branch of the comparison. The NUMERIC rebuild is the
  // typed-value test below; the ON CONFLICT rebuilds lose rows like a missing copy.
  it.concurrent.each<[string, string]>([
    [
      'a rebuild without its copy (Round 3)',
      REBUILD.replace(/^INSERT INTO `__new_libraries`.*$/m, ''),
    ],
    [
      'a rebuild that drops deleted_at and adds it back (Round 4)',
      `${omitDeletedAt(REBUILD)}\n--> statement-breakpoint\nALTER TABLE \`libraries\` ADD \`deleted_at\` integer;`,
    ],
  ])('%s: the data check sees the loss', async (_name, sql) => {
    const result = await checkUpgrade([INIT], next(sql), INIT_SEED)
    expect(result.applied).toBe(true)
    expect(result.problems).toContainEqual(expect.stringMatching(/libraries/))
  })

  it.concurrent(
    'compares values with their types, so text "42" becoming the integer 42 is a change',
    async () => {
      // Only the storage type changes here, so a text-only comparison would miss it.
      const seed = [
        "INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('a1', 'n@example.test', 'active', 0, 0);",
        "INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('b1', 'a1', '42', 0, 0, 1);",
        "INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES ('c1', 'a1', 'https://a.cloudflareaccess.com', 's', 'n@example.test', 0);",
      ].join('\n')
      const sql = REBUILD.replace('`name` text NOT NULL,', '`name` numeric NOT NULL,')
      expect((await checkUpgrade([INIT], next(sql), seed)).problems).toEqual([
        expect.stringMatching(/1 libraries row\(s\) lost or changed/),
      ])
    },
  )

  it.concurrent(
    'a parent rebuild that cascades into a child named in another case (Round 5)',
    async () => {
      const child: MigrationFile = {
        name: '0001_notes.sql',
        sql: 'CREATE TABLE `notes` (`id` text PRIMARY KEY NOT NULL, `library_id` text NOT NULL, FOREIGN KEY (`library_id`) REFERENCES `LIBRARIES`(`id`) ON DELETE cascade);',
      }
      const seed = `${INIT_SEED}INSERT INTO notes (id, library_id) VALUES ('n1', 'b0000000-0000-4000-8000-000000000001'), ('n2', 'b0000000-0000-4000-8000-000000000002');\n`
      const rebuild = { name: '0002_next.sql', sql: REBUILD }
      const result = await checkUpgrade([INIT, child], rebuild, seed)
      expect(result.problems).toContainEqual(
        expect.stringMatching(/notes had 2 rows and now has 0/),
      )
    },
  )

  it.concurrent(
    'a users rebuild the guard accepts is refused by D1 on seeded data, so CI fails',
    async () => {
      // Children reference users with RESTRICT; D1 enforces it at DROP TABLE and rolls back.
      const sql = [
        'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
        "CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `email` text NOT NULL, `status` text DEFAULT 'active' NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `nickname` text);--> statement-breakpoint",
        'INSERT INTO `__new_users`("id", "email", "status", "created_at", "updated_at") SELECT "id", "email", "status", "created_at", "updated_at" FROM `users`;--> statement-breakpoint',
        'DROP TABLE `users`;--> statement-breakpoint',
        'ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint',
        'PRAGMA foreign_keys=ON;',
      ].join('\n')
      const result = await checkUpgrade([INIT], next(sql), INIT_SEED)
      expect(result.applied).toBe(false)
      // D1's own reason, not Wrangler's wrapper line.
      expect(result.problems).toEqual([
        expect.stringMatching(/does not apply to the seeded data: .*FOREIGN KEY constraint failed/),
      ])
    },
  )

  // Round 6.
  const resetUpdatedAt = (marker: string) =>
    `${marker}\n${REBUILD.replace(/"updated_at", /g, '')
      .replace('`updated_at` integer NOT NULL,\n', '')
      .replace(
        /\nCREATE INDEX[^\n]*\n?$/,
        '',
      )}\n--> statement-breakpoint\nALTER TABLE \`libraries\` ADD \`updated_at\` integer DEFAULT 0 NOT NULL;\n--> statement-breakpoint\nCREATE INDEX \`libraries_owner_deleted_idx\` ON \`libraries\` (\`owner_user_id\`,\`deleted_at\`);`

  // A reset with marker-like text in a comment, string or after a non-breaking space exempts
  // nothing: the guard and this check read markers the same way (reviewedMarkers).
  it.concurrent('a reset with a real marker is exempt from the check', async () => {
    const sql = resetUpdatedAt('-- reviewed-removal: libraries.updated_at')
    expect(await checkUpgrade([INIT], next(sql), INIT_SEED)).toEqual({
      applied: true,
      problems: [],
    })
  })

  it.concurrent('a reviewed change lets values change, not a column disappear', async () => {
    const sql =
      '-- reviewed-change: libraries.updated_at\nALTER TABLE `libraries` DROP COLUMN `updated_at`;'
    expect((await checkUpgrade([INIT], next(sql), INIT_SEED)).problems).toEqual([
      'column libraries.updated_at is gone',
    ])
  })

  it.concurrent(
    'reports a seed that leaves a table empty or a column NULL everywhere',
    async () => {
      const partial = INIT_SEED.split('\n')
        .filter((line) => !line.startsWith('INSERT INTO user_identities'))
        .map((line) =>
          line.startsWith('INSERT INTO libraries')
            ? line.replace(/, (?:3|9007199254740991|0|-1)\);$/, ', NULL);')
            : line,
        )
        .join('\n')
      const result = await checkUpgrade([INIT], next(REBUILD), partial)
      expect(result.problems).toContain('the seed leaves user_identities empty')
      expect(result.problems).toContain('the seed leaves libraries.deleted_at NULL in every row')
    },
  )

  it.concurrent('sees a table whose name only looks like an internal one (acfx)', async () => {
    const create: MigrationFile = {
      name: '0001_acfx.sql',
      sql: 'CREATE TABLE `acfx` (`id` text PRIMARY KEY NOT NULL);',
    }
    const seed = `${INIT_SEED}INSERT INTO acfx (id) VALUES ('kept');\n`
    const drop = { name: '0002_next.sql', sql: '-- reviewed-removal: acfx\nDROP TABLE `acfx`;' }
    const unmarked = { name: '0002_next.sql', sql: 'DROP TABLE `acfx`;' }
    const [reviewed, unreviewed] = await Promise.all([
      checkUpgrade([INIT, create], drop, seed),
      checkUpgrade([INIT, create], unmarked, seed),
    ])
    expect(reviewed.problems).toEqual([])
    expect(unreviewed.problems).toEqual(['table acfx is gone'])
  })

  it.concurrent(
    'an AUTOINCREMENT rebuild that would reuse IDs: the sequence drop is seen',
    async () => {
      const create: MigrationFile = {
        name: '0001_events.sql',
        sql: 'CREATE TABLE `events` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `kind` text NOT NULL);',
      }
      // ID 3 was issued and then deleted: the sequence (3) is above the highest remaining ID (2).
      const seed = `${INIT_SEED}INSERT INTO events (id, kind) VALUES (1, 'a'), (2, 'b'), (3, 'c');\nDELETE FROM events WHERE id = 3;\n`
      const rebuild: MigrationFile = {
        name: '0002_next.sql',
        sql: [
          'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
          'CREATE TABLE `__new_events` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `kind` text NOT NULL, `note` text);--> statement-breakpoint',
          'INSERT INTO `__new_events`("id", "kind") SELECT "id", "kind" FROM `events`;--> statement-breakpoint',
          'DROP TABLE `events`;--> statement-breakpoint',
          'ALTER TABLE `__new_events` RENAME TO `events`;--> statement-breakpoint',
          'PRAGMA foreign_keys=ON;',
        ].join('\n'),
      }
      expect((await checkUpgrade([INIT, create], rebuild, seed)).problems).toContainEqual(
        expect.stringMatching(/sqlite_sequence row\(s\) lost or changed/),
      )
    },
  )

  it.concurrent('a rebuild that copies its rows twice: the duplicates are seen', async () => {
    const copy = /^INSERT INTO `__new_libraries`.*$/m.exec(REBUILD)?.[0] ?? ''
    // Without a primary key on the copy, every row lands twice.
    const sql = REBUILD.replace('`id` text PRIMARY KEY NOT NULL,', '`id` text NOT NULL,').replace(
      copy,
      `${copy}\n${copy}`,
    )
    expect((await checkUpgrade([INIT], next(sql), INIT_SEED)).problems).toContainEqual(
      'libraries had 8 rows and now has 16',
    )
  })

  it.concurrent('compares stored generated columns too', async () => {
    const create: MigrationFile = {
      name: '0001_g.sql',
      sql: 'CREATE TABLE `g` (`id` text PRIMARY KEY NOT NULL, `a` integer NOT NULL, `b` integer GENERATED ALWAYS AS (`a` * 2) STORED);',
    }
    const seed = `${INIT_SEED}INSERT INTO g (id, a) VALUES ('g1', 5);\n`
    const rebuild: MigrationFile = {
      name: '0002_next.sql',
      sql: [
        'CREATE TABLE `__new_g` (`id` text PRIMARY KEY NOT NULL, `a` integer NOT NULL, `b` integer GENERATED ALWAYS AS (`a` * 3) STORED);--> statement-breakpoint',
        'INSERT INTO `__new_g`("id", "a") SELECT "id", "a" FROM `g`;--> statement-breakpoint',
        'DROP TABLE `g`;--> statement-breakpoint',
        'ALTER TABLE `__new_g` RENAME TO `g`;',
      ].join('\n'),
    }
    expect((await checkUpgrade([INIT, create], rebuild, seed)).problems).toEqual([
      expect.stringMatching(/1 g row\(s\) lost or changed/),
    ])
  })
})
