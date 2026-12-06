import { describe, expect, it } from 'vitest'

import {
  MAX_CHART_CHARS,
  layoutChart,
  parseChart,
  transposeSource,
  type ParsedChart,
} from '@/music'
import { readHeader } from '@/music/light'
import { readLine } from '@/music/parse/line-view'

import { issueCodes, unreadableLines } from './support'

/**
 * The listed behavior differences (B1.1 PLAN.md §3.6, §12): each row, with its layout and
 * transposition effects. Everything else reads as before B1.1 (parse-oracle.test.ts and the
 * parity run recorded in the PR).
 */

function kinds(parsed: ParsedChart): string[] {
  return parsed.chartLines.map((line) => line.kind)
}

function transposed(source: string, semitones = 2): string | null {
  const result = transposeSource(parseChart(source), { semitones })
  return result.ok ? result.text : null
}

describe('B1.1 behavior differences', () => {
  it.each([
    '{constructor: x}',
    '{toString: x}',
    '{valueOf: x}',
    '{hasOwnProperty: x}',
    '{__proto__: x}',
    '{meta: toString x}',
    '{meta: __proto__ x}',
  ])('D1: reads %s normally', (directive) => {
    const parsed = parseChart(`${directive}\n[G]a`)
    expect(parsed.mode).toBe('structured')
    expect(kinds(parsed)).toEqual(['directive', 'lyrics'])
    expect(layoutChart(parsed).notices).toEqual([])
    expect(transposed(`${directive}\n[G]a`)).toBe(`${directive}\n[A]a`)
  })

  it.each(['{meta}', '{meta: }', '{meta label="A"}'])(
    'D2: %s is one unreadable line, and the rest reads',
    (directive) => {
      const parsed = parseChart(`{title: Luz}\n${directive}\n[G]a`)
      expect(parsed.mode).toBe('structured')
      expect(kinds(parsed)).toEqual(['directive', 'unreadable', 'lyrics'])
      expect(parsed.metadata.title).toEqual(['Luz'])
      expect(layoutChart(parsed).notices).toEqual(['linesAsWritten'])
    },
  )

  it('D3: one warning for a section opened inside another', () => {
    const parsed = parseChart('{sov}\n{soc}\n[G]a\n{eoc}')
    expect(parsed.issues).toEqual([{ code: 'sectionMismatch', line: 1 }])
  })

  it('D3: keeps the section warnings B1 reports itself', () => {
    expect(parseChart('{sov}\n[G]a\n{eoc}').issues).toEqual([{ code: 'sectionMismatch', line: 2 }])
    expect(parseChart('{eov}').issues).toEqual([{ code: 'sectionMismatch', line: 0 }])
    expect(parseChart('{sov}\n[G]a').issues).toEqual([{ code: 'sectionMismatch', line: 1 }])
  })

  it.each([
    '{START_OF_VERSE}\n[G]a\n{eov}',
    '{SOV}\n[G]a\n{eov}',
    '{Start_Of_Chorus}\n[G]a\n{eoc}',
  ])('D3: drops the warning that compared %j case-sensitively (§12 AM9)', (source) => {
    const parsed = parseChart(source)
    expect(parsed.issues).toEqual([])
    expect(parsed.sections).toHaveLength(1)
  })

  it('D4: reads an empty literal block', () => {
    const parsed = parseChart('{start_of_tab}\n{end_of_tab}\n[G]a')
    expect(parsed.mode).toBe('structured')
    expect(kinds(parsed)).toEqual(['directive', 'directive', 'lyrics'])
    expect(parsed.sections).toEqual([{ kind: 'tab', label: null, startLine: 0, endLine: 1 }])
    expect(transposed('{start_of_tab}\n{end_of_tab}\n[G]a')).toBe(
      '{start_of_tab}\n{end_of_tab}\n[A]a',
    )
  })

  it('D5: a block end followed only by spaces or tabs ends the block', () => {
    const source = '{start_of_tab}\ne|--3--|\n{end_of_tab}  \n[G]after'
    const parsed = parseChart(source)
    expect(kinds(parsed)).toEqual(['directive', 'literal', 'directive', 'lyrics'])
    expect(parsed.issues).toEqual([])
    expect(parsed.sections).toEqual([{ kind: 'tab', label: null, startLine: 0, endLine: 2 }])
    expect(transposed(source)).toBe('{start_of_tab}\ne|--3--|\n{end_of_tab}  \n[A]after')
    expect(kinds(parseChart('{sot}\nx\n{eot}\t'))).toEqual(['directive', 'literal', 'directive'])
  })

  it('D5 covers only a closing line; start lines and other tails read as before (§12 AM2)', () => {
    expect(kinds(parseChart('{start_of_tab}  \ne|\n{end_of_tab}'))).toEqual([
      'lyrics',
      'literal',
      'directive',
    ])
    expect(kinds(parseChart('{start_of_tab} # riff\ne|\n{end_of_tab}'))).toEqual([
      'lyrics',
      'literal',
      'directive',
    ])
    for (const tail of [' # back', '}', '{start_of_grid}']) {
      for (const indent of ['', ' ', '  ', '\t']) {
        const parsed = parseChart(`{start_of_tab}\ne|\n${indent}{end_of_tab}${tail}\n[G]x`)
        expect(unreadableLines(parsed)).toEqual([2])
        expect(parsed.issues.map((issue) => issue.code)).toContain('sectionMismatch')
      }
    }
  })

  it('counts an indented closing line with extra text as a repair, as before B1.1', () => {
    const block = '{sot}\ne|--3--|\n {eot} # back'
    expect(parseChart(Array.from({ length: 20 }, () => block).join('\n')).mode).toBe('structured')
    expect(parseChart(Array.from({ length: 21 }, () => block).join('\n')).mode).toBe('raw')
  })

  it('keeps the rest of a chart readable when a literal-block start is invalid', () => {
    const parsed = parseChart('[G]Hi\n{title: José}\n{sot: label="riff"x}\n[C]Last')
    expect(parsed.mode).toBe('structured')
    expect(kinds(parsed)).toEqual(['lyrics', 'directive', 'unreadable', 'literal'])
    expect(parsed.metadata.title).toEqual(['José'])
  })

  it('reads many literal-block starts in linear time', () => {
    const line = '{sot}\n{EOT}\n'
    const source = line.repeat(Math.floor(MAX_CHART_CHARS / line.length))
    const started = performance.now()
    expect(parseChart(source).mode).toBe('structured')
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('reads many directives on one line in linear time', () => {
    for (const unit of ['{a}', '{c: x}', '{c: %{a}}', '{sov label="x"}', '{x a="1" b="2"}']) {
      const line = unit.repeat(Math.floor(MAX_CHART_CHARS / unit.length))
      const started = performance.now()
      expect(parseChart(line).mode).toBe('structured')
      expect(performance.now() - started).toBeLessThan(1000)
    }
  })

  it('keeps nested %{…} spans inside a quoted attribute value, as before B1.1', () => {
    const parsed = parseChart('{sov label="%{verse|%{title}}"}\n[G]a\n{eov}')
    expect(parsed.sections[0]?.label).toBe('%{verse|%{title}}')
    expect(parsed.directives[0]?.attributes).toEqual({ label: '%{verse|%{title}}' })
    expect(parseChart('{sov label="%{a|x{b}}"}').sections[0]?.label).toBe('label="%{a|x{b}}"')
  })

  it('ends a literal block at an end directive after other text on its line, as before B1.1', () => {
    // A line the block reader takes as an end, with the strict end after it: a later end is an error…
    const tail = parseChart('{start_of_tab}\nbody\n{End_Of_TAB}{end_of_tab} x\n[G]after')
    expect(unreadableLines(tail)).toEqual([2])
    // …and with nothing after it, the chart is shown as written (§13 B10).
    const split = parseChart('{start_of_tab}\nbody\n{End_Of_TAB}{end_of_tab}\n[G]after')
    expect(split.mode).toBe('raw')
  })

  it('reads an end directive after an unclosed bracket on its line as an error, as before B1.1', () => {
    expect(unreadableLines(parseChart('{start_of_tab}\n{END_OF_TAB}\n{{eot}'))).toEqual([2])
    const bracket = parseChart('{start_of_tab}\n{end_of_tab} # back\n[G]la [{eot}\n[G]more')
    expect(bracket.mode).toBe('structured')
  })

  it('reads a quoted value whose %{ is closed by the directive’s own } as the value, as before B1.1', () => {
    expect(parseChart('{sov label="%{a" }}').sections[0]?.label).toBe('label="%{a" }')
  })

  it('takes a meta directive’s name from the lexer when other whitespace comes first, as before B1.1', () => {
    const parsed = parseChart('{meta: \u00a0title X}')
    expect(parsed.directives[0]?.name).toBe('title')
    expect(parsed.directives[0]?.originalName).toBe('')
    expect(parsed.metadata.title).toEqual(['X'])
  })

  describe('B14: a block that ends after other text or is empty, with a { left open nearby', () => {
    it('reads the lines after an open directive in step when the block follows it', () => {
      const parsed = parseChart('{title: \n{artist: Jane}\n{start_of_tab}\n{end_of_tab}\n[G]la')
      expect(parsed.metadata.artist).toEqual(['Jane'])
      expect(parsed.sections.map((section) => [section.kind, section.label])).toEqual([
        ['tab', null],
      ])
    })

    it('marks only a stray { in lyrics unreadable after an empty block', () => {
      const parsed = parseChart('{sog}\n{eog}\noh {\noh }\n[G]Hi')
      expect(unreadableLines(parsed)).toEqual([2])
      expect(kinds(parsed)).toEqual(['directive', 'directive', 'unreadable', 'lyrics', 'lyrics'])
    })
  })

  it('doesn’t take a meta-expression branch of spaces alone as one, as before B1.1', () => {
    for (const directive of [
      '{chorus: %{capo|Capo %{capo}| }}',
      '{c: %{a| }}',
      '{title: %{a= }}',
    ]) {
      expect(kinds(parseChart(directive))).toEqual(['lyrics'])
    }
    expect(kinds(parseChart('{c: %{a| x}}'))).toEqual(['directive'])
    // Tabs count like spaces inside a branch, and a branch of tabs alone isn't one either.
    expect(kinds(parseChart('{c: %{a|x\ty}}'))).toEqual(['directive'])
    expect(kinds(parseChart('{c: %{a=\tb}}'))).toEqual(['directive'])
    expect(kinds(parseChart('{c: %{a|\t}}'))).toEqual(['lyrics'])
  })

  it('keeps a chorus recall whose meta-expression branch holds a tab, as before B1.1', () => {
    const layout = layoutChart(parseChart('[G]Before\n{chorus: %{capo|\tChorus}}\n[C]After'))
    const lines = layout.blocks.flatMap((block) => block.lines.map((line) => line.kind))
    expect(lines).toContain('chorusRecall')
  })

  it('reads [] before a comment as a comment line, as before B1.1', () => {
    expect(kinds(parseChart('[]#x'))).toEqual(['comment'])
    expect(kinds(parseChart('x[]#y'))).toEqual(['lyrics'])
  })

  it.each([
    ["It\\'s [G]fine", "It\\'s [A]fine"],
    ['Rock\\', 'Rock\\'],
    ['[G]a\\b', '[A]a\\b'],
  ])('D6: reads %j as written', (source, after) => {
    const parsed = parseChart(source)
    expect(kinds(parsed)).toEqual(['lyrics'])
    expect(layoutChart(parsed).notices).toEqual([])
    expect(transposed(source)).toBe(after)
  })

  it('D6: keeps a backslash in a directive value', () => {
    const parsed = parseChart('{title: W\\ith}\n[G]x')
    expect(kinds(parsed)).toEqual(['directive', 'lyrics'])
    expect(parsed.metadata.title).toEqual(['W\\ith'])
    // In a directive, only `\\`, `\{` and `\}` were accepted before; `\#` reads as written too.
    const key = parseChart('{key: F\\#}\n[G]x')
    expect(kinds(key)).toEqual(['directive', 'lyrics'])
    expect(key.issues).toEqual([{ code: 'invalidKey', line: 0, text: 'F\\#' }])
  })

  it.each([
    ['{sov label="A" B}', 'label="A" B'],
    ['{sov label="a\\"b"}', 'label="a\\"b"'],
    ['{sov label="%{a}" x}', 'label="%{a}" x'],
  ])('D7: keeps an attribute-shaped tail as the value (%s)', (directive, value) => {
    const parsed = parseChart(`${directive}\n[G]a\n{eov}`)
    expect(kinds(parsed)).toEqual(['directive', 'lyrics', 'directive'])
    expect(parsed.directives[0]?.value).toBe(value)
    expect(parsed.sections[0]?.label).toBe(value)
  })

  it.each(['{meta:] x}', '{meta:* x y}', '{meta: é x}'])(
    'D8: %s is an unreadable line',
    (directive) => {
      const parsed = parseChart(`${directive}\n[G]a`)
      expect(unreadableLines(parsed)).toEqual([0])
      expect(parsed.metadata.custom).toEqual({})
    },
  )

  it.each(['%{a.b} [G]x', '%{a b} [G]x', '%{title:x} [G]x', '%{a|} [G]x', '%{título} [G]x'])(
    'D9: reads %j as text',
    (source) => {
      const parsed = parseChart(source)
      expect(kinds(parsed)).toEqual(['lyrics'])
      expect(transposed(source)).toBe(source.replace('[G]', '[A]'))
    },
  )

  it('reads {title: room="Live"} differently in the light and full readers (§3.5)', () => {
    expect(readHeader('{title: room="Live"}').title).toBe('room="Live"')
    const parsed = parseChart('{title: room="Live"}')
    expect(parsed.directives[0]?.attributes).toEqual({ room: 'Live' })
    expect(parsed.metadata.title).toEqual([''])
  })

  it('D10: an unclosed { after a { inside a directive value changes the issue order and the repair count', () => {
    const parsed = parseChart('{c: a {}\n{\nx}')
    expect(kinds(parsed)).toEqual(['unreadable', 'unreadable', 'lyrics'])
    expect(parsed.issues.map((issue) => issue.line).sort()).toEqual([0, 1])
    // One line fewer is counted as a repair, so at the limit the chart now stays structured.
    const atLimit = [
      '{c: a {}',
      '{',
      'x}',
      ...Array.from({ length: 19 }, () => '[G broken'),
      '[G]ok',
    ]
    expect(parseChart(atLimit.join('\n')).mode).toBe('structured')
  })

  it('D11: reads a chart that has an empty %{} in a directive after other directives', () => {
    const parsed = parseChart('{a}\n{key: {so%{}B♭}\n[B♭]Flat')
    expect(parsed.mode).toBe('structured')
    expect(kinds(parsed)).toEqual(['directive', 'unreadable', 'lyrics'])
  })

  it('ends a directive at a %{…} span’s own } when nothing later closes it, as before B1.1', () => {
    expect(readLine('{title: ol%{feo}').tags[0]?.originalName).toBe('title')
    expect(readLine('{c: %{a}}').onlyTags).toBe(true)
    expect(readLine('{c: %{a}}}').onlyTags).toBe(false)
  })

  describe('the repair budget keeps its two categories (§12 AM5)', () => {
    const many = (line: string, count: number) => Array.from({ length: count }, () => line)

    it('does not count lines rejected after reading', () => {
      const parsed = parseChart(many('[*]x', 21).join('\n'))
      expect(parsed.mode).toBe('structured')
      expect(unreadableLines(parsed)).toHaveLength(21)
    })

    it('makes a chart raw past 20 syntax-broken lines', () => {
      expect(parseChart(many('[G', 20).join('\n')).mode).toBe('structured')
      expect(issueCodes(parseChart(many('[G', 21).join('\n')))).toEqual(['unreadable'])
    })

    it('counts a closing block line with extra text, as it did before B1.1', () => {
      const block = '{start_of_tab}\nb\n{end_of_tab} # back'
      expect(parseChart(many(block, 20).join('\n')).mode).toBe('structured')
      expect(parseChart(many(block, 21).join('\n')).mode).toBe('raw')
    })

    it('reports repaired lines first, then the rest in line order', () => {
      const parsed = parseChart('[*]x\n[G\n{a.b}\n[*]y')
      expect(parsed.issues.map((issue) => issue.line)).toEqual([1, 2, 0, 3])
    })
  })
})
