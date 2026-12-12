import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { chunkMapPath, type ChunkMap } from './chunk-map.ts'
import { resolveOcrBundle } from './ocr-assets.ts'
import {
  ALLOWED_LICENSES,
  COPIED,
  CSS_PACKAGES,
  HELPER_PACKAGES,
  HELPERS,
  PACKAGES,
  STATIC_ASSET_PACKAGES,
  type Embedded,
  type Review,
  type TextSource,
  REVIEWED_CREDITS,
} from './provenance.ts'

/**
 * Third-party notices (B2 PLAN.md §6.4; B1.1 PLAN.md §4, §12 AM1, AM11, AM12). Lists every piece
 * of third-party code the client and service-worker output ship: bundled packages, packages a
 * stylesheet imports, helpers the build tools inject, code carried inside a package's files and
 * code copied into `src/`, each with its version, license and license texts. `pnpm notices` writes
 * src/client/legal/notices.generated.ts; `verify-build` runs the checks below and fails when the
 * committed file no longer matches the build.
 */
export interface Notice {
  /** `name@version`, or the name alone when the code has no version. */
  readonly id: string
  readonly name: string
  readonly version: string | null
  readonly license: string
  readonly texts: readonly { readonly file: string; readonly text: string }[]
}

const ROOT = resolve(import.meta.dirname, '..')
export const NOTICES_FILE = join(ROOT, 'src', 'client', 'legal', 'notices.generated.ts')

/** `node_modules/.pnpm/a@1/node_modules/@scope/b/x.js` → `@scope/b`. */
export function packageOf(modulePath: string): string | null {
  const marker = 'node_modules/'
  const at = modulePath.lastIndexOf(marker)
  if (at === -1) return null
  const rest = modulePath.slice(at + marker.length).split('/')
  const [first, second] = rest
  if (first === undefined || first === '.pnpm') return null
  return first.startsWith('@') && second !== undefined ? `${first}/${second}` : first
}

/** What the build ships, read from its chunk maps. */
export interface BuildFacts {
  /** Bundled packages by `name@version`: their directory and the bundled paths inside it. */
  readonly packages: ReadonlyMap<
    string,
    { readonly dir: string; readonly files: readonly string[] }
  >
  /** Packages a `src/**\/*.css` module imports, by `name@version`, with their directory. */
  readonly cssPackages: ReadonlyMap<string, string>
  /** Modules that are neither in `node_modules` nor first-party (`src/`, `index.html`). */
  readonly injected: ReadonlySet<string>
  /** Every chunk file in the maps. */
  readonly chunkFiles: ReadonlySet<string>
  /** CSS modules in the maps. */
  readonly cssModules: ReadonlySet<string>
  /** CSS files the chunks' modules were built into. */
  readonly cssFiles: ReadonlySet<string>
  /** Bare stylesheet imports that resolve to no installed package. */
  readonly unresolvedCss: readonly string[]
  /** The stylesheets read inside each CSS package, for the credit check. */
  readonly cssPackageFiles: ReadonlyMap<string, readonly string[]>
  /** Packages shipped verbatim as same-origin static assets (e.g. `/ocr/**`), by `name@version`. */
  readonly staticPackages?: ReadonlyMap<
    string,
    { readonly dir: string; readonly files: readonly string[] }
  >
}

function versionOf(dir: string): string {
  return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string })
    .version
}

function declaredLicenseOf(dir: string): string {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { license?: unknown }
  return typeof pkg.license === 'string' ? pkg.license : 'UNKNOWN'
}

/** A package's dependency, from the parent's real directory (never root hoisting). */
function dependencyDir(parentDir: string, parentName: string, name: string): string | null {
  const nodeModules = parentDir.slice(0, parentDir.length - parentName.length)
  const dir = join(nodeModules, name)
  return existsSync(join(dir, 'package.json')) ? realpathSync(dir) : null
}

/** A dependency path walked from `dir` (`['lie', 'immediate']`). */
function walk(dir: string, name: string, path: readonly string[]): string | null {
  let current = dir
  let currentName = name
  for (const next of path) {
    const found = dependencyDir(current, currentName, next)
    if (found === null) return null
    current = found
    currentName = next
  }
  return current
}

/**
 * Every `@import` source of a stylesheet: quoted, or in `url()` with or without quotes, with or
 * without a space after `@import` (any case). Comments are removed first.
 */
