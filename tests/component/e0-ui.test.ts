import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createWebHistory } from 'vue-router'

import SwipeRow from '@/components/ui/SwipeRow.vue'
import { t } from '@/copy/en'
import { libraryTables } from '@/db/records'
import { createStandaloneWebHistory, getSongListOrigin } from '@/router'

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

function pointerEvent(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { clientX: number; clientY: number; pointerType?: string; pointerId?: number },
): PointerEvent {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
  }) as PointerEvent
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'touch' })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

function swipe(
  el: HTMLElement,
  fromX: number,
  toX: number,
  options: { y?: number; endY?: number; pointerType?: string } = {},
): void {
  const y = options.y ?? 20
  const endY = options.endY ?? y
  el.dispatchEvent(
    pointerEvent('pointerdown', { clientX: fromX, clientY: y, pointerType: options.pointerType }),
  )
  el.dispatchEvent(
    pointerEvent('pointermove', {
      clientX: (fromX + toX) / 2,
      clientY: (y + endY) / 2,
      pointerType: options.pointerType,
    }),
  )
  el.dispatchEvent(
    pointerEvent('pointermove', { clientX: toX, clientY: endY, pointerType: options.pointerType }),
  )
  el.dispatchEvent(
    pointerEvent('pointerup', { clientX: toX, clientY: endY, pointerType: options.pointerType }),
  )
}

