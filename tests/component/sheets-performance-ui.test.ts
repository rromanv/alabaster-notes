import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { t } from '@/copy/en'

import type { SnapshotItem } from '../../src/shared/api/snapshot'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

const SETLIST_1_ID = '70000000-0000-4000-8000-000000000001'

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

function buildLongChart(title: string): string {
  const sections: string[] = [`{title: ${title}}`, '{key: C}', '{tempo: 130}', '{time: 4/4}']
  const specs = [
    ['sov', 'Verse 1', 4],
    ['soc', 'Chorus', 8],
    ['sov', 'Verse 2', 4],
    ['soc', 'Chorus 2', 8],
    ['sob', 'Bridge 1', 7],
    ['sob', 'Bridge 2', 5],
    ['soc', 'Chorus 3', 6],
  ] as const
  for (const [tag, label, lineCount] of specs) {
    const close = tag.replace(/^s/, 'e')
    sections.push(`{${tag}: ${label}}`)
    for (let i = 1; i <= lineCount; i += 1) {
      sections.push(`[C]${label} line ${i} with [G]chords over [F]lyrics`)
    }
    sections.push(`{${close}}`)
  }
  return sections.join('\n')
}

function dispatchHorizontalSwipe(el: HTMLElement, dx: number): void {
  const startX = 300
  const endX = startX + dx
  const startEvent = new Event('touchstart', { bubbles: true, cancelable: true })
  Object.defineProperty(startEvent, 'touches', { value: [{ clientX: startX, clientY: 200 }] })
  el.dispatchEvent(startEvent)

  const moveEvent = new Event('touchmove', { bubbles: true, cancelable: true })
  Object.defineProperty(moveEvent, 'touches', { value: [{ clientX: endX, clientY: 205 }] })
  el.dispatchEvent(moveEvent)

  const endEvent = new Event('touchend', { bubbles: true, cancelable: true })
  Object.defineProperty(endEvent, 'changedTouches', { value: [{ clientX: endX, clientY: 205 }] })
  el.dispatchEvent(endEvent)
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label}`)
  return value
}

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

describe('Two-column paginated Sheets view in Performance Mode', () => {
  it('opens in 2-column Sheets mode by default with dots, split-section borders, Song Map jump, and setlist swipe crossing', async () => {
    const song1Source = buildLongChart('I Thank God')
    const song2Source =
      '{title: The Blessing}\n{key: A}\n{sov: Verse 1}\n[A]Dios te guarde [D]y bendiga\n{eov}\n{soc: Chorus}\n[F#m]Amén [D]amén\n{eoc}'

    app = await libraryApp(
      [
        song(1, { title: 'I Thank God' }),
        chart(1, 1, song1Source),
        song(2, { title: 'The Blessing' }),
        chart(2, 2, song2Source),
        setlist(1, 'Sunday Set'),
        setlistEntry(1, 1, 1, 0),
        setlistEntry(2, 1, 2, 1),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
      { shell: true },
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-sheet-pager"]').exists()).toBe(true)
    })

    // Default layout is Sheets with 2 columns, pagination dots, and inline Song Map — no vertical scroll area.
    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-layout')).toBe(
      'sheets',
    )
    expect(app.wrapper.find('[data-testid="perf-scroll-area"]').exists()).toBe(false)
    expect(app.wrapper.find('[data-testid="perf-autoscroll-toggle"]').exists()).toBe(false)
    expect(
      app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-columns'),
    ).toBe('2')
    expect(app.wrapper.findAll('[data-testid="perf-sheet-column"]')).toHaveLength(2)
    expect(app.wrapper.find('[data-testid="perf-song-map"]').exists()).toBe(true)

    const dots = app.wrapper.findAll('[data-testid="perf-sheet-dot"]')
    const totalSheets = dots.length
    expect(totalSheets).toBeGreaterThan(1)
    expect(dots[0]?.attributes('aria-current')).toBe('page')

    // Verify split-section border classes appear on a continued card across columns/sheets.
    let foundSplitStart = false
    let foundSplitEnd = false
    for (let s = 0; s < totalSheets; s += 1) {
      await must(app.wrapper.findAll('[data-testid="perf-sheet-dot"]')[s], `dot ${s}`).trigger(
        'click',
      )
      await app.settle()
      for (const card of app.wrapper.findAll('[data-testid="chart-section-card"]')) {
        if (card.attributes('data-continues-to-next') === 'true') {
          foundSplitStart = true
          expect(card.classes()).toContain('border-b-0')
          expect(card.classes()).toContain('rounded-b-none')
        }
        if (card.attributes('data-continues-from-prev') === 'true') {
          foundSplitEnd = true
          expect(card.classes()).toContain('border-t-0')
          expect(card.classes()).toContain('rounded-t-none')
          // Continuation fragment must not repeat the section heading.
          expect(card.find('h3').exists()).toBe(false)
        }
      }
    }
    expect(foundSplitStart).toBe(true)
    expect(foundSplitEnd).toBe(true)

    // Jump back to sheet 1 via first Song Map chip, then jump to final section via last Song Map chip.
    const chips = app.wrapper.findAll('[data-testid="perf-song-map"] [data-testid="song-map-chip"]')
    expect(chips.length).toBe(7)
    await must(chips[0], 'first map chip').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index')).toBe(
      '0',
    )

    await must(chips[chips.length - 1], 'last map chip').trigger('click')
    await app.settle()
    const lastSectionSheet = Number(
      app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index'),
    )
    expect(lastSectionSheet).toBeGreaterThan(0)

    // Navigate to the final sheet of Song 1 -> Next Sheet button announces Next Song at boundary.
    await must(
      app.wrapper.findAll('[data-testid="perf-sheet-dot"]')[totalSheets - 1],
      'last dot',
    ).trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-next-sheet"]').attributes('aria-label')).toBe(
      t('perform.next'),
    )
    const surface = app.wrapper.get('[data-testid="perf-sheet-surface"]').element as HTMLElement
    dispatchHorizontalSwipe(surface, -120)
    await vi.waitFor(() => {
      expect(app?.wrapper.get('[data-testid="perf-title"]').text()).toBe('The Blessing')
    })
    expect(app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index')).toBe(
      '0',
    )
    expect(app.wrapper.get('[data-testid="perf-prev-sheet"]').attributes('aria-label')).toBe(
      t('perform.previous'),
    )

    // Swipe backward (left-to-right) on Sheet 1 of Song 2 -> returns to Song 1 on its LAST sheet.
    const surface2 = app.wrapper.get('[data-testid="perf-sheet-surface"]').element as HTMLElement
    dispatchHorizontalSwipe(surface2, 120)
    await vi.waitFor(() => {
      expect(app?.wrapper.get('[data-testid="perf-title"]').text()).toBe('I Thank God')
      expect(
        app?.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index'),
      ).toBe(String(totalSheets - 1))
    })

    // Explicit Next Song then Prev Song button lands on Song 1's FIRST sheet (index 0).
    await app.wrapper.get('[data-testid="perf-next-song"]').trigger('click')
    await vi.waitFor(() => {
      expect(app?.wrapper.get('[data-testid="perf-title"]').text()).toBe('The Blessing')
    })
    await app.wrapper.get('[data-testid="perf-prev-song"]').trigger('click')
    await vi.waitFor(() => {
      expect(app?.wrapper.get('[data-testid="perf-title"]').text()).toBe('I Thank God')
    })
    expect(app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index')).toBe(
      '0',
    )

    // Printing from Sheets mode mounts the full-song ChartView fallback and removes it after print.
    expect(app.wrapper.find('[data-testid="perf-print-fallback"]').exists()).toBe(false)
    window.dispatchEvent(new Event('beforeprint'))
    await app.settle()
    expect(app.wrapper.find('[data-testid="perf-print-fallback"]').exists()).toBe(true)
    window.dispatchEvent(new Event('afterprint'))
    await app.settle()
    expect(app.wrapper.find('[data-testid="perf-print-fallback"]').exists()).toBe(false)
  })

  it('advances cleanly through multi-section sheets with Next Section pedal and drops to 1 column at 32px zoom', async () => {
    app = await libraryApp(
      [song(1, { title: 'Multi Section' }), chart(1, 1, buildLongChart('Multi Section'))],
      `/perform/song/${songId(1)}`,
      { shell: true },
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-sheet-pager"]').exists()).toBe(true)
    })

    // Bind `n` to nextSection and step through sections across >450ms intervals without getting stuck.
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-open-pedals"]')?.click()
    await app.settle()
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="pedal-change-nextSection"]')
      ?.click()
    await app.settle()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true }),
    )
    await app.settle()
    const doneBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent.trim() === t('action.done'),
    )
    doneBtn?.click()
    await app.settle()

    const baseNow = Date.now() + 20_000
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow)
    try {
      let reachedLaterSheet = false
      for (let step = 1; step <= 6; step += 1) {
        nowSpy.mockReturnValue(baseNow + step * 1_000)
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true }),
        )
        await app.settle()
        const sheetIdx = Number(
          app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index'),
        )
        if (sheetIdx > 0) reachedLaterSheet = true
      }
      expect(reachedLaterSheet).toBe(true)
    } finally {
      nowSpy.mockRestore()
    }

    // Increase font size to 32px -> font-aware column logic adapts to 1 column on 960px fallback width.
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    for (let i = 0; i < 7; i += 1) {
      document.body.querySelector<HTMLButtonElement>('[data-testid="perf-font-increase"]')?.click()
      await app.settle()
    }
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-settings-done"]')?.click()
    await app.settle()
    expect(
      app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-columns'),
    ).toBe('1')
  })

  it('supports single-song swipe & pedal sheet turns and switching back to Scroll mode in Display settings', async () => {
    app = await libraryApp(
      [song(1, { title: 'Long Anthem' }), chart(1, 1, buildLongChart('Long Anthem'))],
      `/perform/song/${songId(1)}`,
      { shell: true },
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-sheet-pager"]').exists()).toBe(true)
    })

    const totalSheets = app.wrapper.findAll('[data-testid="perf-sheet-dot"]').length
    expect(totalSheets).toBeGreaterThan(1)

    // Single-song swipe turns sheets forward and backward.
    const surface = app.wrapper.get('[data-testid="perf-sheet-surface"]').element as HTMLElement
    dispatchHorizontalSwipe(surface, -120)
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index')).toBe(
      '1',
    )

    // PageUp pedal returns to sheet 0.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }),
    )
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-sheet-pager"]').attributes('data-sheet-index')).toBe(
      '0',
    )

    // Display tab shows Layout selector & Swipe toggle even in single-song Sheets mode.
    await app.wrapper.get('[data-testid="perf-open-settings"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-layout-sheets"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="perf-layout-scroll"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="perf-swipe-toggle"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="perf-default-speed-value"]')).toBeNull()

    // Switch to Scroll mode -> restores continuous scroll area and auto-scroll controls.
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-layout-scroll"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-default-speed-value"]')).not.toBeNull()

    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-settings-done"]')?.click()
    await app.settle()

    expect(app.wrapper.get('[data-testid="performance-view"]').attributes('data-perf-layout')).toBe(
      'scroll',
    )
    expect(app.wrapper.find('[data-testid="perf-scroll-area"]').exists()).toBe(true)
    expect(app.wrapper.find('[data-testid="perf-autoscroll-toggle"]').exists()).toBe(true)
    expect(app.wrapper.find('[data-testid="perf-sheet-pager"]').exists()).toBe(false)
  })
})