function importSources(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const pattern =
    /@import\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')/gi
  return [...code.matchAll(pattern)].map(([, a, b, c, d, e]) => a ?? b ?? c ?? d ?? e ?? '')
}

/** A URL scheme (`https:`, `data:`, `chrome-extension:`), which no stylesheet check can follow. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** The package a file inside `node_modules` belongs to, as its directory and `name@version`. */
function packageAt(file: string): { name: string; dir: string; id: string } | null {
  const name = packageOf(file)
  if (name === null) return null
  const at = file.lastIndexOf(`node_modules/${name}/`)
  const dir = file.slice(0, at + `node_modules/${name}`.length)
  return existsSync(join(dir, 'package.json'))
    ? { name, dir, id: `${name}@${versionOf(dir)}` }
    : null
}

/** Where a package's stylesheets resolve bare imports: beside it, in `.pnpm/<pkg>@<v>/node_modules`. */
function importBase(dir: string, name: string): string {
  return resolve(dir, ...name.split('/').map(() => '..'), '..')
}

/** A stylesheet's bare imports, as the package name and the path inside it (`''` for its entry). */
export function cssBareImports(css: string): { name: string; subpath: string }[] {
  const imports: { name: string; subpath: string }[] = []
  for (const source of importSources(css)) {
    if (/^(?:\.{1,2}\/|\/)/.test(source) || SCHEME.test(source)) continue
    const parts = source.split('/')
    const size = source.startsWith('@') ? 2 : 1
    imports.push({ name: parts.slice(0, size).join('/'), subpath: parts.slice(size).join('/') })
  }
  return imports
}

/** The packages a stylesheet imports by bare name. */
export function cssImports(css: string): string[] {
  return cssBareImports(css).map(({ name }) => name)
}

/** The stylesheets a stylesheet imports by relative path. */
export function cssRelativeImports(css: string): string[] {
  return importSources(css).filter((source) => /^\.{1,2}\//.test(source))
}

/** Imports the check can't follow (an absolute path or a URL); the build fails on them. */
export function cssUnsupportedImports(css: string): string[] {
  return importSources(css).filter((source) => source.startsWith('/') || SCHEME.test(source))
}

/** The path an `exports` entry gives a stylesheet: a string, or its `style` or `default`. */
function exportPath(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (typeof entry !== 'object' || entry === null) return undefined
  const { style, default: fallback } = entry as { style?: unknown; default?: unknown }
  if (typeof style === 'string') return style
  return typeof fallback === 'string' ? fallback : undefined
}

/**
 * The stylesheet an import of `subpath` in a package resolves to: its `exports` entry, then the
 * file itself; for the package's own entry, `exports["."]`, `style`, or `index.css`.
 */
function styleFile(dir: string, subpath: string): string | null {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    style?: string
    exports?: unknown
  }
  // `exports` as Node reads it: a string or a conditions object stands for `"."` alone.
  const raw = manifest.exports
  const entries: Record<string, unknown> =
    typeof raw === 'object' && raw !== null && Object.keys(raw).some((key) => key.startsWith('.'))
      ? (raw as Record<string, unknown>)
      : raw === undefined
        ? {}
        : { '.': raw }
  const exported = (key: string): string | undefined => {
    const exact = exportPath(entries[key])
    if (exact !== undefined) return exact
    // A pattern such as `"./*": "./dist/*"`; the longest prefix wins, as in Node.
    const patterns = Object.entries(entries)
      .map(([pattern, target]) => ({ parts: pattern.split('*'), target }))
      .filter(({ parts }) => parts.length === 2)
      .sort((a, b) => (b.parts[0] ?? '').length - (a.parts[0] ?? '').length)
    for (const { parts, target } of patterns) {
      const [prefix = '', suffix = ''] = parts
      if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue
      if (key.length < prefix.length + suffix.length) continue
      const middle = key.slice(prefix.length, key.length - suffix.length)
      const mapped = exportPath(target)?.replaceAll('*', middle)
      if (mapped !== undefined) return mapped
    }
    return undefined
  }
  const candidates =
    subpath === ''
      ? [exported('.'), manifest.style, 'index.css']
      : [exported(`./${subpath}`), subpath, `${subpath}.css`]
  for (const candidate of candidates) {
    if (candidate === undefined) continue
    const path = join(dir, candidate)
    if (existsSync(path) && statSync(path).isFile()) return path
  }
  return null
}

