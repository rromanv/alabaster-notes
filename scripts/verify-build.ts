/**
 * Fails the build unless the emitted files meet PLAN.md §7.2 and §17 A1.
 * Usage: node scripts/verify-build.ts <dist-dir>
 */
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { checkPlacement } from './bundle-checks.ts'
import { BUILD_MAPS, chunkMapPath, type ChunkRecord } from './chunk-map.ts'
import { CONTENT_SECURITY_POLICY, renderHeadersFile } from './csp.ts'
import {
  checkIndexHtml,
  checkWebManifest,
  identityHeaderMentions,
  isForeignUrl,
} from './html-checks.ts'
import { resolveOcrBundle } from './ocr-assets.ts'

// `_headers` is Cloudflare config; `splash/**` PNGs are cached natively by iOS SpringBoard;
// `ocr/**` holds opt-in local OCR/PDF workers, WASM decoders and language packs (G1 IMP-08).
const NOT_PRECACHED = new Set(['sw.js', 'robots.txt', '_headers'])
const isNotPrecached = (file: string): boolean =>
  NOT_PRECACHED.has(file) || file.startsWith('splash/') || file.startsWith('ocr/')
// Minifiers may emit the define as a "", '' or `` string literal.
const BUILD_ID_LITERAL = /["'`](\d{14}-[0-9a-f]{8})["'`]/g
const MANIFEST_START = '[{"integrity":"sha384-'

interface Entry {
  readonly url: string
  readonly revision: string | null
  readonly integrity: string
}

const failures: string[] = []
function fail(message: string): void {
  failures.push(message)
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
}

function digest(algorithm: 'md5' | 'sha384', bytes: Buffer, encoding: 'hex' | 'base64'): string {
  return createHash(algorithm).update(bytes).digest(encoding)
}

/** Extracts the one JSON array that workbox-build injected (fast-json-stable-stringify). */
function extractManifest(sw: string): Entry[] | null {
  const start = sw.indexOf(MANIFEST_START)
  if (start === -1 || sw.indexOf(MANIFEST_START, start + 1) !== -1) {
    fail('dist/sw.js must contain exactly one injected precache manifest.')
    return null
  }
  let depth = 0
  let inString = false
  for (let i = start; i < sw.length; i++) {
    const char = sw[i]
    if (inString) {
      if (char === '\\') i++
      else if (char === '"') inString = false
    } else if (char === '"') {
      inString = true
    } else if (char === '[' || char === '{') {
      depth++
    } else if (char === ']' || char === '}') {
      depth--
      if (depth === 0) return JSON.parse(sw.slice(start, i + 1)) as Entry[]
    }
  }
  fail('The injected precache manifest is not valid JSON.')
  return null
}

async function verifyManifestEntries(dist: string, files: string[], sw: string): Promise<void> {
  const manifest = extractManifest(sw)
  if (manifest === null) return
  const expected = new Map<string, Entry>()
  for (const file of files) {
    if (isNotPrecached(file)) continue
    const bytes = await readFile(join(dist, file))
    const url = file === 'index.html' ? '/' : `/${file}`
    const revision = file.startsWith('assets/') ? null : digest('md5', bytes, 'hex')
    expected.set(url, { url, revision, integrity: `sha384-${digest('sha384', bytes, 'base64')}` })
  }
  const seen = new Set<string>()
  for (const entry of manifest) {
    if (seen.has(entry.url)) fail(`Duplicate precache entry ${entry.url}.`)
    seen.add(entry.url)
    const want = expected.get(entry.url)
    if (want === undefined) {
      fail(`Extra precache entry ${entry.url}.`)
      continue
    }
    if (entry.revision !== want.revision) fail(`Wrong revision for ${entry.url}.`)
    if (entry.integrity !== want.integrity) fail(`Integrity mismatch for ${entry.url}.`)
  }
  for (const url of expected.keys()) {
    if (!seen.has(url)) fail(`Missing precache entry ${url}.`)
  }
}

function verifyBuildId(sw: string, entryBundle: string | null): void {
  const ids = new Set([...sw.matchAll(BUILD_ID_LITERAL)].map((match) => match[1]))
  if (ids.size !== 1) {
    fail(`dist/sw.js must embed exactly one BUILD_ID; found ${ids.size}.`)
    return
  }
  const [buildId] = [...ids]
  if (buildId === undefined) return
  const fromEnv = process.env.BUILD_ID
  if (fromEnv !== undefined && fromEnv !== '' && fromEnv !== buildId) {
    fail(`BUILD_ID ${buildId} in dist/sw.js differs from the requested ${fromEnv}.`)
  }
  if (entryBundle === null || !new RegExp(`["'\`]${buildId}["'\`]`).test(entryBundle)) {
    fail(`The app entry bundle does not embed the worker's BUILD_ID ${buildId}.`)
  }
}

function verifyIndexHtml(html: string): string | null {
  const report = checkIndexHtml(html, CONTENT_SECURITY_POLICY)
  for (const failure of report.failures) fail(failure)
  return report.entryScript
}

async function verifyWebManifest(dist: string, files: string[]): Promise<void> {
  const raw = await readFile(join(dist, 'manifest.webmanifest'), 'utf8').catch(() => null)
  if (raw === null) {
    fail('dist/manifest.webmanifest is missing.')
    return
  }
  const manifest = JSON.parse(raw) as Record<string, unknown>
  for (const failure of checkWebManifest(manifest, files)) fail(failure)
}

async function verifyCss(dist: string, files: string[]): Promise<void> {
  for (const file of files.filter((name) => name.endsWith('.css'))) {
    const css = await readFile(join(dist, file), 'utf8')
    for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
      if (isForeignUrl(match[1] ?? '')) fail(`${file} loads ${match[1] ?? ''} from another origin.`)
    }
    for (const match of css.matchAll(/@import\s+(?:url\()?\s*["']?([^"');\s]+)/gi)) {
      if (isForeignUrl(match[1] ?? ''))
        fail(`${file} imports ${match[1] ?? ''} from another origin.`)
    }
  }
}

/** `_headers` must be exactly one `/*` block with the three PLAN.md §7 headers and no Cache-Control. */
async function verifyHeadersFile(dist: string): Promise<void> {
  const raw = await readFile(join(dist, '_headers'), 'utf8').catch(() => null)
  if (raw === null) {
    fail('dist/_headers is missing.')
    return
  }
  if (raw !== renderHeadersFile()) {
    fail(
      'dist/_headers differs from the PLAN.md §7 static headers (scripts/csp.ts renderHeadersFile).',
    )
  }
}

/** No emitted file may name an identity header (A3 PLAN.md §7). */
async function verifyNoIdentityHeaders(dist: string, files: string[]): Promise<void> {
  for (const file of files) {
    const text = await readFile(join(dist, file), 'latin1')
    for (const name of identityHeaderMentions(text)) fail(`${file} mentions the ${name} header.`)
  }
}

/** Lazy chunks stay lazy and precached (B2 PLAN.md §9). */
async function verifyPlacement(dist: string, sw: string): Promise<void> {
  const root = join(import.meta.dirname, '..')
  const path = chunkMapPath(root, dist, 'main')
  const map = await readFile(path, 'utf8').catch(() => null)
  if (map === null) {
    fail(`${path} is missing; the chunk-map plugin didn't run.`)
    return
  }
  const { chunks } = JSON.parse(map) as { chunks: ChunkRecord[] }
  const precached = new Set((extractManifest(sw) ?? []).map((entry) => entry.url))
  for (const failure of checkPlacement(chunks, precached)) fail(failure)
  const workerMap = JSON.parse(await readFile(chunkMapPath(root, dist, 'pixels'), 'utf8')) as {
    chunks: ChunkRecord[]
  }
  if (
    !workerMap.chunks.some(
      (chunk) => chunk.isEntry && chunk.modules.includes('src/client/import/ocr/pixel-worker.ts'),
    )
  )
    fail('Missing pixel worker entry.')
  for (const chunk of workerMap.chunks) {
    if (
      !precached.has(`/${chunk.fileName}`) ||
      chunk.modules.some((id) => !id.startsWith('src/client/import/ocr/'))
    )
      fail(`Pixel worker must be first-party and precached: ${chunk.fileName}`)
  }
}

/** Opt-in `/ocr/**` assets exist, match node_modules SHA-384, and stay out of initial precache (G1). */
async function verifyOcrAssets(dist: string, files: string[], sw: string): Promise<void> {
  const root = join(import.meta.dirname, '..')
  const bundle = resolveOcrBundle(root)
  const expected = new Map(bundle.files.map((item) => [item.entry.file, item]))
  const precached = new Set((extractManifest(sw) ?? []).map((entry) => entry.url))
  const emittedOcr = files.filter((file) => file.startsWith('ocr/'))

  for (const [file, item] of expected) {
    if (!files.includes(file)) {
      fail(`Missing opt-in OCR/PDF asset ${file}.`)
      continue
    }
    const bytes = await readFile(join(dist, file))
    const actualIntegrity = `sha384-${digest('sha384', bytes, 'base64')}`
    if (actualIntegrity !== item.entry.integrity) {
      fail(`Integrity mismatch for opt-in OCR/PDF asset ${file}.`)
    }
    if (precached.has(item.entry.url)) {
      fail(`Opt-in OCR/PDF asset ${item.entry.url} must not be precached on initial install.`)
    }
  }
  for (const file of emittedOcr) {
    if (!expected.has(file)) fail(`Unexpected file under dist/ocr/: ${file}.`)
  }
}

/**
 * Complete notices (B2 PLAN.md §6.4; B1.1 PLAN.md §4.3; G1 PLAN.md §2): every shipped piece is in
 * the provenance inventory, every license is allowed (or owner-approved for tesseract.js-core
 * embeds) and has its texts, every emitted file is accounted for, nothing mentions ChordSheetJS,
 * and the committed notices list exactly what this build ships.
 */
async function verifyNotices(dist: string, files: string[]): Promise<void> {
  const notices = await import('./notices.ts')
  const { BUILD_OUTPUTS } = await import('./provenance.ts')
  const root = join(import.meta.dirname, '..')
  const bundle = resolveOcrBundle(root)
  const facts = notices.readBuild(dist)
  const collected = notices.collectEntries(facts)
  for (const failure of collected.failures) fail(failure)
  for (const failure of notices.checkInventory(facts)) fail(failure)
  for (const failure of notices.checkEntries(collected.entries)) fail(failure)
  for (const failure of notices.checkCredits(facts)) fail(failure)

  const hash = async (path: string): Promise<string> =>
    digest('sha384', await readFile(path), 'hex')
  const publicFiles = new Map<string, string>()
  for (const file of await listFiles(join(root, 'public'))) {
    publicFiles.set(file, await hash(join(root, 'public', file)))
  }
  const staticFiles = new Map<string, string>()
  for (const item of bundle.files) staticFiles.set(item.entry.file, item.sha384Hex)
  const emitted = new Map<string, string>()
  for (const file of files) emitted.set(file, await hash(join(dist, file)))
  for (const failure of notices.checkEmitted(
    files,
    facts,
    publicFiles,
    emitted,
    BUILD_OUTPUTS,
    staticFiles,
  )) {
    fail(failure)
  }

  const texts = [
    { name: 'pnpm-lock.yaml', text: await readFile(join(root, 'pnpm-lock.yaml'), 'utf8') },
    ...(await Promise.all(
      BUILD_MAPS.map(async (label) => {
        const path = chunkMapPath(root, dist, label)
        return { name: relative(root, path), text: await readFile(path, 'utf8') }
      }),
    )),
    ...(await Promise.all(
      files.map(async (file) => ({
        name: `${dist}/${file}`,
        text: await readFile(join(dist, file), 'latin1'),
      })),
    )),
  ]
  for (const failure of notices.findChordSheetJS(texts)) fail(failure)
  for (const failure of notices.checkSingleVersions(facts.packages.keys())) fail(failure)

  const committed = await readFile(notices.NOTICES_FILE, 'utf8')
  if (committed !== notices.renderNotices(notices.noticesOf(collected.entries))) {
    fail('src/client/legal/notices.generated.ts is out of date: run `pnpm notices` and commit it.')
  }
}

async function main(): Promise<void> {
  const dist = process.argv[2] ?? 'dist'
  const files = await listFiles(dist)
  const sw = await readFile(join(dist, 'sw.js'), 'utf8')
  const html = await readFile(join(dist, 'index.html'), 'utf8')

  await verifyManifestEntries(dist, files, sw)
  const entrySrc = verifyIndexHtml(html)
  const entryBundle =
    entrySrc === null ? null : await readFile(join(dist, entrySrc), 'utf8').catch(() => null)
  verifyBuildId(sw, entryBundle)
  await verifyWebManifest(dist, files)
  await verifyCss(dist, files)
  await verifyHeadersFile(dist)
  await verifyNoIdentityHeaders(dist, files)
  await verifyOcrAssets(dist, files, sw)
  await verifyPlacement(dist, sw)
  await verifyNotices(dist, files)

  if (failures.length > 0) {
    process.stderr.write(`verify-build: ${dist} failed:\n- ${failures.join('\n- ')}\n`)
    process.exit(1)
  }
  process.stdout.write(`verify-build: ${dist} OK (${files.length} files)\n`)
}

await main()
