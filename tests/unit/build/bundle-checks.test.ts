import { describe, expect, it } from 'vitest'

import { NOTICES } from '@/legal/notices.generated'

import { checkPlacement } from '../../../scripts/bundle-checks'
import type { ChunkRecord } from '../../../scripts/chunk-map'
import { packageOf } from '../../../scripts/notices'

/** The build's own checks on chunks and the notices list (B2 PLAN.md §6.4, §9). */
describe('build checks', () => {
  const chunk = (
    fileName: string,
    modules: string[],
    extra: Partial<ChunkRecord> = {},
  ): ChunkRecord => ({
    fileName,
    isEntry: false,
    imports: [],
    dynamicImports: [],
    modules,
    css: [],
    ...extra,
  })

  const PARSER = 'src/client/music/parse/parse-chart.ts'
  const JSZIP = 'node_modules/.pnpm/jszip@3/node_modules/jszip/dist/jszip.min.js'
  const TIPTAP = 'node_modules/.pnpm/@tiptap+core@3/node_modules/@tiptap/core/dist/index.js'
  const PM_VIEW = 'node_modules/.pnpm/prosemirror-view@1/node_modules/prosemirror-view/dist/index.js'
  const CM_VIEW = 'node_modules/.pnpm/@codemirror+view@6/node_modules/@codemirror/view/dist/index.js'
  const TESSERACT = 'node_modules/.pnpm/tesseract.js@7/node_modules/tesseract.js/src/index.js'
  const PDFJS = 'node_modules/.pnpm/pdfjs-dist@6/node_modules/pdfjs-dist/build/pdf.mjs'
  const LAZY = [
    '/assets/music.js',
    '/assets/jszip.js',
    '/assets/visual.js',
    '/assets/source.js',
    '/assets/tesseract.js',
    '/assets/pdf.js',
  ]
  /** The screens and lazy chunks every passing build has (B3 §2.3, C1 §6, C2 §3, G1 §2). */
  const editorChunks = (): ChunkRecord[] => [
    chunk('assets/ToolsView.js', ['src/client/views/ToolsView.vue']),
    chunk('assets/SongView.js', ['src/client/views/SongView.vue']),
    chunk('assets/ImportView.js', ['src/client/views/ImportView.vue']),
    chunk('assets/SetlistsView.js', ['src/client/views/SetlistsView.vue']),
    chunk('assets/SetlistDetailView.js', ['src/client/views/SetlistDetailView.vue']),
    chunk('assets/PerformanceView.js', ['src/client/views/PerformanceView.vue']),
    chunk('assets/PrintView.js', ['src/client/views/PrintView.vue']),
    chunk('assets/SettingsView.js', ['src/client/views/SettingsView.vue']),
    chunk('assets/CatalogAuditView.js', ['src/client/views/CatalogAuditView.vue']),
    chunk('assets/ChartEditorView.js', ['src/client/views/ChartEditorView.vue'], {
      dynamicImports: ['assets/visual.js', 'assets/source.js'],
    }),
    chunk('assets/visual.js', ['src/client/components/editor/VisualEditor.vue', TIPTAP, PM_VIEW]),
    chunk('assets/source.js', ['src/client/components/editor/SourceEditor.vue', CM_VIEW]),
    chunk('assets/tesseract.js', [TESSERACT]),
    chunk('assets/pdf.js', [PDFJS]),
  ]

  it('passes a build with the engine and JSZip lazy and precached', () => {
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts', 'src/client/music/parse/directives.ts'], {
        isEntry: true,
      }),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue']),
      chunk('assets/music.js', [
        PARSER,
        'node_modules/.pnpm/@tonaljs+key@4/node_modules/@tonaljs/key/dist/index.mjs',
      ]),
      chunk('assets/jszip.js', [JSZIP]),
      ...editorChunks(),
    ]
    expect(checkPlacement(chunks, new Set(LAZY))).toEqual([])
  })

  it('fails when SettingsView or ImportView statically imports JSZip or SettingsView loads the full music engine (C2 §3)', () => {
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts'], { isEntry: true }),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue']),
      chunk('assets/music.js', [PARSER]),
      chunk('assets/jszip.js', [JSZIP]),
      ...editorChunks().filter(
        (c) => c.fileName !== 'assets/SettingsView.js' && c.fileName !== 'assets/ImportView.js',
      ),
      chunk('assets/SettingsView.js', ['src/client/views/SettingsView.vue'], {
        imports: ['assets/jszip.js', 'assets/music.js'],
      }),
      chunk('assets/ImportView.js', ['src/client/views/ImportView.vue'], {
        imports: ['assets/jszip.js'],
      }),
    ]
    expect(checkPlacement(chunks, new Set(LAZY))).toEqual([
      'SettingsView loads the chart parser; it must use @/music/light only.',
      'SettingsView loads JSZip; it must stay lazy.',
      'ImportView loads JSZip; it must stay lazy.',
    ])

    const withoutImport = chunks.filter((c) => c.fileName !== 'assets/ImportView.js')
    expect(checkPlacement(withoutImport, new Set(LAZY))).toContain(
      'No chunk holds ImportView for JSZip check.',
    )
  })

  it('fails when a screen loads an editor library, or an editor chunk isn’t precached (B3 §2.3)', () => {
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts'], { isEntry: true }),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue']),
      chunk('assets/ToolsView.js', ['src/client/views/ToolsView.vue']),
      chunk('assets/ImportView.js', ['src/client/views/ImportView.vue']),
      chunk('assets/SetlistsView.js', ['src/client/views/SetlistsView.vue']),
      chunk('assets/SetlistDetailView.js', ['src/client/views/SetlistDetailView.vue']),
      chunk('assets/PerformanceView.js', ['src/client/views/PerformanceView.vue']),
      chunk('assets/PrintView.js', ['src/client/views/PrintView.vue']),
      chunk('assets/SettingsView.js', ['src/client/views/SettingsView.vue']),
      chunk('assets/CatalogAuditView.js', ['src/client/views/CatalogAuditView.vue']),
      chunk('assets/music.js', [PARSER]),
      chunk('assets/jszip.js', [JSZIP]),
      chunk('assets/SongView.js', ['src/client/views/SongView.vue'], {
        imports: ['assets/visual.js'],
      }),
      chunk('assets/ChartEditorView.js', ['src/client/views/ChartEditorView.vue', CM_VIEW]),
      chunk('assets/visual.js', [TIPTAP]),
      chunk('assets/tesseract.js', [TESSERACT]),
      chunk('assets/pdf.js', [PDFJS]),
    ]
    expect(
      checkPlacement(
        chunks,
        new Set(['/assets/music.js', '/assets/jszip.js', '/assets/tesseract.js', '/assets/pdf.js']),
      ),
    ).toEqual([
      'SongView loads the visual editor (Tiptap and ProseMirror); it must load only when an editor opens.',
      'ChartEditorView loads the source editor (CodeMirror and Lezer); it must load only when an editor opens.',
      "assets/visual.js (the visual editor (Tiptap and ProseMirror)) isn't precached, so it wouldn't work offline.",
      "assets/ChartEditorView.js (the source editor (CodeMirror and Lezer)) isn't precached, so it wouldn't work offline.",
    ])
  })

  it('fails when the entry or the Library screen loads the engine, or a lazy chunk isn’t precached', () => {
    const engine = 'node_modules/.pnpm/x/node_modules/@tonaljs/chord/dist/index.mjs'
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts'], {
        isEntry: true,
        imports: ['assets/shared.js'],
      }),
      chunk('assets/shared.js', [engine, 'node_modules/minisearch/dist/es/index.js']),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue'], {
        imports: ['assets/shared.js'],
      }),
      chunk('assets/music.js', [PARSER]),
      ...editorChunks(),
    ]
    expect(
      checkPlacement(
        chunks,
        new Set(['/assets/visual.js', '/assets/source.js', '/assets/tesseract.js', '/assets/pdf.js']),
      ),
    ).toEqual([
      'The entry chunk loads Tonal; it must stay lazy.',
      'The entry chunk loads MiniSearch; it must stay lazy.',
      'LibraryView loads Tonal; it must use @/music/light only.',
      "assets/music.js (the chart parser) isn't precached, so it wouldn't work offline.",
      'No chunk holds JSZip.',
    ])
  })

  it('fails when the entry statically imports the chart parser (B1.1 §5)', () => {
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts'], {
        isEntry: true,
        imports: ['assets/music.js'],
      }),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue']),
      chunk('assets/music.js', [PARSER]),
      chunk('assets/jszip.js', [JSZIP]),
      ...editorChunks(),
    ]
    expect(checkPlacement(chunks, new Set(LAZY))).toEqual([
      'The entry chunk loads the chart parser; it must stay lazy.',
    ])
  })

  it('fails when ImportView or entry statically imports Tesseract.js or PDF.js (G1 §2)', () => {
    const chunks = [
      chunk('assets/index.js', ['src/client/main.ts'], {
        isEntry: true,
        imports: ['assets/pdf.js'],
      }),
      chunk('assets/LibraryView.js', ['src/client/views/LibraryView.vue']),
      chunk('assets/music.js', [PARSER]),
      chunk('assets/jszip.js', [JSZIP]),
      ...editorChunks().filter((c) => c.fileName !== 'assets/ImportView.js'),
      chunk('assets/ImportView.js', ['src/client/views/ImportView.vue'], {
        imports: ['assets/tesseract.js'],
      }),
    ]
    expect(checkPlacement(chunks, new Set(LAZY))).toEqual([
      'The entry chunk loads PDF.js; it must stay lazy.',
      'ImportView loads Tesseract.js; it must load only when scanning or importing PDFs.',
    ])
  })

  it('names the package a bundled module comes from', () => {
    expect(
      packageOf('node_modules/.pnpm/@tonaljs+key@4/node_modules/@tonaljs/key/dist/index.mjs'),
    ).toBe('@tonaljs/key')
    expect(packageOf('node_modules/dexie/dist/dexie.mjs')).toBe('dexie')
    expect(packageOf('src/client/main.ts')).toBeNull()
  })

  it('lists every client dependency the app bundles, and nothing server-only', () => {
    const names = new Set(NOTICES.map((entry) => entry.name))
    for (const name of [
      '@vue/runtime-core',
      'dexie',
      'zod',
      'minisearch',
      'jszip',
      'workbox-precaching',
    ]) {
      expect(names.has(name)).toBe(true)
    }
    for (const name of ['hono', 'jose', 'drizzle-orm', 'chordsheetjs']) {
      expect(names.has(name)).toBe(false)
    }
    for (const notice of NOTICES) expect(notice.license).not.toBe('UNKNOWN')
    expect(NOTICES.find((notice) => notice.name === 'jszip')?.license).toBe('MIT')
    expect(NOTICES.find(notice=>notice.name==='tesseract.js')?.texts.some(({text})=>text.includes('src/worker/browser/spawnWorker.js') && text.includes('src/createWorker.js'))).toBe(true)
  })
})
