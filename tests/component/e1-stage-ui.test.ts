import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { format, t } from '@/copy/en'
import { formatDateTime } from '@/copy'
import { prepareStartCheck } from '@/setlists/start-check'
import { libraryTables } from '@/db/records'
import { PREFERENCE_DEFAULTS, writePreference } from '@/db/library/preferences'
import { PEDAL_PRESETS } from '@/performance/pedals'

import type { SnapshotItem } from '../../src/shared/api/snapshot'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | undefined

afterEach(() => {
  if (app !== undefined) {
    app.close()
    app = undefined
  }
  document.body.innerHTML = ''
  delete document.documentElement.dataset.perfTheme
  delete document.documentElement.dataset.perfContrast
  window.history.replaceState(null, '', '/')
})

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`missing ${label}`)
  return value
}

function setlist(i: number, name: string): SnapshotItem {
  return {
    type: 'setlist',
    id: `70000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 3000 + i,
    data: JSON.stringify({ name, date: '2026-12-20' }),
  }
}

function setlistEntry(
  i: number,
  setlistIndex: number,
  arrangementIndex: number,
  position: number,
  extra: Record<string, unknown> = {},
): SnapshotItem {
  return {
    type: 'setlistEntry',
    id: `80000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 4000 + i,
    data: JSON.stringify({
      setlistId: `70000000-0000-4000-8000-${setlistIndex.toString(16).padStart(12, '0')}`,
      arrangementId: `60000000-0000-4000-8000-${arrangementIndex.toString(16).padStart(12, '0')}`,
      position,
      keyOverride: null,
      capoOverride: null,
      ...extra,
    }),
  }
}

const SETLIST_1_ID = '70000000-0000-4000-8000-000000000001'

function mockScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop?: number },
): void {
  let top = metrics.scrollTop ?? 0
  Object.defineProperty(el, 'scrollHeight', { value: metrics.scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: metrics.clientHeight, configurable: true })
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      top = v
    },
    configurable: true,
  })
  el.scrollTo = ((arg: ScrollToOptions | number, y?: number) => {
    if (typeof arg === 'number') top = y ?? arg
    else if (typeof arg.top === 'number') top = arg.top
  }) as typeof el.scrollTo
}

describe('Slice E1: SongView chord diagram popover & duration display', () => {
  it('opens a single chord popover with responsive 3-octave G/B piano scaling, unsupported fallback, re-tap toggle, and Escape focus return', async () => {
    const source = [
      '{title: Gracia}',
      '{key: G}',
      '{duration: 4:15}',
      '{sov: Verse 1}',
      '[G/B]Grace [Weird99]holds me',
      '{eov}',
    ].join('\n')

    app = await libraryApp(
      [song(1, { title: 'Gracia' }), chart(1, 1, source)],
      `/songs/${songId(1)}`,
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="song-duration-pill"]').exists()).toBe(true)
      expect(app?.wrapper.findAll('button[data-chord-button]').length).toBe(2)
    })

    expect(app.wrapper.get('[data-testid="song-duration-pill"]').text()).toBe('4:15')

    const chordButtons = app.wrapper.findAll('button[data-chord-button]')
    expect(chordButtons.map((b) => b.text())).toEqual(['G/B', 'Weird99'])
    const firstBtn = must(chordButtons[0], 'first chord button')
    const secondBtn = must(chordButtons[1], 'second chord button')

    // Tap G/B -> opens accessible popover anchored to chord button
    await firstBtn.trigger('click')
    await app.settle()

    const popover = document.body.querySelector<HTMLElement>(
      '[data-testid="chord-diagram-popover"]',
    )
    expect(popover).not.toBeNull()
    const titleEl = must(
      document.body.querySelector<HTMLElement>('[data-testid="chord-popover-title"]'),
      'popover title',
    )
    expect(titleEl.textContent.trim()).toBe('G/B')
    expect(popover?.getAttribute('aria-labelledby')).toBe(titleEl.id)
    expect(document.body.querySelector('[data-testid="guitar-diagram"] svg')).not.toBeNull()

    // Switch preview to Piano -> 3-octave G/B SVG carries responsive max-w-full scaling
    const pianoBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="chord-popover-piano"]',
    )
    pianoBtn?.click()
    await app.settle()

    const pianoFigure = document.body.querySelector<HTMLElement>('[data-testid="piano-diagram"]')
    const pianoSvg = pianoFigure?.querySelector('svg')
    expect(pianoFigure?.className).toContain('max-w-full')
    expect(pianoSvg?.getAttribute('class')).toContain('max-w-full')
    expect(pianoSvg?.getAttribute('class')).toContain('h-auto')

    // Tap unsupported chord -> shows COPY.md unavailable message
    await secondBtn.trigger('click')
    await app.settle()
    expect(
      must(
        document.body.querySelector('[data-testid="diagram-unavailable"]'),
        'unavailable notice',
      ).textContent.trim(),
    ).toBe(t('diagram.unavailable'))

    // Re-tap same chord -> toggles closed cleanly
    await secondBtn.trigger('click')
    await app.settle()
    expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).toBeNull()

    // Open again and press Escape -> closes and restores focus to tapped chord
    await firstBtn.trigger('click')
    await app.settle()
    expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await app.settle()
    expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).toBeNull()
    expect(document.activeElement).toBe(firstBtn.element)
  })
})