/**
 * The packages the app's stylesheets reach through `@import`, following relative imports and
 * each package's own stylesheet, which the build inlines without listing them in the chunk map.
 */
export function readCssImports(
  cssModules: Iterable<string>,
  root = ROOT,
): {
  cssPackages: Map<string, string>
  cssPackageFiles: Map<string, string[]>
  unresolvedCss: string[]
} {
  const cssPackages = new Map<string, string>()
  const cssPackageFiles = new Map<string, string[]>()
  const unresolvedCss: string[] = []
  const seen = new Set<string>()
  // The package each visited stylesheet belongs to, for the credit check.
  const owners = new Map<string, { id: string; dir: string }>()
  const visit = (file: string, label: string, from: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    if (!existsSync(file)) {
      unresolvedCss.push(`${label} imports ${relative(root, file)}, which doesn't exist`)
      return
    }
    const css = readFileSync(file, 'utf8')
    const owner = owners.get(file)
    if (owner !== undefined) {
      const files = cssPackageFiles.get(owner.id) ?? []
      files.push(relative(owner.dir, file))
      cssPackageFiles.set(owner.id, files)
    }
    for (const source of cssUnsupportedImports(css)) {
      unresolvedCss.push(`${relative(root, file)} imports ${source}, which the check can't follow`)
    }
    for (const source of cssRelativeImports(css)) {
      const next = resolve(dirname(file), source)
      // A relative path into `node_modules` belongs to that package, wherever it starts from.
      const real = existsSync(next) ? realpathSync(next) : next
      const inside = packageAt(real)
      if (inside !== null) {
        cssPackages.set(inside.id, inside.dir)
        if (!owners.has(real)) owners.set(real, { id: inside.id, dir: inside.dir })
        visit(real, relative(root, file), importBase(inside.dir, inside.name))
        continue
      }
      if (owner !== undefined && !owners.has(next)) owners.set(next, owner)
      visit(next, relative(root, file), from)
    }
    for (const { name, subpath } of cssBareImports(css)) {
      const dir = join(from, 'node_modules', name)
      if (!existsSync(join(dir, 'package.json'))) {
        unresolvedCss.push(
          `${relative(root, file)} imports ${name}, which no installed package provides`,
        )
        continue
      }
      const real = realpathSync(dir)
      const id = `${name}@${versionOf(real)}`
      cssPackages.set(id, real)
      const target = styleFile(real, subpath)
      if (target === null) {
        const imported = subpath === '' ? name : `${name}/${subpath}`
        unresolvedCss.push(
          `${relative(root, file)} imports ${imported}, whose stylesheet can't be found`,
        )
        continue
      }
      if (!owners.has(target)) owners.set(target, { id, dir: real })
      visit(target, subpath === '' ? name : `${name}/${subpath}`, importBase(real, name))
    }
  }
  for (const module of cssModules) {
    if (module.startsWith('src/')) visit(join(root, module), module, root)
  }
  return { cssPackages, cssPackageFiles, unresolvedCss }
}

/**
 * Adds the packages of the stylesheets the build read (the chunk map's `stylesheets`, recorded
 * from `addWatchFile`), so a stylesheet counts whatever way the build resolved it.
 */
export function addStylesheets(
  stylesheets: Iterable<string>,
  cssPackages: Map<string, string>,
  cssPackageFiles: Map<string, string[]>,
  root = ROOT,
): void {
  for (const stylesheet of stylesheets) {
    const path = join(root, stylesheet)
    const inside = packageAt(existsSync(path) ? realpathSync(path) : path)
    if (inside === null) continue
    cssPackages.set(inside.id, inside.dir)
    const files = cssPackageFiles.get(inside.id) ?? []
    const file = relative(inside.dir, existsSync(path) ? realpathSync(path) : path)
    if (!files.includes(file)) files.push(file)
    cssPackageFiles.set(inside.id, files)
  }
}

