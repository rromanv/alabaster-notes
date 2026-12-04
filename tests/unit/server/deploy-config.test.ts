import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  checkDeployConfig,
  checkMigrationSql,
  createSchemaDatabase,
  DEFAULT_PATHS,
} from '../../../scripts/check-deploy-config'

type Json = Record<string, unknown>

const root = DEFAULT_PATHS.root
const committedApp = JSON.parse(readFileSync(join(root, 'wrangler.json'), 'utf8')) as Json
const committedBootstrap = JSON.parse(
  readFileSync(join(root, 'bootstrap/wrangler.json'), 'utf8'),
) as Json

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
function check(app: Json = committedApp, bootstrap: Json = committedBootstrap): string[] {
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

  it('fails workers_dev: true while the placeholder database IDs remain', () => {
    const next = withAccess(committedApp, AUD_B, false)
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
    const next = withAccess(committedApp)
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
    const next = clone(committedApp)
    mutate(next)
    const failures = check(next)
    expect(
      failures.some((failure) => message.test(failure)),
      failures.join('\n'),
    ).toBe(true)
  })

  it('fails when both environments share an AUD', () => {
    const failures = check(withAccess(committedApp, AUD_A))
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
    const next = clone(committedBootstrap)
    mutate(next)
    const failures = check(committedApp, next)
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
      'CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `email` text NOT NULL, FOREIGN KEY (`id`) REFERENCES `x`(`id`) ON DELETE RESTRICT);',
      '--> statement-breakpoint',
      `${copy}--> statement-breakpoint`,
      'DROP TABLE `users`;--> statement-breakpoint',
      'ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint',
      'PRAGMA foreign_keys=ON;',
    ].join('\n')

  it('allows a drizzle-kit table rebuild and ON DELETE RESTRICT on the committed schema', () => {
    const sql = rebuild(
      'INSERT INTO `__new_users`("id", "email") SELECT "id", "email" FROM `users`;',
    )
    expect(checkMigrationSql('0001_rebuild.sql', sql, initSchema())).toEqual([])
  })

  it('rejects a rebuild that copies a column the source table does not have', () => {
    // SQLite would copy the string 'nickname' into every row (a double-quoted unknown column).
    const sql = rebuild(
      'INSERT INTO `__new_users`("id", "nickname") SELECT "id", "nickname" FROM `users`;',
    )
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/only schema statements are allowed \(INSERT INTO `__new_users`/),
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
    expect(checkMigrationSql('0001_bad.sql', sql, initSchema())).toEqual([
      expect.stringMatching(/only schema statements are allowed \(CREATE TABLE `users` AS/),
    ])
  })

  it('reports a schema statement that does not apply to the schema so far', () => {
    expect(checkMigrationSql('0001_bad.sql', 'CREATE INDEX i ON missing (x);')).toEqual([
      expect.stringMatching(/does not apply/),
    ])
  })
})