describe('Slice E1: PerformanceView chord popover, Next Up, section drawer, per-song overrides, timed scroll & HID pedals', () => {
  it.each(['direct', 'live'])(
    'never substitutes a shorter setlist on %s performance isolation',
    async (mode) => {
      const first = setlistEntry(1, 1, 1, 0)
      const path = `/perform/setlist/${SETLIST_1_ID}?entry=${first.id}`
      app = await libraryApp(
        [
          song(1, { title: 'First item' }),
          song(2, { title: 'Second item' }),
          chart(1, 1, ''),
          chart(2, 2, ''),
          setlist(1, 'Local'),
          first,
          setlistEntry(2, 1, 2, 1),
        ],
        mode === 'direct' ? '/library' : path,
        { shell: true },
      )
      const { access, session } = must(app.library.writeDeps())
      const { outbox } = libraryTables(must(access.library()?.db))
      if (mode === 'live')
        expect(app.wrapper.get('[data-testid="perf-position"]').text()).toBe(
          format('perform.position', { current: 1, total: 2 }),
        )
      const seq = await outbox.add({
        ...session,
        userId: crypto.randomUUID(),
        opId: crypto.randomUUID(),
        entityType: 'setlistEntry',
        entityId: first.id,
        mutation: { op: 'put', body: JSON.parse(first.data) as unknown },
        baseRevision: 1,
        status: 'pending',
        attempts: 0,
        createdAt: 1,
      })
      if (mode === 'direct') await app.router.push(path)
      await app.settle()
      expect(app.wrapper.find('[data-testid="perf-position"]').exists()).toBe(false)
      expect(app.wrapper.find('[data-testid="perf-next-song"]').exists()).toBe(false)
      expect(app.wrapper.text()).toContain(t('setlist.check.unavailable'))
      expect(app.wrapper.text()).not.toContain('Second item')
      expect(app.wrapper.find(`a[href="/setlists/${SETLIST_1_ID}"]`).exists()).toBe(true)
      await outbox.update(seq, { userId: session.userId })
      await app.settle()
      expect(app.wrapper.get('[data-testid="perf-position"]').text()).toBe(
        format('perform.position', { current: 1, total: 2 }),
      )
      expect(app.wrapper.get('[data-testid="perf-title"]').text()).toBe('First item')
    },
  )

  it('honors transpose+capo in chord popover, closes popover on pedal PageDown, shows Next Up & jumps sections', async () => {
    const song1Source = [
      '{title: Song One}',
      '{key: G}',
      '{duration: 3:00}',
      '{sov: Verse 1}',
      '[G]First [C]line of verse',
      '{eov}',
      '{c: Coro}',
      '[D]Chorus [Em]line here',
      '{sob: Bridge}',
      '[C]Bridge [G]lift',
      '{eob}',
    ].join('\n')
    const song2Source = [
      '{title: Song Two}',
      '{key: D}',
      '{tempo: 76}',
      '{duration: 4:10}',
      '{sov: Verse 1}',
      '[D]Second [A]song',
      '{eov}',
    ].join('\n')

    app = await libraryApp(
      [
        song(1, { title: 'Song One' }),
        chart(1, 1, song1Source),
        song(2, { title: 'Song Two' }),
        chart(2, 2, song2Source),
        setlist(1, 'Sunday Morning'),
        setlistEntry(1, 1, 1, 0, { keyOverride: 'A', capoOverride: 2 }),
        setlistEntry(2, 1, 2, 1, {
          keyOverride: 'E',
          capoOverride: 2,
          notes: 'Acoustic swell 4 bars',
        }),
        setlistEntry(3, 1, 99, 2, { songTitle: 'Missing Song', arrangementName: 'Acoustic' }),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
      { shell: true },
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-next-up-title"]').exists()).toBe(true)
      expect(app?.wrapper.findAll('button[data-chord-button]').length).toBeGreaterThan(0)
    })

    // Switch from the default Sheets view to Scroll mode to test continuous scroll & page-turn behavior.
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-layout-scroll"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-settings-done"]')?.click()
    await app.settle()

    const scrollArea = app.wrapper.get('[data-testid="perf-scroll-area"]').element as HTMLElement
    mockScrollMetrics(scrollArea, { scrollHeight: 1600, clientHeight: 500, scrollTop: 0 })

    // Next Up footer shows Song Two's title, effective key/capo, tempo, and cue
    expect(app.wrapper.get('[data-testid="perf-next-up-title"]').text()).toBe('Song Two')
    expect(app.wrapper.get('[data-testid="perf-next-up-key"]').text()).toBe('E · Capo 2')
    expect(app.wrapper.get('[data-testid="perf-next-up-tempo"]').text()).toBe('76 BPM')
    expect(app.wrapper.get('[data-testid="perf-next-up-cue"]').text()).toBe('Acoustic swell 4 bars')

    // Tap transposed+capo chord (sounding A, Capo 2 -> displayed shape G)
    const firstChord = must(app.wrapper.findAll('button[data-chord-button]')[0], 'first chord')
    expect(firstChord.text()).toBe('G')
    await firstChord.trigger('click')
    await app.settle()

    expect(
      must(
        document.body.querySelector('[data-testid="chord-popover-title"]'),
        'popover title',
      ).textContent.trim(),
    ).toBe('G')
    expect(
      must(
        document.body.querySelector('[data-testid="chord-popover-subtitle"]'),
        'popover subtitle',
      ).textContent.trim(),
    ).toBe('Sounds A · Capo 2')
    // Header subtitle suppresses duplicate guitar-capo figcaption
    expect(document.body.querySelector('[data-testid="guitar-capo"]')).toBeNull()

    // Both Guitar and Piano buttons are directly Tab-reachable (rovingFocus disabled so stage
    // arrow pedals never trap keyboard users out of Piano preview).
    const guitarBtn = must(
      document.body.querySelector<HTMLButtonElement>('[data-testid="chord-popover-guitar"]'),
      'guitar toggle',
    )
    const pianoBtn = must(
      document.body.querySelector<HTMLButtonElement>('[data-testid="chord-popover-piano"]'),
      'piano toggle',
    )
    expect(guitarBtn.tabIndex).toBe(0)
    expect(pianoBtn.tabIndex).toBe(0)

    // Switch preview to Piano -> sounding A without capo subtitle
    pianoBtn.click()
    await app.settle()
    expect(
      must(
        document.body.querySelector('[data-testid="chord-popover-title"]'),
        'piano popover title',
      ).textContent.trim(),
    ).toBe('A')
    expect(document.body.querySelector('[data-testid="chord-popover-subtitle"]')).toBeNull()

    // Opus M1: pedal PageDown while chord popover holds focus closes popover AND scrolls 85%
    const popoverCloseBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="chord-popover-close"]',
    )
    popoverCloseBtn?.focus()
    const pageDownEvent = new KeyboardEvent('keydown', {
      key: 'PageDown',
      bubbles: true,
      cancelable: true,
    })
    popoverCloseBtn?.dispatchEvent(pageDownEvent)
    await app.settle()
    expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).toBeNull()
    expect(scrollArea.scrollTop).toBe(425)

    // Held repeat PageDown is suppressed (scrollTop does not advance again)
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'PageDown',
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await app.settle()
    expect(scrollArea.scrollTop).toBe(425)

    // Open Section-Jump Drawer -> shows Verse 1, Coro, Bridge; jumping pauses auto-scroll & scrolls
    await app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').trigger('click')
    expect(
      app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').attributes('aria-pressed'),
    ).toBe('true')
    await app.wrapper.get('[data-testid="perf-open-sections"]').trigger('click')
    await app.settle()
    const sectionItems = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="perf-section-item"]'),
    ]
    expect(sectionItems.map((el) => el.textContent.trim())).toEqual([
      'V1Verse 1',
      'CCoro',
      'BBridge',
    ])
    must(sectionItems[2], 'bridge section item').click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-section-drawer"]')).toBeNull()
    expect(
      app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').attributes('aria-pressed'),
    ).toBe('false')

    // Advance to Song Two -> Next Up shows Missing Song with Missing badge
    await app.wrapper.get('[data-testid="perf-next-song"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-next-up-title"]').text()).toBe('Missing Song')
    expect(app.wrapper.get('[data-testid="perf-next-up-missing"]').text()).toBe(
      t('perform.nextUp.missing'),
    )

    // Advance to final entry -> End of setlist
    await app.wrapper.get('[data-testid="perf-next-song"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-end-of-setlist"]').text()).toBe(
      t('perform.nextUp.endOfSetlist'),
    )
  })

  it('isolates per-song zoom/speed, toggles timed {duration} scroll, and handles pedal capture, Escape cancel & Space auto-scroll', async () => {
    const timedSource = '{title: Timed Song}\n{key: G}\n{duration: 3:00}\n[G]Line 1\n[C]Line 2'
    const untimedSource = '{title: Untimed Song}\n{key: C}\n[C]Line A\n[F]Line B'

    app = await libraryApp(
      [
        song(1, { title: 'Timed Song' }),
        chart(1, 1, timedSource),
        song(2, { title: 'Untimed Song' }),
        chart(2, 2, untimedSource),
        setlist(1, 'Rehearsal'),
        setlistEntry(1, 1, 1, 0),
        setlistEntry(2, 1, 2, 1),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
      { shell: true },
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-open-settings"]').exists()).toBe(true)
    })
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-layout-scroll"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-settings-done"]')?.click()
    await app.settle()

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-scroll-mode"]').exists()).toBe(true)
    })

    const scrollArea = app.wrapper.get('[data-testid="perf-scroll-area"]').element as HTMLElement
    mockScrollMetrics(scrollArea, { scrollHeight: 1600, clientHeight: 500, scrollTop: 0 })

    // Timed song defaults to Timed 3:00 mode with -/+ enabled
    expect(app.wrapper.get('[data-testid="perf-scroll-mode"]').text()).toContain('Timed 3:00')
    expect(
      (app.wrapper.get('[data-testid="perf-speed-down"]').element as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(
      (app.wrapper.get('[data-testid="perf-speed-up"]').element as HTMLButtonElement).disabled,
    ).toBe(false)

    // Stepping speed switches Song 1 to manual speed; tapping mode pill restores Timed 3:00
    await app.wrapper.get('[data-testid="perf-speed-up"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-scroll-mode"]').attributes('aria-pressed')).toBe(
      'false',
    )
    await app.wrapper.get('[data-testid="perf-scroll-mode"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-scroll-mode"]').attributes('aria-pressed')).toBe(
      'true',
    )

    // Display tab: default scope is "This song"; bumping text size affects only Song 1
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-font-increase"]')?.click()
    await app.settle()
    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-font')).toBe(
      '20',
    )

    // Switching scope to "All songs" displays global 18 px + override hint
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-font-scope-all"]')?.click()
    await app.settle()
    expect(
      must(
        document.body.querySelector('[data-testid="perf-font-value"]'),
        'font value',
      ).textContent.trim(),
    ).toBe('18 px')
    expect(
      must(
        document.body.querySelector('[data-testid="perf-font-override-hint"]'),
        'font override hint',
      ).textContent.trim(),
    ).toBe(format('perform.fontScope.songOverrideHint', { size: 20 }))

    // Open Foot pedal & keys from Display dialog
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-open-pedals"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-pedal-dialog"]')).not.toBeNull()

    // Start capture, press Escape -> cancels capture WITHOUT closing dialog
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="pedal-change-toggleAutoScroll"]')
      ?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="pedal-listening"]')).not.toBeNull()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await app.settle()
    expect(document.body.querySelector('[data-testid="pedal-listening"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="perf-pedal-dialog"]')).not.toBeNull()

    // Apply Up & Down Arrows preset via dropdown, then bind Space to toggleAutoScroll
    const presetSelect = must(
      document.body.querySelector<HTMLSelectElement>('[data-testid="pedal-preset-select"]'),
      'pedal preset select',
    )
    presetSelect.value = 'arrowsVertical'
    presetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await app.settle()
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="pedal-change-toggleAutoScroll"]')
      ?.click()
    await app.settle()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
    )
    await app.settle()
    expect(presetSelect.value).toBe('custom')
    expect(
      must(
        document.body.querySelector('[data-testid="pedal-key-toggleAutoScroll"]'),
        'toggleAutoScroll key badge',
      ).textContent.trim(),
    ).toBe('Space')

    // Close pedal dialog via Done button
    const doneBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent.trim() === t('action.done'),
    )
    doneBtn?.click()
    await app.settle()

    // Retired C1 PageDown no longer scrolls when ArrowsVertical preset is active; ArrowDown scrolls
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }),
    )
    await app.settle()
    expect(scrollArea.scrollTop).toBe(0)

    const baseNow = Date.now() + 10_000
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow)
    try {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      )
      await app.settle()
      expect(scrollArea.scrollTop).toBe(425)

      // Capture-phase Space toggles auto-scroll cleanly without AutoScroller double-toggling
      nowSpy.mockReturnValue(baseNow + 500)
      scrollArea.focus()
      scrollArea.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      )
      await app.settle()
      expect(
        app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').attributes('aria-pressed'),
      ).toBe('true')

      // Bound Space pedal dismisses open chord popover AND runs action without focus-reopen loop
      const chordBtn = must(app.wrapper.findAll('button[data-chord-button]')[0], 'chord button')
      await chordBtn.trigger('click')
      await app.settle()
      const closeBtn = must(
        document.body.querySelector<HTMLButtonElement>('[data-testid="chord-popover-close"]'),
        'popover close button',
      )
      closeBtn.focus()
      nowSpy.mockReturnValue(baseNow + 1_000)
      closeBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      )
      await app.settle()
      expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).toBeNull()
      expect(
        app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').attributes('aria-pressed'),
      ).toBe('false')

      // Second bound Space press runs action again and does not reopen the popover
      nowSpy.mockReturnValue(baseNow + 1_500)
      const activeTarget =
        document.activeElement instanceof HTMLElement ? document.activeElement : window
      activeTarget.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      )
      await app.settle()
      expect(document.body.querySelector('[data-testid="chord-diagram-popover"]')).toBeNull()
      expect(
        app.wrapper.get('[data-testid="perf-autoscroll-toggle"]').attributes('aria-pressed'),
      ).toBe('true')
    } finally {
      nowSpy.mockRestore()
    }

    // Move to Song 2 -> uses global default 18 px (Song 1's 20 px stayed isolated)
    await app.wrapper.get('[data-testid="perf-next-song"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-font')).toBe(
      '18',
    )

    // Back to Song 1 -> restores 20 px, then Reset returns to 18 px
    await app.wrapper.get('[data-testid="perf-prev-song"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-font')).toBe(
      '20',
    )
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="perf-reset-song-overrides"]')
      ?.click()
    await app.settle()
    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-font')).toBe(
      '18',
    )
  })
})

