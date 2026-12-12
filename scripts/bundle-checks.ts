import type { ChunkRecord } from './chunk-map.ts'

/**
 * Where code lands in the build (B2 PLAN.md §9, §17 AM9; B1.1 PLAN.md §5). The first screen never
 * carries the full music engine (`parse/parse-chart.ts` and Tonal), MiniSearch or JSZip; the
 * Library screen never carries the engine; and the lazy chunks that do exist are precached, so
 * every screen works offline. `parse/directives.ts` belongs in the entry through `@/music/light`,
 * so the rest of `parse/` doesn't mark the engine.
 *
 * The chart editor's libraries (B3 PLAN.md §2.3) load only when an editor opens: Tiptap and
 * ProseMirror with Visual, CodeMirror and Lezer with Source. Neither ships with the entry, the
 * Library, the song screen or the editor screen itself, and both chunks are precached.
 */
const PARSER = 'the chart parser'
const HEAVY: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: PARSER, pattern: /(?:^|\/)src\/client\/music\/parse\/parse-chart\.ts$/ },
  { label: 'Tonal', pattern: /node_modules\/@tonaljs\// },
  { label: 'JSZip', pattern: /node_modules\/jszip\// },
  { label: 'MiniSearch', pattern: /node_modules\/minisearch\// },
]
const ENGINE = HEAVY.slice(0, 2)
const EDITORS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: 'the visual editor (Tiptap and ProseMirror)',
    pattern: /node_modules\/(?:@tiptap\/|prosemirror-[a-z-]+\/)/,
  },
  {
    label: 'the source editor (CodeMirror and Lezer)',
    pattern: /node_modules\/(?:@codemirror\/|@lezer\/|style-mod\/)/,
  },
]
/** Local scan/PDF libraries load lazily only when scanning or opening a PDF (G1 PLAN.md §2, AM10). */
const OCR_LIBS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'Tesseract.js', pattern: /node_modules\/tesseract\.js\// },
  { label: 'PDF.js', pattern: /node_modules\/pdfjs-dist\// },
]
/** Lazy chunks that must exist and be precached. */
const LAZY = [
  ...HEAVY.filter((entry) => entry.label === PARSER || entry.label === 'JSZip'),
  ...EDITORS,
  ...OCR_LIBS,
]
/** Screens that must not statically pull the full music engine (`PerformanceView` loads it dynamically). */
const LIGHT_SCREENS = [
  'LibraryView',
  'ToolsView',
  'SetlistsView',
  'SetlistDetailView',
  'PerformanceView',
  'PrintView',
  'SettingsView',
  'CatalogAuditView',
] as const
/** Screens that must keep JSZip lazy (never in their static import closure, C2 PLAN.md §3). */
const NO_JSZIP_SCREENS = ['SettingsView', 'ImportView', 'SetlistsView', 'CatalogAuditView'] as const
const JSZIP_PATTERN = /node_modules\/jszip\//
/** Screens that load no editor library until an editor opens. */
const SCREENS = [
  'LibraryView',
  'ToolsView',
  'SongView',
  'ChartEditorView',
  'ImportView',
  'SetlistsView',
  'SetlistDetailView',
  'PerformanceView',
  'PrintView',
  'SettingsView',
  'CatalogAuditView',
] as const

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
  for (const { label, pattern } of [...HEAVY, ...EDITORS, ...OCR_LIBS]) {
    if (holds(first, pattern)) failures.push(`The entry chunk loads ${label}; it must stay lazy.`)
  }
  for (const screen of LIGHT_SCREENS) {
    const view = chunks.find((chunk) =>
      chunk.modules.some((module) => module.endsWith(`src/client/views/${screen}.vue`)),
    )
    if (view === undefined) {
      failures.push(`No chunk holds ${screen}.`)
      continue
    }
    for (const { label, pattern } of ENGINE) {
      if (holds(staticClosure(chunks, view), pattern)) {
        failures.push(`${screen} loads ${label}; it must use @/music/light only.`)
      }
    }
  }
  for (const screen of NO_JSZIP_SCREENS) {
    const view = chunks.find((chunk) =>
      chunk.modules.some((module) => module.endsWith(`src/client/views/${screen}.vue`)),
    )
    if (view === undefined) {
      failures.push(`No chunk holds ${screen} for JSZip check.`)
      continue
    }
    if (holds(staticClosure(chunks, view), JSZIP_PATTERN)) {
      failures.push(`${screen} loads JSZip; it must stay lazy.`)
    }
  }
  for (const screen of SCREENS) {
    const view = chunks.find((chunk) =>
      chunk.modules.some((module) => module.endsWith(`src/client/views/${screen}.vue`)),
    )
    if (view === undefined) {
      if (!(LIGHT_SCREENS as readonly string[]).includes(screen)) {
        failures.push(`No chunk holds ${screen}.`)
      }
      continue
    }
    for (const { label, pattern } of EDITORS) {
      if (holds(staticClosure(chunks, view), pattern)) {
        failures.push(`${screen} loads ${label}; it must load only when an editor opens.`)
      }
    }
    for (const { label, pattern } of OCR_LIBS) {
      if (holds(staticClosure(chunks, view), pattern)) {
        failures.push(
          `${screen} loads ${label}; it must load only when scanning or importing PDFs.`,
        )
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
