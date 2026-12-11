import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'

import { currentLocale } from '@/copy'
import { t as tEn } from '@/copy/en'
import { t as tEs } from '@/copy/es'
import { readStoredPreference } from '@/db/library/preferences'
import { libraryTables } from '@/db/records'
import AppShell from '@/layouts/AppShell.vue'
import { APP_LOCALE_OWNER_STORAGE_KEY, APP_LOCALE_STORAGE_KEY, applyAppLocale } from '@/lib/locale'
import { createAppRouter } from '@/router'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import { BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'
import { fakeServices } from './mount'

let app: LibraryApp | undefined

afterEach(() => {
  if (app !== undefined) {
    app.close()
    app = undefined
  }
  localStorage.clear()
  applyAppLocale('en')
  document.title = ''
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

describe('Slice E6 — Spanish UI (Settings switch, isolation, and formatting)', () => {
  it('switches UI, nav, <html lang>, document.title, localStorage, and Dexie preference live from Settings (including no-op re-tap)', async () => {
    const source = '{title: Amazing Grace}\n{key: G}\n{meta: language en}\n[G]Amazing [C]grace\n'
    app = await libraryApp(
      [song(1, { title: 'Amazing Grace', language: 'en' }), chart(1, 1, source)],
      '/settings',
      { shell: true },
    )

    expect(document.documentElement.lang).toBe('en')
    expect(document.title).toBe(`${tEn('nav.settings')} · Alabaster Notes`)
    expect(app.wrapper.find('[data-testid="settings-language"]').exists()).toBe(true)
    expect(app.wrapper.get('[data-testid="settings-language-en"]').attributes('lang')).toBe('en')
    expect(app.wrapper.get('[data-testid="settings-language-es"]').attributes('lang')).toBe('es')

    // Switch to Spanish.
    await app.wrapper.get('[data-testid="settings-language-es"]').trigger('click')
    await app.settle()

    expect(currentLocale.value).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    expect(document.title).toBe(`${tEs('nav.settings')} · Alabaster Notes`)
    expect(localStorage.getItem(APP_LOCALE_STORAGE_KEY)).toBe('es')
    expect(app.wrapper.get('h1').text()).toBe(tEs('nav.settings'))
    expect(app.wrapper.get('[data-testid="sidebar"]').text()).toContain(tEs('nav.library'))
    expect(app.wrapper.get('[data-testid="sidebar"]').text()).toContain(tEs('nav.tools'))
    expect(app.wrapper.get('[data-testid="sidebar"]').text()).toContain(tEs('nav.setlists'))
    expect(app.wrapper.get('[data-testid="sidebar"]').text()).toContain(tEs('nav.settings'))

    // Re-tapping active language stays a safe no-op.
    await app.wrapper.get('[data-testid="settings-language-es"]').trigger('click')
    await app.settle()
    expect(currentLocale.value).toBe('es')

    const { handle } = await app.enrolled.connection()
    const db = handle.db
    if (db === null) throw new Error('expected open library db')
    const stored = await readStoredPreference(db, app.enrolled.session.libraryId, 'app.language')
    expect(stored).toBe('es')

    // Canonical ChordPro, lyrics, and song language metadata stay completely untouched; ChartView sets :lang="en".
    await app.router.push(`/songs/${songId(1)}`)
    await vi.waitFor(
      () => {
        expect(app?.wrapper.find('[data-testid="chart"]').exists()).toBe(true)
      },
      { timeout: 5_000 },
    )
    expect(app.wrapper.get('h1').text()).toBe('Amazing Grace')
    expect(app.wrapper.get('[data-testid="chart"]').text()).toContain('Amazing')
    expect(app.wrapper.get('[data-testid="chart"] section').attributes('lang')).toBe('en')
    const savedSong = await libraryTables(db).songs.get(songId(1))
    expect(savedSong?.language).toBe('en')
    const savedArr = await libraryTables(db).arrangements.toCollection().first()
    expect(savedArr?.source).toBe(source)

    // Switch back to English cleanly.
    await app.router.push('/settings')
    await app.settle()
    await app.wrapper.get('[data-testid="settings-language-en"]').trigger('click')
    await app.settle()
    expect(currentLocale.value).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    expect(localStorage.getItem(APP_LOCALE_STORAGE_KEY)).toBeNull()
  })

  it('works while signed out, adopts signed-out Spanish on first enrollment, and isolates distinct accounts across an empty session (AUTH-10)', async () => {
    // Signed-out Settings: switch to Spanish before enrollment.
    const pinia = createPinia()
    setActivePinia(pinia)
    const readiness = useReadinessStore(pinia)
    readiness.connect(fakeServices())
    const account = useAccountStore(pinia)
    account.session = 'signed-out'
    const router = createAppRouter(createMemoryHistory())
    await router.push('/settings')
    await router.isReady()
    const signedOutWrapper = mount(AppShell, {
      attachTo: document.body,
      global: { plugins: [pinia, router] },
    })
    await flushPromises()
    await signedOutWrapper.get('[data-testid="settings-language-es"]').trigger('click')
    await flushPromises()
    expect(currentLocale.value).toBe('es')
    expect(localStorage.getItem(APP_LOCALE_STORAGE_KEY)).toBe('es')
    expect(localStorage.getItem(APP_LOCALE_OWNER_STORAGE_KEY)).toBeNull()
    signedOutWrapper.unmount()

    // First enrollment (Account A) adopts signed-out Spanish and persists it into Account A's Dexie row.
    app = await libraryApp([song(1, { title: 'Grace' })], '/settings', { shell: true })
    expect(currentLocale.value).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    const { handle: handleA } = await app.enrolled.connection()
    const dbA = handleA.db
    if (dbA === null) throw new Error('expected open Account A db')
    expect(await readStoredPreference(dbA, app.enrolled.session.libraryId, 'app.language')).toBe(
      'es',
    )

    // Direct account switch passing through an empty (null) session must NOT leak Account A's Spanish to Account B.
    app.readiness.library = 'unknown'
    app.account.profile = null
    await app.settle()
    expect(app.library.session).toBeNull()

    app.readiness.library = 'complete'
    await app.switchTo(BOB, [song(2, { title: 'Bob Song' })])
    expect(currentLocale.value).toBe('en')
    expect(document.documentElement.lang).toBe('en')

    // Switching back to Account A restores Account A's persisted Spanish choice.
    app.readiness.library = 'unknown'
    app.account.profile = null
    await app.settle()
    app.readiness.library = 'complete'
    await app.switchBack()
    expect(currentLocale.value).toBe('es')
    expect(document.documentElement.lang).toBe('es')
  })

  it('renders Spanish plural filters, gender-neutral selection count, standalone This device label, and concise SwipeRow labels', async () => {
    localStorage.setItem(APP_LOCALE_STORAGE_KEY, 'es')
    applyAppLocale('es')
    app = await libraryApp(
      [
        song(1, { title: 'Favorita Viva', isFavorite: true }),
        song(2, { title: 'Otra Canción', isFavorite: false }),
        song(3, { title: 'Borrador Nuevo', isDraft: true }),
      ],
      '/library',
      { shell: true },
    )

    // Swipe labels: "Quitar" for favorited row and "Favorita" for non-favorited row.
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    const swipeRight = (el: HTMLElement): void => {
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
      const fire = (type: string, x: number): void => {
        const ev = new EventCtor(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20 })
        Object.defineProperty(ev, 'pointerType', { value: 'touch' })
        Object.defineProperty(ev, 'pointerId', { value: 1 })
        Object.defineProperty(ev, 'isPrimary', { value: true })
        el.dispatchEvent(ev)
      }
      fire('pointerdown', 60)
      fire('pointermove', 130)
      fire('pointermove', 200)
      fire('pointerup', 200)
    }
    const rows = app.wrapper.findAll('[data-testid="song-row"]')
    const favRow = rows.find((row) => row.text().includes('Favorita Viva'))
    const plainRow = rows.find((row) => row.text().includes('Otra Canción'))
    if (favRow === undefined || plainRow === undefined) throw new Error('expected both song rows')
    swipeRight(favRow.get('[data-testid="swipe-foreground"]').element as HTMLElement)
    await app.settle()
    expect(favRow.get('[data-testid="swipe-favorite"]').text()).toContain(
      tEs('library.swipe.unfavoriteLabel'),
    )
    swipeRight(plainRow.get('[data-testid="swipe-foreground"]').element as HTMLElement)
    await app.settle()
    expect(plainRow.get('[data-testid="swipe-favorite"]').text()).toContain(tEs('action.favorite'))

    // Active filter aria-label uses Spanish singular ("Filtros (1 activo)").
    await app.router.push('/library?status=drafts')
    await app.settle()
    expect(app.wrapper.get('[data-testid="filters-trigger"]').attributes('aria-label')).toBe(
      tEs('action.filtersActive.one'),
    )

    // Gender-neutral selection count works naturally on Drafts ("Selección: 1").
    const selectBtn = app.wrapper
      .findAll('button')
      .find((btn) => btn.text().trim() === tEs('library.select'))
    if (selectBtn === undefined) throw new Error('expected Select button')
    await selectBtn.trigger('click')
    await app.settle()
    await app.wrapper.get('[data-testid="song-row"] [role="checkbox"]').trigger('click')
    await app.settle()
    expect(app.wrapper.text()).toContain('Selección: 1')

    // SyncSection renders standalone "Este dispositivo" without duplicating the "Este dispositivo:" prefix.
    app.account.deviceLabel = 'This device'
    await app.router.push('/settings')
    await app.settle()
    expect(app.wrapper.get('[data-testid="sync-device"]').text()).toBe(tEs('sync.thisDevice'))
  })
})
