/**
 * Deploy-configuration check (PLAN.md §4, §17 B1, B8). Fails CI on any unsafe or unreviewed
 * Wrangler setting in wrangler.json or bootstrap/wrangler.json.
 *
 * Layer 1 checks the exact keys in each raw file. Layer 2 checks values in each environment's
 * effective config, read with Wrangler's own `unstable_readConfig` so inheritance is Wrangler's.
 *
 * Usage: node scripts/check-deploy-config.ts
 */
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { unstable_readConfig, unstable_splitSqlQuery } from 'wrangler'

export const MOCK_ISSUER = 'urn:alabaster:local-mock'
export const WORKER_NAMES = { production: 'alabaster-notes', preview: 'alabaster-notes-preview' }
export const RUN_WORKER_FIRST = ['/api', '/api/*', '/cdn-cgi', '/cdn-cgi/*']
const TEAM_DOMAIN = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/
const AUD = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The committed stand-ins; real IDs replace them in the owner's config PR (§12 step 8). */
export const PLACEHOLDER_DATABASE_IDS: ReadonlySet<string> = new Set([
  '00000000-0000-0000-0000-000000000000',
  '00000000-0000-0000-0000-000000000001',
])

const APP_TOP_KEYS = [
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'observability',
  'assets',
  'vars',
  'd1_databases',
  'env',
]
const APP_PREVIEW_KEYS = ['name', 'workers_dev', 'preview_urls', 'vars', 'd1_databases']
const BOOTSTRAP_TOP_KEYS = [
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'observability',
  'env',
]
const ASSET_KEYS = ['directory', 'not_found_handling', 'run_worker_first']
const VAR_KEYS = ['ENVIRONMENT', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD']
const D1_KEYS = ['binding', 'database_name', 'database_id', 'migrations_dir']

type Environment = 'production' | 'preview'
const ENVIRONMENTS: readonly Environment[] = ['production', 'preview']

export interface CheckPaths {
  /** Repository root. */
  readonly root: string
  /** The app config, relative to root (normally `wrangler.json`). */
  readonly app: string
  /** The bootstrap config, relative to root (normally `bootstrap/wrangler.json`). */
  readonly bootstrap: string
  /** The migrations directory, relative to root. */
  readonly migrations: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: unknown, keys: readonly string[], where: string, out: string[]): void {
  if (!isRecord(value)) {
    out.push(`${where} must be an object.`)
    return
  }
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.join(',') !== expected.join(',')) {
    out.push(
      `${where} must have exactly the keys ${expected.join(', ')} (found ${actual.join(', ') || 'none'}).`,
    )
  }
}

/** Exactly `{ "enabled": false }`: nothing that switches logs or traces back on. */
function isObservabilityOff(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).join() === 'enabled' && value.enabled === false
}

function sameList(a: unknown, b: readonly string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((item, index) => item === b[index])
}

function checkAppRaw(raw: unknown, out: string[]): void {
  exactKeys(raw, APP_TOP_KEYS, 'wrangler.json', out)
  if (!isRecord(raw)) return
  exactKeys(raw.assets, ASSET_KEYS, 'wrangler.json assets', out)
  if (!isObservabilityOff(raw.observability)) {
    out.push('wrangler.json observability must be exactly { "enabled": false }.')
  }
  exactKeys(raw.env, ['preview'], 'wrangler.json env', out)
  const preview = isRecord(raw.env) ? raw.env.preview : undefined
  exactKeys(preview, APP_PREVIEW_KEYS, 'wrangler.json env.preview', out)
  for (const [where, block] of [
    ['wrangler.json', raw],
    ['wrangler.json env.preview', preview],
  ] as const) {
    if (!isRecord(block)) continue
    exactKeys(block.vars, VAR_KEYS, `${where} vars`, out)
    const databases = block.d1_databases
    if (!Array.isArray(databases) || databases.length !== 1) {
      out.push(`${where} must have exactly one d1_databases entry.`)
    } else {
      exactKeys(databases[0], D1_KEYS, `${where} d1_databases[0]`, out)
    }
  }
}

function checkBootstrapRaw(raw: unknown, out: string[]): void {
  exactKeys(raw, BOOTSTRAP_TOP_KEYS, 'bootstrap/wrangler.json', out)
  if (!isRecord(raw)) return
  if (!isObservabilityOff(raw.observability)) {
    out.push('bootstrap/wrangler.json observability must be exactly { "enabled": false }.')
  }
  exactKeys(raw.env, ['preview'], 'bootstrap/wrangler.json env', out)
  exactKeys(
    isRecord(raw.env) ? raw.env.preview : undefined,
    ['name'],
    'bootstrap/wrangler.json env.preview',
    out,
  )
}

