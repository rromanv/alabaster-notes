import { describe, expect, it } from 'vitest'

import { layoutChart, parseChart, type ChartLayout, type LayoutLine } from '@/music'

import { fixture, lineText, shownChords } from './support'

function lyricLines(layout: ChartLayout): Extract<LayoutLine, { kind: 'lyrics' }>[] {
  return layout.blocks.flatMap((block) =>
    block.lines.flatMap((line) => (line.kind === 'lyrics' ? [line] : [])),
  )
}

/** A line as `[chord]text` per unit, `|` between units, gaps shown as `_`. */
function shape(line: Extract<LayoutLine, { kind: 'lyrics' }>): string {
  return line.items
    .map((item) =>
      item.kind === 'gap'
        ? '_'.repeat(item.text.length)
        : `|${item.segments.map((s) => (s.mark === null ? '' : `[${s.mark.text}]`) + s.text).join('')}|`,
    )
    .join('')
}

function firstLine(source: string, options = {}) {
  const [line] = lyricLines(layoutChart(parseChart(source), options))
  if (line === undefined) throw new Error('no lyric line')
  return line
}

describe('T10 layout', () => {
  it.each([
    ['[G] Wait', '_|[G]Wait|'],
    ['[G]Wait for [C]me', '|[G]Wait|_|for|_|[C]me|'],
    ['lyr[D/F#]ics here', '|lyr[D/F#]ics|_|here|'],
    ['[G] [C] [D]', '|[G]|_|[C]|_|[D]|'],
    ['[G][C]word', '|[G][C]word|'],
    ['word[G] next', '|word|_|[G]next|'],
    ['[G]Praise[C] the Lord', '|[G]Praise|_|[C]the|_|Lord|'],
    ['word[G]', '|word[G]|'],
    ['[G]a[C][D] b', '|[G]a|_|[C][D]b|'],
    ['  [G]Indented', '__|[G]Indented|'],
    ['[G]a   b', '|[G]a|___|b|'],
  ])('%j binds chords to words', (source, expected) => {
    expect(shape(firstLine(source))).toBe(expected)
  })

  it('shows a trailing # comment as plain text, never chords (PR Round 3)', () => {
    const line = firstLine('{key: G}\n[G]verse # Wait for [D]', { transpose: { semitones: 2 } })
    expect(lineText(line)).toBe('verse # Wait for [D]')
    expect(shape(line)).toBe('|[A]verse|_|#|_|Wait|_|for|_|[D]|')
  })

  it('keeps every space of the source in its gaps', () => {
    for (const source of ['[G] Wait  for [C]me ', '  [Am]a\tb [D]c']) {
      expect(lineText(firstLine(source))).toBe(source.replace(/\[[^\]]*\]/g, ''))
    }
  })

  it('shows lyrics only, without chord-only units and with the line start trimmed', () => {
    const line = firstLine('  [G]Wait [C] for [D]me', { show: 'lyricsOnly' })
    expect(lineText(line)).toBe('Wait  for me')
    expect(
      line.items.every(
        (item) => item.kind === 'gap' || item.segments.every((s) => s.mark === null),
      ),
    ).toBe(true)
    const layout = layoutChart(parseChart('[G] [C]\n[D]words'), { show: 'lyricsOnly' })
    expect(lyricLines(layout)).toHaveLength(1)
  })

  it('shows annotations as cues, never transposed (§17 AM7)', () => {
    const line = firstLine('{key: G}\n[*Softly]here [G]now', { transpose: { semitones: 2 } })
    const marks = line.items.flatMap((i) =>
      i.kind === 'unit' ? i.segments.flatMap((s) => (s.mark === null ? [] : [s.mark])) : [],
    )
    expect(marks.map((m) => [m.text, m.status])).toEqual([
      ['Softly', 'annotation'],
      ['A', 'ok'],
    ])
  })

  it('groups lines into blocks with the section kind and label (null when unlabelled)', () => {
    const layout = layoutChart(parseChart(fixture('en-basic.chordpro')))
    expect(layout.blocks.map((b) => [b.kind, b.label])).toEqual([
      ['verse', 'Verse 1'],
      ['chorus', null],
    ])
  })

  it('renders comments, chorus recalls and literal blocks', () => {
    const layout = layoutChart(parseChart(fixture('directives-unknown.chordpro')))
    const lines = layout.blocks.flatMap((b) => b.lines)
    expect(lines.filter((l) => l.kind === 'comment')).toEqual([
      { kind: 'comment', style: 'plain', text: 'softly' },
      { kind: 'comment', style: 'italic', text: 'Gently' },
    ])
    expect(lines.filter((l) => l.kind === 'chorusRecall')).toEqual([
      { kind: 'chorusRecall', label: 'Chorus 2' },
    ])
    const literal = layoutChart(parseChart(fixture('literal-blocks.chordpro')))
    expect(literal.blocks.flatMap((b) => b.lines).filter((l) => l.kind === 'literal')).toHaveLength(
      6,
    )
  })

  it('never changes the parsed chart', () => {
    const parsed = parseChart(fixture('key-change.chordpro'))
    const before = JSON.stringify(parsed)
    layoutChart(Object.freeze(parsed), { transpose: { semitones: 5 }, capo: 2 })
    expect(JSON.stringify(parsed)).toBe(before)
  })

  it('shows chords exactly as written when nothing is changed', () => {
    const source = '{key: Gb}\n[Gb]a [Cb]b [F♯m7]c [Dom]d'
    expect(shownChords(layoutChart(parseChart(source)))).toEqual(['Gb', 'Cb', 'F♯m7', 'Dom'])
  })

  it('reports the sounding and shape keys', () => {
    const layout = layoutChart(parseChart('{key: G}\n[G]x'), {
      transpose: { semitones: 3 },
      capo: 1,
    })
    expect(layout.soundingKey).toEqual({ tonic: 'Bb', mode: 'major' })
    expect(layout.shapeKey).toEqual({ tonic: 'A', mode: 'major' })
    expect(shownChords(layout)).toEqual(['A'])
  })

  describe('notices are true for the options (§17 AM6)', () => {
    const notices = (name: string, options = {}) =>
      layoutChart(parseChart(fixture(name)), options).notices

    it('keptAsWritten only while a transposition or capo is active', () => {
      expect(notices('bracket-words.chordpro')).toEqual([])
      expect(notices('bracket-words.chordpro', { transpose: { semitones: 1 } })).toEqual([
        'keptAsWritten',
      ])
      expect(notices('bracket-words.chordpro', { capo: 2 })).toEqual(['keptAsWritten'])
    })

    it('gridNotChanged only while a transposition or capo is active', () => {
      expect(notices('literal-blocks.chordpro')).toEqual([])
      expect(notices('literal-blocks.chordpro', { capo: 1 })).toEqual(['gridNotChanged'])
      const selected = layoutChart(parseChart('{key: G}\n{sog-guitar}\n| G C |\n{eog}\n[G]x'), {
        capo: 1,
      })
      expect(selected.notices).toEqual(['gridNotChanged'])
    })

    it('linesAsWritten, transposeInstruction and capoHint whenever they apply', () => {
      expect(notices('malformed.chordpro')).toEqual(['linesAsWritten'])
      expect(notices('transpose-directive.chordpro')).toEqual(['transposeInstruction'])
      expect(notices('transpose-directive.chordpro', { transpose: { semitones: 2 } })).toEqual([
        'transposeInstruction',
      ])
      expect(notices('capo-hint.chordpro')).toEqual(['capoHint'])
      expect(notices('capo-hint.chordpro', { capo: 3 })).toEqual(['capoHint'])
      expect(layoutChart(parseChart(fixture('capo-hint.chordpro'))).capoHint).toBe(2)
      expect(notices('en-basic.chordpro', { transpose: { semitones: 4 }, capo: 2 })).toEqual([])
      expect(layoutChart(parseChart('{capo: 0}\n[G]x')).notices).toEqual([])
    })

    it('shows a raw chart line by line with linesAsWritten', () => {
      const broken = Array.from({ length: 21 }, (_, i) => `[G${String(i)} broken`)
      const parsed = parseChart([...broken, '[G]Hello'].join('\n'))
      expect(parsed.mode).toBe('raw')
      const layout = layoutChart(parsed)
      expect(layout.notices).toEqual(['linesAsWritten'])
      expect(layout.blocks.flatMap((b) => b.lines)).toEqual([
        ...broken.map((text) => ({ kind: 'unreadable', text })),
        { kind: 'unreadable', text: '[G]Hello' },
      ])
    })

    it('lays out a chart that names an Object.prototype member (B1.1 D1)', () => {
      const layout = layoutChart(parseChart('{meta: constructor x}\n[G]Hello'))
      expect(layout.notices).toEqual([])
      expect(shape(lyricLines(layout)[0] ?? { kind: 'lyrics', items: [] })).toBe('|[G]Hello|')
    })
  })
})
