import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { NOTICES } from '@/legal/notices.generated'

const ROOT = process.cwd()

const FORBIDDEN_PACKAGES = ['chordsheetjs', '@cloudflare/r2', 'webmidi'] as const

/** Slice E3 (BAK-06): print & PDF export uses pure CSS @media print with zero PDF generation libraries. */
const FORBIDDEN_PDF_GENERATION_PACKAGES = [
  'jspdf',
  'pdfmake',
  'pdf-lib',
  'html2pdf.js',
  'html2canvas',
  'pdfkit',
  '@react-pdf/renderer',
] as const

const FORBIDDEN_WRANGLER_BINDINGS = [
  'r2_buckets',
  'kv_namespaces',
  'durable_objects',
  'queues',
  'vectorize',
] as const

const FORBIDDEN_CLIENT_APIS = [/\bnavigator\.bluetooth\b/, /\brequestMIDIAccess\b/] as const

/** Slice G1 (AM4): OCR/PDF libraries stay strictly confined to src/client/import/ocr/**. */
const OCR_ONLY_PATTERNS = [/\btesseract\.js\b/, /\bpdfjs-dist\b/, /\bTesseract\b/] as const

/** OFF-01 / IMP-08: zero external CDN references anywhere in src/client/**. */
const EXTERNAL_CDN_PATTERNS = [
  /\bcdn\.jsdelivr\.net\b/i,
  /\bunpkg\.com\b/i,
  /\bcdnjs\.cloudflare\.com\b/i,
  /\btessdata\.projectnaptha\.com\b/i,
] as const

function walkSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkSourceFiles(full))
    else if (/\.(?:ts|mts|vue)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('MVP boundary & P1/P2 exclusion checks (PRD §10 #20, Milestone D AM9, G1 AM4)', () => {
  it('excludes paid/non-MVP Cloudflare bindings in wrangler.json', () => {
    const wrangler = JSON.parse(readFileSync(resolve(ROOT, 'wrangler.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const preview =
      typeof wrangler.env === 'object' && wrangler.env !== null
        ? ((wrangler.env as Record<string, unknown>).preview as Record<string, unknown> | undefined)
        : undefined
    for (const key of FORBIDDEN_WRANGLER_BINDINGS) {
      expect(wrangler[key]).toBeUndefined()
      expect(preview?.[key]).toBeUndefined()
    }
    // Opt-in Smart Scan uses the free-tier Workers AI binding (never remote in config).
    expect(wrangler.ai).toEqual({ binding: 'AI' })
    expect(preview?.ai).toEqual({ binding: 'AI' })
  })

  it('has no forbidden P2 or GPL dependencies in package.json or pnpm-lock.yaml', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const allDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
    const lockfile = readFileSync(resolve(ROOT, 'pnpm-lock.yaml'), 'utf8')
    for (const forbidden of FORBIDDEN_PACKAGES) {
      expect(allDeps.has(forbidden)).toBe(false)
      expect(lockfile.toLowerCase()).not.toContain(`/${forbidden.toLowerCase()}@`)
      expect(lockfile.toLowerCase()).not.toContain(`'${forbidden.toLowerCase()}':`)
      expect(lockfile.toLowerCase()).not.toContain(` ${forbidden.toLowerCase()}:`)
    }
  })

  it('ships zero PDF generation runtime libraries in package.json, pnpm-lock.yaml, or notices (BAK-06)', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const allDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
    const lockfile = readFileSync(resolve(ROOT, 'pnpm-lock.yaml'), 'utf8').toLowerCase()
    const noticeNames = new Set(NOTICES.map((entry) => entry.name.toLowerCase()))

    for (const pdfPkg of FORBIDDEN_PDF_GENERATION_PACKAGES) {
      const lower = pdfPkg.toLowerCase()
      expect(allDeps.has(pdfPkg)).toBe(false)
      expect(noticeNames.has(lower)).toBe(false)
      expect(lockfile).not.toContain(`/${lower}@`)
      expect(lockfile).not.toContain(`'${lower}':`)
      expect(lockfile).not.toContain(` ${lower}:`)
    }
  })

  it('contains no Web Bluetooth or Web MIDI APIs, confines OCR/PDF code to import/ocr, and avoids CDNs', () => {
    const clientRoot = resolve(ROOT, 'src/client')
    const files = walkSourceFiles(clientRoot)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const rel = relative(clientRoot, file).replaceAll('\\', '/')
      const content = readFileSync(file, 'utf8')
      for (const pattern of FORBIDDEN_CLIENT_APIS) {
        expect(pattern.test(content), `${rel} matched ${String(pattern)}`).toBe(false)
      }
      if (rel === 'legal/notices.generated.ts') continue
      for (const pattern of EXTERNAL_CDN_PATTERNS) {
        expect(pattern.test(content), `${rel} matched CDN ${String(pattern)}`).toBe(false)
      }
      if (!rel.startsWith('import/ocr/')) {
        for (const pattern of OCR_ONLY_PATTERNS) {
          expect(pattern.test(content), `${rel} matched ${String(pattern)} outside import/ocr/`).toBe(
            false,
          )
        }
      }
    }
  })

  it('keeps IndexedDB text-first with no permanent scan or binary blob stores', () => {
    const stores = JSON.parse(
      readFileSync(resolve(ROOT, 'tests/fixtures/db/library-v1.stores.json'), 'utf8'),
    ) as Record<string, string>
    const names = Object.keys(stores)
    expect(names.some((name) => /scan|image|pdf|blob|file|attachment|audio/i.test(name))).toBe(
      false,
    )
  })
})
