import { describe, expect, it } from 'vitest'

import { MAX_CHART_CHARS, parseChart } from '@/music'
import { readLine } from '@/music/parse/line-view'
import { readTag } from '@/music/parse/tag'

/** `readTag` on a whole directive, braces included, for readable test tables. */
function tag(directive: string) {
  const view = readTag(directive.slice(1, -1))
  return view === null ? null : { ...view, attributes: { ...view.attributes } }
}

describe('readTag (B1.1 PLAN.md §3.2)', () => {
  it.each([
    ['{title: Luz}', 'title', 'title', null],
    ['{ title: Luz}', 'title', 'title', null],
    ['{title : Luz}', 'title', 'title', null],
    ['{title Luz}', 'title', 'title', null],
    ['{title}', 'title', 'title', null],
    ['{TITLE: Luz}', 'TITLE', 'TITLE', null],
    ['{t: Luz}', 'title', 't', null],
    ['{title-es: Luz}', 'title', 'title', 'es'],
    ['{title-es!: Luz}', 'title', 'title', 'es'],
    ['{title-es-mx}', 'title', 'title', 'es-mx'],
    ['{TITLE-es: x}', 'TITLE', 'TITLE', 'es'],
    ['{sog-guitar}', 'start_of_grid', 'sog', 'guitar'],
    ['{x_custom: keep}', 'x_custom', 'x_custom', null],
  ])('reads %s', (directive, name, originalName, selector) => {
    expect(tag(directive)).toMatchObject({ name, originalName, selector })
  })

  it.each([
    '{x_1}',
    '{a1}',
    '{title1}',
    '{}',
    '{ }',
    '{:x}',
    '{1abc}',
    '{a.b}',
    '{Ébc}',
    '{title!: x}',
    '{title-!es}',
    '{title-: x}',
    '{title.x}',
  ])('rejects %s', (directive) => {
    expect(tag(directive)).toBeNull()
  })

  it('expands the short forms case-sensitively, then leaves the rest to normaliseName', () => {
    const names = Object.fromEntries(
      ['cf', 'cs', 'tf', 'ts', 'nk', 'sop', 'p', 'eop', 'ep', 'P', 'SOP', 'ci', 'np'].map((n) => [
        n,
        tag(`{${n}: x}`)?.name,
      ]),
    )
    expect(names).toEqual({
      cf: 'chordfont',
      cs: 'chordsize',
      tf: 'textfont',
      ts: 'textsize',
      nk: 'new_key',
      sop: 'start_of_part',
      p: 'start_of_part',
      eop: 'end_of_part',
      ep: 'end_of_part',
      P: 'P',
      SOP: 'SOP',
      ci: 'ci',
      np: 'np',
    })
  })

  describe('meta', () => {
    it.each([
      ['{meta: Language es}', 'Language'],
      ['{meta Language es}', 'Language'],
      ['{meta: title: Luz}', 'title:'],
      ['{meta: my-key x}', 'my-key'],
      ['{meta: x_1 x}', 'x_1'],
      ['{meta: a1 x}', 'a1'],
      ['{meta: 123 x}', '123'],
      ['{meta: title}', 'title'],
      ['{meta: constructor Oops}', 'constructor'],
    ])('reads %s with the inner name as written', (directive, originalName) => {
      expect(tag(directive)?.originalName).toBe(originalName)
    })

    it.each(['{meta}', '{meta: }', '{meta:}', '{meta-es}', '{meta label="A"}', '{meta: a="1"}'])(
      'rejects %s, which has no value (D2)',
      (directive) => {
        expect(tag(directive)).toBeNull()
      },
    )

    it.each(['{meta:] x}', '{meta:* x y}', '{meta: é x}', '{meta: [G] x}'])(
      'rejects %s, whose inner name is unreadable (D8)',
      (directive) => {
        expect(tag(directive)).toBeNull()
      },
    )

    it('keeps the other casings and selectors as they read before B1.1 (§12 AM6)', () => {
      expect(tag('{META: Language es}')).toMatchObject({ name: 'META', originalName: 'META' })
      expect(tag('{META}')).toMatchObject({ name: 'META', originalName: 'META' })
      expect(tag('{meta-es: title Hola}')).toMatchObject({ name: 'title', selector: 'es' })
    })
  })

  describe('attributes', () => {
    it.each([
      ['{sov label="A"}', { label: 'A' }],
      ['{sov label = "A"}', { label: 'A' }],
      ['{sov\tlabel="A"}', { label: 'A' }],
      ['{sov: label="A"}', { label: 'A' }],
      ['{sov label="A" foo="b c"}', { label: 'A', foo: 'b c' }],
      ['{sov label="A" label="B"}', { label: 'B' }],
      ['{sov la-bel="A"}', { 'la-bel': 'A' }],
      ['{sov label=""}', { label: '' }],
      ['{sov label="%{x}"}', { label: '%{x}' }],
      ['{sov constructor="A"}', { constructor: 'A' }],
      ['{sov __proto__="x" label="y"}', { label: 'y' }],
      ['{sov __proto__="x"}', {}],
    ])('reads %s', (directive, attributes) => {
      expect(tag(directive)?.attributes).toEqual(attributes)
    })

    it.each([
      '{sov:label="A"}',
      '{sov label=A}',
      "{sov label='A'}",
      '{sov 1="A"}',
      '{sov label="A" B}',
      '{sov label="a\\"b"}',
      '{sov label="A}"}',
    ])('keeps %s as a value (D7)', (directive) => {
      expect(tag(directive)?.attributes).toEqual({})
    })

    it('rejects a pair followed directly by more text (§12 AM6)', () => {
      expect(tag('{sov a="1"b="2"}')).toBeNull()
      expect(tag('{sov a="1":}')).toBeNull()
      // An even run of backslashes doesn't escape the quote.
      expect(tag('{sov a="1\\\\"b="2"}')).toBeNull()
      expect(tag('{sov a="1\\\\\\"b="2"}')?.attributes).toEqual({})
    })

    it.each([
      ['{sov label="%{título}"}', '%{título}'],
      ['{sov label="%{a.b}"}', '%{a.b}'],
      ['{sov label="x%{a}y" c="d"}', 'x%{a}y'],
    ])('keeps a %%{…} span inside a quoted value whole (%s)', (directive, label) => {
      expect(readLine(directive).tags[0]?.attributes.label).toBe(label)
      expect(readLine(directive).onlyTags).toBe(true)
    })

    it('ends a quoted value at a } outside a %{…} span, as before B1.1', () => {
      expect(readLine('{sov label="%{a}}"}').onlyTags).toBe(false)
      expect(readLine('{sov label="}"}').onlyTags).toBe(false)
    })

    it('gives the attributes a null prototype', () => {
      expect(Object.getPrototypeOf(readTag('sov label="A"')?.attributes)).toBeNull()
    })
  })

  it('reads a single directive line of 60,000 characters quickly', () => {
    const lines = [
      `{c: ${'a'.repeat(MAX_CHART_CHARS - 6)}}`,
      `{sov${' a=""'.repeat((MAX_CHART_CHARS - 6) / 5)}}`,
      `{c: ${'%{a|'.repeat((MAX_CHART_CHARS - 6) / 4)}}`,
      `x ${'%{a|%{'.repeat((MAX_CHART_CHARS - 3) / 6)}`,
      `{c: ${'\\'.repeat(MAX_CHART_CHARS - 6)}}`,
    ]
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(MAX_CHART_CHARS)
      const started = performance.now()
      readLine(line)
      parseChart(line)
      expect(performance.now() - started).toBeLessThan(1000)
    }
  })
})
