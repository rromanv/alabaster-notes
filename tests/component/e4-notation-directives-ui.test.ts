import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import ChartView from '@/components/music/ChartView.vue'
import GuitarChordDiagram from '@/components/music/GuitarChordDiagram.vue'
import { t } from '@/copy/en'
import { libraryTables } from '@/db/records'
import {
  analyzeChordForCustom,
  extractChordDefinitions,
  guitar,
  layoutChart,
  parseChart,
} from '@/music'
import { buildChordDiagramSelection } from '@/performance/chord-selection'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | undefined

afterEach(() => {
  if (app !== undefined) {
    app.close()
    app = undefined
  }
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

async function waitForSelector(root: HTMLElement, selector: string): Promise<HTMLElement> {
  for (let i = 0; i < 60; i += 1) {
    const found = root.querySelector<HTMLElement>(selector)
    if (found !== null) return found
    await new Promise((resolve) => setTimeout(resolve, 10))
    await nextTick()
  }
  throw new Error(`Timed out waiting for ${selector}`)
}

const E4_CHART = [
  '{title: Fragrant Offering}',
  '{key: G}',
  '{define: Cadd9 base-fret 1 frets x 3 2 0 3 3}',
  '{c: Capo 2 optional, warm acoustic intro}',
  '',
  '{soh: Intro Hum}',
  '[G]Ooh',
  '{eoh}',
  '{start_of_chorus: Chorus}',
  '[G]Every [Cadd9]note a [D/F#]fragrant [Em]offering',
  '{soh: BGVs}',
  '[C]Hallelujah',
  '{eoh}',
  '{end_of_chorus}',
  '{start_of_verse: Verse 1}',
  '[G]Sing {soh}(Louder){eoh} to the [Bm7]Lord',
  '{end_of_verse}',
  '{chorus: Final Chorus}',
].join('\n')

describe('Slice E4: notation switcher & directive rendering UI (MUS-10, EDT-11)', () => {
  it('renders setup banner, expanded {chorus}, top-level & nested {soh}, inline highlight, and notation notices', () => {
    const layout = layoutChart(parseChart(E4_CHART), { notation: 'nashville' })
    const wrapper = mount(ChartView, { props: { layout, interactiveChords: true } })

    expect(wrapper.get('[data-testid="chart-setup-banner"]').text()).toContain(
      'Capo 2 optional, warm acoustic intro',
    )
    expect(
      wrapper.find('[data-section="harmony"][data-testid="chart-section-card"]').exists(),
    ).toBe(true)
    expect(wrapper.get('[data-testid="chart-vocal-cue"]').text()).toContain('BGVs')
    expect(wrapper.find('[data-recalled="true"]').text()).toContain('Final Chorus')
    expect(wrapper.find('[data-highlighted="true"]').text()).toContain('(Louder)')
    expect(wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toContain('5/7')

    const keylessLayout = layoutChart(parseChart('[G]No [C]key'), { notation: 'roman' })
    const keylessWrapper = mount(ChartView, { props: { layout: keylessLayout } })
    expect(keylessWrapper.get('[data-testid="chart-notice"]').text()).toContain('Roman numerals')

    const cueWithUnreadable = layoutChart(
      parseChart('{start_of_chorus}\n{soh: BGVs}\n[G]Halle[lujah\n{eoh}\n{end_of_chorus}'),
    )
    const cueWrapper = mount(ChartView, { props: { layout: cueWithUnreadable } })
    expect(
      cueWrapper.get('[data-testid="chart-vocal-cue"] [data-testid="chart-unreadable"]').text(),
    ).toBe('[G]Halle[lujah')
  })

  it('renders Custom shape caption for {define} diagrams and builds Guitar/Piano notation popover selections', () => {
    const parsed = parseChart(E4_CHART)
    const { definitions } = extractChordDefinitions(parsed)
    const chord = analyzeChordForCustom('Cadd9', definitions)
    expect(chord.kind).toBe('chord')
    if (chord.kind !== 'chord') return

    const diagram = guitar.diagram(chord, { capo: 0, regionKey: null, customChords: definitions })
    const wrapper = mount(GuitarChordDiagram, { props: { diagram, chord: '4add9' } })
    expect(wrapper.get('[data-testid="guitar-custom-shape"]').text()).toBe(
      t('diagram.guitar.customShape'),
    )

    const layout = layoutChart(parsed, { notation: 'nashville', capo: 2 })
    const cMark = layout.blocks
      .flatMap((b) => b.lines)
      .flatMap((l) => (l.kind === 'lyrics' ? l.items : []))
      .flatMap((item) => (item.kind === 'unit' ? item.segments : []))
      .find((s) => s.mark?.text === '4add9')?.mark
    expect(cMark).toBeDefined()
    if (cMark === undefined || cMark === null) throw new Error('Expected Cadd9 display chord')
    const anchor = document.createElement('button')
    const selection = buildChordDiagramSelection(
      {
        chordText: (c, root, bass) => `${root}${c.suffix}${bass ? `/${bass}` : ''}`,
        guitar,
        ukulele: {
          id: 'ukulele',
          supportsCapo: true,
          diagram: () => ({ status: 'unavailable', reason: 'noVoicing' }),
        },
        bass: {
          id: 'bass',
          supportsCapo: false,
          diagram: () => ({ status: 'unavailable', reason: 'noVoicing' }),
        },
        piano: {
          id: 'piano',
          supportsCapo: false,
          diagram: () => ({ status: 'unavailable', reason: 'noVoicing' }),
        },
      },
      cMark,
      anchor,
      0,
      { notation: 'nashville', customChords: definitions },
    )
    expect(selection.displayText).toBe('4add9')
    expect(selection.soundingText).toBe('Cadd9')
    expect(selection.guitarDiagram).toMatchObject({ status: 'ok', source: 'custom' })
  })

  it('switches notation across SongView and SettingsView while preserving canonical English source in Dexie', async () => {
    const arrId = '60000000-0000-4000-8000-000000000001'
    app = await libraryApp(
      [song(1, { title: 'Fragrant Offering' }), chart(1, 1, E4_CHART, 'Original')],
      `/songs/${songId(1)}`,
    )

    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='song-more']")
    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='chart-setup-banner']")

    const selectSongNotation = async (system: string): Promise<void> => {
      await app?.wrapper.get('[data-testid="song-more"]').trigger('click')
      const item = await waitForSelector(document.body, `[data-testid='song-notation-${system}']`)
      expect(item.getAttribute('role')).toBe('menuitemradio')
      item.click()
      await app?.settle()
    }

    await app.wrapper.get('[data-testid="song-more"]').trigger('click')
    const initialEnglish = await waitForSelector(
      document.body,
      "[data-testid='song-notation-english']",
    )
    expect(initialEnglish.getAttribute('role')).toBe('menuitemradio')
    expect(initialEnglish.getAttribute('aria-checked')).toBe('true')
    await app.wrapper.get('[data-testid="song-more"]').trigger('click')
    await app.settle()

    expect(app.wrapper.get('[data-testid="song-key-pill"]').text()).toBe('G')
    await selectSongNotation('solfege')
    expect(app.wrapper.get('[data-testid="song-key-pill"]').text()).toBe('Sol')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toContain(
      'Re/Fa#',
    )

    await selectSongNotation('german')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toContain('Hm7')

    await selectSongNotation('roman')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toContain('V/7')

    // Tap custom-defined Cadd9 (`IVadd9`) -> opens unclipped popover showing Custom shape & Sounds Cadd9
    const chordBtn = app.wrapper
      .findAll('[data-testid="chart-chord"]')
      .find((n) => n.text() === 'IVadd9')
    expect(chordBtn).toBeDefined()
    if (chordBtn === undefined) throw new Error('Expected IVadd9 chord button')
    await chordBtn.trigger('click')
    await nextTick()
    const popover = await waitForSelector(document.body, "[data-testid='chord-diagram-popover']")
    expect(popover.textContent).toContain('IVadd9')
    expect(popover.textContent).toContain('Sounds Cadd9')
    expect(popover.textContent).toContain(t('diagram.guitar.customShape'))

    // Canonical ChordPro in Dexie is completely untouched
    const db = app.library.access()?.library()?.db
    expect(db).toBeDefined()
    const stored = db ? await libraryTables(db).arrangements.get(arrId) : undefined
    expect(stored?.source).toBe(E4_CHART)

    // Settings reflects the saved notation preference
    await app.router.push('/settings')
    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='settings-notation']")
    await app.settle()
    expect(
      (app.wrapper.get('[data-testid="settings-notation"]').element as HTMLSelectElement).value,
    ).toBe('roman')

    // PrintView inherits saved notation and allows session-only override
    await app.router.push(`/songs/${songId(1)}/print?arrangement=${arrId}`)
    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='print-sheet-single']")
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toContain('V/7')
    await app.wrapper.get('[data-testid="print-options-toggle"]').trigger('click')
    await app.wrapper.get('[data-testid="print-notation"]').setValue('solfege')
    await nextTick()
    expect(app.wrapper.get('[data-testid="print-chart-key"]').text()).toBe('Sol')
  })
})
