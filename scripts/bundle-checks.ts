import type { ChunkRecord } from './chunk-map.ts'

/**
 * Where code lands in the build (B2 PLAN.md §9, §17 AM9). The first screen never carries the
 * music engine, MiniSearch or JSZip; the Library screen never carries the engine; and the lazy
 * chunks that do exist are precached, so every screen works offline.
 */
const HEAVY: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'ChordSheetJS', pattern: /node_modules\/chordsheetjs\// },
  { label: 'Tonal', pattern: /node_modules\/@tonaljs\// },
  { label: 'JSZip', pattern: /node_modules\/jszip\// },
  { label: 'MiniSearch', pattern: /node_modules\/minisearch\// },
]
const ENGINE = HEAVY.slice(0, 2)
/** Lazy chunks that must exist and be precached. */
const LAZY = HEAVY.filter((entry) => entry.label === 'ChordSheetJS' || entry.label === 'JSZip')

/** A chunk and every chunk it imports statically (what loads with it). */
export function staticClosure(chunks: readonly ChunkRecord[], start: ChunkRecord): ChunkRecord[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const seen = new Map<string, ChunkRecord>()
  const pending = [start]
  for (let chunk = pending.pop(); chunk !== undefined; chunk = pending.pop()) {
    if (seen.has(chunk.fileName)) continue
    seen.set(chunk.fileName, chunk)
    for (const name of chunk.imports) {
      const next = byName.get(name)
      if (next !== undefined) pending.push(next)
    }
  }
  return [...seen.values()]
}

function holds(chunks: readonly ChunkRecord[], pattern: RegExp): boolean {
  return chunks.some((chunk) => chunk.modules.some((module) => pattern.test(module)))
}

export function checkPlacement(
  chunks: readonly ChunkRecord[],
  precached: ReadonlySet<string>,
): string[] {
  const failures: string[] = []
  const entry = chunks.find((chunk) => chunk.isEntry)
  if (entry === undefined) return ['The build has no entry chunk.']
  const first = staticClosure(chunks, entry)
  for (const { label, pattern } of HEAVY) {
    if (holds(first, pattern)) failures.push(`The entry chunk loads ${label}; it must stay lazy.`)
  }
  const library = chunks.find((chunk) =>
    chunk.modules.some((module) => module.endsWith('src/client/views/LibraryView.vue')),
  )
  if (library === undefined) failures.push('No chunk holds LibraryView.')
  else {
    for (const { label, pattern } of ENGINE) {
      if (holds(staticClosure(chunks, library), pattern)) {
        failures.push(`The Library screen loads ${label}; it must use @/music/light only.`)
      }
    }
  }
  for (const { label, pattern } of LAZY) {
    const lazy = chunks.filter((chunk) => chunk.modules.some((module) => pattern.test(module)))
    if (lazy.length === 0) failures.push(`No chunk holds ${label}.`)
    for (const chunk of lazy) {
      if (!precached.has(`/${chunk.fileName}`)) {
        failures.push(`${chunk.fileName} (${label}) isn't precached, so it wouldn't work offline.`)
      }
    }
  }
  return failures
}