describe('SwipeRow (E0-04)', () => {
  it('reveals start actions on touch right-swipe, end actions on left-swipe, and ignores mouse & viewport edge deadzones', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    let openId: string | null = null
    const wrapper = mount(SwipeRow, {
      attachTo: document.body,
      props: {
        id: 'row-1',
        openId,
        hasStartActions: true,
        hasEndActions: true,
        'onUpdate:openId': (id: string | null) => {
          openId = id
          void wrapper.setProps({ openId: id })
        },
      },
      slots: {
        default: '<a href="#song">Amazing Grace</a>',
        'start-actions': '<button type="button" data-testid="act-start">Favorite</button>',
        'end-actions': '<button type="button" data-testid="act-end">Delete</button>',
      },
    })

    const fg = wrapper.get('[data-testid="swipe-foreground"]').element as HTMLElement

    // Mouse drag is ignored.
    swipe(fg, 120, 240, { pointerType: 'mouse' })
    await nextTick()
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(false)

    // Left viewport edge deadzone (< 28px) is ignored.
    swipe(fg, 12, 160)
    await nextTick()
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(false)

    // Right viewport edge deadzone (> innerWidth - 28) is ignored.
    swipe(fg, 375, 220)
    await nextTick()
    expect(wrapper.find('[data-testid="act-end"]').exists()).toBe(false)

    // Vertical scroll gesture is ignored.
    swipe(fg, 180, 190, { y: 20, endY: 100 })
    await nextTick()
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(false)

    // Touch right-swipe inside safe zone opens start drawer.
    swipe(fg, 100, 220)
    await nextTick()
    expect(openId).toBe('row-1')
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(true)

    // Pressing Escape closes the drawer and moves focus back to the row's primary link.
    const startBtn = wrapper.get('[data-testid="act-start"]').element as HTMLElement
    startBtn.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(openId).toBeNull()
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(false)
    expect(document.activeElement?.tagName).toBe('A')

    // Touch left-swipe opens end drawer; disabling closes it.
    swipe(fg, 260, 120)
    await nextTick()
    expect(openId).toBe('row-1')
    expect(wrapper.find('[data-testid="act-end"]').exists()).toBe(true)

    await wrapper.setProps({ disabled: true })
    await nextTick()
    expect(openId).toBeNull()
    expect(wrapper.find('[data-testid="act-end"]').exists()).toBe(false)

    // Mid-drag window blur cancels an active horizontal drag cleanly.
    await wrapper.setProps({ disabled: false })
    await nextTick()
    fg.dispatchEvent(pointerEvent('pointerdown', { clientX: 100, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 180, clientY: 20 }))
    await nextTick()
    expect(fg.style.transform).not.toBe('')
    window.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(fg.style.transform).toBe('')
    expect(wrapper.find('[data-testid="act-start"]').exists()).toBe(false)

    // Long swipe past commit threshold commits the trailing action and closes the row.
    await wrapper.setProps({ fullSwipeStart: true, fullSwipeEnd: true })
    await nextTick()
    swipe(fg, 40, 260)
    await nextTick()
    expect(wrapper.emitted('full-swipe-start')).toHaveLength(1)
    expect(openId).toBeNull()

    swipe(fg, 340, 80)
    await nextTick()
    expect(wrapper.emitted('full-swipe-end')).toHaveLength(1)
    expect(openId).toBeNull()

    // Continuous drag progress grows between drawer width and commit threshold, then resets on snap.
    fg.dispatchEvent(pointerEvent('pointerdown', { clientX: 40, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 206, clientY: 20 }))
    await nextTick()
    const startDrawer = wrapper.get('[data-testid="swipe-start-actions"]').element as HTMLElement
    expect(Number.parseInt(startDrawer.style.width, 10)).toBe(166)
    expect(startDrawer.dataset.commit).toBeUndefined()
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 236, clientY: 20 }))
    await nextTick()
    expect(startDrawer.dataset.commit).toBe('true')
    // Pull back before release: stays open instead of committing.
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 160, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointerup', { clientX: 160, clientY: 20 }))
    await nextTick()
    expect(wrapper.emitted('full-swipe-start')).toHaveLength(1)
    expect(openId).toBe('row-1')

    wrapper.unmount()
  })

  it('shrinks the sibling action proportionally while the default SongRow swipe action grows flex-1', async () => {
    app = await libraryApp([song(1, { title: 'Battle Belongs' })], '/library')
    const fg = app.wrapper.get('[data-testid="swipe-foreground"]').element as HTMLElement

    // Drag left past 144px to 166px (halfway to the 188px threshold in JSDOM): Archive shrinks to ~36px, Delete stays flex-1.
    fg.dispatchEvent(pointerEvent('pointerdown', { clientX: 340, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 174, clientY: 20 }))
    await nextTick()
    const archive = app.wrapper.get('[data-testid="swipe-archive"]').element as HTMLElement
    const del = app.wrapper.get('[data-testid="swipe-delete"]').element as HTMLElement
    expect(Number.parseInt(archive.style.width, 10)).toBe(36)
    expect(Number.parseFloat(archive.style.opacity)).toBe(0.5)
    expect(del.className).toContain('flex-1')

    // Drag past commit threshold (196px): Archive collapses to 0px and Delete owns the full area.
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 144, clientY: 20 }))
    await nextTick()
    expect(Number.parseInt(archive.style.width, 10)).toBe(0)
    expect(Number.parseFloat(archive.style.opacity)).toBe(0)
    expect(app.wrapper.get('[data-testid="swipe-end-actions"]').attributes('data-commit')).toBe(
      'true',
    )

    // Pull back to 150px and release: snaps open at 144px with Archive restored to full 72px.
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 190, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointerup', { clientX: 190, clientY: 20 }))
    await nextTick()
    expect(Number.parseInt(archive.style.width, 10)).toBe(72)
    expect(Number.parseFloat(archive.style.opacity)).toBe(1)

    // Entering Select mode mid-drag tears down the active gesture so further moves cannot slide the row.
    fg.dispatchEvent(pointerEvent('pointerdown', { clientX: 340, clientY: 20 }))
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 200, clientY: 20 }))
    await nextTick()
    const selectBtn = app.wrapper
      .findAll('button')
      .find((b) => b.text().trim() === t('library.select'))
    await selectBtn?.trigger('click')
    await app.settle()
    fg.dispatchEvent(pointerEvent('pointermove', { clientX: 120, clientY: 20 }))
    await nextTick()
    expect(fg.style.transform).toBe('')
    expect(app.wrapper.find('[data-testid="swipe-end-actions"]').exists()).toBe(false)
  })
})

