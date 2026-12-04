import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  checkDeployConfig,
  checkMigrationSql,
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

function withAccess(config: Json, previewAud = AUD_B): Json {
  const next = clone(config)
  next.vars = { ENVIRONMENT: 'production', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD_A }
  preview(next).vars = { ENVIRONMENT: 'preview', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: previewAud }
  return next
}

describe('check-deploy-config (PLAN.md §4, §17 B1)', () => {
  it('passes the committed wrangler.json and bootstrap/wrangler.json', () => {
    expect(checkDeployConfig(DEFAULT_PATHS)).toEqual([])
  })

  it('passes workers_dev: true once both environments have distinct Access values', () => {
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
  ])('rejects %s', (_name, sql) => {
    expect(checkMigrationSql('9999_test.sql', sql)).not.toEqual([])
  })

  it('allows drizzle-kit table rebuilds and ON DELETE RESTRICT', () => {
    const sql = [
      'PRAGMA foreign_keys=OFF;--> statement-breakpoint',
      'CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, FOREIGN KEY (`id`) REFERENCES `x`(`id`) ON DELETE RESTRICT);',
      '--> statement-breakpoint',
      'INSERT INTO `__new_users`("id", "email") SELECT "id", "email" FROM `users`;--> statement-breakpoint',
      'DROP TABLE `users`;--> statement-breakpoint',
      'ALTER TABLE `__new_users` RENAME TO `users`;',
    ].join('\n')
    expect(checkMigrationSql('0001_rebuild.sql', sql)).toEqual([])
  })

  it('rejects a rebuild-looking insert that copies from a different table', () => {
    const sql = 'INSERT INTO `__new_users`("id") SELECT "id" FROM `secrets`;'
    expect(checkMigrationSql('0001_bad.sql', sql)).not.toEqual([])
  })
})