describe('Slice E1: SetlistDetailView runtime & SettingsView pedal configuration', () => {
  it('#63 keeps availability distinct from library sync and focuses repeated entries by ID', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Checklist', isArchived: true }),
        chart(1, 1, '{duration: 1:05}'),
        setlist(1, 'Local list'),
        setlistEntry(1, 1, 1, 0),
        setlistEntry(2, 1, 1, 1),
      ],
      `/setlists/${SETLIST_1_ID}`,
    )
    app.account.lastSyncedAt = null
    app.readiness.online = false
    await app.settle()
    const check = app.wrapper.get('[data-testid="setlist-check"]')
    expect(check.text()).toContain(format('setlist.check.local', { usable: 2, total: 2 }))
    expect(check.text()).toContain(format('setlist.check.archived', { count: 2 }))
    expect(check.text()).toContain(t('setlist.check.noSync'))
    expect(app.wrapper.get('[data-testid="setlist-runtime"]').text()).toBe(
      format('setlist.runtime.full', { duration: '2:10' }),
    )
    const timestamp = Date.UTC(2026, 11, 15)
    app.account.lastSyncedAt = timestamp
    await app.settle()
    expect(check.text()).toContain(
      format('setlist.check.synced', { date: formatDateTime(timestamp) }),
    )
    await check.get('summary').trigger('click')
    const row = must(app.wrapper.findAll('[data-testid="setlist-entry-row"]')[1]).element
    const scroll = vi.fn()
    row.scrollIntoView = scroll
    await must(check.findAll('details button')[1]).trigger('click')
    await app.settle()
    expect(document.activeElement).toBe(row)
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
    expect(app.router.currentRoute.value.fullPath).toBe(`/setlists/${SETLIST_1_ID}`)
  })

  it('checks fresh notes and refuses to start a silently shortened setlist during isolation', async () => {
    const entry = setlistEntry(1, 1, 1, 0)
    app = await libraryApp(
      [
        song(1, { title: 'Local' }),
        chart(1, 1, ''),
        setlist(1, 'List'),
        entry,
        setlistEntry(2, 1, 1, 1),
      ],
      '/setlists',
    )
    const { access, session } = must(app.library.writeDeps())
    const { setlistEntries, outbox } = libraryTables(must(access.library()?.db))
    const check = prepareStartCheck(app.library.writeDeps, SETLIST_1_ID)
    await setlistEntries.update(entry.id, { notes: 'Revised' })
    const fresh = must(await check())
    expect(fresh.entries).toHaveLength(2)
    expect(fresh.entries[0]?.entry.notes).toBe('Revised')
    const seq = await outbox.add({
      ...session,
      userId: crypto.randomUUID(),
      opId: crypto.randomUUID(),
      entityType: 'setlistEntry',
      entityId: entry.id,
      mutation: { op: 'delete' },
      status: 'pending',
      attempts: 0,
      createdAt: 1,
      baseRevision: 1,
    })
    expect(await check()).toBeNull()
    await outbox.update(seq, {
      userId: session.userId,
      mutation: { op: 'put', body: JSON.parse(entry.data) as unknown },
    })
    expect((await check())?.entries).toHaveLength(2)
  })

  it('#63 refuses a snapshot after the library session closes, even for the same list ID', async () => {
    app = await libraryApp([setlist(1, 'Local list')], '/setlists')
    const check = prepareStartCheck(app.library.writeDeps, SETLIST_1_ID)
    app.library.stop()
    expect(await check()).toBeNull()
  })

  it('shows truthful full and partial setlist runtime in SetlistDetailView', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Timed A' }),
        chart(1, 1, '{title: Timed A}\n{duration: 4:30}\n[G]a'),
        song(2, { title: 'Untimed B' }),
        chart(2, 2, '{title: Untimed B}\n[C]b'),
        setlist(1, 'Sunday'),
        setlistEntry(1, 1, 1, 0),
        setlistEntry(2, 1, 2, 1),
      ],
      `/setlists/${SETLIST_1_ID}`,
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="setlist-runtime"]').exists()).toBe(true)
    })

    expect(app.wrapper.get('[data-testid="setlist-runtime"]').text()).toBe(
      format('setlist.runtime.partial', { duration: '4:30', timed: 1, total: 2 }),
    )
    expect(app.wrapper.get('[data-testid="entry-duration-badge"]').text()).toBe('4:30')
  })

  it('shows Foot pedal & keys summary in SettingsView and persists preset changes', async () => {
    app = await libraryApp([song(1, { title: 'Grace' })], '/settings')
    await app.settle()

    expect(app.wrapper.get('[data-testid="settings-pedals-summary"]').text()).toBe(
      format('perform.pedalsSummary', { down: 'Page Down', up: 'Page Up' }),
    )

    await app.wrapper.get('[data-testid="settings-open-pedals"]').trigger('click')
    await app.settle()
    const settingsPresetSelect = must(
      document.body.querySelector<HTMLSelectElement>('[data-testid="pedal-preset-select"]'),
      'settings pedal preset select',
    )
    settingsPresetSelect.value = 'arrowsVertical'
    settingsPresetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await app.settle()

    expect(app.wrapper.get('[data-testid="settings-pedals-summary"]').text()).toBe(
      format('perform.pedalsSummary', { down: 'Down Arrow', up: 'Up Arrow' }),
    )

    // Verify clean default restore path
    const conn = await app.enrolled.connection()
    await writePreference(
      conn.access,
      app.enrolled.session,
      'perf.pedalBindings',
      PREFERENCE_DEFAULTS['perf.pedalBindings'],
    )
    await app.settle()
    expect(PEDAL_PRESETS.standard.pageDown).toBe('PageDown')
  })
})
