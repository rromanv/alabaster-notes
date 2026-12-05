import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ChartView from '@/components/music/ChartView.vue'
import { format, t } from '@/copy/en'
import { layoutChart, parseChart, type DisplayOptions } from '@/music'

function render(source: string, options: DisplayOptions = {}) {
  return mount(ChartView, { props: { layout: layoutChart(parseChart(source), options) } })
}

describe('C1 ChartView', () => {
  it('shows section headings: the label, or a default for known kinds (§17 AM7)', () => {
    const wrapper = render(
      '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[C]b\n{eoc}\n{start_of_part}\n[D]c\n{end_of_part}',
    )
    expect(wrapper.findAll('h3').map((h) => h.text())).toEqual(['Verse 1', t('section.chorus')])
  })

  it('shows no heading for a section kind named like an object property (PR Round 1)', () => {
    const wrapper = render('{start_of_constructor}\n[G]a\n{end_of_constructor}')
    expect(wrapper.find('h3').exists()).toBe(false)
  })

  it('stacks each chord over its word inside an unbreakable unit', () => {
    const wrapper = render('[G]Wait for [C]me')
    const units = wrapper.findAll('[data-testid="chart-unit"]')
    expect(units.map((u) => u.text())).toEqual(['GWait', 'for', 'Cme'])
    for (const unit of units) expect(unit.classes()).toContain('whitespace-nowrap')
    expect(wrapper.findAll('[data-testid="chart-chord"]').map((c) => c.text())).toEqual([
      'G',
      '',
      'C',
    ])
  })

  it('keeps the exact spacing of the lyric', () => {
    const source = '  [G]Wait  for [C]me '
    const wrapper = render(source)
    const line = wrapper.get('[data-testid="chart-lyrics"]')
    const text = line
      .findAll('[data-testid="chart-text"], [data-testid="chart-gap"]')
      .map((node) => node.element.textContent)
      .join('')
    expect(text).toBe(source.replace(/\[[^\]]*\]/g, ''))
  })

  it('renders HTML in a chart as text, never as elements', () => {
    const wrapper = render(
      '{title: x}\n[G]<script>window.alert(1)</script> and <img src=x onerror="window.alert(2)">',
    )
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('<script>window.alert(1)</script>')
  })

  it.each([
    ['[Chorus]\n[G]x', {}, []],
    ['{key: G}\n[Chorus]\n[G]x', { transpose: { semitones: 2 } }, [t('chart.keptAsWritten')]],
    ['[G unclosed\n[C]ok', {}, [t('chart.linesAsWritten')]],
    ['{transpose: 2}\n[G]x', {}, [t('chart.transposeInstruction')]],
    ['{capo: 3}\n[G]x', { capo: 1 }, [format('chart.capoHint', { fret: 3 })]],
    ['{sog}\n| G . |\n{eog}', { capo: 2 }, [t('chart.gridNotChanged')]],
  ] as const)('shows only true notices for %j', (source, options, expected) => {
    const wrapper = render(source, options)
    expect(wrapper.findAll('[data-testid="chart-notice"]').map((n) => n.text())).toEqual(expected)
  })

  it('styles a cue apart from chords, with no clashing classes (PR Round 2)', () => {
    const wrapper = render('[*Softly]here [G]now')
    const [cue, chordMark] = wrapper.findAll('[data-testid="chart-chord"]')
    expect(cue?.classes()).toContain('italic')
    expect(cue?.classes()).not.toContain('font-semibold')
    expect(chordMark?.classes()).toContain('font-semibold')
    expect(chordMark?.classes()).not.toContain('italic')
  })

  it('marks chords kept as written only while transposing', () => {
    const plain = render('{key: G}\n[Coda]x')
    expect(plain.get('[data-testid="chart-chord"]').classes()).not.toContain('decoration-dotted')
    const moved = render('{key: G}\n[Coda]x', { transpose: { semitones: 1 } })
    expect(moved.get('[data-testid="chart-chord"]').classes()).toContain('decoration-dotted')
  })

  it('shows lyrics only without a chord row', () => {
    const wrapper = render('[G]Wait for [C]me', { show: 'lyricsOnly' })
    expect(wrapper.find('[data-testid="chart-chord"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="chart-lyrics"]').text()).toBe('Wait for me')
  })

  it('shows comments, chorus recalls, literal blocks and unreadable lines', () => {
    const wrapper = render('{c: Softly}\n{chorus}\n{sot}\ne|--3--|\n{eot}\n[G broken')
    expect(wrapper.text()).toContain('Softly')
    expect(wrapper.text()).toContain(t('chart.chorusRecall'))
    expect(wrapper.get('pre').text()).toBe('e|--3--|')
    expect(wrapper.get('[data-testid="chart-unreadable"]').text()).toBe('[G broken')
  })
})