describe('Library bulk management & swipe integration (E0-02, E0-04, E0-05)', () => {
  const ITEMS = [
    song(1, { title: 'Amazing Grace' }),
    chart(
      1,
      1,
      '{title: Amazing Grace}\n{key: G}\n{start_of_verse: Verse 1}\n[G]Amazing grace\n{end_of_verse}',
    ),
    song(2, { title: 'Holy Forever' }),
    chart(2, 2, '{title: Holy Forever}\n{key: D}\n[D]A thousand generations'),
    song(3, { title: 'Cornerstone' }),
    chart(3, 3, '{title: Cornerstone}\n{key: C}\n[C]My hope is built'),
  ]

  it('supports bulk tagging, bulk add to new setlist, bulk favorite, and confirmed bulk delete with focus management', async () => {
    app = await libraryApp(ITEMS, '/library')

    // Enter Select mode: Select all + Done remain visible even at 0 selected, bulk bar buttons disabled.
    const selectBtn = app.wrapper
      .findAll('button')
      .find((b) => b.text().trim() === t('library.select'))
    await selectBtn?.trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="bulk-delete"]').attributes('disabled')).toBeDefined()

    // Select first two songs.
    const checkboxes = app.wrapper.findAll('[data-testid="song-row"] [role="checkbox"]')
    await checkboxes[0]?.trigger('click')
    await checkboxes[1]?.trigger('click')
    await app.settle()
    expect(app.wrapper.find('[data-testid="batch-export"]').exists()).toBe(true)
    expect(app.wrapper.get('[data-testid="bulk-delete"]').attributes('disabled')).toBeUndefined()

    // Bulk Favorite toggles both selected songs on, then off.
    await app.wrapper.get('[data-testid="bulk-favorite"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="bulk-favorite"]').text()).toContain(
      t('action.unfavorite'),
    )
    await app.wrapper.get('[data-testid="bulk-favorite"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="bulk-favorite"]').text()).toContain(t('action.favorite'))

    // Bulk Add Tag: empty submit associates inline error via aria-describedby, valid submit tags and restores focus.
    await app.wrapper.get('[data-testid="bulk-add-tag"]').trigger('click')
    await app.settle()
    document
      .querySelector<HTMLFormElement>('[data-testid="bulk-tag-dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await app.settle()
    const tagInput = document.querySelector<HTMLInputElement>('[data-testid="bulk-tag-input"]')
    if (tagInput === null) throw new Error('missing bulk-tag-input')
    expect(tagInput.getAttribute('aria-invalid')).toBe('true')
    expect(tagInput.getAttribute('aria-describedby')).toBe('bulk-tag-field-error')
    expect(document.getElementById('bulk-tag-field-error')?.textContent.trim()).toBe(
      t('library.bulk.tagEmpty'),
    )
    tagInput.value = 'Sunday'
    tagInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document
      .querySelector<HTMLFormElement>('[data-testid="bulk-tag-dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await app.settle()
    expect(app.wrapper.text()).toContain('Sunday')
    expect(document.activeElement?.getAttribute('data-testid')).toBe('song-count')

    // Re-enter Select mode, select all, and add to a new setlist inline (with aria-describedby validation check).
    const selectAgain = app.wrapper
      .findAll('button')
      .find((b) => b.text().trim() === t('library.select'))
    await selectAgain?.trigger('click')
    await app.settle()
    const selectAllBtn = app.wrapper
      .findAll('button')
      .find((b) => b.text().startsWith('Select all'))
    await selectAllBtn?.trigger('click')
    await app.settle()

    await app.wrapper.get('[data-testid="bulk-add-to-setlist"]').trigger('click')
    await app.settle()
    document
      .querySelector<HTMLFormElement>('[data-testid="add-to-setlist-dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await app.settle()
    const nameInput = document.querySelector<HTMLInputElement>('[data-testid="bulk-setlist-name"]')
    if (nameInput === null) throw new Error('missing bulk-setlist-name')
    expect(nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(nameInput.getAttribute('aria-describedby')).toBe('bulk-setlist-name-error')
    expect(document.getElementById('bulk-setlist-name-error')?.textContent.trim()).toBe(
      t('setlist.form.nameRequired'),
    )
    nameInput.value = 'Worship Night'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document
      .querySelector<HTMLFormElement>('[data-testid="add-to-setlist-dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await app.settle()

    // Bulk Add to Setlist opens the created setlist directly.
    await vi.waitFor(() => {
      expect(app?.router.currentRoute.value.name).toBe('setlist')
    })
    await app.settle()
    expect(app.wrapper.text()).toContain('Worship Night')

    const { handle } = await app.enrolled.connection()
    if (handle.db === null) throw new Error('db closed')
    const tables = libraryTables(handle.db)
    expect((await tables.setlists.toArray()).filter((s) => s.deletedAt === null)).toHaveLength(1)
    expect(
      (await tables.setlistEntries.toArray()).filter((e) => e.deletedAt === null),
    ).toHaveLength(3)

    // Return to Library for Bulk Delete 2 songs: preserves setlist entries with snapshotted names and focuses song-count.
    await app.router.push('/library')
    await app.settle()
    const selectForDelete = app.wrapper
      .findAll('button')
      .find((b) => b.text().trim() === t('library.select'))
    await selectForDelete?.trigger('click')
    await app.settle()
    const deleteBoxes = app.wrapper.findAll('[data-testid="song-row"] [role="checkbox"]')
    await deleteBoxes[0]?.trigger('click')
    await deleteBoxes[1]?.trigger('click')
    await app.settle()

    await app.wrapper.get('[data-testid="bulk-delete"]').trigger('click')
    await app.settle()
    const confirmBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="confirm-dialog"] button'),
    ].find((b) => b.textContent.trim() === t('action.delete'))
    if (!confirmBtn) throw new Error('Missing delete confirmation')
    expect(confirmBtn.disabled).toBe(false)
    confirmBtn.click()
    // The transaction and the live list render finish independently of the dialog closing.
    await vi.waitFor(() => {
      expect(app?.wrapper.findAll('[data-testid="song-row"]')).toHaveLength(1)
      expect(document.activeElement?.getAttribute('data-testid')).toBe('song-count')
    })
    const stored = await tables.songs.toArray()
    expect(stored.filter((row) => row.deletedAt !== null).map((row) => row.id)).toEqual([
      songId(1),
      songId(3),
    ])
    expect(app.wrapper.get('[data-testid="song-row"]').attributes('data-song')).toBe(songId(2))
    // Setlist entries are never deleted (SET-04).
    expect(
      (await tables.setlistEntries.toArray()).filter((e) => e.deletedAt === null),
    ).toHaveLength(3)

    // Single-song delete dialog uses singular copy body, and tagging deleted songs announces noneAvailable.
    const selectLast = app.wrapper
      .findAll('button')
      .find((b) => b.text().trim() === t('library.select'))
    await selectLast?.trigger('click')
    await app.settle()
    await app.wrapper.get('[data-testid="song-row"] [role="checkbox"]').trigger('click')
    await app.settle()
    await app.wrapper.get('[data-testid="bulk-delete"]').trigger('click')
    await app.settle()
    expect(document.querySelector('[data-testid="confirm-dialog"]')?.textContent).toContain(
      t('library.bulk.deleteBody.one'),
    )
    const cancelDelete = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="confirm-dialog"] button'),
    ].find((b) => b.textContent.trim() === t('action.cancel'))
    cancelDelete?.click()
    await app.settle()

    await app.wrapper.get('[data-testid="bulk-add-tag"]').trigger('click')
    await app.settle()
    // Simulate concurrent deletion of the remaining song before BulkTagDialog submits.
    const remaining = (await tables.songs.toArray()).filter((s) => s.deletedAt === null)
    for (const row of remaining) {
      await tables.songs.put({ ...row, deletedAt: Date.now() })
    }
    const staleTagInput = document.querySelector<HTMLInputElement>('[data-testid="bulk-tag-input"]')
    if (staleTagInput === null) throw new Error('missing bulk-tag-input')
    staleTagInput.value = 'Stale'
    staleTagInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document
      .querySelector<HTMLFormElement>('[data-testid="bulk-tag-dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await app.settle()
    expect(app.wrapper.get('[data-testid="song-list-status"]').text()).toBe(
      t('library.bulk.noneAvailable'),
    )
  })
})

