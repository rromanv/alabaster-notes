import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startWorker, type TestWorker } from './support/harness'
import { MIGRATION_FILES, wrangler } from './support/paths'
import { currentRun } from './support/run'

/** Rows from `wrangler d1 execute --json`. */
function query<T>(dir: string, sql: string): T[] {
  const { stdout } = wrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--env=',
    '--persist-to',
    dir,
    '--json',
    '--command',
    sql,
  ])
  const parsed = JSON.parse(stdout) as { results: T[] }[]
  return parsed[0]?.results ?? []
}

describe('migrations applied by the Wrangler CLI (PLAN.md §10.4)', () => {
  const dir = join(currentRun().instancesDir, `migrations-${randomUUID()}`)
  let firstApply: string

  beforeAll(() => {
    mkdirSync(dir, { recursive: true })
    firstApply = wrangler([
      'd1',
      'migrations',
      'apply',
      'DB',
      '--local',
      '--env=',
      '--persist-to',
      dir,
    ]).stdout
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('applies every committed migration to an empty database', () => {
    for (const file of Object.keys(MIGRATION_FILES)) expect(firstApply).toContain(file)
    const applied = query<{ name: string }>(dir, 'SELECT name FROM d1_migrations ORDER BY id')
    expect(applied.map((row) => row.name)).toEqual(Object.keys(MIGRATION_FILES).sort())
  })

  it('creates exactly the A2 tables', () => {
    const tables = query<{ name: string }>(
      dir,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
    )
    expect(tables.map((row) => row.name)).toEqual(['libraries', 'user_identities', 'users'])
  })

  it('marks columns NOT NULL as PLAN.md §8 says', () => {
    // The real NOT NULL bit for every column, `id` included (SQLite allows NULL in a TEXT
    // primary key unless it is declared NOT NULL).
    const notNull = (table: string) =>
      query<{ name: string; notnull: number }>(dir, `PRAGMA table_info(${table})`)
        .filter((column) => column.notnull === 1)
        .map((column) => column.name)
        .sort()
    expect(notNull('users')).toEqual(['created_at', 'email', 'id', 'status', 'updated_at'])
    expect(notNull('user_identities')).toEqual([
      'created_at',
      'email',
      'id',
      'issuer',
      'subject',
      'user_id',
    ])
    expect(notNull('libraries')).toEqual([
      'created_at',
      'id',
      'name',
      'owner_user_id',
      'updated_at',
    ])
  })

  it('has the unique indexes and foreign keys PLAN.md §8 lists', () => {
    const unique = query<{ name: string; unique: number }>(
      dir,
      'PRAGMA index_list(user_identities)',
    )
      .filter((index) => index.unique === 1)
      .map((index) => index.name)
      .sort()
    expect(unique).toEqual(
      expect.arrayContaining([
        'user_identities_issuer_subject_unique',
        'user_identities_user_issuer_unique',
      ]),
    )
    const userIndexes = query<{ name: string; unique: number }>(dir, 'PRAGMA index_list(users)')
    expect(
      userIndexes.some((index) => index.name === 'users_email_unique' && index.unique === 1),
    ).toBe(true)
    for (const table of ['user_identities', 'libraries']) {
      const keys = query<{ table: string; on_delete: string }>(
        dir,
        `PRAGMA foreign_key_list(${table})`,
      )
      expect(keys).toEqual([expect.objectContaining({ table: 'users', on_delete: 'RESTRICT' })])
    }
  })

  it('applying again is a no-op', () => {
    const second = wrangler([
      'd1',
      'migrations',
      'apply',
      'DB',
      '--local',
      '--env=',
      '--persist-to',
      dir,
    ]).stdout
    expect(second).toMatch(/No migrations to apply/)
    expect(query<{ n: number }>(dir, 'SELECT count(*) AS n FROM d1_migrations')[0]?.n).toBe(
      Object.keys(MIGRATION_FILES).length,
    )
  })
})

describe('D1 enforces the §8 constraints', () => {
  let worker: TestWorker
  const now = 1_767_225_600_000
  const ALICE = '10000000-0000-4000-8000-000000000001'
  const DAVE = '10000000-0000-4000-8000-000000000004'

  beforeAll(async () => {
    worker = await startWorker({
      environment: 'production',
      certs: () => new Response('unused', { status: 500 }),
    })
  })

  afterAll(async () => {
    await worker.dispose()
  })

  const run = (sql: string, ...params: unknown[]) =>
    worker.db
      .prepare(sql)
      .bind(...params)
      .run()
  const user = (email: string, status = 'active') =>
    run(
      'INSERT INTO users (id, email, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      randomUUID(),
      email,
      status,
      now,
      now,
    )
  const identity = (userId: string | null, issuer: string | null, subject: string | null) =>
    run(
      'INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      randomUUID(),
      userId,
      issuer,
      subject,
      'x@example.test',
      now,
    )

  const UNIQUE = /UNIQUE constraint failed: users\.email/
  const UNIQUE_ISSUER_SUBJECT =
    /UNIQUE constraint failed: user_identities\.issuer, user_identities\.subject/
  const UNIQUE_USER_ISSUER =
    /UNIQUE constraint failed: user_identities\.user_id, user_identities\.issuer/
  const CHECK = /CHECK constraint failed/
  const NOT_NULL = /NOT NULL constraint failed/
  const FOREIGN_KEY = /FOREIGN KEY constraint failed/

  it.each<[string, () => Promise<unknown>, RegExp]>([
    ['a duplicate email', () => user('alice@example.test'), UNIQUE],
    [
      'a null user id',
      () =>
        run(
          'INSERT INTO users (id, email, status, created_at, updated_at) VALUES (NULL, ?, ?, ?, ?)',
          'nullid@example.test',
          'active',
          now,
          now,
        ),
      NOT_NULL,
    ],
    ['an uppercase email', () => user('Upper@example.test'), CHECK],
    ['an unknown status', () => user('status@example.test', 'banned'), CHECK],
    ['an empty subject', () => identity(ALICE, 'https://a.cloudflareaccess.com', ''), CHECK],
    ['a null subject', () => identity(ALICE, 'https://a.cloudflareaccess.com', null), NOT_NULL],
    ['an empty issuer', () => identity(ALICE, '', 'sub'), CHECK],
    ['a null issuer', () => identity(ALICE, null, 'sub'), NOT_NULL],
    ['a null user_id', () => identity(null, 'https://a.cloudflareaccess.com', 'sub'), NOT_NULL],
    [
      // Dave has no mock identity, so only the (issuer, subject) index can refuse this.
      'a duplicate (issuer, subject)',
      () => identity(DAVE, 'urn:alabaster:local-mock', 'alice'),
      UNIQUE_ISSUER_SUBJECT,
    ],
    [
      'a second identity for the same (user_id, issuer)',
      () => identity(ALICE, 'urn:alabaster:local-mock', 'alice-2'),
      UNIQUE_USER_ISSUER,
    ],
    [
      'an identity for a missing user',
      () => identity(randomUUID(), 'https://a.cloudflareaccess.com', 'sub'),
      FOREIGN_KEY,
    ],
    [
      'a library with a null owner',
      () =>
        run(
          'INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)',
          randomUUID(),
          'x',
          now,
          now,
        ),
      NOT_NULL,
    ],
    [
      'a library for a missing user',
      () =>
        run(
          'INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          randomUUID(),
          randomUUID(),
          'x',
          now,
          now,
        ),
      FOREIGN_KEY,
    ],
    [
      'an empty library name',
      () =>
        run(
          'INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          randomUUID(),
          ALICE,
          '',
          now,
          now,
        ),
      CHECK,
    ],
    [
      'deleting a user who owns a library and an identity',
      () => run('DELETE FROM users WHERE id = ?', ALICE),
      FOREIGN_KEY,
    ],
  ])('rejects %s', async (_name, write, reason) => {
    await expect(write()).rejects.toThrow(reason)
  })
})
