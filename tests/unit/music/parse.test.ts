import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_CHART_CHARS, parseChart } from '@/music'
import { ArrangementBodySchema } from '../../../src/shared/entities'

import { chordTokens, fixture, issueCodes, unreadableLines } from './support'

describe('T2 parse and preservation', () => {
  it('keeps the source byte for byte', () => {
    for (const name of [
      'en-basic.chordpro',
      'es-acentos.chordpro',
      'crlf.chordpro',
      'bom.chordpro',
    ]) {
      const source = fixture(name)
      expect(parseChart(source).source).toBe(source)
    }
  })

  it('reads sections, labels and metadata (en-basic)', () => {
    const parsed = parseChart(fixture('en-basic.chordpro'))
    expect(parsed.mode).toBe('structured')
    expect(parsed.sections).toEqual([
      { kind: 'verse', label: 'Verse 1', startLine: 6, endLine: 9 },
      { kind: 'chorus', label: null, startLine: 11, endLine: 14 },
    ])
    expect(parsed.metadata.title).toEqual(['Morning Light'])
    expect(parsed.metadata.artist).toEqual(['Alabaster Test'])
    expect(parsed.metadata.key).toEqual({ tonic: 'G', mode: 'major' })
    expect(parsed.metadata.tempo).toBe('72')
    expect(parsed.metadata.tempoBpm).toBe(72)
    expect(parsed.metadata.time).toBe('4/4')
    expect(parsed.issues).toEqual([])
  })

  it('takes a section label from the label attribute', () => {
    const parsed = parseChart('{start_of_verse label="Verse 2"}\n[G]x\n{end_of_verse}')
    expect(parsed.sections[0]?.label).toBe('Verse 2')
  })

  it('accepts short names (t, st, soc, sov, ci)', () => {
    const parsed = parseChart(
      '{t: Short}\n{st: Sub}\n{sov}\n[G]x\n{eov}\n{soc}\n[C]y\n{eoc}\n{ci: soft}',
    )
    expect(parsed.metadata.title).toEqual(['Short'])
    expect(parsed.metadata.subtitle).toEqual(['Sub'])
    expect(parsed.sections.map((s) => s.kind)).toEqual(['verse', 'chorus'])
    expect(parsed.directives.at(-1)).toMatchObject({ kind: 'comment', commentStyle: 'italic' })
  })

  it('lists every directive, known or not, and keeps selectors out of metadata', () => {
    const parsed = parseChart(fixture('directives-unknown.chordpro'))
    const byName = (name: string) => parsed.directives.filter((d) => d.name === name)
    expect(parsed.metadata.title).toEqual(['Kept Things'])
    expect(byName('title').map((d) => [d.selector, d.kind])).toEqual([
      [null, 'metadata'],
      ['es', 'kept'],
    ])
    expect(parsed.metadata.custom).toEqual({ x_custom: ['keep me'], arranger: ['Someone'] })
    expect(byName('unknown_thing')[0]).toMatchObject({ kind: 'kept', known: false, value: 'hello' })
    expect(byName('textfont')[0]).toMatchObject({ kind: 'kept', known: true })
    expect(byName('define')[0]).toMatchObject({ kind: 'kept', known: true })
    expect(parsed.metadata.album).toEqual(['Demo'])
    expect(parsed.metadata.year).toEqual(['2026'])
    expect(byName('comment')[0]).toMatchObject({ value: 'softly', line: 9 })
    expect(byName('chorus')[0]).toMatchObject({ kind: 'chorusRecall', value: 'Chorus 2' })
    expect(parsed.chartLines[8]?.kind).toBe('comment')
    expect(parsed.chartLines[9]?.kind).toBe('lyrics')
    expect(parsed.chartLines[6]).toMatchObject({ kind: 'directive' })
  })

  it('never chord-scans literal blocks', () => {
    const parsed = parseChart(fixture('literal-blocks.chordpro'))
    expect(parsed.mode).toBe('structured')
    const literal = parsed.chartLines.flatMap((line) =>
      line.kind === 'literal' ? [line.text] : [],
    )
    expect(literal).toEqual([
      'e|--[x]--3--|',
      'B|--{0}--3--|',
      '| G . . . | [C] . . . |',
      'X:1',
      '[K:G]',
      '[G] stays literal',
    ])
    expect(chordTokens(parsed)).toEqual(['G', 'C'])
    expect(parsed.sections.map((s) => s.kind)).toEqual(['tab', 'grid', 'abc', 'textblock'])
  })

  it('keeps Spanish text, NFD sequences and %{…} exactly as typed', () => {
    const parsed = parseChart(fixture('es-acentos.chordpro'))
    expect(parsed.metadata.language).toBe('es')
    const lyric = parsed.chartLines[7]
    expect(lyric?.kind).toBe('lyrics')
    const text =
      lyric?.kind === 'lyrics'
        ? lyric.tokens.map((t) => (t.kind === 'text' ? t.text : '')).join('')
        : ''
    expect(text).toBe('Señor, mi canci\u006F\u0301n')
    const meta = parseChart('[G]50%{off} sale')
    const tokens = meta.chartLines[0]?.kind === 'lyrics' ? meta.chartLines[0].tokens : []
    expect(tokens.flatMap((t) => (t.kind === 'text' ? [t.text] : []))).toEqual(['50%{off} sale'])
  })

  it('flags a section opened inside another', () => {
    const parsed = parseChart(fixture('sections-nested.chordpro'))
    expect(issueCodes(parsed)).toContain('sectionMismatch')
    expect(parsed.mode).toBe('structured')
  })

  it('reads mid-chart and inline key changes in source order', () => {
    const parsed = parseChart(fixture('key-change.chordpro'))
    expect(parsed.keyEvents.map((e) => [e.line, e.key?.tonic])).toEqual([
      [1, 'G'],
      [3, 'D'],
      [5, 'E'],
    ])
  })

  it('records the {meta: key …} value span (§17 AM8)', () => {
    const parsed = parseChart('{meta: key  Bb}\n[Bb]x')
    const [event] = parsed.keyEvents
    expect(event?.key).toEqual({ tonic: 'Bb', mode: 'major' })
    expect(parsed.source.slice(event?.tonicStart, event?.tonicEnd)).toBe('Bb')
  })

  it.each(['{key : C}', '{meta : key C}', '{meta: key : C}'])(
    'reads %s, with space before the colon, at its exact value span (PR Round 1)',
    (directive) => {
      const parsed = parseChart(`${directive}\n[C]word`)
      const [event] = parsed.keyEvents
      expect(event?.key).toEqual({ tonic: 'C', mode: 'major' })
      expect(parsed.source.slice(event?.tonicStart, event?.tonicEnd)).toBe('C')
    },
  )

  it('reads # comments the way ChordSheetJS does: indented lines, and the rest of a line (PR Round 3)', () => {
    const parsed = parseChart('  # [G] rehearsal note\n[G]verse # Wait for [D]\n[C]50# off')
    expect(parsed.chartLines.map((line) => line.kind)).toEqual(['comment', 'lyrics', 'lyrics'])
    expect(chordTokens(parsed)).toEqual(['G', 'C'])
    expect(parsed.issues).toEqual([])
  })

  it('treats a selector-qualified grid as a grid section (PR Round 3)', () => {
    const parsed = parseChart('{key: G}\n{sog-guitar}\n| G C |\n{eog}\n[G]verse')
    expect(parsed.sections.map((section) => section.kind)).toEqual(['grid'])
    expect(parsed.chartLines.map((line) => line.kind)).toEqual([
      'directive',
      'directive',
      'literal',
      'directive',
      'lyrics',
    ])
  })

  it('reads past a block end missing its brace, even with [1 repeat endings (PR Round 3)', () => {
    const parsed = parseChart('{start_of_abc}\nX:1\n|[1 G |\n{end_of_abc\n[G]lyric')
    expect(parsed.mode).toBe('structured')
    expect(unreadableLines(parsed)).toEqual([3])
    expect(parsed.chartLines.map((line) => line.kind)).toEqual([
      'directive',
      'literal',
      'literal',
      'unreadable',
      'lyrics',
    ])
  })

  it('keeps lyrics between two tab blocks when the first end lost its brace (PR Round 3)', () => {
    const parsed = parseChart(
      '{key: G}\n{start_of_tab}\ne|--0--|\n{end_of_tab\n[C]mid\n{start_of_tab}\ne|--1--|\n{end_of_tab}',
    )
    expect(unreadableLines(parsed)).toEqual([3])
    expect(parsed.chartLines[4]?.kind).toBe('lyrics')
    expect(chordTokens(parsed)).toEqual(['C'])
  })

  it('reads an indented block end as the end of the block (PR Round 2)', () => {
    const parsed = parseChart('{start_of_tab}\ne|--[5]--|\n  {end_of_tab}\n[G]lyrics')
    expect(parsed.mode).toBe('structured')
    expect(parsed.chartLines.map((line) => line.kind)).toEqual([
      'directive',
      'literal',
      'directive',
      'lyrics',
    ])
  })

  it('closes a block only with its own kind of end (PR Round 2)', () => {
    const parsed = parseChart('{start_of_tab}\ne|--3--|\n{end_of_grid}\n[C]x')
    expect(parsed.chartLines.slice(1).map((line) => line.kind)).toEqual([
      'literal',
      'literal',
      'literal',
    ])
    expect(issueCodes(parsed)).toContain('unclosedBlock')
  })

  it('keeps a literal block literal when its end is missing (PR Round 1)', () => {
    const parsed = parseChart('{start_of_abc}\nK:G\n[G]notes')
    expect(parsed.chartLines.map((line) => line.kind)).toEqual(['directive', 'literal', 'literal'])
    expect(issueCodes(parsed)).toContain('sectionMismatch')
  })

  it('reads the capo hint and the transpose instruction without applying them', () => {
    expect(parseChart(fixture('capo-hint.chordpro')).metadata.capo).toBe(2)
    expect(issueCodes(parseChart(fixture('transpose-directive.chordpro')))).toContain(
      'transposeInstruction',
    )
    expect(issueCodes(parseChart('{capo: 14}'))).toContain('invalidCapo')
    expect(issueCodes(parseChart('{key: H}'))).toContain('invalidKey')
  })
})