describe('SetlistsView swipe actions (E0-03, E0-04)', () => {
  it('disables right-swipe Perform when a setlist has 0 entries and enables Archive/Delete swipe', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    const emptySetlist = {
      type: 'setlist' as const,
      id: '70000000-0000-4000-8000-000000000001',
      revision: 1,
      updatedAt: 5000,
      data: JSON.stringify({ name: 'Empty List', date: null, notes: null, isArchived: false }),
    }
    app = await libraryApp([emptySetlist], '/setlists')
    const fg = app.wrapper.get('[data-testid="setlist-row"] [data-testid="swipe-foreground"]')
      .element as HTMLElement

    // Swipe right does nothing when entryCount === 0.
    swipe(fg, 100, 220)
    await nextTick()
    expect(app.wrapper.find('[data-testid="setlist-swipe-perform"]').exists()).toBe(false)

    // Swipe left reveals Archive + Delete; confirming Delete removes the setlist.
    swipe(fg, 260, 100)
    await nextTick()
    expect(app.wrapper.find('[data-testid="setlist-swipe-archive"]').exists()).toBe(true)
    await app.wrapper.get('[data-testid="setlist-swipe-delete"]').trigger('click')
    await app.settle()
    const confirmDelete = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="confirm-dialog"] button'),
    ].find((b) => b.textContent.trim() === t('setlist.delete'))
    confirmDelete?.click()
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="setlist-row"]')).toHaveLength(0)
    expect(document.activeElement?.id).toBe('setlists-heading')
  })
})

