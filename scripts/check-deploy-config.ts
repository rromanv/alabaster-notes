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

/*
 * Migration guard (PLAN.md §4): fail closed on anything that could remove, rewrite or hide
 * data. Every statement must be one of the forms below; each is replayed into an empty
 * in-memory SQLite schema so later statements are checked against the tables as they will be.
 *
 * Removing data on purpose (dropping or renaming a column, renaming or dropping a table, or a
 * rebuild that leaves a column out) needs a reviewed marker line in the same file:
 *
 *   -- reviewed-removal: libraries.legacy_name
 *   -- reviewed-removal: old_table
 *
 * A marker that matches nothing is an error, so markers cannot be left lying around.
 */

const IDENT = String.raw`(?:` + '`' + String.raw`(\w+)` + '`' + String.raw`|"(\w+)"|(\w+))`

/** Statements that change the schema without touching rows. */
const SCHEMA_ONLY = [
  /^CREATE\s+(UNIQUE\s+)?INDEX\b/i,
  /^DROP\s+INDEX\b/i,
  /^PRAGMA\s+(?:foreign_keys|defer_foreign_keys)\s*=\s*(?:ON|OFF|TRUE|FALSE)$/i,
]

/** A column-list definition only: `CREATE TABLE … AS SELECT` would copy rows. */
const CREATE_TABLE = new RegExp(
  String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT}\s*\(`,
  'i',
)
/** A conflict clause can silently skip or replace rows while a rebuild copies them. */
const ON_CONFLICT = /\bON\s+CONFLICT\b/i
const DROP_TABLE = new RegExp(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${IDENT}$`, 'i')
const ALTER_TABLE = new RegExp(String.raw`^ALTER\s+TABLE\s+${IDENT}\s+([\s\S]+)$`, 'i')
/** `ADD [COLUMN] <name> …`, not a table constraint (SQLite would read CONSTRAINT as a name). */
const ADD_COLUMN = /^ADD\s+(?:COLUMN\s+)?(?!(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b)/i
const RENAME_TABLE = new RegExp(String.raw`^RENAME\s+TO\s+${IDENT}$`, 'i')
const RENAME_COLUMN = new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?${IDENT}\s+TO\s+${IDENT}$`, 'i')
const DROP_COLUMN = new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?${IDENT}$`, 'i')
const MARKER = /^--\s*reviewed-removal:\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*$/gm

/** drizzle-kit's table rebuild: INSERT INTO `__new_t`(cols) SELECT cols FROM `t` (R2-11). */
const REBUILD_INSERT =
  /^INSERT\s+INTO\s+`__new_(\w+)`\s*\(([^)]*)\)\s*SELECT\s+([\s\S]+?)\s+FROM\s+`(\w+)`$/i
const QUOTED_IDENTIFIER = /^(?:"[A-Za-z_]\w*"|`[A-Za-z_]\w*`)$/
const REBUILD_PREFIX = '__new_'

/** The first identifier captured by IDENT, starting at group `index`. */
function name(match: RegExpExecArray, index: number): string {
  return match[index] ?? match[index + 1] ?? match[index + 2] ?? ''
}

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
  const items = list.split(',').map((item) => item.trim())
  if (!items.every((item) => QUOTED_IDENTIFIER.test(item))) return null
  return items.map((item) => item.slice(1, -1))
}

/** The schema the migrations build, replayed statement by statement with no rows (§4). */
export function createSchemaDatabase(): DatabaseSync {
  return new DatabaseSync(':memory:')
}

function columnsOf(schema: DatabaseSync, table: string): string[] {
  const rows = schema.prepare('SELECT name FROM pragma_table_info(?)').all(table)
  return rows.map((row) => String(row.name))
}

/** Tables whose foreign keys would delete or rewrite their rows if `table` lost its rows. */
function cascadingChildren(schema: DatabaseSync, table: string): string[] {
  const tables = schema
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> ?")
    .all(table)
    .map((row) => String(row.name))
  return tables.filter((child) =>
    schema
      .prepare('SELECT "table", on_delete FROM pragma_foreign_key_list(?)')
      .all(child)
      .some(
        (key) =>
          String(key.table) === table &&
          ['CASCADE', 'SET NULL', 'SET DEFAULT'].includes(String(key.on_delete).toUpperCase()),
      ),
  )
}

/** One file's reviewed-removal markers, and which of them a statement has used. */
class Markers {
  readonly #declared: Set<string>
  readonly #used = new Set<string>()

  constructor(sql: string) {
    this.#declared = new Set([...sql.matchAll(MARKER)].map((match) => match[1] ?? ''))
  }

