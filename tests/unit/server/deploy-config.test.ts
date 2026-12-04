import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  checkDeployConfig,
  checkMigrationSql,
  createSchemaDatabase,
  DEFAULT_PATHS,
  normalizeStatement,
} from '../../../scripts/check-deploy-config'

type Json = Record<string, unknown>

const root = DEFAULT_PATHS.root

/**
 * The reviewed placeholder state (empty Access values, placeholder database IDs, workers_dev
 * off), fixed here so the mutation tests keep testing the same thing after the owner's config
 * pull request fills in real values (§12 step 8). Only the first test reads the committed files.
 */
const BASELINE_APP: Json = {
  name: 'alabaster-notes',
  main: 'src/server/index.ts',
  compatibility_date: '2026-11-29',
  workers_dev: false,
  preview_urls: false,
  observability: { enabled: false },
  assets: {
    directory: './dist',
    not_found_handling: 'single-page-application',
    run_worker_first: ['/api', '/api/*', '/cdn-cgi', '/cdn-cgi/*'],
  },
  vars: { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' },
  d1_databases: [
    {
      binding: 'DB',
      database_name: 'alabaster-notes',
      database_id: '00000000-0000-0000-0000-000000000000',
      migrations_dir: 'drizzle',
    },
  ],
  env: {
    preview: {
      name: 'alabaster-notes-preview',
      workers_dev: false,
      preview_urls: false,
      vars: { ENVIRONMENT: 'preview', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'alabaster-notes-preview',
          database_id: '00000000-0000-0000-0000-000000000001',
          migrations_dir: 'drizzle',
        },
      ],
    },
  },
}
const BASELINE_BOOTSTRAP: Json = {
  name: 'alabaster-notes',
  main: '../src/server/bootstrap/index.ts',
  compatibility_date: '2026-11-29',
  workers_dev: true,
  preview_urls: false,
  observability: { enabled: false },
  env: { preview: { name: 'alabaster-notes-preview' } },
}

const TEAM = 'https://alabaster.cloudflareaccess.com'
const AUD_A = 'a'.repeat(64)
const AUD_B = 'b'.repeat(64)

function clone(value: Json): Json {
  return structuredClone(value)
}

function preview(config: Json): Json {
  return (config.env as Json).preview as Json
}

/**
 * Writes the mutated configs next to the committed ones (so relative `main` and
 * `assets.directory` resolve the same way), checks them, and removes them.
 */
function check(app: Json = BASELINE_APP, bootstrap: Json = BASELINE_BOOTSTRAP): string[] {
  const id = randomUUID()
  const appFile = `.check-deploy-${id}.json`
  const bootstrapFile = `bootstrap/.check-deploy-${id}.json`
  writeFileSync(join(root, appFile), JSON.stringify(app))
  writeFileSync(join(root, bootstrapFile), JSON.stringify(bootstrap))
  try {
    return checkDeployConfig({ ...DEFAULT_PATHS, app: appFile, bootstrap: bootstrapFile })
  } finally {
    rmSync(join(root, appFile), { force: true })
    rmSync(join(root, bootstrapFile), { force: true })
  }
}

const REAL_ID_PRODUCTION = '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b'
const REAL_ID_PREVIEW = '7e6d5c4b-3a29-4f18-8e07-f6e5d4c3b2a1'

function database(config: Json): Json {
  return (config.d1_databases as Json[])[0] as Json
}

/** The owner's config PR (§12 step 8): Access values and real database IDs. */
function withAccess(config: Json, previewAud = AUD_B, realIds = true): Json {
  const next = clone(config)
  next.vars = { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD_A }
  preview(next).vars = { ENVIRONMENT: 'preview', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: previewAud }
  if (realIds) {
    database(next).database_id = REAL_ID_PRODUCTION
    database(preview(next)).database_id = REAL_ID_PREVIEW
  }
  return next
}

