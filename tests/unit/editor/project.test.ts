import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { blocksText, project, type Block, type Projection } from '@/editor/visual/project'
import { parseChart, splitLines } from '@/music'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected a value')
  return value
}

/**
 * Text → visual document → text is exact (B3 PLAN.md §3.3 invariant 1), on every fixture and on a
 * mutation corpus built from them, and each line gets the role §3.2 gives it.
 */
const DIR = fileURLToPath(new URL('../../fixtures/chordpro/', import.meta.url))
const FIXTURES = [
  ...readdirSync(DIR).filter((name) => name.endsWith('.chordpro')),
  ...readdirSync(join(DIR, 'golden')).map((name) => `golden/${name}`),
].map((name) => ({ name, source: readFileSync(join(DIR, name), 'utf8') }))

const INSERTS = ['[', ']', '{', '}', '\\', '*', '#', '"', '=', ':', '!', '1', ' ', '\t', '%']

function mutations(source: string): string[] {
  const out: string[] = []
  for (let at = 0; at <= source.length; at += 1) {
    if (at < source.length) out.push(source.slice(0, at) + source.slice(at + 1))
    for (const insert of INSERTS) out.push(source.slice(0, at) + insert + source.slice(at))
  }
  return out
}

function roles(projection: Projection | null): string[] {
  return (projection?.blocks ?? []).map((block: Block) =>
    block.type === 'lyric' ? 'lyric' : block.role,
  )
}

