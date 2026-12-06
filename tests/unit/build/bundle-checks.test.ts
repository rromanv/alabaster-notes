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
    ]
    expect(checkPlacement(chunks, new Set(['/assets/music.js', '/assets/jszip.js']))).toEqual([])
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
    ]
    expect(checkPlacement(chunks, new Set())).toEqual([
      'The entry chunk loads Tonal; it must stay lazy.',
      'The entry chunk loads MiniSearch; it must stay lazy.',
      'The Library screen loads Tonal; it must use @/music/light only.',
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
    ]
    expect(checkPlacement(chunks, new Set(['/assets/music.js', '/assets/jszip.js']))).toEqual([
      'The entry chunk loads the chart parser; it must stay lazy.',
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
  })
})