describe('SongView Back navigation, Song Map ribbon & section cards (E0-06, E0-07, E0-08)', () => {
  const MULTI_SECTION_CHART = [
    '{title: Great Is Thy Faithfulness}',
    '{artist: Thomas Chisholm}',
    '{key: D}',
    '{capo: 2}',
    '{tempo: 74}',
    '{time: 3/4}',
    '{start_of_verse: Verse 1}',
    '[D]Great is Thy faithfulness',
    '{end_of_verse}',
    '{start_of_chorus: Chorus}',
    '[A]Great is Thy faithfulness',
    '{end_of_chorus}',
    '{start_of_bridge: Bridge}',
    '[G]Morning by morning',
    '{end_of_bridge}',
  ].join('\n')

  it('renders Capo pill, full-border section cards, and clickable Song Map chips that focus the section h3 with preventScroll', async () => {
    app = await libraryApp(
      [song(1, { title: 'Great Is Thy Faithfulness' }), chart(1, 1, MULTI_SECTION_CHART)],
      `/songs/${songId(1)}`,
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="song-capo-pill"]').exists()).toBe(true)
    })
    expect(app.wrapper.get('[data-testid="song-key-pill"]').text()).toBe('D')
    expect(app.wrapper.get('[data-testid="song-capo-pill"]').text()).toBe('Capo 2')
    expect(app.wrapper.findAll('[data-testid="chart-section-card"]')).toHaveLength(3)

    const chips = app.wrapper.findAll('[data-testid="song-map-chip"]')
    expect(chips.map((c) => c.text().trim())).toEqual(['V1', 'C', 'B'])
    expect(chips[0]?.attributes('aria-label')).toBe('V1, Verse 1')
    expect(chips[2]?.attributes('aria-label')).toBe('B, Bridge')

    const bridgeWrapper = app.wrapper.findAll('[data-testid="chart-section-card"]')[2]
    const bridgeChip = chips[2]
    if (bridgeWrapper === undefined || bridgeChip === undefined) {
      throw new Error('missing bridge card or chip')
    }
    const bridgeCard = bridgeWrapper.element as HTMLElement
    const bridgeH3 = bridgeCard.querySelector('h3')
    if (bridgeH3 === null) throw new Error('missing bridge h3')
    const scrollSpy = vi.fn()
    bridgeCard.scrollIntoView = scrollSpy
    const focusSpy = vi.spyOn(bridgeH3, 'focus')

    await bridgeChip.trigger('click')
    await nextTick()
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
    expect(bridgeChip.attributes('aria-current')).toBe('location')

    // Opening Add to Setlist from SongView's overflow menu and cancelling returns focus to song-more.
    await app.wrapper.get('[data-testid="song-more"]').trigger('click')
    await app.settle()
    const addToSetlistMenuItem = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((el) => el.textContent.trim() === t('action.addToSetlist'))
    addToSetlistMenuItem?.click()
    await app.settle()
    expect(document.querySelector('[data-testid="add-to-setlist-dialog"]')).not.toBeNull()
    const cancelBtn = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="add-to-setlist-dialog"] button',
      ),
    ].find((b) => b.textContent.trim() === t('action.cancel'))
    cancelBtn?.click()
    await app.settle()
    expect(document.activeElement?.getAttribute('data-testid')).toBe('song-more')
  })

  it('returns to filtered Library in 1 click even after Edit Chart -> Done replace under normal web history', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Great Is Thy Faithfulness', isFavorite: true }),
        chart(1, 1, MULTI_SECTION_CHART),
      ],
      '/library',
      { history: createWebHistory() },
    )

    // Filter Library via Favorites toggle (same-path query replace).
    await app.wrapper.get('[data-testid="filter-favorites"]').trigger('click')
    await app.settle()
    expect(getSongListOrigin()?.fullPath).toBe('/library?fav=1')

    // Open song, navigate to Edit Chart (replace), then back to Song via replace (simulating Done).
    await app.router.push(`/songs/${songId(1)}`)
    await app.settle()
    await app.router.replace(`/songs/${songId(1)}/chart`)
    await app.settle()
    await app.router.replace(`/songs/${songId(1)}`)
    await app.settle()

    await app.wrapper.get('[data-testid="song-back"]').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('library')
    expect(app.router.currentRoute.value.query.fav).toBe('1')
  })

  it('returns cleanly from filtered Library (drafts) -> Song under createStandaloneWebHistory (installed PWA)', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Draft Hymn', isDraft: true }),
        chart(1, 1, '{title: Draft Hymn}\n[G]Line'),
      ],
      '/library?status=drafts',
      { history: createStandaloneWebHistory() },
    )
    expect(getSongListOrigin()?.name).toBe('library')
    expect(getSongListOrigin()?.query.status).toBe('drafts')

    await app.router.push(`/songs/${songId(1)}`)
    await app.settle()
    // Under standalone history, history.state.back is null; Back still returns to filtered Library in 1 click.
    expect(window.history.state?.back ?? null).toBeNull()
    await app.wrapper.get('[data-testid="song-back"]').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('library')
    expect(app.router.currentRoute.value.query.status).toBe('drafts')
  })

  it('falls back to Library when deep-linking directly to a song', async () => {
    app = await libraryApp(
      [song(1, { title: 'Deep Link Song' }), chart(1, 1, '{title: Deep Link Song}\n[G]Hi')],
      `/songs/${songId(1)}`,
      { history: createStandaloneWebHistory() },
    )
    expect(getSongListOrigin()).toBeNull()
    await app.wrapper.get('[data-testid="song-back"]').trigger('click')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('library')
  })

  it('promotes {comment: Intro} and {comment: Verse 1} sections into unified cards and Song Map chips alongside {start_of_chorus}', async () => {
    const mixedChart = [
      '{title: Vamos A Cantar}',
      '{key: D#}',
      '{c: Intro}',
      '[D#]',
      '{start_of_chorus}',
      'Vamos a [D#]cantar',
      '{end_of_chorus}',
      '{c: Verse 1}',
      '[D#]Amamos todo de ti',
    ].join('\n')
    app = await libraryApp(
      [song(1, { title: 'Vamos A Cantar' }), chart(1, 1, mixedChart)],
      `/songs/${songId(1)}`,
    )
    await vi.waitFor(() => {
      expect(app?.wrapper.findAll('[data-testid="chart-section-card"]')).toHaveLength(3)
    })
    expect(
      app.wrapper.findAll('[data-testid="song-map-chip"]').map((c) => c.text().trim()),
    ).toEqual(['I', 'C', 'V1'])
  })
})

describe('Settings Appearance switch (E0-01)', () => {
  it('switches document data-theme between dark, light, and system and persists preference', async () => {
    localStorage.clear()
    delete document.documentElement.dataset.theme
    app = await libraryApp([song(1, { title: 'Grace' })], '/settings')

    await app.wrapper.get('[data-testid="settings-appearance-dark"]').trigger('click')
    await app.settle()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('alabaster:theme')).toBe('dark')

    await app.wrapper.get('[data-testid="settings-appearance-light"]').trigger('click')
    await app.settle()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('alabaster:theme')).toBe('light')

    await app.wrapper.get('[data-testid="settings-appearance-system"]').trigger('click')
    await app.settle()
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(localStorage.getItem('alabaster:theme')).toBeNull()
  })

  it('preserves a pre-existing signed-out cached theme when the songbook has no stored app.theme row', async () => {
    localStorage.setItem('alabaster:theme', 'dark')
    delete document.documentElement.dataset.theme
    app = await libraryApp([song(1, { title: 'Grace' })], '/settings', { shell: true })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('alabaster:theme')).toBe('dark')
  })
})
