/**
 * Fails the build unless the emitted files meet PLAN.md §7.2 and §17 A1.
 * Usage: node scripts/verify-build.ts <dist-dir>
 */
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { CONTENT_SECURITY_POLICY } from './csp.ts'

const NOT_PRECACHED = new Set(['sw.js', 'robots.txt'])
// Minifiers may emit the define as a "", '' or `` string literal.
const BUILD_ID_LITERAL = /["'`](\d{14}-[0-9a-f]{8})["'`]/g
const MANIFEST_START = '[{"integrity":"sha384-'

const ENTITIES: Readonly<Record<string, string>> = {
  '&#39;': "'",
  '&quot;': '"',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
}

function decodeAttribute(value: string): string {
  return value.replace(/&#39;|&quot;|&amp;|&lt;|&gt;/g, (entity) => ENTITIES[entity] ?? entity)
}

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

function isForeign(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(value) && !value.startsWith('data:')
}

async function verifyManifestEntries(dist: string, files: string[], sw: string): Promise<void> {
  const manifest = extractManifest(sw)
  if (manifest === null) return
  const expected = new Map<string, Entry>()
  for (const file of files) {
    if (NOT_PRECACHED.has(file)) continue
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
  const head = /<head>\s*(<meta\b[^>]*>)/i.exec(html)?.[1] ?? ''
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(head)?.[1]
  if (csp === undefined || decodeAttribute(csp) !== CONTENT_SECURITY_POLICY) {
    fail('The CSP <meta> must be the first child of <head>, with the baseline policy.')
  }
  const charset = html.search(/<meta\s+charset=/i)
  if (charset === -1 || charset > 1024) fail('<meta charset> must sit within the first 1024 bytes.')
  if (!/<html\b[^>]*\blang="en"/i.test(html)) fail('index.html needs <html lang="en">.')
  const viewport = /<meta\s+name="viewport"\s+content="([^"]*)"/i.exec(html)?.[1] ?? ''
  if (!viewport.includes('viewport-fit=cover') || /maximum-scale|user-scalable/.test(viewport)) {
    fail('The viewport needs viewport-fit=cover and must allow zoom.')
  }
  if (!/<link\b[^>]*rel="manifest"[^>]*crossorigin="use-credentials"/i.test(html)) {
    fail('The manifest link needs crossorigin="use-credentials".')
  }
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const [, attrs = '', body = ''] = script
    if (!/\bsrc=/.test(attrs) || body.trim() !== '') fail('index.html has an inline script.')
  }
  if (/<style\b/i.test(html)) fail('index.html has a <style> element.')
  if (/\sstyle=/i.test(html)) fail('index.html has a style attribute.')
  for (const match of html.matchAll(/\s(?:src|href)="([^"]*)"/gi)) {
    if (isForeign(match[1] ?? '')) fail(`index.html points to another origin: ${match[1] ?? ''}.`)
  }
  return /<script\b[^>]*type="module"[^>]*src="([^"]+)"/i.exec(html)?.[1] ?? null
}

async function verifyWebManifest(dist: string, files: string[]): Promise<void> {
  const raw = await readFile(join(dist, 'manifest.webmanifest'), 'utf8').catch(() => null)
  if (raw === null) {
    fail('dist/manifest.webmanifest is missing.')
    return
  }
  const manifest = JSON.parse(raw) as Record<string, unknown>
  for (const field of [
    'id',
    'name',
    'short_name',
    'description',
    'start_url',
    'scope',
    'display',
  ]) {
    if (typeof manifest[field] !== 'string') fail(`The web manifest needs "${field}".`)
  }
  for (const field of ['id', 'start_url', 'scope']) {
    const value = manifest[field]
    if (typeof value === 'string' && !value.startsWith('/')) fail(`"${field}" must be same-origin.`)
  }
  const icons = Array.isArray(manifest.icons) ? (manifest.icons as { src?: unknown }[]) : []
  if (icons.length === 0) fail('The web manifest needs icons.')
  for (const icon of icons) {
    const src = typeof icon.src === 'string' ? icon.src : ''
    if (!src.startsWith('/') || isForeign(src)) fail(`Icon ${src} must be same-origin.`)
    if (!files.includes(src.replace(/^\//, ''))) fail(`Icon ${src} does not exist in dist.`)
  }
}

async function verifyCss(dist: string, files: string[]): Promise<void> {
  for (const file of files.filter((name) => name.endsWith('.css'))) {
    const css = await readFile(join(dist, file), 'utf8')
    for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
      if (isForeign(match[1] ?? '')) fail(`${file} loads ${match[1] ?? ''} from another origin.`)
    }
    for (const match of css.matchAll(/@import\s+(?:url\()?\s*["']?([^"');\s]+)/gi)) {
      if (isForeign(match[1] ?? '')) fail(`${file} imports ${match[1] ?? ''} from another origin.`)
    }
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

  if (failures.length > 0) {
    process.stderr.write(`verify-build: ${dist} failed:\n- ${failures.join('\n- ')}\n`)
    process.exit(1)
  }
  process.stdout.write(`verify-build: ${dist} OK (${files.length} files)\n`)
}

await main()
