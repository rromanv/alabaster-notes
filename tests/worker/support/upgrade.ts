import { createHash, randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { reviewedMarkers } from '../../../scripts/check-deploy-config'
import { COMPATIBILITY_DATE, withLocalD1, wranglerAsync } from './paths'
import { currentRun } from './run'

/**
 * The data-preservation check (PLAN.md §4, PRD §6.3): apply a migration with the Wrangler CLI to
 * a database seeded on the schema before it, and require every table, row and value that existed
 * before, compared as typed SQL literals (`'001'` is not `1`), to be there afterwards. Columns and
 * tables named by the migration's `-- reviewed-removal:` markers are exempt, and columns named by
 * `-- reviewed-change:` markers may change value but must still exist. Unlike the static guard,
 * this does not depend on how the SQL is spelled.
 *
 * A seed can only reveal a loss where it has data, so every table needs a row and every column a
 * non-NULL value before the migration runs (`seedCoverage`).
 */

export interface MigrationFile {
  readonly name: string
  readonly sql: string
}

interface Table {
  readonly columns: readonly string[]
  /** Each row as its columns' `quote()` literals, in column order. */
  readonly rows: readonly (readonly string[])[]
}

type Snapshot = ReadonlyMap<string, Table>

export interface UpgradeResult {
  /** False when Wrangler refused to apply the migration (it rolls the whole file back). */
  readonly applied: boolean
  /** Every way the migration lost, changed or duplicated seeded data; empty when it kept it all. */
  readonly problems: readonly string[]
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

const seededTemplates = new Map<string, Promise<string>>()

function templateKey(migrations: readonly MigrationFile[], seed: string): string {
  const hash = createHash('sha256')
  for (const file of migrations) hash.update(file.name).update('\0').update(file.sql).update('\0')
  hash.update(seed)
  return hash.digest('hex')
}

async function buildSeededTemplate(
  migrations: readonly MigrationFile[],
  seed: string,
): Promise<string> {
  const dir = join(currentRun().instancesDir, `upgrade-tpl-${randomUUID()}`)
  mkdirSync(join(dir, 'migrations'), { recursive: true })
  for (const file of migrations) writeFileSync(join(dir, 'migrations', file.name), file.sql)
  writeFileSync(join(dir, 'seed.sql'), seed)
  writeFileSync(
    join(dir, 'wrangler.json'),
    JSON.stringify({
      name: 'upgrade-check',
      compatibility_date: COMPATIBILITY_DATE,
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'upgrade-check',
          database_id: randomUUID(),
          migrations_dir: 'migrations',
        },
      ],
    }),
  )
  const base = ['-c', join(dir, 'wrangler.json'), '--local', '--persist-to', join(dir, 'd1')]
  await wranglerAsync(['d1', 'migrations', 'apply', 'DB', ...base])
  await wranglerAsync(['d1', 'execute', 'DB', '--file', join(dir, 'seed.sql'), ...base])
  return dir
}

/** A throwaway Wrangler project cloned from a cached migrated+seeded template. */
async function project(migrations: readonly MigrationFile[], seed: string) {
  const key = templateKey(migrations, seed)
  let pending = seededTemplates.get(key)
  if (pending === undefined) {
    pending = buildSeededTemplate(migrations, seed)
    seededTemplates.set(key, pending)
  }
  const templateDir = await pending
  const dir = join(currentRun().instancesDir, `upgrade-${randomUUID()}`)
  cpSync(templateDir, dir, { recursive: true })
  const persistDir = join(dir, 'd1')
  const base = ['-c', join(dir, 'wrangler.json'), '--local', '--persist-to', persistDir]
  const run = async (args: string[]) => (await wranglerAsync(['d1', ...args, ...base])).stdout
  return { dir, persistDir, run }
}

function snapshot(persistDir: string): Snapshot {
  // GLOB, not LIKE: in LIKE, `_` matches any character, which would also skip a table like
  // `acfx`. table_xinfo, not table_info: generated columns are listed too (hidden 2 and 3).
  // sqlite_sequence is compared too, so a rebuild cannot lower an AUTOINCREMENT high-water mark.
  return withLocalD1(persistDir, (db) => {
    const listing = db
      .prepare(
        "SELECT m.name AS t, p.name AS c FROM sqlite_master m, pragma_table_xinfo(m.name) p WHERE m.type = 'table' AND (m.name NOT GLOB 'sqlite_*' OR m.name = 'sqlite_sequence') AND m.name NOT GLOB '_cf_*' AND m.name <> 'd1_migrations' AND p.hidden IN (0, 2, 3) ORDER BY m.name, p.cid",
      )
      .all() as { t: string; c: string }[]
    const columns = new Map<string, string[]>()
    for (const { t, c } of listing) columns.set(t, [...(columns.get(t) ?? []), c])
    const tables = [...columns.keys()]
    return new Map(
      tables.map((table) => {
        const names = columns.get(table) ?? []
        const list = names
          .map((column) => `quote(${quoteIdentifier(column)}) AS ${quoteIdentifier(column)}`)
          .join(', ')
        // d1_migrations is D1's own AUTOINCREMENT ledger; its sequence moves with every migration.
        const own = table === 'sqlite_sequence' ? " WHERE name <> 'd1_migrations'" : ''
        const rows = (
          db.prepare(`SELECT ${list} FROM ${quoteIdentifier(table)}${own}`).all() as Record<
            string,
            string
          >[]
        ).map((row) => names.map((name) => String(row[name])))
        return [table.toLowerCase(), { columns: names.map((name) => name.toLowerCase()), rows }]
      }),
    )
  })
}