type Effective = ReturnType<typeof unstable_readConfig>

function readEffective(root: string, config: string, environment: Environment): Effective {
  return unstable_readConfig(
    // `env: ''` pins the top level even when CLOUDFLARE_ENV is set (§17 B1).
    { config: join(root, config), env: environment === 'preview' ? 'preview' : '' },
    { hideWarnings: true },
  )
}

function checkCommon(
  effective: Effective,
  where: string,
  environment: Environment,
  out: string[],
): void {
  if (effective.name !== WORKER_NAMES[environment]) {
    out.push(`${where}: name must be ${WORKER_NAMES[environment]}.`)
  }
  if (effective.preview_urls !== false) out.push(`${where}: preview_urls must be false.`)
  if (effective.routes !== undefined && effective.routes.length > 0)
    out.push(`${where}: routes are not allowed.`)
  if (effective.route !== undefined) out.push(`${where}: route is not allowed.`)
  if (effective.observability?.enabled !== false)
    out.push(`${where}: observability must be disabled.`)
}

function checkAppEffective(root: string, app: string, out: string[]): void {
  const auds: string[] = []
  const names: string[] = []
  const ids: string[] = []
  for (const environment of ENVIRONMENTS) {
    const where = `wrangler.json (${environment})`
    const effective = readEffective(root, app, environment)
    checkCommon(effective, where, environment, out)
    if (effective.main !== resolve(root, 'src/server/index.ts')) {
      out.push(`${where}: main must be src/server/index.ts.`)
    }

    const vars: Record<string, unknown> = effective.vars
    if (vars.ENVIRONMENT !== environment) out.push(`${where}: ENVIRONMENT must be ${environment}.`)
    if ('ALLOW_MOCK_AUTH' in vars) out.push(`${where}: ALLOW_MOCK_AUTH must never be configured.`)
    if (typeof vars.ACCESS_TEAM_DOMAIN !== 'string' || typeof vars.ACCESS_AUD !== 'string') {
      out.push(`${where}: ACCESS_TEAM_DOMAIN and ACCESS_AUD must be strings.`)
    }
    const team = typeof vars.ACCESS_TEAM_DOMAIN === 'string' ? vars.ACCESS_TEAM_DOMAIN : ''
    const aud = typeof vars.ACCESS_AUD === 'string' ? vars.ACCESS_AUD : ''
    if (team !== '' && !TEAM_DOMAIN.test(team))
      out.push(`${where}: ACCESS_TEAM_DOMAIN is not a team domain.`)
    if (aud !== '' && !AUD.test(aud)) out.push(`${where}: ACCESS_AUD is not a 64-hex AUD tag.`)
    if (aud !== '') auds.push(aud)
    if (effective.workers_dev !== false && (team === '' || aud === '')) {
      out.push(`${where}: workers_dev must stay false until both Access values are set.`)
    }

    const assets = effective.assets
    const directory = assets?.directory
    if (
      directory === undefined ||
      resolve(dirname(join(root, app)), directory) !== resolve(root, 'dist')
    ) {
      out.push(`${where}: assets.directory must be dist.`)
    }
    if (!sameList(assets?.run_worker_first, RUN_WORKER_FIRST)) {
      out.push(
        `${where}: assets.run_worker_first must be exactly ${JSON.stringify(RUN_WORKER_FIRST)}.`,
      )
    }
    if (assets?.not_found_handling !== 'single-page-application') {
      out.push(`${where}: assets.not_found_handling must be single-page-application.`)
    }

    const database = effective.d1_databases[0]
    if (effective.d1_databases.length !== 1 || database === undefined) {
      out.push(`${where}: exactly one D1 database is required.`)
      continue
    }
    if (database.binding !== 'DB') out.push(`${where}: the D1 binding must be DB.`)
    if (database.migrations_dir !== 'drizzle') out.push(`${where}: migrations_dir must be drizzle.`)
    if (database.database_name !== undefined) names.push(database.database_name)
    const id = database.database_id
    if (id === undefined || !UUID.test(id)) {
      out.push(`${where}: database_id must be a lowercase D1 UUID.`)
    } else {
      ids.push(id)
      if (effective.workers_dev !== false && PLACEHOLDER_DATABASE_IDS.has(id)) {
        out.push(`${where}: workers_dev must stay false until the real database_id is set.`)
      }
    }
  }
  if (new Set(auds).size !== auds.length)
    out.push('wrangler.json: the two environments must use different ACCESS_AUD values.')
  if (new Set(names).size !== names.length)
    out.push('wrangler.json: the two environments must use different D1 database_name values.')
  if (new Set(ids).size !== ids.length)
    out.push('wrangler.json: the two environments must use different D1 database_id values.')
}