describe('T3 invalid input never throws', () => {
  let warn: ReturnType<typeof vi.spyOn>
  let log: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>
  let emit: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn')
    log = vi.spyOn(console, 'log')
    error = vi.spyOn(console, 'error')
    emit = vi.spyOn(process, 'emitWarning')
  })
  afterEach(() => {
    expect(warn).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it.each([
    ['{title: Ok}\n{key: G\n[G]Hello\n[C]World', [1]],
    ['{title: Bad\n{key: G}', [0]],
    ['{key: D\n[D]later\n[G]x', [0]],
    ['[G]a {c: x\n[C]next', [0]],
    ['{c: Intro\n[G]x', [0]],
    ['[G ok\n[C]fine\n[D unclosed\n[E]fine', [0, 2]],
    ['{title: Bad\n\n[G]x\n[C]y', [0]],
    ['{meta: language en\n\n{start_of_verse}\n[G]x\n{end_of_verse}', [0]],
    ['{start_of_chorus\n[C]x\n[D]y', [0]],
    ['{end_of_verse\n\n{start_of_chorus}\nz', [0]],
    ['{title: x', [0]],
    ['{start_of_tab}\ne|--[--\n{end_of_tab}\n{}\n[G]x', [3]],
    // PR Round 2: comments are never blamed; an end line missing its brace is the broken line.
    ['{start_of_chorus\n# Enter on [G\n[C]sing\n[D]again', [0]],
    ['# [note\n[G]Amazing\n{}\n[C]Grace', [2]],
    [
      '{title: T}\n{start_of_tab}\ne|--3--|\n{end_of_tab\n{start_of_chorus}\n[C]x [G]y\n{end_of_chorus}',
      [3],
    ],
    ['{start_of_tab: Intro\n[G]Amazing [C]grace\n[D]How sweet', [0]],
  ])('%j marks exactly the broken lines', (source, lines) => {
    const parsed = parseChart(source)
    expect(parsed.mode).toBe('structured')
    expect(unreadableLines(parsed)).toEqual(lines)
  })

  it('reads the malformed fixture line by line', () => {
    const parsed = parseChart(fixture('malformed.chordpro'))
    expect(unreadableLines(parsed)).toEqual([3, 5])
    expect(chordTokens(parsed)).toEqual(['G', 'D', 'Em'])
  })

  it('reads Object.prototype names as ordinary metadata (B1.1 D1)', () => {
    const constructor = parseChart('{meta: constructor Oops}\n[G]x')
    expect(constructor.mode).toBe('structured')
    expect(constructor.issues).toEqual([])
    expect(Object.hasOwn(constructor.metadata.custom, 'constructor')).toBe(true)
    expect(constructor.metadata.custom.constructor).toEqual(['Oops'])
    const proto = parseChart('{title: __proto__}\n{meta: __proto__ x}')
    expect(proto.mode).toBe('structured')
    expect(proto.metadata.title).toEqual(['__proto__'])
    expect(Object.hasOwn(proto.metadata.custom, '__proto__')).toBe(true)
    expect(proto.metadata.custom['__proto__']).toEqual(['x'])
    expect(Object.getPrototypeOf(proto.metadata.custom)).toBe(Object.prototype)
  })

  it.each([
    [Array.from({ length: 22 }, (_, i) => `[G${String(i)} broken`).join('\n'), 'unreadable'],
    ['x'.repeat(MAX_CHART_CHARS + 1), 'tooLarge'],
  ])('falls back to "shown as written" for %#', (source, code) => {
    const parsed = parseChart(source)
    expect(parsed.mode).toBe('raw')
    expect(issueCodes(parsed)).toEqual([code])
    expect(parsed.source).toBe(source)
  })

  it('caps charts at the same size as stored arrangements', () => {
    expect(MAX_CHART_CHARS).toBe(ArrangementBodySchema.shape.source.maxLength)
  })

  it.each(['', '\u0000\u0007\u001b', '{title: Only}\n{key: G}', '\n\n\n', '[]  [ ]'])(
    'handles %j',
    (source) => {
      const parsed = parseChart(source)
      expect(parsed.mode).toBe('structured')
      expect(parsed.lines).toHaveLength(source.split(/\r\n|\n|\r/).length)
    },
  )

  it.each(['en-basic.chordpro', 'es-acentos.chordpro'])(
    'deleting any one ] or } of %s leaves every other line as it was',
    (name) => {
      const source = fixture(name)
      const kinds = parseChart(source).chartLines.map((line) => line.kind)
      const lineOf = (offset: number) => source.slice(0, offset).split('\n').length - 1
      for (let i = 0; i < source.length; i += 1) {
        if (source[i] !== ']' && source[i] !== '}') continue
        const broken = parseChart(source.slice(0, i) + source.slice(i + 1))
        const at = lineOf(i)
        expect(broken.mode).toBe('structured')
        expect(unreadableLines(broken).filter((line) => line !== at)).toEqual([])
        broken.chartLines.forEach((line, index) => {
          if (index !== at) expect(line.kind).toBe(kinds[index])
        })
      }
    },
  )
})
