import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import GuitarChordDiagram from '@/components/music/GuitarChordDiagram.vue'
import PianoChordView from '@/components/music/PianoChordView.vue'
import { approved, format } from '@/copy/en'
import { analyzeChord, guitar, piano, type ChordSymbol } from '@/music'

function chord(text: string): ChordSymbol {
  const analysis = analyzeChord(text)
  if (analysis.kind !== 'chord') throw new Error(text)
  return analysis
}

const UNAVAILABLE = approved['diagram.unavailable']

describe('C2 GuitarChordDiagram', () => {
  it('draws a C chord: three dots, two open strings, one muted', () => {
    const diagram = guitar.diagram(chord('C'), { capo: 0, regionKey: null })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: 'C' } })
    const svg = wrapper.get('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBe(format('diagram.guitar.label', { chord: 'C' }))
    expect(wrapper.get('desc').text()).toBe(
      format('diagram.guitar.strings', { frets: 'muted, 3, 2, 0, 1, 0' }),
    )
    expect(wrapper.findAll('[data-testid="guitar-dot"]')).toHaveLength(3)
    expect(wrapper.findAll('[data-testid="guitar-open"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="guitar-muted"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="guitar-capo"]').exists()).toBe(false)
  })

  it('shows the capo and the barre', () => {
    const diagram = guitar.diagram(chord('Bm'), { capo: 2, regionKey: null })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: 'Bm' } })
    expect(wrapper.get('[data-testid="guitar-capo"]').text()).toBe(
      format('diagram.capo', { fret: 2 }),
    )
    expect(wrapper.get('desc').text()).toContain(format('diagram.capo', { fret: 2 }))
  })

  it('labels the base fret of a shape high on the neck', () => {
    const diagram = guitar.diagram(chord('Ab'), { capo: 0, regionKey: null })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: 'Ab' } })
    expect(wrapper.get('[data-testid="guitar-base-fret"]').text()).toBe(
      format('diagram.baseFret', { fret: 4 }),
    )
    expect(wrapper.find('[data-testid="guitar-barre"]').exists()).toBe(true)
  })

  it('keeps the base-fret label inside the drawing (PR Round 1)', () => {
    const diagram = guitar.diagram(chord('A9'), { capo: 0, regionKey: null })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: 'A9' } })
    const width = Number(wrapper.get('svg').attributes('viewBox')?.split(' ')[2])
    const label = wrapper.get('[data-testid="guitar-base-fret"]')
    // 9px text: about 5.5 units per character, generously.
    expect(Number(label.attributes('x')) + label.text().length * 5.5).toBeLessThanOrEqual(width)
  })

  it('says a diagram isn’t available instead of inventing one', () => {
    const diagram = guitar.diagram(chord('C13'), { capo: 0, regionKey: null })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: 'C13' } })
    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.get('[data-testid="diagram-unavailable"]').text()).toBe(UNAVAILABLE)
  })
})

describe('C3 PianoChordView', () => {
  it('highlights the chord tones and names them', () => {
    const diagram = piano.diagram(chord('G7'), { capo: 0, regionKey: null })
    const wrapper = mount(PianoChordView, { props: { diagram, chord: 'G7' } })
    expect(wrapper.get('svg').attributes('aria-label')).toBe(
      format('diagram.piano.label', { chord: 'G7', notes: 'G, B, D, F' }),
    )
    expect(wrapper.findAll('[data-testid="piano-tone"]')).toHaveLength(3)
    expect(wrapper.findAll('[data-testid="piano-bass"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="piano-key"]')).toHaveLength(24)
  })

  it('uses the contrasting colour for markers on black keys (PR Round 1)', () => {
    const diagram = piano.diagram(chord('D/F#'), { capo: 0, regionKey: null })
    const wrapper = mount(PianoChordView, { props: { diagram, chord: 'D/F#' } })
    // F# (bass and tone) sits on black keys; D and A on white ones.
    const fills = [
      ...wrapper.findAll('[data-testid="piano-bass"], [data-testid="piano-tone"]'),
    ].map((m) => (m.classes().includes('fill-primary-foreground') ? 'black' : 'white'))
    expect(fills).toEqual(['black', 'white', 'black', 'white'])
  })

  it('marks a slash bass with its own shape and names it', () => {
    const diagram = piano.diagram(chord('D/F#'), { capo: 0, regionKey: null })
    const wrapper = mount(PianoChordView, { props: { diagram, chord: 'D/F#' } })
    expect(wrapper.findAll('[data-testid="piano-bass"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="piano-tone"]')).toHaveLength(3)
    expect(wrapper.get('svg').attributes('aria-label')).toBe(
      `${format('diagram.piano.label', { chord: 'D/F#', notes: 'D, F#, A' })}. ${format('diagram.piano.bass', { note: 'F#' })}`,
    )
    expect(wrapper.findAll('[data-testid="piano-key"]')).toHaveLength(24)
  })

  it('says a diagram isn’t available for an unknown chord', () => {
    const unknown: ChordSymbol = { ...chord('C'), quality: null }
    const diagram = piano.diagram(unknown, { capo: 0, regionKey: null })
    const wrapper = mount(PianoChordView, { props: { diagram, chord: 'Com' } })
    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.get('[data-testid="diagram-unavailable"]').text()).toBe(UNAVAILABLE)
  })
})
