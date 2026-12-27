import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it } from 'vitest'

import ChordPalette from '@/components/editor/ChordPalette.vue'
import BassChordDiagram from '@/components/music/BassChordDiagram.vue'
import ChordDiagramPopover from '@/components/music/ChordDiagramPopover.vue'
import UkuleleChordDiagram from '@/components/music/UkuleleChordDiagram.vue'
import PerformanceSettingsPopover from '@/components/performance/PerformanceSettingsPopover.vue'
import { approved, format, t } from '@/copy/en'
import * as music from '@/music'
import { analyzeChord, bass, parseChart, ukulele, type ChordSymbol } from '@/music'
import { buildChordDiagramSelection } from '@/performance/chord-selection'

function chord(text: string): ChordSymbol {
  const analysis = analyzeChord(text)
  if (analysis.kind !== 'chord') throw new Error(`not a chord: ${text}`)
  return analysis
}

const UNAVAILABLE = approved['diagram.unavailable']

afterEach(() => {
  document.body.innerHTML = ''
})

describe('E5 UkuleleChordDiagram & BassChordDiagram', () => {
  it('renders Ukulele GCEA labels, dots, open strings, barre, capo, and unavailable fallback', () => {
    const g = ukulele.diagram(chord('G'), { capo: 0, regionKey: null })
    const wrapper = mount(UkuleleChordDiagram, { props: { diagram: g, chord: 'G' } })
    expect(wrapper.get('svg').attributes('aria-label')).toBe(
      format('diagram.ukulele.label', { chord: 'G' }),
    )
    expect(wrapper.get('desc').text()).toBe(
      format('diagram.ukulele.strings', { frets: '0, 2, 3, 2' }),
    )
    expect(wrapper.findAll('[data-testid="ukulele-string-label"]').map((el) => el.text())).toEqual([
      'G',
      'C',
      'E',
      'A',
    ])
    expect(wrapper.findAll('[data-testid="ukulele-dot"]')).toHaveLength(3)
    expect(wrapper.findAll('[data-testid="ukulele-open"]')).toHaveLength(1)

    const bmCapo = ukulele.diagram(chord('Bm'), { capo: 2, regionKey: null })
    const capoWrap = mount(UkuleleChordDiagram, { props: { diagram: bmCapo, chord: 'Am' } })
    expect(capoWrap.get('[data-testid="ukulele-capo"]').text()).toBe(
      format('diagram.capo', { fret: 2 }),
    )

    const bb = ukulele.diagram(chord('Bb'), { capo: 0, regionKey: null })
    const barreWrap = mount(UkuleleChordDiagram, { props: { diagram: bb, chord: 'Bb' } })
    expect(barreWrap.find('[data-testid="ukulele-barre"]').exists()).toBe(true)

    const unavail = ukulele.diagram(chord('C13'), { capo: 0, regionKey: null })
    const unavailWrap = mount(UkuleleChordDiagram, { props: { diagram: unavail, chord: 'C13' } })
    expect(unavailWrap.find('svg').exists()).toBe(false)
    expect(unavailWrap.get('[data-testid="diagram-unavailable"]').text()).toBe(UNAVAILABLE)
  })

  it('renders Bass EADG labels, square bass-note markers (fretted & open), notation-aware slash caption, and unavailable fallback', () => {
    // Fretted slash bass D/F# ([2, 0, 0, 2])
    const dSlash = bass.diagram(chord('D/F#'), { capo: 0, regionKey: null })
    const slashWrap = mount(BassChordDiagram, { props: { diagram: dSlash, chord: 'D/F#' } })
    expect(slashWrap.get('svg').attributes('aria-label')).toBe(
      format('diagram.bass.label', { chord: 'D/F#' }),
    )
    expect(slashWrap.findAll('[data-testid="bass-string-label"]').map((el) => el.text())).toEqual([
      'E',
      'A',
      'D',
      'G',
    ])
    expect(slashWrap.findAll('[data-testid="bass-root"]')).toHaveLength(1)
    expect(slashWrap.findAll('[data-testid="bass-dot"]')).toHaveLength(1)
    expect(slashWrap.findAll('[data-testid="bass-open"]')).toHaveLength(2)
    expect(slashWrap.get('[data-testid="bass-slash-note"]').text()).toBe(
      format('diagram.bass.note', { note: 'F#' }),
    )

    // German notation G/H formats slash bass caption as H (never contradicting German B = Bb)
    const gSlash = bass.diagram(chord('G/B'), { capo: 0, regionKey: null })
    const germanWrap = mount(BassChordDiagram, {
      props: { diagram: gSlash, chord: 'G/H', notation: 'german' },
    })
    expect(germanWrap.get('[data-testid="bass-slash-note"]').text()).toBe(
      format('diagram.bass.note', { note: 'H' }),
    )
    expect(germanWrap.get('desc').text()).toContain('Bass note H.')

    // Open bass root Em ([0, 2, 2, 0]) uses hollow square open marker
    const em = bass.diagram(chord('Em'), { capo: 0, regionKey: null })
    const openWrap = mount(BassChordDiagram, { props: { diagram: em, chord: 'Em' } })
    expect(openWrap.findAll('[data-testid="bass-root-open"]')).toHaveLength(1)
    expect(openWrap.findAll('[data-testid="bass-open"]')).toHaveLength(1)
    expect(openWrap.find('[data-testid="bass-slash-note"]').exists()).toBe(false)

    // Unavailable chord
    const unavail = bass.diagram(chord('E/C#'), { capo: 0, regionKey: null })
    const unavailWrap = mount(BassChordDiagram, { props: { diagram: unavail, chord: 'E/C#' } })
    expect(unavailWrap.find('svg').exists()).toBe(false)
    expect(unavailWrap.get('[data-testid="diagram-unavailable"]').text()).toBe(UNAVAILABLE)
  })
})

