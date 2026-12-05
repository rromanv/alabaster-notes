import { describe, expect, it } from 'vitest'

import { layoutChart, parseChart, transposeSource, type ParsedChart } from '@/music'
import { readHeader } from '@/music/light'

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
      const parsed = parseChart(`{start_of_tab}\ne|\n{end_of_tab}${tail}\n[G]x`)
      expect(unreadableLines(parsed)).toEqual([2])
    }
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
  })

  it.each([
    ['{sov label="A" B}', 'label="A" B'],
    ['{sov label="a\\"b"}', 'label="a\\"b"'],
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