function checkBootstrapEffective(root: string, bootstrap: string, out: string[]): void {
  for (const environment of ENVIRONMENTS) {
    const where = `bootstrap/wrangler.json (${environment})`
    const effective = readEffective(root, bootstrap, environment)
    checkCommon(effective, where, environment, out)
    if (effective.main !== resolve(root, 'src/server/bootstrap/index.ts')) {
      out.push(`${where}: main must be src/server/bootstrap/index.ts.`)
    }
    if (effective.assets !== undefined) out.push(`${where}: assets are not allowed.`)
    if (Object.keys(effective.vars).length > 0) out.push(`${where}: vars are not allowed.`)
    if (effective.d1_databases.length > 0) out.push(`${where}: bindings are not allowed.`)
    // The placeholder must be reachable so the owner can check that Access is in front (§12 step 5).
    if (effective.workers_dev !== true) out.push(`${where}: workers_dev must be true.`)
  }
}

/** Statement starts a migration may use: schema changes only (PLAN.md §4). */
const ALLOWED_STATEMENT = [
  /^CREATE\s+(UNIQUE\s+)?INDEX\b/i,
  // A column-list definition only: `CREATE TABLE … AS SELECT` would copy rows.
  /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`[^`]+`|"[^"]+"|\w+)\s*\(/i,
  /^DROP\s+INDEX\b/i,
  /^ALTER\s+TABLE\b/i,
  /^PRAGMA\s+foreign_keys\s*=\s*(ON|OFF)$/i,
]

/** `DROP TABLE t`, which erases t's rows unless a rebuild copied them first. */
const DROP_TABLE = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:`(\w+)`|"(\w+)"|(\w+))$/i

/** drizzle-kit's table rebuild: INSERT INTO `__new_t`(cols) SELECT cols FROM `t` (R2-11). */
const REBUILD_INSERT =
  /^INSERT\s+INTO\s+`__new_(\w+)`\s*\(([^)]*)\)\s*SELECT\s+([\s\S]+?)\s+FROM\s+`(\w+)`$/i
const QUOTED_IDENTIFIER = /^(?:"[A-Za-z_]\w*"|`[A-Za-z_]\w*`)$/

/** Removes comments before the first keyword, so a comment cannot hide a data statement. */
function stripLeadingComments(statement: string): string {
  let rest = statement.trimStart()
  for (;;) {
    if (rest.startsWith('--')) {
      const end = rest.indexOf('\n')
      rest = end === -1 ? '' : rest.slice(end + 1).trimStart()
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/')
      rest = end === -1 ? '' : rest.slice(end + 2).trimStart()
    } else {
      // Wrangler's splitter keeps the last statement's own semicolon.
      return rest.replace(/;\s*$/, '').trimEnd()
    }
  }
}

function identifiers(list: string): string[] | null {
  const items = list.split(',').map((item) => item.trim().replaceAll('`', '"'))
  return items.every((item) => QUOTED_IDENTIFIER.test(item)) ? items : null
}

/** The schema the migrations build, replayed statement by statement with no rows (§4). */
export function createSchemaDatabase(): DatabaseSync {
  return new DatabaseSync(':memory:')
}

function columnsOf(schema: DatabaseSync, table: string): Set<string> {
  const rows = schema.prepare('SELECT name FROM pragma_table_info(?)').all(table)
  return new Set(rows.map((row) => String(row.name)))
}

/**
 * A rebuild copies exactly the same ordered columns from the original table into its
 * `__new_` table. Returns the original table's name when the copy is valid and complete:
 * - every copied column exists in the original (SQLite reads a double-quoted unknown column as
 *   a string literal, so a missing column would copy its own name into every row);
 * - every column the two tables share is copied, so dropping the original loses nothing.
 */