describe('check-deploy-config (PLAN.md §4, §17 B1)', () => {
  it('passes the committed wrangler.json and bootstrap/wrangler.json', () => {
    expect(checkDeployConfig(DEFAULT_PATHS)).toEqual([])
  })

  it('passes the fixed baseline the mutation tests start from', () => {
    expect(check(BASELINE_APP, BASELINE_BOOTSTRAP)).toEqual([])
  })

  it('fails workers_dev: true while the placeholder database IDs remain', () => {
    const next = withAccess(BASELINE_APP, AUD_B, false)
    next.workers_dev = true
    preview(next).workers_dev = true
    const failures = check(next)
    expect(failures).toContain(
      'wrangler.json (production): workers_dev must stay false until the real database_id is set.',
    )
    expect(failures).toContain(
      'wrangler.json (preview): workers_dev must stay false until the real database_id is set.',
    )
  })

  it('passes workers_dev: true once both environments have Access values and real database IDs', () => {
    const next = withAccess(BASELINE_APP)
    next.workers_dev = true
    preview(next).workers_dev = true
    expect(check(next)).toEqual([])
  })

  const appMutations: [string, (config: Json) => void, RegExp][] = [
    [
      'preview named like production',
      (c) => (preview(c).name = 'alabaster-notes'),
      /\(preview\): name must be alabaster-notes-preview/,
    ],
    [
      'preview overriding main',
      (c) => (preview(c).main = 'src/server/bootstrap/index.ts'),
      /env\.preview must have exactly the keys/,
    ],
    [
      'a previews block carrying the mock flag',
      (c) => (c.previews = { vars: { ALLOW_MOCK_AUTH: 'true' } }),
      /wrangler\.json must have exactly the keys/,
    ],
    [
      'top-level access',
      (c) => (c.access = { dev: { aud: 'x' } }),
      /wrangler\.json must have exactly the keys/,
    ],
    [
      'preview access',
      (c) => (preview(c).access = { dev: { aud: 'x' } }),
      /env\.preview must have exactly the keys/,
    ],
    ['logfwdr', (c) => (c.logfwdr = { bindings: [] }), /must have exactly the keys/],
    [
      'tail_consumers',
      (c) => (c.tail_consumers = [{ service: 'x' }]),
      /must have exactly the keys/,
    ],
    [
      'streaming_tail_consumers',
      (c) => (c.streaming_tail_consumers = [{ service: 'x' }]),
      /must have exactly the keys/,
    ],
    ['logpush', (c) => (c.logpush = true), /must have exactly the keys/],
    ['keep_vars', (c) => (c.keep_vars = true), /must have exactly the keys/],
    ['routes', (c) => (c.routes = ['example.com/*']), /must have exactly the keys/],
    ['observability missing', (c) => delete c.observability, /must have exactly the keys/],
    [
      'observability enabled',
      (c) => (c.observability = { enabled: true }),
      /observability must be exactly/,
    ],
    [
      'the mock flag in vars',
      (c) => ((c.vars as Json).ALLOW_MOCK_AUTH = 'true'),
      /wrangler\.json vars must have exactly the keys/,
    ],
    [
      'a negated run_worker_first rule',
      (c) =>
        ((c.assets as Json).run_worker_first = [
          '/api',
          '/api/*',
          '/cdn-cgi',
          '/cdn-cgi/*',
          '!/api/x',
        ]),
      /run_worker_first must be exactly/,
    ],
    [
      'a different asset directory',
      (c) => ((c.assets as Json).directory = './tests'),
      /assets\.directory must be dist/,
    ],
    [
      'not_found_handling none',
      (c) => ((c.assets as Json).not_found_handling = 'none'),
      /not_found_handling must be single-page-application/,
    ],
    [
      'remote D1',
      (c) => (((c.d1_databases as Json[])[0] as Json).remote = true),
      /d1_databases\[0\] must have exactly the keys/,
    ],
    [
      'shared database_id',
      (c) =>
        (((preview(c).d1_databases as Json[])[0] as Json).database_id =
          '00000000-0000-0000-0000-000000000000'),
      /different D1 database_id/,
    ],
    [
      'ENVIRONMENT preview at the top level',
      (c) => ((c.vars as Json).ENVIRONMENT = 'preview'),
      /\(production\): ENVIRONMENT must be production/,
    ],
    [
      'workers_dev true without Access values',
      (c) => (c.workers_dev = true),
      /workers_dev must stay false/,
    ],
    [
      'an invalid team domain',
      (c) => ((c.vars as Json).ACCESS_TEAM_DOMAIN = 'https://evil.example.com'),
      /not a team domain/,
    ],
    [
      'an extra env',
      (c) => ((c.env as Json).staging = {}),
      /wrangler\.json env must have exactly the keys preview/,
    ],
    [
      'top-level preview_urls: true',
      (c) => (c.preview_urls = true),
      /\(production\): preview_urls must be false/,
    ],
    [
      'preview preview_urls: true',
      (c) => (preview(c).preview_urls = true),
      /\(preview\): preview_urls must be false/,
    ],
    [
      'a different top-level main',
      (c) => (c.main = 'src/server/bootstrap/index.ts'),
      /main must be src\/server\/index\.ts/,
    ],
    [
      'a malformed ACCESS_AUD',
      (c) => ((c.vars as Json).ACCESS_AUD = 'xyz'),
      /ACCESS_AUD is not a 64-hex AUD tag/,
    ],
    ['a non-string ACCESS_AUD', (c) => ((c.vars as Json).ACCESS_AUD = 42), /must be strings/],
    [
      'a different D1 binding',
      (c) => (database(c).binding = 'DATABASE'),
      /the D1 binding must be DB/,
    ],
    [
      'a different migrations_dir',
      (c) => (database(c).migrations_dir = 'migrations'),
      /migrations_dir must be drizzle/,
    ],
    [
      'a shared database_name',
      (c) => (database(preview(c)).database_name = 'alabaster-notes'),
      /different D1 database_name/,
    ],
    [
      'an empty database_id',
      (c) => (database(preview(c)).database_id = ''),
      /database_id must be a lowercase D1 UUID/,
    ],
    [
      'an uppercase database_id',
      (c) => (database(c).database_id = REAL_ID_PRODUCTION.toUpperCase()),
      /database_id must be a lowercase D1 UUID/,
    ],
  ]

  it.each(appMutations)('fails on %s', (_name, mutate, message) => {
    const next = clone(BASELINE_APP)
    mutate(next)
    const failures = check(next)
    expect(
      failures.some((failure) => message.test(failure)),
      failures.join('\n'),
    ).toBe(true)
  })

  it('fails when both environments share an AUD', () => {
    const failures = check(withAccess(BASELINE_APP, AUD_A))
    expect(failures).toContain(
      'wrangler.json: the two environments must use different ACCESS_AUD values.',
    )
  })

  const bootstrapMutations: [string, (config: Json) => void, RegExp][] = [
    [
      'assets',
      (c) => (c.assets = { directory: '../dist' }),
      /bootstrap\/wrangler\.json must have exactly the keys/,
    ],
    [
      'vars',
      (c) => (c.vars = { ENVIRONMENT: 'production' }),
      /bootstrap\/wrangler\.json must have exactly the keys/,
    ],
    [
      'a D1 binding',
      (c) => (c.d1_databases = [{ binding: 'DB' }]),
      /bootstrap\/wrangler\.json must have exactly the keys/,
    ],
    [
      'extra preview keys',
      (c) => (preview(c).workers_dev = false),
      /env\.preview must have exactly the keys name/,
    ],
    [
      'a wrong name',
      (c) => (c.name = 'something-else'),
      /\(production\): name must be alabaster-notes/,
    ],
    [
      'the app entry point',
      (c) => (c.main = '../src/server/index.ts'),
      /main must be src\/server\/bootstrap\/index\.ts/,
    ],
    ['preview_urls: true', (c) => (c.preview_urls = true), /preview_urls must be false/],
    [
      'observability enabled',
      (c) => (c.observability = { enabled: true }),
      /bootstrap\/wrangler\.json observability must be exactly/,
    ],
    [
      'observability that switches traces back on',
      (c) => (c.observability = { enabled: false, traces: { enabled: true } }),
      /bootstrap\/wrangler\.json observability must be exactly/,
    ],
    ['workers_dev: false', (c) => (c.workers_dev = false), /workers_dev must be true/],
  ]

  it.each(bootstrapMutations)('fails on a bootstrap config with %s', (_name, mutate, message) => {
    const next = clone(BASELINE_BOOTSTRAP)
    mutate(next)
    const failures = check(BASELINE_APP, next)
    expect(
      failures.some((failure) => message.test(failure)),
      failures.join('\n'),
    ).toBe(true)
  })
})