/** Rows projected onto `columns`, as a multiset: serialized row → count. */
function multiset(table: Table, columns: readonly string[]): Map<string, number> {
  const indexes = columns.map((column) => table.columns.indexOf(column))
  const counts = new Map<string, number>()
  for (const row of table.rows) {
    const key = JSON.stringify(indexes.map((index) => row[index]))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

function compare(before: Snapshot, after: Snapshot, markers: ReadonlySet<string>): string[] {
  const problems: string[] = []
  for (const [table, old] of before) {
    if (markers.has(`removal:${table}`)) continue
    const now = after.get(table)
    if (now === undefined) {
      problems.push(`table ${table} is gone`)
      continue
    }
    const kept: string[] = []
    for (const column of old.columns) {
      if (markers.has(`removal:${table}.${column}`)) continue
      if (!now.columns.includes(column)) {
        // A reviewed change lets the values change, not the column disappear.
        problems.push(`column ${table}.${column} is gone`)
        continue
      }
      if (!markers.has(`change:${table}.${column}`)) kept.push(column)
    }
    if (now.rows.length !== old.rows.length) {
      problems.push(`${table} had ${old.rows.length} rows and now has ${now.rows.length}`)
    }
    const was = multiset(old, kept)
    const is = multiset(now, kept)
    const missing = [...was].filter(([row, count]) => (is.get(row) ?? 0) < count)
    if (missing.length > 0) {
      problems.push(
        `${missing.length} ${table} row(s) lost or changed, e.g. ${kept.join(', ')} = ${missing[0]?.[0] ?? ''}`,
      )
    }
  }
  return problems
}

/** Every table with no rows, and every column that is NULL in every row. */
function coverage(tables: Snapshot): string[] {
  const gaps: string[] = []
  for (const [table, { columns, rows }] of tables) {
    // SQLite fills sqlite_sequence itself, and only for AUTOINCREMENT tables.
    if (table === 'sqlite_sequence') continue
    if (rows.length === 0) {
      gaps.push(`the seed leaves ${table} empty`)
      continue
    }
    columns.forEach((column, index) => {
      if (rows.every((row) => row[index] === 'NULL')) {
        gaps.push(`the seed leaves ${table}.${column} NULL in every row`)
      }
    })
  }
  return gaps
}

/** D1's own reason from a failed Wrangler run, not the "wrangler … failed" wrapper line. */
function failureReason(error: unknown): string {
  const lines = (error instanceof Error ? error.message : String(error)).split('\n').slice(1)
  const reason =
    lines.find((text) => /SQLITE_|constraint failed/i.test(text)) ??
    lines.find((text) => /\[ERROR\]|error/i.test(text)) ??
    ''
  return reason.replace(/^[✘X\s]*\[ERROR\]\s*/u, '').trim()
}

/** Gaps in `seed` once loaded on the schema `migrations` build: empty tables, all-NULL columns. */
export async function seedCoverage(
  migrations: readonly MigrationFile[],
  seed: string,
): Promise<string[]> {
  return coverage(snapshot((await project(migrations, seed)).persistDir))
}

/**
 * Applies `previous` and loads `seed`, then applies `next` and compares every value. `seed` must
 * fit the schema `previous` builds, and must cover it (`seedCoverage`).
 */
export async function checkUpgrade(
  previous: readonly MigrationFile[],
  next: MigrationFile,
  seed: string,
): Promise<UpgradeResult> {
  const { dir, persistDir, run } = await project(previous, seed)
  const before = snapshot(persistDir)
  const gaps = coverage(before)
  writeFileSync(join(dir, 'migrations', next.name), next.sql)
  try {
    await run(['migrations', 'apply', 'DB'])
  } catch (error) {
    return {
      applied: false,
      problems: [
        ...gaps,
        `${next.name} does not apply to the seeded data: ${failureReason(error)}`,
      ],
    }
  }
  return {
    applied: true,
    problems: [...gaps, ...compare(before, snapshot(persistDir), reviewedMarkers(next.sql))],
  }
}
