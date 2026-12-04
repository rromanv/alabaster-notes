import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { reviewedMarkers } from '../../../scripts/check-deploy-config'
import { COMPATIBILITY_DATE, wrangler } from './paths'
import { currentRun } from './run'

/**
 * The data-preservation check (PLAN.md §4, PRD §6.3): apply a migration with the Wrangler CLI to
 * a database seeded on the schema before it, and require every table, row and value that existed
 * before, compared as typed SQL literals (`'001'` is not `1`), to be there afterwards. Columns and
 * tables named by the migration's `-- reviewed-removal:` or `-- reviewed-change:` markers are
 * exempt. Unlike the static guard, this does not depend on how the SQL is spelled.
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

/** A throwaway Wrangler project with these migrations applied and `seed` loaded. */
function project(migrations: readonly MigrationFile[], seed: string) {
  const dir = join(currentRun().instancesDir, `upgrade-${randomUUID()}`)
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
  const run = (args: string[]) => wrangler(['d1', ...args, ...base]).stdout
  run(['migrations', 'apply', 'DB'])
  run(['execute', 'DB', '--file', join(dir, 'seed.sql')])
  return { dir, run }
}

function query<T>(run: (args: string[]) => string, sql: string): T[][] {
  const out = run(['execute', 'DB', '--json', '--command', sql])
  return (JSON.parse(out) as { results: T[] }[]).map((result) => result.results)
}

function snapshot(run: (args: string[]) => string): Snapshot {
  const [listing = []] = query<{ t: string; c: string }>(
    run,
    "SELECT m.name AS t, p.name AS c FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%' AND m.name <> 'd1_migrations' ORDER BY m.name, p.cid",
  )
  const columns = new Map<string, string[]>()
  for (const { t, c } of listing) columns.set(t, [...(columns.get(t) ?? []), c])
  const tables = [...columns.keys()]
  const selects = tables.map((table) => {
    const list = (columns.get(table) ?? [])
      .map((column) => `quote(${quoteIdentifier(column)}) AS ${quoteIdentifier(column)}`)
      .join(', ')
    return `SELECT ${list} FROM ${quoteIdentifier(table)}`
  })
  const results = selects.length === 0 ? [] : query<Record<string, string>>(run, selects.join('; '))
  return new Map(
    tables.map((table, index) => {
      const names = columns.get(table) ?? []
      const rows = (results[index] ?? []).map((row) => names.map((name) => String(row[name])))
      return [table.toLowerCase(), { columns: names.map((name) => name.toLowerCase()), rows }]
    }),
  )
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
      const exempt =
        markers.has(`removal:${table}.${column}`) || markers.has(`change:${table}.${column}`)
      if (exempt) continue
      if (now.columns.includes(column)) kept.push(column)
      else problems.push(`column ${table}.${column} is gone`)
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

/**
 * Applies `previous` and loads `seed`, then applies `next` and compares every value. `seed` must
 * fit the schema `previous` builds.
 */
export function checkUpgrade(
  previous: readonly MigrationFile[],
  next: MigrationFile,
  seed: string,
): UpgradeResult {
  const { dir, run } = project(previous, seed)
  const before = snapshot(run)
  writeFileSync(join(dir, 'migrations', next.name), next.sql)
  try {
    run(['migrations', 'apply', 'DB'])
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const line = reason.split('\n').find((text) => /error|constraint|failed/i.test(text)) ?? ''
    return {
      applied: false,
      problems: [`${next.name} does not apply to the seeded data: ${line.trim()}`],
    }
  }
  return { applied: true, problems: compare(before, snapshot(run), reviewedMarkers(next.sql)) }
}
