import { z } from 'zod'

import { LIMITS } from './limits'

export const CHARTS_MANIFEST_FORMAT = 'alabaster-charts'
export const CHARTS_MANIFEST_SCHEMA_VERSION = 1
export const CHARTS_MANIFEST_FILENAME = 'charts.json'
export const MAX_CHARTS_MANIFEST_BYTES = 1024 * 1024
export const MAX_CHARTS_MANIFEST_ENTRIES = 10_000

const CONTROL_RE = /[\u0000-\u001f\u007f]/

/** Root-level ZIP filename validation matching `sanitizeFilename` (no traversal segments or slashes). */
export function isSafeManifestFilename(file: string): boolean {
  if (file.length < 1 || file.length > 255) return false
  if (file.includes('/') || file.includes('\\') || CONTROL_RE.test(file)) return false
  if (file === '.' || file === '..') return false
  return true
}

/** Canonical comparison key for arrangement names inside manifest duplicate matching. */
export function normalizeArrangementKey(name: string): string {
  return name.normalize('NFC').trim().toLocaleLowerCase('en')
}

export const ChartsManifestEntrySchema = z
  .object({
    file: z.string().refine(isSafeManifestFilename, 'Invalid manifest chart filename'),
    songIndex: z
      .number()
      .int()
      .min(0)
      .max(MAX_CHARTS_MANIFEST_ENTRIES - 1),
    songTitle: z.string().trim().min(1).max(LIMITS.title),
    arrangementName: z.string().trim().min(1).max(LIMITS.arrangementName),
  })
  .strict()

export const ChartsManifestSchema = z
  .object({
    format: z.literal(CHARTS_MANIFEST_FORMAT),
    schemaVersion: z.literal(CHARTS_MANIFEST_SCHEMA_VERSION),
    kind: z.enum(['chordpro', 'text']),
    entries: z.array(ChartsManifestEntrySchema).min(1).max(MAX_CHARTS_MANIFEST_ENTRIES),
  })
  .strict()

export type ChartsManifestEntry = z.infer<typeof ChartsManifestEntrySchema>
export type ChartsManifest = z.infer<typeof ChartsManifestSchema>

export type ParsedChartsManifest =
  | { readonly kind: 'ok'; readonly manifest: ChartsManifest }
  | { readonly kind: 'foreign' }
  | { readonly kind: 'unsupportedVersion' }
  | { readonly kind: 'invalid' }

export function parseChartsManifest(text: string): ParsedChartsManifest {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { kind: 'invalid' }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'foreign' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== CHARTS_MANIFEST_FORMAT) {
    return { kind: 'foreign' }
  }
  if (
    typeof obj.schemaVersion === 'number' &&
    Number.isInteger(obj.schemaVersion) &&
    obj.schemaVersion > CHARTS_MANIFEST_SCHEMA_VERSION
  ) {
    return { kind: 'unsupportedVersion' }
  }
  const parsed = ChartsManifestSchema.safeParse(raw)
  if (!parsed.success) return { kind: 'invalid' }

  const seenRaw = new Set<string>()
  const seenCanonical = new Set<string>()
  const titleBySongIndex = new Map<number, string>()

  for (const entry of parsed.data.entries) {
    const canonical = entry.file.normalize('NFC').toLowerCase()
    if (seenRaw.has(entry.file) || seenCanonical.has(canonical)) {
      return { kind: 'invalid' }
    }
    seenRaw.add(entry.file)
    seenCanonical.add(canonical)

    const existingTitle = titleBySongIndex.get(entry.songIndex)
    if (existingTitle === undefined) {
      titleBySongIndex.set(entry.songIndex, entry.songTitle)
    } else if (existingTitle !== entry.songTitle) {
      return { kind: 'invalid' }
    }
  }

  return { kind: 'ok', manifest: parsed.data }
}