  /** True, and recorded as used, when the file declares this removal. */
  allows(target: string): boolean {
    if (!this.#declared.has(target)) return false
    this.#used.add(target)
    return true
  }

  unused(): string[] {
    return [...this.#declared].filter((target) => !this.#used.has(target))
  }
}

/** Per-file state while statements are checked. */
interface FileState {
  readonly name: string
  readonly schema: DatabaseSync
  readonly markers: Markers
  readonly out: string[]
  /** Tables fully copied into `__new_t`, not yet dropped. */
  readonly copied: Set<string>
  /** Tables dropped after a full copy, waiting for `__new_t` to be renamed back. */
  readonly awaitingRename: Set<string>
}

function fail(state: FileState, message: string): void {
  state.out.push(`${state.name}: ${message}`)
}

function apply(state: FileState, statement: string): void {
  try {
    state.schema.exec(statement)
  } catch {
    fail(state, `a schema statement does not apply (${statement.slice(0, 40)}…).`)
  }
}

/**
 * A rebuild copies exactly the same ordered columns from the original table into its `__new_`
 * table. Every copied column must exist in both tables (SQLite reads a double-quoted unknown
 * column as a string literal, so a missing one would copy its own name into every row), and
 * every original column must be copied unless the file marks its removal as reviewed.
 */
function checkRebuildCopy(state: FileState, statement: string): boolean {
  const match = REBUILD_INSERT.exec(statement)
  if (match === null) return false
  const [, target, into, select, source] = match
  if (source === undefined || target !== source) return false
  const columns = identifiers(into ?? '')
  const copied = identifiers(select ?? '')
  if (columns === null || copied === null || columns.join(',') !== copied.join(',')) return false
  const original = columnsOf(state.schema, source)
  const rebuilt = new Set(columnsOf(state.schema, `${REBUILD_PREFIX}${source}`))
  if (!copied.every((column) => original.includes(column) && rebuilt.has(column))) return false
  const left = original.filter((column) => !copied.includes(column))
  const unreviewed = left.filter((column) => !state.markers.allows(`${source}.${column}`))
  if (unreviewed.length > 0) {
    fail(
      state,
      `the rebuild of ${source} does not copy ${unreviewed.join(', ')}; copy every column, or mark each removal "-- reviewed-removal: ${source}.<column>".`,
    )
  }
  state.copied.add(source)
  return true
}

function checkDropTable(state: FileState, table: string, statement: string): void {
  const children = cascadingChildren(state.schema, table)
  if (children.length > 0) {
    fail(state, `DROP TABLE ${table} would cascade into ${children.join(', ')}.`)
    return
  }
  if (state.copied.delete(table)) {
    state.awaitingRename.add(table)
  } else if (!state.markers.allows(table)) {
    fail(
      state,
      `DROP TABLE ${table} would erase its rows; copy them into ${REBUILD_PREFIX}${table} first, or mark it "-- reviewed-removal: ${table}".`,
    )
    return
  }
  apply(state, statement)
}

function checkAlterTable(state: FileState, table: string, change: string, statement: string): void {
  if (ADD_COLUMN.test(change)) {
    apply(state, statement)
    return
  }
  const renameTable = RENAME_TABLE.exec(change)
  if (renameTable !== null) {
    const to = name(renameTable, 1)
    const finishesRebuild = table === `${REBUILD_PREFIX}${to}` && state.awaitingRename.delete(to)
    if (finishesRebuild || state.markers.allows(table)) {
      apply(state, statement)
    } else {
      fail(state, `renaming table ${table} needs "-- reviewed-removal: ${table}".`)
    }
    return
  }
  const renameColumn = RENAME_COLUMN.exec(change)
  const dropColumn = DROP_COLUMN.exec(change)
  const column =
    renameColumn !== null ? name(renameColumn, 1) : dropColumn !== null ? name(dropColumn, 1) : null
  if (column === null) {
    fail(state, `only ADD COLUMN, RENAME and DROP COLUMN are allowed (${statement.slice(0, 40)}…).`)
  } else if (state.markers.allows(`${table}.${column}`)) {
    apply(state, statement)
  } else {
    fail(
      state,
      `${renameColumn !== null ? 'renaming' : 'dropping'} ${table}.${column} needs "-- reviewed-removal: ${table}.${column}".`,
    )
  }
}

function checkStatement(state: FileState, statement: string): void {
  if (SCHEMA_ONLY.some((pattern) => pattern.test(statement))) {
    apply(state, statement)
    return
  }
  if (CREATE_TABLE.test(statement)) {
    if (ON_CONFLICT.test(statement)) {
      fail(state, `ON CONFLICT clauses are not allowed (${statement.slice(0, 40)}…).`)
    } else {
      apply(state, statement)
    }
    return
  }
  const drop = DROP_TABLE.exec(statement)
  if (drop !== null) {
    checkDropTable(state, name(drop, 1), statement)
    return
  }
  const alter = ALTER_TABLE.exec(statement)
  if (alter !== null) {
    checkAlterTable(state, name(alter, 1), alter[4] ?? '', statement)
    return
  }
  // Rebuild copies are checked, never run: the replayed schema holds no rows.
  if (/^INSERT\b/i.test(statement) && checkRebuildCopy(state, statement)) return
  fail(state, `only schema statements are allowed (${statement.slice(0, 40)}…).`)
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
  const state: FileState = {
    name,
    schema,
    markers: new Markers(sql),
    out: [],
    copied: new Set(),
    awaitingRename: new Set(),
  }
  if (sql.includes(MOCK_ISSUER)) fail(state, 'migrations must not mention the mock issuer.')
  // Wrangler's own splitter, which understands quotes and comments, as `d1 migrations apply`.
  for (const raw of unstable_splitSqlQuery(sql)) {
    const statement = stripLeadingComments(raw)
    if (statement !== '') checkStatement(state, statement)
  }
  for (const table of [...state.copied, ...state.awaitingRename]) {
    fail(
      state,
      `the rebuild of ${table} is unfinished; drop ${table} and rename ${REBUILD_PREFIX}${table} back.`,
    )
  }
  for (const target of state.markers.unused()) {
    fail(state, `"-- reviewed-removal: ${target}" matches no removal in this file.`)
  }
  return state.out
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
