import { describe, expect, it } from 'vitest'

import { batchFiles } from '@/export/batch'
import { batchName } from '@/export/download'
import { arrangementBase, sanitizeFilename, uniqueNames } from '@/export/filename'
import { plainText } from '@/export/plain-text'
import { unsavedCopy } from '@/export/unsaved'
import { NOTICES } from '@/legal/notices.generated'

import { checkPlacement } from '../../../scripts/bundle-checks'
import type { ChunkRecord } from '../../../scripts/chunk-map'
import { packageOf } from '../../../scripts/notices'

/** Export (B2 PLAN.md §8, §17 AM6, AM15) and the build's own checks (§6.4, §9). */
describe('filenames', () => {
  it.each([
    ['Luz del Alba', 'Luz del Alba'],
    ['A/B: "C"?*<>|\\', 'AB C'],
    ['  ..Hidden.  ', 'Hidden'],
    ['CON', 'CON_'],
    ['con.live', 'con_.live'],
    ['LPT1', 'LPT1_'],
    ['\u0000\u0007', 'Untitled song'],
    ['Corazo\u0301n', 'Corazón'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFilename(input, 'Untitled song')).toBe(expected)
  })

  it('cuts at 100 UTF-16 units without splitting an emoji', () => {
    const name = sanitizeFilename(`${'a'.repeat(99)}🎵🎵`, 'U')
    expect(name).toBe('a'.repeat(99))
    expect(sanitizeFilename(`${'a'.repeat(98)}🎵🎵`, 'U')).toBe(`${'a'.repeat(98)}🎵`)
  })

  it('names arrangements only when a song has several, and dedupes a batch ignoring case', () => {
    expect(arrangementBase('Luz', 'Original', false)).toBe('Luz')
    expect(arrangementBase('Luz', 'Acústica', true)).toBe('Luz - Acústica')
    expect(uniqueNames(['Luz', 'luz', 'Luz', 'Sol'], '.txt')).toEqual([
      'Luz.txt',
      'luz (2).txt',
      'Luz (3).txt',
      'Sol.txt',
    ])
  })

  it('dates a batch in local time', () => {
    expect(batchName(new Date(2026, 11, 5, 23, 59))).toBe('alabaster-charts-2026-12-05.zip')
  })
})

describe('plain text', () => {
  it('puts chords above lyrics, with sections and the header', () => {
    const source =
      '{title: Luz del Alba}\n{artist: Ana}\n{key: G}\n{tempo: 76}\n\n{start_of_verse: Verso 1}\n[G]Te doy mi [C]corazón\n{end_of_verse}\n{start_of_chorus}\n[D]Luz\n{end_of_chorus}\n{chorus}'
    expect(plainText(source, 'Ignored')).toBe(
      [
        'Luz del Alba',
        'Ana',
        'Key: G',
        'Tempo: 76',
        '',
        'Verso 1',
        'G         C',
        'Te doy mi corazón',
        '',
        'Chorus',
        'D',
        'Luz',
        '',
        'Chorus',
        '',
      ].join('\n'),
    )
  })

  it('pads the lyric where chords would touch, never changing its letters', () => {
    const out = plainText('[G7sus4]A[C]men', 'Amen')
    expect(out).toBe('Amen\n\nG7sus4 C\nA      men\n')
  })

  it('keeps comments, tabs and unreadable lines as written, and leaves # notes out', () => {
    const out = plainText(
      '{title: X}\n{c: Slowly}\n# rehearsal note\n{start_of_tab}\ne|--0--|\n{end_of_tab}\n[G]x',
      'X',
    )
    expect(out).toContain('Slowly')
    expect(out).toContain('e|--0--|')
    expect(out).not.toContain('rehearsal note')
  })

  it('falls back to the song title when the chart has none', () => {
    expect(plainText('[G]la', 'Canción').split('\n')[0]).toBe('Canción')
  })
})

describe('batch files', () => {
  it('makes one file per arrangement and lists songs with no chart', async () => {
    const batch = await batchFiles(
      [
        { id: 'a', title: 'Luz' },
        { id: 'b', title: 'Sol' },
        { id: 'c', title: 'luz' },
      ],
      [
        { songId: 'a', name: 'Original', source: '\uFEFF{title: Luz}\r\n[G]x' },
        { songId: 'c', name: 'Original', source: '[D]y' },
      ],
      'chordpro',
      'Untitled song',
    )
    expect(batch.files).toEqual([
      { name: 'Luz.chordpro', text: '\uFEFF{title: Luz}\r\n[G]x' },
      { name: 'luz (2).chordpro', text: '[D]y' },
    ])
    expect(batch.leftOut).toEqual(['Sol'])
  })
})

describe('unsaved copy', () => {
  it('keeps every filled-in field and the chart', () => {
    expect(
      unsavedCopy(
        [
          { label: 'Title', value: 'Luz' },
          { label: 'Notes', value: '' },
        ],
        { heading: 'Chart', text: '[G]x' },
      ),
    ).toBe('Title: Luz\n\nChart\n\n[G]x\n')
  })
})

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
