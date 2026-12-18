import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startWorker, type TestWorker } from './support/harness'
import { MIGRATION_FILES, queryLocalD1, wrangler } from './support/paths'
import { currentRun } from './support/run'

/** Read-only query directly against Wrangler's local D1 SQLite file via `node:sqlite`. */
function query<T>(dir: string, sql: string): T[] {
  return queryLocalD1<T>(dir, sql)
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

  // A3 adds devices, entities and sync_changes; C3 adds applied_operations and library_sync_state.
  it('creates exactly the A2, A3, and C3 tables', () => {
    const tables = query<{ name: string }>(
      dir,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
    )
    expect(tables.map((row) => row.name)).toEqual([
      'applied_operations',
      'devices',
      'entities',
      'libraries',
      'library_sync_state',
      'sync_changes',
      'sync_v2_activity',
      'sync_v2_control',
      'sync_v2_edges',
      'sync_v2_heads',
      'sync_v2_keys',
      'sync_v2_ledger',
      'sync_v2_versions',
      'user_identities',
      'users',
    ])
  })

  it('never provisions a sync epoch, write budget or replica in the migration', () => {
    for (const table of ['activity', 'control', 'edges', 'heads', 'keys', 'ledger', 'versions']) {
      expect(query(dir, `SELECT * FROM sync_v2_${table}`)).toEqual([])
    }
  })

  it('gives the A3 tables the columns, keys and foreign keys A3 PLAN.md §3.1 lists', () => {
    const columns = (table: string) =>
      query<{ name: string; notnull: number; pk: number }>(dir, `PRAGMA table_info(${table})`)
    const names = (table: string, pick: (column: { notnull: number; pk: number }) => boolean) =>
      columns(table)
        .filter(pick)
        .map((column) => column.name)
        .sort()
    expect(names('devices', (c) => c.notnull === 1)).toEqual([
      'created_at',
      'id',
      'label',
      'updated_at',
      'user_id',
    ])
    expect(names('devices', (c) => c.pk > 0)).toEqual(['id', 'user_id'])
    expect(names('entities', (c) => c.notnull === 1)).toEqual([
      'changed_seq',
      'created_at',
      'data',
      'entity_id',
      'entity_type',
      'library_id',
      'revision',
      'updated_at',
    ])
    expect(names('entities', (c) => c.pk > 0)).toEqual(['entity_id', 'library_id'])
    expect(names('sync_changes', (c) => c.notnull === 1)).toEqual([
      'change_type',
      'created_at',
      'entity_id',
      'entity_type',
      'library_id',
      'revision',
      'seq',
    ])
    const autoincrement = query<{ sql: string }>(
      dir,
      "SELECT sql FROM sqlite_master WHERE name = 'sync_changes'",
    )[0]?.sql
    expect(autoincrement).toMatch(/AUTOINCREMENT/)
    const keys = (table: string) =>
      query<{ table: string; on_delete: string }>(dir, `PRAGMA foreign_key_list(${table})`)
    expect(keys('devices')).toEqual([
      expect.objectContaining({ table: 'users', on_delete: 'RESTRICT' }),
    ])
    for (const table of ['entities', 'sync_changes']) {
      expect(keys(table)).toEqual([
        expect.objectContaining({ table: 'libraries', on_delete: 'RESTRICT' }),
      ])
    }
    expect(
      query<{ name: string }>(dir, 'PRAGMA index_list(sync_changes)').map((index) => index.name),
    ).toContain('sync_changes_library_seq_idx')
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

  const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
  const device = (userId: string, label: string) =>
    run(
      'INSERT INTO devices (user_id, id, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      userId,
      randomUUID(),
      label,
      now,
      now,
    )
  const entity = (
    overrides: Partial<{
      libraryId: string
      type: string
      revision: number
      changedSeq: number
      data: string
    }> = {},
  ) =>
    run(
      'INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      overrides.libraryId ?? ALICE_LIBRARY,
      randomUUID(),
      overrides.type ?? 'song',
      overrides.revision ?? 1,
      overrides.data ?? '{"title":"x"}',
      overrides.changedSeq ?? 1,
      now,
      now,
    )
  const change = (
    overrides: Partial<{ libraryId: string; type: string; changeType: string }> = {},
  ) =>
    run(
      'INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      overrides.libraryId ?? ALICE_LIBRARY,
      overrides.type ?? 'song',
      randomUUID(),
      1,
      overrides.changeType ?? 'upsert',
      now,
    )
  /** A JSON object whose UTF-8 encoding is exactly `bytes` long, padded with `fill`. */
  const bodyOfBytes = (bytes: number, fill: string) => {
    const frame = '{"t":""}'
    const unit = new TextEncoder().encode(fill).length
    const room = bytes - frame.length
    const text = fill.repeat(Math.floor(room / unit)) + 'x'.repeat(room % unit)
    return `{"t":"${text}"}`
  }

  it('accepts data of exactly 64 KiB in UTF-8 bytes', async () => {
    await expect(entity({ data: bodyOfBytes(65_536, '€') })).resolves.toBeDefined()
  })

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
    ['a device label over 60 characters', () => device(ALICE, 'x'.repeat(61)), CHECK],
    ['an empty device label', () => device(ALICE, ''), CHECK],
    ['a device for a missing user', () => device(randomUUID(), 'Phone'), FOREIGN_KEY],
    ['an unknown entity type', () => entity({ type: 'note' }), CHECK],
    ['revision 0', () => entity({ revision: 0 }), CHECK],
    ['changed_seq 0', () => entity({ changedSeq: 0 }), CHECK],
    ['invalid JSON data', () => entity({ data: '{"title":' }), CHECK],
    ['a JSON array as data', () => entity({ data: '[]' }), CHECK],
    ['a JSON number as data', () => entity({ data: '12' }), CHECK],
    // 65,537 bytes in 21,846 characters: a character count would allow it (A3 PLAN.md §3.1).
    ['data over 64 KiB in UTF-8 bytes', () => entity({ data: bodyOfBytes(65_537, '€') }), CHECK],
    ['an entity for a missing library', () => entity({ libraryId: randomUUID() }), FOREIGN_KEY],
    ['an unknown change type', () => change({ changeType: 'rename' }), CHECK],
    ['an unknown change entity type', () => change({ type: 'note' }), CHECK],
    ['a change for a missing library', () => change({ libraryId: randomUUID() }), FOREIGN_KEY],
    [
      'deleting a user who owns a library and an identity',
      () => run('DELETE FROM users WHERE id = ?', ALICE),
      FOREIGN_KEY,
    ],
  ])('rejects %s', async (_name, write, reason) => {
    await expect(write()).rejects.toThrow(reason)
  })
})