describe('checkMigrationSql (PLAN.md §4)', () => {
  it.each([
    ['a literal insert', "INSERT INTO users VALUES ('x', 'a@b.c', 'active', 1, 1);"],
    ['INSERT OR REPLACE', "INSERT OR REPLACE INTO users (id) VALUES ('x');"],
    ['an update', "UPDATE users SET status = 'disabled';"],
    ['a delete', 'DELETE FROM users;'],
    ['the mock issuer', "CREATE TABLE t (x text DEFAULT 'urn:alabaster:local-mock');"],
    ['an update after a line comment', "-- harmless\nUPDATE users SET status = 'disabled';"],
    ['an insert after a block comment', "/* seed */ INSERT INTO users VALUES ('x');"],
    ['an update right after an empty block comment', "/**/UPDATE users SET status = 'active';"],
    ['a trigger', 'CREATE TRIGGER t AFTER INSERT ON users BEGIN DELETE FROM users; END;'],
    ['a view', 'CREATE VIEW v AS SELECT * FROM users;'],
    [
      'a rebuild that selects a literal',
      'INSERT INTO `__new_users`("id", "email") SELECT "id", \'x@example.test\' FROM `users`;',
    ],
    [
      'a rebuild that reorders columns',
      'INSERT INTO `__new_users`("id", "email") SELECT "email", "id" FROM `users`;',
    ],
  ])('rejects %s', (_name, sql) => {
    expect(checkMigrationSql('9999_test.sql', sql)).not.toEqual([])
  })

  /** The schema after the committed migrations, as a later migration file would see it. */
  function initSchema() {
    const schema = createSchemaDatabase()
    expect(
      checkMigrationSql('0000_init.sql', readFileSync('drizzle/0000_init.sql', 'utf8'), schema),
    ).toEqual([])
    return schema
  }

  const rebuild = (copy: string) =>
    [
      'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
      "CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `email` text NOT NULL, `status` text DEFAULT 'active' NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `nickname` text);",
      '--> statement-breakpoint',
      `${copy}--> statement-breakpoint`,
      'DROP TABLE `users`;--> statement-breakpoint',
      'ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint',
      'PRAGMA foreign_keys=ON;',
    ].join('\n')

  const COPY_ALL_USERS =
    'INSERT INTO `__new_users`("id", "email", "status", "created_at", "updated_at") SELECT "id", "email", "status", "created_at", "updated_at" FROM `users`;'

  it('allows rebuilding a parent table whose children use ON DELETE RESTRICT', () => {
    // libraries and user_identities reference users with RESTRICT: an empty-table drop is safe.
    expect(checkMigrationSql('0001_rebuild.sql', rebuild(COPY_ALL_USERS), initSchema())).toEqual([])
  })

  it('rejects a rebuild that copies a column the source table does not have', () => {
    // SQLite would copy the string 'nickname' into every row (a double-quoted unknown column).
    const sql = rebuild(
      'INSERT INTO `__new_users`("id", "nickname") SELECT "id", "nickname" FROM `users`;',
    )
    // The invalid copy is refused, and so is the drop it was meant to make safe.
    const failures = checkMigrationSql('0001_bad.sql', sql, initSchema())
    expect(failures).toContainEqual(
      expect.stringMatching(/only schema statements are allowed \(INSERT INTO `__new_users`/),
    )
    expect(failures).toContainEqual(expect.stringMatching(/DROP TABLE users would erase its rows/))
  })

  const REBUILD_LIBRARIES = readFileSync('tests/fixtures/d1/rebuild-libraries.sql', 'utf8')
  const COPY_LINE = /^INSERT INTO `__new_libraries`.*$/m

  it('allows the drizzle-kit libraries rebuild fixture on the committed schema', () => {
    expect(checkMigrationSql('0001_rebuild.sql', REBUILD_LIBRARIES, initSchema())).toEqual([])
  })

  it.each<[string, (sql: string) => string]>([
    ['omits the copy', (sql) => sql.replace(COPY_LINE, '')],
    [
      'copies after the drop',
      (sql) => {
        const copy = COPY_LINE.exec(sql)?.[0] ?? ''
        return sql
          .replace(COPY_LINE, '')
          .replace('DROP TABLE `libraries`;', `DROP TABLE \`libraries\`;\n${copy}`)
      },
    ],
  ])('rejects a rebuild that %s, because the drop would erase rows', (_name, change) => {
    const failures = checkMigrationSql('0001_bad.sql', change(REBUILD_LIBRARIES), initSchema())
    expect(failures).toContainEqual(
      expect.stringMatching(/DROP TABLE libraries would erase its rows/),
    )
  })

  it.each([
    'DROP TABLE `libraries`;',
    'DROP TABLE IF EXISTS "user_identities";',
    'DROP TABLE users;',
  ])('rejects a bare %s', (sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/would erase its rows/),
    ])
  })

  it('rejects a rebuild from a table no earlier migration created', () => {
    const sql = 'INSERT INTO `__new_users`("id") SELECT "id" FROM `users`;'
    expect(checkMigrationSql('0001_bad.sql', sql)).not.toEqual([])
  })

  it('rejects a rebuild-looking insert that copies from a different table', () => {
    const sql = 'INSERT INTO `__new_users`("id") SELECT "id" FROM `secrets`;'
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).not.toEqual([])
  })

  it.each([
    'CREATE TABLE `copy` AS SELECT * FROM `users`;',
    'CREATE TABLE IF NOT EXISTS copy AS SELECT id, email FROM users;',
    'CREATE TABLE "copy"\nAS\nSELECT 1 AS x;',
    "CREATE TABLE `evil` AS SELECT 'id-1' AS id, 'x@example.test' AS email;",
  ])('rejects CREATE TABLE … AS SELECT: %s', (sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/only schema statements are allowed/),
    ])
  })

  it('rejects a rename followed by CREATE TABLE … AS SELECT with a literal row', () => {
    const sql = [
      'ALTER TABLE `users` RENAME TO `users_old`;',
      "CREATE TABLE `users` AS SELECT * FROM `users_old` UNION ALL SELECT 'id-2','evil@example.test','active',0,0;",
    ].join('\n')
    const failures = checkMigrationSql('0001_bad.sql', sql, initSchema())
    expect(failures).toContainEqual(expect.stringMatching(/renaming table users needs/))
    expect(failures).toContainEqual(
      expect.stringMatching(/only schema statements are allowed \(CREATE TABLE `users` AS/),
    )
  })

  // Round 4: everything that can remove or rewrite data fails closed unless marked as reviewed.
  const DELETED_AT_COPY = /"deleted_at", |, "deleted_at"/g
  const withoutDeletedAt = (sql: string) =>
    sql.replace(DELETED_AT_COPY, '').replace('`deleted_at` integer,\n', '')
  const READD_DELETED_AT =
    '\n--> statement-breakpoint\nALTER TABLE `libraries` ADD `deleted_at` integer;'

  it('rejects a rebuild that leaves deleted_at out and adds it back empty', () => {
    const sql = withoutDeletedAt(REBUILD_LIBRARIES).replace(
      /\nCREATE INDEX[^\n]*\n?$/,
      READD_DELETED_AT,
    )
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/the rebuild of libraries does not copy deleted_at/),
    ])
  })

  it.each([
    ['dropping', 'ALTER TABLE `libraries` DROP COLUMN `deleted_at`;'],
    ['dropping', 'ALTER TABLE libraries DROP deleted_at;'],
    ['renaming', 'ALTER TABLE `libraries` RENAME COLUMN `deleted_at` TO `removed_at`;'],
    ['renaming', 'ALTER TABLE "libraries" RENAME "deleted_at" TO "removed_at";'],
  ])('rejects %s a column without a reviewed marker: %s', (verb, sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      `0001_bad.sql: ${verb} libraries.deleted_at needs "-- reviewed-removal: libraries.deleted_at".`,
    ])
  })

  it('rejects DROP COLUMN followed by ADD COLUMN, which empties the column', () => {
    const sql = `ALTER TABLE \`libraries\` DROP COLUMN \`deleted_at\`;${READD_DELETED_AT}`
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/dropping libraries.deleted_at needs/),
    )
  })

  it('allows a removal the file marks as reviewed, and only that one', () => {
    const dropColumn = 'ALTER TABLE `libraries` DROP COLUMN `updated_at`;'
    expect(
      checkMigrationSql(
        '0001_drop.sql',
        `-- reviewed-removal: libraries.updated_at\n${dropColumn}`,
        initSchema(),
      ),
    ).toEqual([])
    const marker = '-- reviewed-removal: libraries.deleted_at\n'
    const rebuild =
      marker + withoutDeletedAt(REBUILD_LIBRARIES).replace(/\nCREATE INDEX[^\n]*\n?$/, '')
    expect(checkMigrationSql('0001_rebuild.sql', rebuild, initSchema())).toEqual([])
    const other = '-- reviewed-removal: libraries.name\n' + dropColumn
    expect(checkMigrationSql('0001_bad.sql', other, initSchema())).toEqual([
      expect.stringMatching(/dropping libraries.updated_at needs/),
      expect.stringMatching(/"-- reviewed-removal: libraries.name" matches no removal/),
    ])
  })

  it.each([
    ['ALTER TABLE `libraries` RENAME TO `songbooks`;', /renaming table libraries needs/],
    ['DROP TABLE `libraries`;', /DROP TABLE libraries would erase its rows/],
  ])('allows %s only with a reviewed table marker', (sql, refusal) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(refusal),
    ])
    expect(
      checkMigrationSql('0001_ok.sql', `-- reviewed-removal: libraries\n${sql}`, initSchema()),
    ).toEqual([])
  })

  it('rejects an unfinished rebuild that never renames __new_ back', () => {
    const sql = REBUILD_LIBRARIES.replace(/ALTER TABLE `__new_libraries` RENAME[^\n]*\n/, '')
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/the rebuild of libraries is unfinished/),
    )
  })

  it('rejects ON CONFLICT clauses, which can skip rows during a copy', () => {
    const sql = REBUILD_LIBRARIES.replace(
      '`deleted_at` integer,',
      '`deleted_at` integer NOT NULL ON CONFLICT IGNORE,',
    )
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/ON CONFLICT clauses are not allowed/),
    )
  })

  it.each(['CASCADE', 'SET NULL', 'SET DEFAULT'])(
    'rejects rebuilding a parent whose children use ON DELETE %s',
    (action) => {
      const schema = createSchemaDatabase()
      const setup = [
        'CREATE TABLE `p` (`id` text PRIMARY KEY NOT NULL);',
        `CREATE TABLE \`c\` (\`id\` text PRIMARY KEY NOT NULL, \`p_id\` text DEFAULT 'x', FOREIGN KEY (\`p_id\`) REFERENCES \`p\`(\`id\`) ON DELETE ${action});`,
      ].join('\n')
      expect(checkMigrationSql('0000_setup.sql', setup, schema)).toEqual([])
      const sql = [
        'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
        'CREATE TABLE `__new_p` (`id` text PRIMARY KEY NOT NULL, `label` text);--> statement-breakpoint',
        'INSERT INTO `__new_p`("id") SELECT "id" FROM `p`;--> statement-breakpoint',
        'DROP TABLE `p`;--> statement-breakpoint',
        'ALTER TABLE `__new_p` RENAME TO `p`;--> statement-breakpoint',
        'PRAGMA foreign_keys=ON;',
      ].join('\n')
      expect(checkMigrationSql('0001_bad.sql', sql, schema)).toContainEqual(
        '0001_bad.sql: DROP TABLE p would cascade into c.',
      )
    },
  )

  // Round 5: conflict clauses anywhere, comments that split keywords, affinity, and case.
  it.each([
    [
      'on an added column before the copy',
      REBUILD_LIBRARIES.replace(
        /^INSERT INTO/m,
        'ALTER TABLE `__new_libraries` ADD `flag` integer NOT NULL ON CONFLICT IGNORE DEFAULT 0;--> statement-breakpoint\nINSERT INTO',
      ),
    ],
    [
      'split by a block comment',
      REBUILD_LIBRARIES.replace(
        '`deleted_at` integer,',
        '`deleted_at` integer NOT NULL ON/**/CONFLICT IGNORE,',
      ),
    ],
    [
      'split by a line comment',
      REBUILD_LIBRARIES.replace(
        '`deleted_at` integer,',
        '`deleted_at` integer NOT NULL ON--x\nCONFLICT IGNORE,',
      ),
    ],
    [
      'on a plain added column',
      'ALTER TABLE `libraries` ADD `flag` integer UNIQUE ON CONFLICT REPLACE;',
    ],
  ])('rejects ON CONFLICT %s', (_name, sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/ON CONFLICT clauses are not allowed/),
    )
  })

  it('keeps comment-like text inside quotes when stripping comments', () => {
    expect(
      normalizeStatement(
        "CREATE TABLE t (a text DEFAULT '--not a comment', b text DEFAULT '/* nor this */', `c--d` text) -- tail\n;",
      ),
    ).toBe(
      "CREATE TABLE t (a text DEFAULT '--not a comment', b text DEFAULT '/* nor this */', `c--d` text)",
    )
    expect(normalizeStatement("/* lead */ UPDATE t SET a = 'it''s -- fine';")).toBe(
      "UPDATE t SET a = 'it''s -- fine'",
    )
  })

  const TEXT_TO_NUMERIC = REBUILD_LIBRARIES.replace(
    '`name` text NOT NULL,',
    '`name` numeric NOT NULL,',
  )

  it('rejects a rebuild that changes a copied column’s type affinity', () => {
    expect(checkMigrationSql('0001_bad.sql', TEXT_TO_NUMERIC, initSchema())).toEqual([
      expect.stringMatching(
        /changes name from TEXT to NUMERIC affinity; mark it "-- reviewed-change: libraries.name"/,
      ),
    ])
  })

  it('allows an affinity change the file marks as reviewed', () => {
    const sql = `-- reviewed-change: libraries.name\n${TEXT_TO_NUMERIC}`
    expect(checkMigrationSql('0001_ok.sql', sql, initSchema())).toEqual([])
    expect(
      checkMigrationSql(
        '0001_bad.sql',
        `-- reviewed-change: libraries.name\n${REBUILD_LIBRARIES}`,
        initSchema(),
      ),
    ).toEqual([expect.stringMatching(/"-- reviewed-change: libraries.name" matches no change/)])
  })

  it('treats a different-case spelling of a type as the same affinity', () => {
    const sql = REBUILD_LIBRARIES.replace('`name` text NOT NULL,', '`name` VARCHAR(120) NOT NULL,')
    expect(checkMigrationSql('0001_ok.sql', sql, initSchema())).toEqual([])
  })

  it.each([
    ['a child that names the parent in upper case', 'LIBRARIES', REBUILD_LIBRARIES],
    [
      'a rebuild that names the parent in mixed case',
      'libraries',
      REBUILD_LIBRARIES.replace('DROP TABLE `libraries`;', 'DROP TABLE `Libraries`;'),
    ],
  ])('rejects a cascading drop through %s', (_name, parent, sql) => {
    const schema = initSchema()
    const child = `CREATE TABLE \`notes\` (\`id\` text PRIMARY KEY NOT NULL, \`library_id\` text NOT NULL, FOREIGN KEY (\`library_id\`) REFERENCES \`${parent}\`(\`id\`) ON DELETE cascade);`
    expect(checkMigrationSql('0001_child.sql', child, schema)).toEqual([])
    expect(checkMigrationSql('0002_bad.sql', sql, schema)).toContainEqual(
      expect.stringMatching(/DROP TABLE libraries would cascade into notes/),
    )
  })

  it('matches reviewed markers case-insensitively, as SQLite matches names', () => {
    const sql =
      '-- Reviewed-Removal: LIBRARIES.Updated_At\nALTER TABLE `libraries` DROP COLUMN `updated_at`;'
    expect(checkMigrationSql('0001_ok.sql', sql, initSchema())).toEqual([])
  })

  // Round 6: markers only in their own line comments; quoted text; generated columns; rowid.
  const DROP_UPDATED_AT = 'ALTER TABLE `libraries` DROP COLUMN `updated_at`;'

  it.each([
    [
      'inside a block comment',
      `/*\n-- reviewed-removal: libraries.updated_at\n*/\n${DROP_UPDATED_AT}`,
    ],
    [
      'inside a multi-line string',
      `CREATE TABLE \`x\` (\`a\` text DEFAULT '\n-- reviewed-removal: libraries.updated_at\n');\n${DROP_UPDATED_AT}`,
    ],
    ['after code on the same line', `${DROP_UPDATED_AT} -- reviewed-removal: libraries.updated_at`],
    [
      'inside a quoted name',
      `CREATE TABLE \`\n-- reviewed-removal: libraries.updated_at\n\` (\`a\` text);\n${DROP_UPDATED_AT}`,
    ],
  ])('does not accept marker-like text %s as a marker', (_name, sql) => {
    // The drop is refused because no real marker exists (other refusals may come too).
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/dropping libraries.updated_at needs/),
    )
  })

  it('accepts a marker on its own line, indented or not', () => {
    for (const marker of [
      '-- reviewed-removal: libraries.updated_at',
      '   --reviewed-removal: libraries.updated_at  ',
    ]) {
      expect(
        checkMigrationSql('0001_ok.sql', `${marker}\n${DROP_UPDATED_AT}`, initSchema()),
      ).toEqual([])
    }
  })

  // Round 7: SQLite's own whitespace; DESC keys; double copies; AUTOINCREMENT.
  it.each([
    ['a non-breaking space', '\u00a0'],
    ['a vertical tab', '\v'],
    ['an em space', '\u2003'],
  ])('does not count a marker indented with %s, which SQLite reads as a token', (_name, indent) => {
    const sql = `${indent}-- reviewed-removal: libraries.updated_at\n${DROP_UPDATED_AT}`
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/dropping libraries.updated_at needs/),
    )
  })

  it('counts a marker indented with SQLite whitespace (space, tab, form feed, CRLF)', () => {
    const sql = ` \t\f-- reviewed-removal: libraries.updated_at\r\n${DROP_UPDATED_AT}`
    expect(checkMigrationSql('0001_ok.sql', sql, initSchema())).toEqual([])
  })

  it('rejects a rebuild that copies the same rows twice', () => {
    const copy = /^INSERT INTO `__new_libraries`.*$/m.exec(REBUILD_LIBRARIES)?.[0] ?? ''
    const sql = REBUILD_LIBRARIES.replace(copy, `${copy}\n${copy}`)
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toContainEqual(
      expect.stringMatching(/the rebuild of libraries copies its rows more than once/),
    )
  })

  it('rejects rebuilding an AUTOINCREMENT table, which resets its ID sequence', () => {
    const schema = createSchemaDatabase()
    expect(
      checkMigrationSql(
        '0000_events.sql',
        'CREATE TABLE `events` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `kind` text NOT NULL);',
        schema,
      ),
    ).toEqual([])
    const sql = [
      'CREATE TABLE `__new_events` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `kind` text NOT NULL, `note` text);--> statement-breakpoint',
      'INSERT INTO `__new_events`("id", "kind") SELECT "id", "kind" FROM `events`;--> statement-breakpoint',
      'DROP TABLE `events`;--> statement-breakpoint',
      'ALTER TABLE `__new_events` RENAME TO `events`;',
    ].join('\n')
    expect(checkMigrationSql('0001_bad.sql', sql, schema)).toEqual([
      expect.stringMatching(/rebuilding events would reset its AUTOINCREMENT sequence/),
    ])
  })

  it('does not read AUTOINCREMENT inside a quoted default as the keyword', () => {
    const schema = counters("`id` text NOT NULL, `n` integer DEFAULT 'autoincrement'")
    expect(
      checkMigrationSql(
        '0001_ok.sql',
        rebuildCounters("`id` text NOT NULL, `n` integer DEFAULT 'autoincrement'"),
        schema,
      ),
    ).toEqual([])
  })

  it('does not read ON CONFLICT inside a quoted default as a clause', () => {
    const sql = "ALTER TABLE `libraries` ADD `note` text DEFAULT 'On conflict, keep both';"
    expect(checkMigrationSql('0001_ok.sql', sql, initSchema())).toEqual([])
  })

  it.each([
    [
      'a stored generated column in a new table',
      'CREATE TABLE `g` (`a` integer, `b` integer GENERATED ALWAYS AS (`a` * 2) STORED);',
    ],
    [
      'a virtual generated column in a new table',
      'CREATE TABLE `g` (`a` integer, `b` integer AS (`a` * 2) VIRTUAL);',
    ],
    [
      'an added virtual generated column',
      'ALTER TABLE `libraries` ADD `name_length` integer AS (length(`name`)) VIRTUAL;',
    ],
  ])('rejects %s until the checks support them', (_name, sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/generated columns are not supported/),
    ])
  })

  const counters = (definition: string) => {
    const schema = createSchemaDatabase()
    expect(
      checkMigrationSql('0000_counters.sql', `CREATE TABLE \`counters\` (${definition});`, schema),
    ).toEqual([])
    return schema
  }
  const rebuildCounters = (definition: string) =>
    [
      `CREATE TABLE \`__new_counters\` (${definition});--> statement-breakpoint`,
      'INSERT INTO `__new_counters`("id", "n") SELECT "id", "n" FROM `counters`;--> statement-breakpoint',
      'DROP TABLE `counters`;--> statement-breakpoint',
      'ALTER TABLE `__new_counters` RENAME TO `counters`;',
    ].join('\n')

  it.each([
    ['becomes', '`id` text NOT NULL, `n` integer', '`id` text NOT NULL, `n` integer PRIMARY KEY'],
    [
      'stops being',
      '`id` text NOT NULL, `n` integer PRIMARY KEY',
      '`id` text NOT NULL, `n` integer',
    ],
  ])('rejects a rebuild where a column %s the INTEGER PRIMARY KEY', (_verb, before, after) => {
    expect(checkMigrationSql('0001_bad.sql', rebuildCounters(after), counters(before))).toEqual([
      expect.stringMatching(/changes whether n is the INTEGER PRIMARY KEY \(rowid\)/),
    ])
    const marked = `-- reviewed-change: counters.n\n${rebuildCounters(after)}`
    expect(checkMigrationSql('0001_ok.sql', marked, counters(before))).toEqual([])
  })

  it.each([
    [
      'inline DESC to a rowid alias',
      '`id` text NOT NULL, `n` integer PRIMARY KEY DESC',
      '`id` text NOT NULL, `n` integer PRIMARY KEY',
    ],
    [
      'a rowid alias to inline DESC',
      '`id` text NOT NULL, `n` integer PRIMARY KEY',
      '`id` text NOT NULL, `n` integer PRIMARY KEY DESC',
    ],
  ])(
    'rejects a rebuild from %s (SQLite gives inline DESC its own index)',
    (_name, before, after) => {
      expect(checkMigrationSql('0001_bad.sql', rebuildCounters(after), counters(before))).toEqual([
        expect.stringMatching(/changes whether n is the INTEGER PRIMARY KEY \(rowid\)/),
      ])
    },
  )

  it('treats a table-level PRIMARY KEY (n DESC) as the rowid alias, as SQLite does', () => {
    const schema = counters('`id` text NOT NULL, `n` integer, PRIMARY KEY (`n` DESC)')
    expect(
      checkMigrationSql(
        '0001_ok.sql',
        rebuildCounters('`id` text NOT NULL, `n` integer PRIMARY KEY'),
        schema,
      ),
    ).toEqual([])
  })

  it('does not treat a text or composite primary key as the rowid', () => {
    const schema = counters('`id` text PRIMARY KEY NOT NULL, `n` integer')
    expect(
      checkMigrationSql(
        '0001_ok.sql',
        rebuildCounters('`id` text NOT NULL, `n` integer, PRIMARY KEY (`id`, `n`)'),
        schema,
      ),
    ).toEqual([])
  })

  it.each([
    'ALTER TABLE `libraries` ADD CONSTRAINT x CHECK (1);',
    'PRAGMA writable_schema = ON;',
    'PRAGMA foreign_keys = OFF; UPDATE libraries SET deleted_at = NULL;',
  ])('rejects other statements: %s', (sql) => {
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).not.toEqual([])
  })

  it('reports a schema statement that does not apply to the schema so far', () => {
    expect(checkMigrationSql('0001_bad.sql', 'CREATE INDEX i ON missing (x);')).toEqual([
      expect.stringMatching(/does not apply/),
    ])
  })
})