function rebuildCopySource(statement: string, schema: DatabaseSync): string | null {
  const match = REBUILD_INSERT.exec(statement)
  if (match === null) return null
  const [, target, into, select, source] = match
  if (
    target === undefined ||
    into === undefined ||
    select === undefined ||
    source === undefined ||
    target !== source
  ) {
    return null
  }
  const columns = identifiers(into)
  const copied = identifiers(select)
  if (columns === null || copied === null || columns.join(',') !== copied.join(',')) return null
  const names = new Set(copied.map((column) => column.slice(1, -1)))
  const existing = columnsOf(schema, source)
  if (![...names].every((column) => existing.has(column))) return null
  const kept = columnsOf(schema, `__new_${source}`)
  const shared = [...existing].filter((column) => kept.has(column))
  return shared.length > 0 && shared.every((column) => names.has(column)) ? source : null
}

function dropTableName(statement: string): string | null {
  const match = DROP_TABLE.exec(statement)
  return match === null ? null : (match[1] ?? match[2] ?? match[3] ?? null)
}

/**
 * Returns failure messages for one migration file's SQL. Allowed schema statements are applied
 * to `schema` in order, so a later file is checked against the tables earlier files built.
 */
export function checkMigrationSql(
  name: string,
  sql: string,
  schema: DatabaseSync = createSchemaDatabase(),
): string[] {
  const out: string[] = []
  if (sql.includes(MOCK_ISSUER)) out.push(`${name}: migrations must not mention the mock issuer.`)
  // Tables this file has completely copied into their `__new_` rebuild; only these may be dropped.
  const copied = new Set<string>()
  // Wrangler's own splitter, which understands quotes and comments, as `d1 migrations apply`.
  for (const raw of unstable_splitSqlQuery(sql)) {
    const statement = stripLeadingComments(raw)
    if (statement === '') continue
    if (ALLOWED_STATEMENT.some((pattern) => pattern.test(statement))) {
      try {
        schema.exec(statement)
      } catch {
        out.push(`${name}: a schema statement does not apply (${statement.slice(0, 40)}…).`)
      }
      continue
    }
    const dropped = dropTableName(statement)
    if (dropped !== null) {
      if (copied.has(dropped)) {
        copied.delete(dropped)
        schema.exec(`DROP TABLE "${dropped}"`)
      } else {
        out.push(
          `${name}: DROP TABLE ${dropped} would erase its rows; copy them into __new_${dropped} first.`,
        )
      }
      continue
    }
    // Rebuild copies are checked, never run: the replayed schema holds no rows.
    const source = /^INSERT\b/i.test(statement) ? rebuildCopySource(statement, schema) : null
    if (source !== null) {
      copied.add(source)
      continue
    }
    out.push(`${name}: only schema statements are allowed (${statement.slice(0, 40)}…).`)
  }
  return out
}

function readJson(path: string, out: string[]): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    out.push(`${path} is not valid JSON.`)
    return undefined
  }
}

/** Every failure message for the given files; empty when the configuration is safe. */
export function checkDeployConfig(paths: CheckPaths): string[] {
  const out: string[] = []
  const appRaw = readJson(join(paths.root, paths.app), out)
  const bootstrapRaw = readJson(join(paths.root, paths.bootstrap), out)
  if (out.length > 0) return out
  checkAppRaw(appRaw, out)
  checkBootstrapRaw(bootstrapRaw, out)
  // Layer 2 only runs on files whose keys are already exactly the reviewed set.
  if (out.length > 0) return out
  checkAppEffective(paths.root, paths.app, out)
  checkBootstrapEffective(paths.root, paths.bootstrap, out)
  const migrations = join(paths.root, paths.migrations)
  const schema = createSchemaDatabase()
  for (const file of readdirSync(migrations)
    .filter((entry) => entry.endsWith('.sql'))
    .sort()) {
    out.push(...checkMigrationSql(file, readFileSync(join(migrations, file), 'utf8'), schema))
  }
  schema.close()
  return out
}

export const DEFAULT_PATHS: CheckPaths = {
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  app: 'wrangler.json',
  bootstrap: 'bootstrap/wrangler.json',
  migrations: 'drizzle',
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = checkDeployConfig(DEFAULT_PATHS)
  if (failures.length > 0) {
    process.stderr.write(`check-deploy-config failed:\n- ${failures.join('\n- ')}\n`)
    process.exit(1)
  }
  process.stdout.write('check-deploy-config: OK\n')
}