export function readBuild(outDir: string, root = ROOT): BuildFacts {
  const packages = new Map<string, { dir: string; files: string[] }>()
  const injected = new Set<string>()
  const chunkFiles = new Set<string>()
  const cssModules = new Set<string>()
  const cssFiles = new Set<string>()
  const stylesheets = new Set<string>()
  for (const label of ['main', 'sw'] as const) {
    const path = chunkMapPath(root, outDir, label)
    if (!existsSync(path)) throw new Error(`Missing ${path}: run the build first.`)
    const map = JSON.parse(readFileSync(path, 'utf8')) as Partial<ChunkMap>
    if (map.chunks === undefined || map.stylesheets === undefined) {
      throw new Error(`${path} is from an older build: run the build again.`)
    }
    const { chunks } = map
    for (const stylesheet of map.stylesheets) stylesheets.add(stylesheet)
    for (const chunk of chunks) {
      chunkFiles.add(chunk.fileName)
      for (const file of chunk.css) cssFiles.add(file)
      for (const module of chunk.modules) {
        if (module.endsWith('.css')) cssModules.add(module)
        const name = packageOf(module)
        if (name === null) {
          if (!module.startsWith('src/') && module !== 'index.html') injected.add(module)
          continue
        }
        const at = module.lastIndexOf(`node_modules/${name}/`)
        const dir = join(root, module.slice(0, at), 'node_modules', name)
        const id = `${name}@${versionOf(dir)}`
        const entry = packages.get(id) ?? { dir, files: [] }
        entry.files.push(module.slice(at + `node_modules/${name}/`.length))
        packages.set(id, entry)
      }
    }
  }
  const { cssPackages, cssPackageFiles, unresolvedCss } = readCssImports(cssModules, root)
  addStylesheets(stylesheets, cssPackages, cssPackageFiles, root)
  const staticPackages = new Map<string, { dir: string; files: string[] }>()
  for (const item of resolveOcrBundle(root).files) {
    const dir = realpathSync(join(root, 'node_modules', item.spec.packageName))
    const id = `${item.spec.packageName}@${versionOf(dir)}`
    const entry = staticPackages.get(id) ?? { dir, files: [] }
    if (!entry.files.includes(item.spec.packagePath)) entry.files.push(item.spec.packagePath)
    staticPackages.set(id, entry)
  }
  return {
    packages,
    cssPackages,
    cssPackageFiles,
    staticPackages,
    injected,
    chunkFiles,
    cssModules,
    cssFiles,
    unresolvedCss,
  }
}

/** One notice before rendering, with what the checks need. */
export interface Entry extends Notice {
  /** The license the code declares (its package.json, or the inventory for other code). */
  readonly declared: string
  /** The reviewed `OR` choice, when there is one. */
  readonly reviewedDeclared: string | undefined
  /** Owner-approved non-standard permissive licenses scoped strictly to this entry (G1 AM3). */
  readonly approvedLicenses?: readonly string[]
}

function nameOf(id: string): string {
  return id.slice(0, id.lastIndexOf('@'))
}

function readText(dir: string | null, source: TextSource): { file: string; text: string } {
  if ('repo' in source)
    return {
      file: source.repo.split('/').pop() ?? source.repo,
      text: readFileSync(join(ROOT, source.repo), 'utf8'),
    }
  if (dir === null) throw new Error(`No package directory for ${source.file}.`)
  const whole = readFileSync(join(dir, source.file), 'utf8')
  if (!('start' in source)) return { file: source.file, text: whole }
  const start = whole.indexOf(source.start)
  const end = start === -1 ? -1 : whole.indexOf(source.end, start + source.start.length)
  if (start === -1 || end === -1)
    throw new Error(`The reviewed excerpt of ${source.file} no longer matches.`)
  return { file: source.label, text: whole.slice(start, end).trimEnd() + '\n' }
}

function defaultTexts(dir: string): { file: string; text: string }[] {
  return readdirSync(dir)
    .filter((file) => /^(licen[cs]e|notice|copying)/i.test(file))
    .sort()
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }))
}

function packageEntry(id: string, dir: string, review: Review | undefined): Entry {
  const declared = declaredLicenseOf(dir)
  const texts = [
    ...(review?.texts?.map((source) => readText(dir, source)) ?? defaultTexts(dir)),
    ...(review?.extraTexts?.map((source) => readText(dir, source)) ?? []),
  ]
  return {
    id,
    name: nameOf(id),
    version: versionOf(dir),
    license: review?.license ?? declared,
    texts,
    declared,
    reviewedDeclared: review?.declared,
  }
}

/**
 * Embedded or copied code. `dir` is its installed package, if any; its texts are read from there,
 * or else from `owner`'s directory (a reviewed excerpt of the owner's files) or the repository.
 */
