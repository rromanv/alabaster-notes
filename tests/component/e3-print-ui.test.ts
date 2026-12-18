import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { t } from '@/copy/en'
import { libraryTables } from '@/db/records'

import type { SnapshotItem } from '../../src/shared/api/snapshot'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | undefined

afterEach(() => {
  vi.restoreAllMocks()
  if (app !== undefined) {
    app.close()
    app = undefined
  }
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

const SETLIST_ID = '70000000-0000-4000-8000-000000000001'

function makeSetlist(name: string, notes?: string): SnapshotItem {
  return {
    type: 'setlist',
    id: SETLIST_ID,
    revision: 1,
    updatedAt: 3000,
    data: JSON.stringify({ name, date: '2026-12-20', ...(notes ? { notes } : {}) }),
  }
}

function makeEntry(
  idx: number,
  arrangementId: string,
  position: number,
  extra: Record<string, unknown> = {},
): SnapshotItem {
  return {
    type: 'setlistEntry',
    id: `80000000-0000-4000-8000-${idx.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 4000 + idx,
    data: JSON.stringify({
      setlistId: SETLIST_ID,
      arrangementId,
      position,
      keyOverride: null,
      capoOverride: null,
      ...extra,
    }),
  }
}

async function waitForSelector(root: HTMLElement, selector: string): Promise<HTMLElement> {
  for (let i = 0; i < 60; i += 1) {
    const found = root.querySelector<HTMLElement>(selector)
    if (found !== null) return found
    await new Promise((resolve) => setTimeout(resolve, 10))
    await nextTick()
  }
  throw new Error(`Timed out waiting for ${selector}`)
}

describe('Slice E3: Print & PDF preview UI flows (BAK-06)', () => {
  it('withdraws single-chart paper and print controls when the source becomes disputed', async () => {
    const source = chart(1, 1, 'Box contents')
    app = await libraryApp(
      [song(1, { title: 'Box' }), source],
      `/songs/${songId(1)}/print?arrangement=${source.id}`,
    )
    await waitForSelector(app.wrapper.element as HTMLElement, '[data-print-paper]')
    const db = app.library.access()?.library()?.db
    if (!db) throw new Error('Missing db')
    const { outbox } = libraryTables(db)
    const seq = await outbox.add({
      ...app.enrolled.session,
      userId: crypto.randomUUID(),
      opId: crypto.randomUUID(),
      entityId: source.id,
      entityType: 'arrangement',
      status: 'pending',
      attempts: 0,
      createdAt: 2,
      mutation: { op: 'delete' },
      baseRevision: 1,
    })
    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-print-paper]').exists()).toBe(false)
      expect(app?.wrapper.text()).not.toContain('Box contents')
      expect(app?.wrapper.get('[data-testid="print-trigger"]').attributes('disabled')).toBeDefined()
    })
    await outbox.update(seq, { userId: app.enrolled.session.userId })
    await waitForSelector(app.wrapper.element as HTMLElement, '[data-print-paper]')
    window.dispatchEvent(new Event('beforeprint'))
    expect((app.wrapper.get('[data-print-paper]').element as HTMLElement).hidden).toBe(true)
    window.dispatchEvent(new Event('afterprint'))
    expect((app.wrapper.get('[data-print-paper]').element as HTMLElement).hidden).toBe(false)
  })
  it.each(['floor', 'booklet'])(
    'blocks incomplete %s output on direct and live reads (I8-7)',
    async (mode) => {
      const first = chart(1, 1, 'Item A')
      const second = chart(2, 2, 'Item B')
      const entry = makeEntry(1, first.id, 0)
      app = await libraryApp(
        [
          song(1, { title: 'Crate' }),
          song(2, { title: 'Tray' }),
          first,
          second,
          makeSetlist('Inventory'),
          entry,
          makeEntry(2, second.id, 1),
        ],
        '/library',
      )
      const db = app.library.access()?.library()?.db
      if (!db) throw new Error('Library closed')
      const { outbox } = libraryTables(db)
      const { session } = app.enrolled
      const seq = await outbox.add({
        ...session,
        userId: crypto.randomUUID(),
        opId: crypto.randomUUID(),
        entityType: 'setlistEntry',
        entityId: entry.id,
        mutation: { op: 'delete' },
        baseRevision: 1,
        status: 'pending',
        attempts: 0,
        createdAt: 1,
      })
      await app.router.push(`/setlists/${SETLIST_ID}/print?mode=${mode}`)
      const check = async () => {
        await vi.waitFor(() => {
          expect(app?.wrapper.get('[data-testid="print-incomplete"]').text()).toBe(
            t('print.incomplete'),
          )
          expect(app?.wrapper.text()).not.toContain(t('setlist.check.unavailable'))
          expect(app?.wrapper.find('[data-print-paper]').exists()).toBe(false)
          expect(
            app?.wrapper.get('[data-testid="print-trigger"]').attributes('disabled'),
          ).toBeDefined()
        })
      }
      await check()
      await outbox.update(seq, { userId: session.userId })
      await vi.waitFor(() => {
        const paper = app?.wrapper.get('[data-print-paper]').text()
        expect(paper).toContain('Crate')
        expect(paper).toContain('Tray')
      })
      await outbox.update(seq, { userId: crypto.randomUUID() })
      await check()
    },
  )

  it('renders Single Transposed Chart route, transposes non-destructively, handles Piano capo hiding, updates document.title, and triggers window.print()', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
    const source =
      '{title: Grace Alone}\n{artist: Traditional}\n{key: G}\n{tempo: 72}\n{time: 4/4}\n{duration: 4:15}\n{start_of_verse: Verse 1}\n[G]Grace [C]alone [D]saves\n{end_of_verse}'
    const arrId = '60000000-0000-4000-8000-000000000001'
    app = await libraryApp(
      [song(1, { title: 'Grace Alone' }), chart(1, 1, source, 'Acoustic')],
      `/songs/${songId(1)}/print?arrangement=${arrId}`,
    )

    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='print-sheet-single']")

    // Options drawer starts collapsed so the chart preview leads immediately
    expect(app.wrapper.find('[data-testid="print-options-panel"]').exists()).toBe(false)
    expect(app.wrapper.get('[data-testid="print-options-summary"]').text()).toContain('G')
    expect(app.wrapper.get('[data-testid="print-chart-key"]').text()).toBe('G')
    expect(document.title).toBe('Grace Alone (G) · Alabaster Notes')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toEqual([
      'G',
      'C',
      'D',
    ])

    // Open Options, transpose to A and set Guitar Capo 2 -> sounding A, shapes G
    await app.wrapper.get('[data-testid="print-options-toggle"]').trigger('click')
    await nextTick()
    expect(app.wrapper.find('[data-testid="print-options-panel"]').exists()).toBe(true)
    await app.wrapper.get('[data-testid="print-key-select"]').setValue('A')
    await app.wrapper.get('[data-testid="print-capo-select"]').setValue('2')
    await nextTick()
    expect(app.wrapper.get('[data-testid="print-chart-key"]').text()).toBe('A · Capo 2 (G)')
    expect(document.title).toBe('Grace Alone (A · Capo 2) · Alabaster Notes')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toEqual([
      'G',
      'C',
      'D',
    ])

    // Switch Text size -> Compact updates data-print-size on chart wrapper
    await app.wrapper.get('[data-testid="print-size-compact"]').trigger('click')
    await nextTick()
    expect(app.wrapper.get('[data-print-chart]').attributes('data-print-size')).toBe('compact')

    // Switch to Piano -> hides capo field and renders sounding A chords directly
    await app.wrapper.get('[data-testid="print-instrument-piano"]').trigger('click')
    await nextTick()
    expect(app.wrapper.find('[data-testid="print-capo-field"]').exists()).toBe(false)
    expect(app.wrapper.get('[data-testid="print-chart-key"]').text()).toBe('A')
    expect(app.wrapper.findAll('[data-testid="chart-chord"]').map((n) => n.text())).toEqual([
      'A',
      'D',
      'E',
    ])

    // Back link preserves ?arrangement=
    const backHref = app.wrapper.get('[data-testid="print-back"]').attributes('href')
    expect(backHref).toContain(`/songs/${songId(1)}`)
    expect(backHref).toContain(`arrangement=${arrId}`)

    // Trigger print
    await app.wrapper.get('[data-testid="print-trigger"]').trigger('click')
    await vi.waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(1)
    })

    // Verify canonical Dexie arrangement is untouched (MUS-02)
    const db = app.library.writeDeps()?.access.library()?.db
    const saved = await db?.table<{ readonly source: string }>('arrangements').get(arrId)
    expect(saved?.source).toBe(source)
  })

  it('renders Setlist Stage Floor Sheet & Chart Booklet, skips leading page break when entry #1 is missing and TOC is off, and guards empty printable state', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
    const arr2Id = '60000000-0000-4000-8000-000000000002'
    const arr3Id = '60000000-0000-4000-8000-000000000003'
    app = await libraryApp(
      [
        song(2, { title: 'Open The Eyes' }),
        chart(2, 2, '{key: E}\n{tempo: 78}\n{duration: 3:45}\n[E]Open [B]my eyes', 'Standard'),
        song(3, { title: 'Be Thou My Vision' }),
        chart(3, 3, '{key: D}\n{tempo: 68}\n{duration: 4:20}\n[D]Be thou [G]my vision', 'Standard'),
        makeSetlist('Sunday Service', 'Acoustic start'),
        // Entry #1 intentionally references a missing arrangement (SET-04)
        makeEntry(1, '60000000-0000-4000-8000-000000000099', 0, {
          songTitle: 'Missing Opener',
          arrangementName: 'Old Chart',
        }),
        makeEntry(2, arr2Id, 1, { keyOverride: 'G', capoOverride: 2, notes: 'Pad swell' }),
        makeEntry(3, arr3Id, 2, { keyOverride: null, capoOverride: null }),
      ],
      `/setlists/${SETLIST_ID}/print?mode=floor`,
    )

    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='stage-floor-sheet']")

    expect(document.title).toBe('Sunday Service — Stage Floor Sheet · Alabaster Notes')
    expect(app.wrapper.findAll('[data-testid="floor-sheet-page"]')).toHaveLength(1)
    expect(app.wrapper.findAll('[data-testid="floor-sheet-row"]')).toHaveLength(3)
    expect(app.wrapper.get('[data-testid="floor-sheet-notes"]').text()).toContain('Acoustic start')
    expect(app.wrapper.get('[data-testid="floor-sheet-key"]').text()).toBe('G · Capo 2 (F)')

    // Switch to Chart Booklet -> updates ?mode=booklet and document.title
    await app.wrapper.get('[data-testid="print-mode-booklet"]').trigger('click')
    await waitForSelector(
      app.wrapper.element as HTMLElement,
      "[data-testid='setlist-booklet-sheet']",
    )
    await app.settle()

    expect(app.router.currentRoute.value.query.mode).toBe('booklet')
    expect(document.title).toBe('Sunday Service — Chart Booklet · Alabaster Notes')
    expect(app.wrapper.get('[data-testid="print-missing-entries-notice"]').text()).toBe(
      t('print.missingEntriesNotice.one'),
    )
    expect(app.wrapper.findAll('[data-testid="booklet-toc-row"]')).toHaveLength(3)
    const pagesWithToc = app.wrapper.findAll('[data-testid="booklet-chart-page"]')
    expect(pagesWithToc).toHaveLength(2)
    expect(pagesWithToc[0]?.classes()).toContain('print-page-break')
    expect(pagesWithToc[1]?.classes()).toContain('print-page-break')
    expect(pagesWithToc[0]?.get('[data-testid="booklet-running-header"]').text()).toBe(
      'Sunday Service · #2 of 3',
    )

    // Open Options and turn TOC off -> first printable chart (position #2) must NOT get print-page-break!
    await app.wrapper.get('[data-testid="print-options-toggle"]').trigger('click')
    await nextTick()
    await app.wrapper.get('[data-testid="print-booklet-toc-toggle"]').trigger('click')
    await nextTick()
    expect(app.wrapper.find('[data-testid="booklet-toc"]').exists()).toBe(false)
    const pagesNoToc = app.wrapper.findAll('[data-testid="booklet-chart-page"]')
    expect(pagesNoToc).toHaveLength(2)
    expect(pagesNoToc[0]?.classes()).not.toContain('print-page-break')
    expect(pagesNoToc[1]?.classes()).toContain('print-page-break')

    await app.wrapper.get('[data-testid="print-trigger"]').trigger('click')
    await vi.waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(1)
    })
  })

  it('disables Print when a booklet has only missing entries and TOC is turned off', async () => {
    app = await libraryApp(
      [
        makeSetlist('Missing Only'),
        makeEntry(1, '60000000-0000-4000-8000-000000000099', 0, {
          songTitle: 'Gone Song',
          arrangementName: 'Gone Arr',
        }),
      ],
      `/setlists/${SETLIST_ID}/print?mode=booklet`,
    )

    await waitForSelector(app.wrapper.element as HTMLElement, "[data-testid='booklet-toc']")
    expect(app.wrapper.get('[data-testid="print-trigger"]').attributes('disabled')).toBeUndefined()

    await app.wrapper.get('[data-testid="print-options-toggle"]').trigger('click')
    await nextTick()
    await app.wrapper.get('[data-testid="print-booklet-toc-toggle"]').trigger('click')
    await nextTick()
    expect(app.wrapper.get('[data-testid="print-booklet-nothing"]').text()).toBe(
      t('print.bookletNothingToPrint'),
    )
    expect(app.wrapper.get('[data-testid="print-trigger"]').attributes('disabled')).toBeDefined()
  })

  it('offers Open in Safari, Share Link, and Copy Link with full query options in an iOS standalone Home Screen PWA', async () => {
    const uaSpy = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      )
    const shareSpy = vi.fn().mockResolvedValue(undefined)
    const writeTextSpy = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: true })
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: shareSpy })
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    })
    try {
      const source = '{title: Grace Alone}\n{key: G}\n[G]Grace [C]alone'
      const arrId = '60000000-0000-4000-8000-000000000001'
      app = await libraryApp(
        [song(1, { title: 'Grace Alone' }), chart(1, 1, source, 'Acoustic')],
        `/songs/${songId(1)}/print?arrangement=${arrId}&key=A&capo=2&columns=2&size=compact`,
      )
      await waitForSelector(
        app.wrapper.element as HTMLElement,
        "[data-testid='print-sheet-single']",
      )

      expect(app.wrapper.find('[data-testid="print-trigger"]').exists()).toBe(false)
      const safariLink = app.wrapper.get('[data-testid="print-open-safari"]')
      expect(safariLink.attributes('target')).toBeUndefined()
      const href = safariLink.attributes('href') ?? ''
      expect(href).toContain('key=A')
      expect(href).toContain('capo=2')
      expect(href).toContain('columns=2')
      expect(href).toContain('size=compact')
      expect(app.wrapper.get('[data-testid="print-ios-standalone-hint"]').text()).toBe(
        t('print.iosStandaloneHint'),
      )
      expect(app.wrapper.get('[data-testid="print-chart-key"]').text()).toBe('A · Capo 2 (G)')
      expect(app.wrapper.get('[data-print-chart]').attributes('data-print-columns')).toBe('2')
      expect(app.wrapper.get('[data-print-chart]').attributes('data-print-size')).toBe('compact')

      await app.wrapper.get('[data-testid="print-share-link"]').trigger('click')
      await vi.waitFor(() => {
        expect(shareSpy).toHaveBeenCalledTimes(1)
      })
      const sharedPayload = shareSpy.mock.calls[0]?.[0] as { title?: string; url?: string }
      expect(sharedPayload.title).toBe('Grace Alone (A · Capo 2) · Alabaster Notes')
      expect(sharedPayload.url).toContain('key=A')
      expect(sharedPayload.url).toContain('capo=2')
      expect(sharedPayload.url).toContain('columns=2')
      expect(sharedPayload.url).toContain('size=compact')
      expect(sharedPayload.url?.startsWith('x-safari-')).toBe(false)

      await app.wrapper.get('[data-testid="print-copy-link"]').trigger('click')
      await nextTick()
      await vi.waitFor(() => {
        expect(writeTextSpy).toHaveBeenCalledTimes(1)
      })
      expect(writeTextSpy).toHaveBeenCalledWith(sharedPayload.url)
      expect(app.wrapper.get('[data-testid="print-copy-link"]').text()).toContain(
        t('print.action.linkCopied'),
      )
      expect(app.wrapper.get('[data-testid="print-copy-status"]').text()).toBe(
        t('print.action.linkCopied'),
      )
    } finally {
      uaSpy.mockRestore()
      Reflect.deleteProperty(window.navigator, 'standalone')
      Reflect.deleteProperty(window.navigator, 'share')
      Reflect.deleteProperty(window.navigator, 'clipboard')
    }
  })
})