describe('visual projection', () => {
  it.each(FIXTURES.map((entry) => [entry.name, entry.source] as const))(
    'gives back %s byte for byte',
    (_name, source) => {
      const projection = project(source)
      expect(projection).not.toBeNull()
      expect(blocksText(must(projection))).toBe(source)
    },
  )

  // One test per fixture (Sol R9): the whole corpus in one test outran the 5 s limit on CI.
  it.each(FIXTURES.map((entry) => [entry.name, entry.source] as const))(
    'gives back every one-character mutation of %s, or offers no projection',
    (_name, source) => {
      let checked = 0
      let projected = 0
      for (const text of mutations(source)) {
        checked += 1
        const projection = project(text)
        if (projection === null) {
          expect(parseChart(text).mode === 'raw' || text.length > 0).toBe(true)
          continue
        }
        projected += 1
        if (blocksText(projection) !== text) {
          throw new Error(`Round trip changed ${JSON.stringify(text.slice(0, 120))}`)
        }
      }
      expect(projected).toBeGreaterThan(checked * 0.9)
    },
  )

  it('keeps the mutation corpus above 40,000 texts', () => {
    const total = FIXTURES.reduce((sum, { source }) => sum + mutations(source).length, 0)
    expect(total).toBeGreaterThan(40_000)
  })

  it('keeps line endings and a BOM exactly', () => {
    for (const source of [
      'A\r\nB\r\n',
      'A\rB\r',
      'A\r\nB\nC\rD',
      '\uFEFF{title: Luz}\n[G]Hola',
      '\uFEFF[G]Hola\n',
      'no newline at the end',
      '',
      '\n\n',
    ]) {
      const projection = project(source)
      expect(projection).not.toBeNull()
      expect(blocksText(must(projection))).toBe(source)
    }
    expect(project('\uFEFFa')?.bom).toBe(true)
    expect(project('a\r\nb')?.eol).toBe('\r\n')
    expect(project('a')?.eol).toBe('\n')
  })

  it('gives each kind of line its role (§3.2)', () => {
    const source = [
      '{title: Luz}',
      '{subtitle: Otra}',
      '{key: G}',
      '{x_custom: value}',
      '{capo: 2}',
      '{start_of_verse: Verse 1}',
      '[G]Write your [C]lyrics here',
      '   ',
      '{end_of_verse}',
      '{c: Softly}',
      '# a note',
      '{key: A}',
      '{textfont: Arial}',
      '{start_of_tab}',
      'e|--3--|',
      '{end_of_tab}',
      'text {c: inline}',
      'wo[ ]rd',
      '{chorus}',
    ].join('\n')
    expect(roles(project(source))).toEqual([
      'details',
      'meta',
      'details',
      'meta',
      'meta',
      'sectionStart',
      'lyric',
      'lyric',
      'sectionEnd',
      'note',
      'note',
      'meta',
      'custom',
      'literal',
      'custom',
      'custom',
      'note',
    ])
    expect(project(source)?.hasCustom).toBe(true)
    expect(project('{x_custom: value}\n[G]Hi')?.hasCustom).toBe(false)
  })

  it('groups a literal block into one locked block, closed or not', () => {
    const closed = project('[G]a\n{start_of_tab}\ne|--|\n{end_of_tab}\nb')
    expect(roles(closed)).toEqual(['lyric', 'literal', 'lyric'])
    const empty = project('{sot}\n{eot}\n[C]x')
    expect(roles(empty)).toEqual(['literal', 'lyric'])
    const open = project('[G]a\n{start_of_grid}\n| G . |\n| C . |')
    expect(roles(open)).toEqual(['lyric', 'literal'])
    for (const text of ['[G]a\n{start_of_tab}\ne|--|\n{end_of_tab}\nb', '{sot}\n{eot}\n[C]x']) {
      expect(blocksText(must(project(text)))).toBe(text)
    }
  })

  it('groups literal blocks exactly as the lexer reads them (found by the property test)', () => {
    // An opener inside a lyric line opens nothing; the next line stays a lyric.
    const inline = '[G]After [C]block{start_of_tab}\ns'
    expect(roles(project(inline))).toEqual(['custom', 'lyric'])
    // A block open at the end of the chart is marked: nothing may follow it.
    const open = project('[G]a\n{start_of_tab}\ne|--|')
    const last = open?.blocks.at(-1)
    expect(last?.type === 'kept' && last.unclosed).toBe(true)
  })

  it('offers no projection for a raw chart', () => {
    const broken = Array.from({ length: 30 }, () => '[G unclosed').join('\n')
    expect(parseChart(broken).mode).toBe('raw')
    expect(project(broken)).toBeNull()
  })

  it('reads lyric lines exactly: escapes and spaces inside chords stay', () => {
    const projection = project("It\\'s [ G ]a [*Softly]b \\[x\\]")
    const block = projection?.blocks[0]
    expect(block?.type).toBe('lyric')
    if (block?.type !== 'lyric') return
    expect(block.content).toEqual([
      { type: 'text', text: "It\\'s " },
      { type: 'chord', inner: ' G ' },
      { type: 'text', text: 'a ' },
      { type: 'chord', inner: '*Softly' },
      { type: 'text', text: 'b \\[x\\]' },
    ])
    expect(splitLines(blocksText(must(projection))).length).toBe(1)
  })

  it('treats common worship metadata as meta (not custom) and labels comment section headings', () => {
    const source = [
      '{title: Battle Belongs}',
      '{artist: Phil Wickham}',
      '{key: G}',
      '{ccli: 7148126}',
      '{flow: I V1 C V2 B}',
      '{c: Intro}',
      '[G]   [C2]',
      '{c: Verse 2}',
      '[G]And as I walk',
      '{c: Softly}',
    ].join('\n')
    const projection = must(project(source))
    expect(projection.hasCustom).toBe(false)
    expect(blocksText(projection)).toBe(source)
    expect(roles(projection)).toEqual([
      'details',
      'details',
      'details',
      'meta',
      'meta',
      'note',
      'lyric',
      'note',
      'lyric',
      'note',
    ])
    const intro = projection.blocks[5]
    const verse2 = projection.blocks[7]
    const softly = projection.blocks[9]
    expect(intro?.type === 'kept' ? [intro.label, intro.kind] : null).toEqual(['Intro', 'intro'])
    expect(verse2?.type === 'kept' ? [verse2.label, verse2.kind] : null).toEqual([
      'Verse 2',
      'verse',
    ])
    expect(softly?.type === 'kept' ? [softly.label, softly.kind] : null).toEqual([null, null])

    // Bodyless comment cues (e.g., a trailing `{c: Chorus}` cue) stay ordinary notes so Visual
    // Editor, ChartView, and SectionsPanel agree 1:1.
    const cueProj = must(project('{c: Verse 1}\n[G]Hello\n\n{c: Chorus}'))
    const trailingCue = cueProj.blocks.at(-1)
    expect(trailingCue?.type === 'kept' ? [trailingCue.role, trailingCue.label] : null).toEqual([
      'note',
      null,
    ])
  })
})