function embeddedEntry(embedded: Embedded, dir: string | null, owner: string | null): Entry {
  return {
    id: embedded.version === null ? embedded.name : `${embedded.name}@${embedded.version}`,
    name: embedded.name,
    version: embedded.version,
    license: embedded.license,
    texts: embedded.texts.map((source) => readText(dir ?? owner, source)),
    declared: dir === null ? embedded.license : declaredLicenseOf(dir),
    reviewedDeclared: undefined,
    ...(embedded.approvedLicenses === undefined
      ? {}
      : { approvedLicenses: embedded.approvedLicenses }),
  }
}

export interface Collected {
  readonly entries: readonly Entry[]
  /** Problems found while resolving the inventory (a moved file, a changed embedded version). */
  readonly failures: readonly string[]
}

/** Every notice for a build, from its facts and the inventory. */
export function collectEntries(facts: BuildFacts): Collected {
  const entries: Entry[] = []
  const failures: string[] = []
  const add = (make: () => Entry): void => {
    try {
      entries.push(make())
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  const addEmbeds = (owner: string, dir: string, review: Review | undefined): void => {
    for (const embedded of review?.embeds ?? []) {
      const embeddedDir = embedded.path === null ? null : walk(dir, nameOf(owner), embedded.path)
      if (embedded.path !== null && embeddedDir === null) {
        failures.push(`${owner} no longer has ${embedded.path.join(' → ')}.`)
        continue
      }
      if (embeddedDir !== null && versionOf(embeddedDir) !== embedded.version) {
        failures.push(
          `${owner} now carries ${embedded.name}@${versionOf(embeddedDir)}, not ${String(embedded.version)}: review it.`,
        )
      }
      add(() => embeddedEntry(embedded, embeddedDir, dir))
    }
  }
  for (const [id, { dir }] of facts.packages) {
    add(() => packageEntry(id, dir, PACKAGES[id]))
    addEmbeds(id, dir, PACKAGES[id])
  }
  for (const [id, dir] of facts.cssPackages) {
    add(() => packageEntry(id, dir, CSS_PACKAGES[id]))
    addEmbeds(id, dir, CSS_PACKAGES[id])
  }
  for (const [id, { dir }] of facts.staticPackages ?? []) {
    add(() => packageEntry(id, dir, STATIC_ASSET_PACKAGES[id]))
    addEmbeds(id, dir, STATIC_ASSET_PACKAGES[id])
  }
  const helperNames = new Set([...facts.injected].flatMap((module) => HELPERS[module] ?? []))
  for (const [id, review] of Object.entries(HELPER_PACKAGES)) {
    if (!helperNames.has(nameOf(id))) continue
    const [first = '', ...rest] = review.path
    const start = join(ROOT, 'node_modules', first)
    const real = existsSync(start) ? walk(realpathSync(start), first, rest) : null
    if (real === null) {
      failures.push(`${id} can't be found.`)
      continue
    }
    const found = `${nameOf(id)}@${versionOf(real)}`
    if (found !== id) failures.push(`The build now uses ${found}, not ${id}: review it.`)
    add(() => packageEntry(id, real, review))
    addEmbeds(id, real, review)
  }
  for (const copied of COPIED) add(() => embeddedEntry(copied, null, null))
  // One notice per id: a package can be both bundled and carried by another.
  const unique = new Map<string, Entry>()
  for (const entry of entries) {
    const seen = unique.get(entry.id)
    if (seen === undefined) unique.set(entry.id, entry)
    else if (seen.license !== entry.license)
      failures.push(`${entry.id} is listed with two licenses.`)
  }
  const sorted = [...unique.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.version ?? '').localeCompare(b.version ?? ''),
  )
  return { entries: sorted, failures }
}

/** Every bundled, imported or injected piece has an entry, and every entry matches the build. */
export function checkInventory(
  facts: BuildFacts,
  inventory: {
    readonly packages: Readonly<Record<string, Review>>
    readonly cssPackages: Readonly<Record<string, Review>>
    readonly staticPackages?: Readonly<Record<string, Review>>
    readonly helpers: Readonly<Record<string, string>>
    readonly helperPackages: Readonly<Record<string, unknown>>
  } = {
    packages: PACKAGES,
    cssPackages: CSS_PACKAGES,
    staticPackages: STATIC_ASSET_PACKAGES,
    helpers: HELPERS,
    helperPackages: HELPER_PACKAGES,
  },
): string[] {
  const failures: string[] = []
  for (const [id, { files }] of facts.packages) {
    const review = inventory.packages[id]
    if (review === undefined) {
      failures.push(`${id} is bundled but has no entry in scripts/provenance.ts.`)
      continue
    }
    for (const { path, reason } of review.unreviewed ?? []) {
      if (files.some((file) => file === path || file.startsWith(`${path}/`))) {
        failures.push(`${id} now bundles ${path}, which needs a new review: ${reason}.`)
      }
    }
  }
  for (const id of Object.keys(inventory.packages)) {
    if (!facts.packages.has(id))
      failures.push(`${id} is in scripts/provenance.ts but not in the build.`)
  }
  for (const id of facts.cssPackages.keys()) {
    if (inventory.cssPackages[id] === undefined) {
      failures.push(`A stylesheet imports ${id}, which has no entry in scripts/provenance.ts.`)
    }
  }
  for (const unresolved of facts.unresolvedCss) {
    failures.push(`${unresolved}.`)
  }
  for (const id of Object.keys(inventory.cssPackages)) {
    if (!facts.cssPackages.has(id))
      failures.push(`${id} is in scripts/provenance.ts but no stylesheet imports it.`)
  }
  const staticBuilt = facts.staticPackages ?? new Map()
  const staticReviewed = inventory.staticPackages ?? {}
  for (const id of staticBuilt.keys()) {
    if (staticReviewed[id] === undefined) {
      failures.push(`${id} ships static assets but has no entry in STATIC_ASSET_PACKAGES.`)
    }
  }
  for (const id of Object.keys(staticReviewed)) {
    if (!staticBuilt.has(id)) {
      failures.push(`${id} is in STATIC_ASSET_PACKAGES but ships no static assets.`)
    }
  }
  for (const module of facts.injected) {
    if (inventory.helpers[module] === undefined) {
      failures.push(`The build injects ${module}, which has no entry in scripts/provenance.ts.`)
    }
  }
  for (const module of Object.keys(inventory.helpers)) {
    if (!facts.injected.has(module))
      failures.push(`${module} is in scripts/provenance.ts but not in the build.`)
  }
  const used = new Set([...facts.injected].flatMap((module) => inventory.helpers[module] ?? []))
  for (const name of used) {
    if (!Object.keys(inventory.helperPackages).some((id) => nameOf(id) === name)) {
      failures.push(`The helper package ${name} has no entry in scripts/provenance.ts.`)
    }
  }
  for (const id of Object.keys(inventory.helperPackages)) {
    if (!used.has(nameOf(id)))
      failures.push(`${id} is in scripts/provenance.ts but no helper uses it.`)
  }
  return failures
}

/** Parts of a license expression: `(MIT OR GPL-3.0-or-later)` → OR [MIT, GPL-3.0-or-later]. */
export function licenseParts(expression: string): {
  readonly operator: 'AND' | 'OR' | null
  readonly parts: string[]
} {
  const inner = expression
    .trim()
    .replace(/^\((.*)\)$/, '$1')
    .trim()
  if (/[()]/.test(inner)) return { operator: null, parts: [inner] }
  const and = inner.split(/\s+AND\s+/)
  const or = inner.split(/\s+OR\s+/)
  if (and.length > 1 && or.length > 1) return { operator: null, parts: [inner] }
  if (and.length > 1) return { operator: 'AND', parts: and }
  if (or.length > 1) return { operator: 'OR', parts: or }
  return { operator: null, parts: [inner] }
}

/** `(MIT AND Zlib)` → `MIT AND Zlib`. */
function normalLicense(expression: string): string {
  const { operator, parts } = licenseParts(expression)
  return parts.join(operator === null ? '' : ` ${operator} `)
}

/** Each notice has its texts and a license AGENTS.md allows (B1.1 PLAN.md §4.3). */
export function checkEntries(entries: readonly Entry[]): string[] {
  const failures: string[] = []
  for (const entry of entries) {
    if (entry.texts.length === 0 || entry.texts.some((text) => text.text.trim() === '')) {
      failures.push(`${entry.id} has no license text.`)
    }
    const declared = licenseParts(entry.declared)
    if (declared.operator === 'OR') {
      if (entry.reviewedDeclared !== entry.declared) {
        failures.push(`${entry.id} is licensed ${entry.declared}: record the reviewed choice.`)
      } else if (!declared.parts.includes(entry.license)) {
        failures.push(`${entry.id}: ${entry.license} isn't one of ${entry.declared}.`)
      }
    } else if (normalLicense(entry.license) !== normalLicense(entry.declared)) {
      failures.push(`${entry.id} declares ${entry.declared} but is shown as ${entry.license}.`)
    }
    const shown = licenseParts(entry.license)
    if (shown.operator === 'OR')
      failures.push(`${entry.id} is shown with an unresolved OR license.`)
    for (const part of shown.parts) {
      if (!ALLOWED_LICENSES.has(part) && !(entry.approvedLicenses?.includes(part) ?? false)) {
        failures.push(`${entry.id} is licensed ${part}, which AGENTS.md doesn't allow.`)
      }
    }
    if (shown.operator === 'AND' && entry.texts.length < shown.parts.length) {
      failures.push(
        `${entry.id} is licensed ${entry.license} but ships ${String(entry.texts.length)} text(s).`,
      )
    }
  }
  return failures
}

/**
 * Every emitted file is accounted for (§12 AM1): a chunk file from the maps, CSS built from
 * reviewed modules, a verbatim copy of `public/`, or a listed first-party build output.
 */
export function checkEmitted(
  files: readonly string[],
  facts: Pick<BuildFacts, 'chunkFiles' | 'cssModules' | 'cssFiles' | 'packages'>,
  publicFiles: ReadonlyMap<string, string>,
  emittedHashes: ReadonlyMap<string, string>,
  buildOutputs: Readonly<Record<string, string>>,
  staticFiles: ReadonlyMap<string, string> = new Map(),
): string[] {
  const failures: string[] = []
  const reviewedCss = [...facts.cssModules].every(
    (module) =>
      module.startsWith('src/') ||
      [...facts.packages.keys()].some((id) => packageOf(module) === nameOf(id)),
  )
  for (const file of files) {
    if (facts.chunkFiles.has(file)) continue
    if (facts.cssFiles.has(file) && reviewedCss) continue
    const fromPublic = publicFiles.get(file)
    if (fromPublic !== undefined) {
      if (fromPublic !== emittedHashes.get(file))
        failures.push(`${file} differs from public/${file}.`)
      continue
    }
    const fromStatic = staticFiles.get(file)
    if (fromStatic !== undefined) {
      if (fromStatic !== emittedHashes.get(file))
        failures.push(`${file} differs from its static package source.`)
      continue
    }
    if (buildOutputs[file] !== undefined) continue
    failures.push(`${file} isn't accounted for: list its source in scripts/provenance.ts.`)
  }
  return failures
}

/** A comment that credits or copies someone else's code, or carries a copyright line. */
const CREDIT =
  /\b(?:credit:|copied from|copying|ported from|port of|adapted from|borrowed from|taken from|forked from|derived from|originally (?:by|from|written)|inspired by|based on https?:|copyright\b|\(c\) \d{4}|stackoverflow\.com|stackexchange\.com)/i

/** Comment lines with credits in a shipped package's files, and in its source maps' sources. */
export function creditLines(dir: string, files: readonly string[]): string[] {
  const found = new Set<string>()
  for (const file of files) {
    const path = join(dir, file)
    const texts = [readFileSync(path, 'utf8')]
    const map = [`${path}.map`, path.replace(/\.m?js$/, '.js.map')].find((candidate) =>
      existsSync(candidate),
    )
    if (map !== undefined) {
      try {
        const { sourcesContent } = JSON.parse(readFileSync(map, 'utf8')) as {
          sourcesContent?: (string | null)[]
        }
        for (const text of sourcesContent ?? []) if (text !== null) texts.push(text)
      } catch {
        // A source map that isn't JSON adds nothing to check.
      }
    }
    for (const text of texts) {
      for (const line of text.split('\n')) {
        const comment = line.trim()
        if (/^(?:\/\/|\/?\*|<!--)/.test(comment) && CREDIT.test(comment)) {
          found.add(comment.replace(/^[/*\s]+/, ''))
        }
      }
    }
  }
  return [...found]
}

/**
 * Every credit comment in the shipped packages must be reviewed in `REVIEWED_CREDITS`, and every
 * reviewed one must still be there (PR Round 2).
 */
export function checkCredits(
  facts: Pick<BuildFacts, 'packages' | 'cssPackages' | 'cssPackageFiles' | 'staticPackages'>,
  reviewed: Readonly<Record<string, Readonly<Record<string, string>>>> = REVIEWED_CREDITS,
  read: (dir: string, files: readonly string[]) => string[] = creditLines,
): string[] {
  const failures: string[] = []
  // JS packages by the files the chunk maps list; CSS packages by the stylesheets the build reads;
  // static OCR/PDF packages by their JS/MJS text files only (never scanning binary .wasm/.gz, AM9).
  const shipped = new Map<string, { dir: string; files: readonly string[] }>(facts.packages)
  for (const [id, dir] of facts.cssPackages) {
    const css = facts.cssPackageFiles.get(id) ?? []
    shipped.set(id, { dir, files: [...(shipped.get(id)?.files ?? []), ...css] })
  }
  for (const [id, { dir, files }] of facts.staticPackages ?? []) {
    const textFiles = files.filter((file) => /\.(?:m?js|cjs)$/.test(file))
    if (textFiles.length === 0) continue
    const existing = shipped.get(id)?.files ?? []
    const merged = [...new Set([...existing, ...textFiles])]
    shipped.set(id, { dir, files: merged })
  }
  for (const [id, { dir, files }] of shipped) {
    const known = Object.keys(reviewed[id] ?? {})
    const lines = read(dir, files)
    for (const line of lines) {
      if (!known.some((start) => line.startsWith(start))) {
        failures.push(
          `${id} has an unreviewed credit: "${line.slice(0, 100)}". Review it in REVIEWED_CREDITS.`,
        )
      }
    }
    for (const start of known) {
      if (!lines.some((line) => line.startsWith(start))) {
        failures.push(`${id}: the reviewed credit "${start}" is gone; update REVIEWED_CREDITS.`)
      }
    }
  }
  for (const id of Object.keys(reviewed)) {
    if (!shipped.has(id))
      failures.push(`REVIEWED_CREDITS lists ${id}, which the build doesn't ship.`)
  }
  return failures
}

/** No trace of ChordSheetJS anywhere (B1.1 PLAN.md §4.3, case-insensitive per §12 AM15). */
export function findChordSheetJS(
  texts: readonly { readonly name: string; readonly text: string }[],
): string[] {
  return texts
    .filter(({ text }) => /chordsheetjs/i.test(text))
    .map(({ name }) => `${name} mentions ChordSheetJS.`)
}

/**
 * One installed version of each package ships (MR PLAN-MIDREVIEW.md F23): a second copy of a
 * dependency, such as `@vueuse/core` resolved at two versions, fails the build instead of
 * doubling the bundle. Takes the bundled packages' `name@version` ids; code a package carries
 * inside its own files (an embed, like tailwind-merge's copy of clsx 1.2.1) isn't a second install.
 */
export function checkSingleVersions(ids: Iterable<string>): string[] {
  const versions = new Map<string, Set<string>>()
  for (const id of ids) {
    const name = nameOf(id)
    versions.set(name, (versions.get(name) ?? new Set()).add(id.slice(name.length + 1)))
  }
  return [...versions]
    .filter(([, found]) => found.size > 1)
    .map(
      ([name, found]) => `${name} ships at more than one version: ${[...found].sort().join(', ')}.`,
    )
}

export function noticesOf(entries: readonly Entry[]): Notice[] {
  return entries.map(({ id, name, version, license, texts }) => ({
    id,
    name,
    version,
    license,
    texts,
  }))
}

export function renderNotices(notices: readonly Notice[]): string {
  return [
    '// Generated by `pnpm notices` from the build (scripts/notices.ts). Do not edit by hand.',
    '// verify-build fails when this no longer matches what the build ships.',
    '',
    'export interface Notice {',
    '  /** `name@version`, or the name alone when the code has no version. */',
    '  readonly id: string',
    '  readonly name: string',
    '  readonly version: string | null',
    '  readonly license: string',
    '  readonly texts: readonly { readonly file: string; readonly text: string }[]',
    '}',
    '',
    `export const NOTICES: readonly Notice[] = ${JSON.stringify(notices, null, 2)}`,
    '',
  ].join('\n')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const facts = readBuild(process.argv[2] ?? 'dist')
  const { entries, failures } = collectEntries(facts)
  const problems = [
    ...failures,
    ...checkInventory(facts),
    ...checkEntries(entries),
    ...checkCredits(facts),
  ]
  if (problems.length > 0) {
    console.error(`Notices not written:\n- ${problems.join('\n- ')}`)
    process.exitCode = 1
  } else {
    writeFileSync(NOTICES_FILE, renderNotices(noticesOf(entries)))
    console.info(`Wrote ${NOTICES_FILE}`)
  }
}