describe('E5 ChordDiagramPopover, ChordPalette & PerformanceSettingsPopover integration', () => {
  it('switches across Guitar, Ukulele, Bass & Piano in ChordDiagramPopover honoring capo and notation', async () => {
    const parsed = parseChart('{title: Praise}\n{key: A}\n[A]Sing [G/B]now')
    const layout = music.layoutChart(parsed, { capo: 2, notation: 'german' })
    const aMark = layout.blocks
      .flatMap((b) => b.lines)
      .flatMap((l) => (l.kind === 'lyrics' ? l.items : []))
      .flatMap((item) => (item.kind === 'unit' ? item.segments : []))
      .find((s) => s.mark?.sounding?.root === 'A')?.mark
    expect(aMark).toBeDefined()
    if (aMark === undefined || aMark === null) throw new Error('Expected A mark')

    const anchor = document.createElement('button')
    document.body.append(anchor)
    const selection = buildChordDiagramSelection(music, aMark, anchor, 2, { notation: 'german' })
    const wrapper = mount(ChordDiagramPopover, {
      props: { selection, defaultInstrument: 'ukulele' },
      attachTo: document.body,
    })
    try {
      await flushPromises()

      // Ukulele tab (capo-supporting): displays G shape + Sounds A · Capo 2 subtitle
      expect(document.body.querySelector('[data-testid="ukulele-diagram"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="chord-popover-title"]')?.textContent).toBe(
        'G',
      )
      expect(
        document.body.querySelector('[data-testid="chord-popover-subtitle"]')?.textContent,
      ).toBe(format('diagram.popover.soundingWithCapo', { chord: 'A', fret: 2 }))
      expect(document.body.querySelector('[data-testid="ukulele-capo"]')).toBeNull()

      // Switch to Bass tab (non-capo): displays sounding A, hides capo subtitle
      const bassBtn = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="chord-popover-bass"]',
      )
      expect(bassBtn).not.toBeNull()
      bassBtn?.click()
      await flushPromises()
      expect(document.body.querySelector('[data-testid="bass-diagram"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="chord-popover-title"]')?.textContent).toBe(
        'A',
      )
      expect(document.body.querySelector('[data-testid="chord-popover-subtitle"]')).toBeNull()

      // Switch to Guitar & Piano tabs
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="chord-popover-guitar"]')
        ?.click()
      await flushPromises()
      expect(document.body.querySelector('[data-testid="guitar-diagram"]')).not.toBeNull()

      document.body.querySelector<HTMLButtonElement>('[data-testid="chord-popover-piano"]')?.click()
      await flushPromises()
      expect(document.body.querySelector('[data-testid="piano-diagram"]')).not.toBeNull()
    } finally {
      wrapper.unmount()
      await flushPromises()
      anchor.remove()
    }
  })

  it('previews Ukulele and Bass diagrams in Editor ChordPalette without mutating source', async () => {
    const parsed = parseChart('{title: Grace}\n{key: G}\n[G]Amazing [D/F#]grace')
    const wrapper = mount(ChordPalette, {
      props: {
        parsed,
        target: { kind: 'insert', line: 2 },
        instrument: 'ukulele',
      },
    })

    const firstChord = wrapper.findAll('[data-testid="palette-chord"]')[0]
    expect(firstChord).toBeDefined()
    await firstChord?.trigger('click')
    expect(wrapper.find('[data-testid="ukulele-diagram"]').exists()).toBe(true)

    await wrapper.get('[data-testid="palette-instrument-bass"]').trigger('click')
    expect(wrapper.emitted('instrument')).toEqual([['bass']])

    await wrapper.setProps({ instrument: 'bass' })
    expect(wrapper.find('[data-testid="bass-diagram"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="palette-instrument-guitar"]').text()).toBe(
      t('instrument.guitar'),
    )
    expect(wrapper.find('[data-testid="palette-instrument-ukulele"]').text()).toBe(
      t('instrument.ukulele'),
    )
    expect(wrapper.find('[data-testid="palette-instrument-bass"]').text()).toBe(
      t('instrument.bass'),
    )
    expect(wrapper.find('[data-testid="palette-instrument-piano"]').text()).toBe(
      t('instrument.piano'),
    )
  })

  it('shows all 4 instruments in PerformanceSettingsPopover and gates capo field by capoApplicable', async () => {
    setActivePinia(createPinia())
    const wrapper = mount(PerformanceSettingsPopover, {
      props: {
        open: true,
        activeTab: 'chart',
        hasChart: true,
        arrangements: [{ id: 'a1', name: 'Original' }],
        selectedArrangementId: 'a1',
        hasArrangementChange: false,
        instrument: 'ukulele',
        capoApplicable: true,
        openingKeyLabel: 'G',
        soundingKeyLabel: 'G',
        soundingKeyDisplay: 'G',
        shapeKeyDisplay: 'F',
        chartBpm: 72,
        soundingSemitones: 0,
        effectiveCapo: 2,
        inSetlist: false,
        hasSessionChanges: false,
        applyMessage: null,
        fontSize: 18,
        defaultFontSize: 18,
        defaultScrollSpeed: 4,
        hasSong: true,
        hasSongFontOverride: false,
        hasSongOverrides: false,
        lineSpacing: 'normal',
        chordColor: 'accent',
        contrast: 'standard',
        theme: 'system',
        display: 'chordsAndLyrics',
        layout: 'sheets',
        notation: 'english',
        swipeNav: true,
        hasSetlist: false,
      },
      attachTo: document.body,
    })
    try {
      await flushPromises()
      expect(document.body.querySelector('[data-testid="perf-capo-field"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="perf-instrument-ukulele"]')).not.toBeNull()
      const bassBtn = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="perf-instrument-bass"]',
      )
      expect(bassBtn).not.toBeNull()
      bassBtn?.click()
      await flushPromises()
      expect(wrapper.emitted('update:instrument')).toEqual([['bass']])

      await wrapper.setProps({ instrument: 'bass', capoApplicable: false, effectiveCapo: 0 })
      await flushPromises()
      expect(document.body.querySelector('[data-testid="perf-capo-field"]')).toBeNull()
    } finally {
      wrapper.unmount()
      await flushPromises()
    }
  })
})
