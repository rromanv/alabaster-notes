import { onScopeDispose, ref, watch, type Ref } from 'vue'

import { observe, type Observer } from '@/db/library/live'
import { readStoredPreference, writePreference, type AppTheme } from '@/db/library/preferences'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

export const APP_THEME_STORAGE_KEY = 'alabaster:theme'

const LIGHT_THEME_COLOR = '#FCF8F3'
const DARK_THEME_COLOR = '#141210'
const LIGHT_ICON_HREF = '/icon-light.svg'
const DARK_ICON_HREF = '/icon-dark.svg'

function parseAppTheme(raw: unknown): AppTheme {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system'
}

export function readCachedAppTheme(): AppTheme {
  try {
    return parseAppTheme(window.localStorage.getItem(APP_THEME_STORAGE_KEY))
  } catch {
    return 'system'
  }
}

export function writeCachedAppTheme(theme: AppTheme): void {
  try {
    if (theme === 'system') window.localStorage.removeItem(APP_THEME_STORAGE_KEY)
    else window.localStorage.setItem(APP_THEME_STORAGE_KEY, theme)
  } catch {
    // Private browsing or blocked storage: DOM theme still applies for this session.
  }
}

function updateThemeColorMeta(theme: AppTheme): void {
  if (typeof document === 'undefined') return
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
  if (metas.length === 0) return
  if (theme === 'system') {
    const [lightMeta, darkMeta] = metas
    if (lightMeta !== undefined) {
      lightMeta.content = LIGHT_THEME_COLOR
      lightMeta.media = '(prefers-color-scheme: light)'
    }
    if (darkMeta !== undefined) {
      darkMeta.content = DARK_THEME_COLOR
      darkMeta.media = '(prefers-color-scheme: dark)'
    }
    return
  }
  const color = theme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR
  for (const meta of metas) {
    meta.content = color
    meta.removeAttribute('media')
  }
}

function updateThemeIconLinks(theme: AppTheme): void {
  if (typeof document === 'undefined') return
  const lightLink = document.querySelector<HTMLLinkElement>(
    'link[rel="icon"][data-theme-icon="light"]',
  )
  const darkLink = document.querySelector<HTMLLinkElement>(
    'link[rel="icon"][data-theme-icon="dark"]',
  )
  if (lightLink === null && darkLink === null) return
  if (theme === 'system') {
    if (lightLink !== null) {
      lightLink.setAttribute('href', LIGHT_ICON_HREF)
      lightLink.media = '(prefers-color-scheme: light)'
    }
    if (darkLink !== null) {
      darkLink.setAttribute('href', DARK_ICON_HREF)
      darkLink.media = '(prefers-color-scheme: dark)'
    }
    return
  }
  const href = theme === 'dark' ? DARK_ICON_HREF : LIGHT_ICON_HREF
  for (const link of [lightLink, darkLink]) {
    if (link === null) continue
    link.setAttribute('href', href)
    link.removeAttribute('media')
  }
}

export function applyAppTheme(theme: AppTheme): void {
  if (typeof document === 'undefined') return
  if (theme === 'system') {
    delete document.documentElement.dataset.theme
  } else {
    document.documentElement.dataset.theme = theme
  }
  updateThemeColorMeta(theme)
  updateThemeIconLinks(theme)
}

const currentTheme = ref<AppTheme>('system')
const inFlightByLibrary = new Map<string, number>()
const writeChains = new Map<string, Promise<void>>()

function adjustInFlight(libraryId: string, delta: 1 | -1): void {
  const next = (inFlightByLibrary.get(libraryId) ?? 0) + delta
  if (next <= 0) inFlightByLibrary.delete(libraryId)
  else inFlightByLibrary.set(libraryId, next)
}

export function initAppTheme(): AppTheme {
  const initial = readCachedAppTheme()
  currentTheme.value = initial
  applyAppTheme(initial)
  return initial
}

/**
 * Mounted once in `AppShell` to observe the active songbook's `app.theme` preference without
 * clobbering a signed-out cached value before Dexie finishes reading or when no row exists yet.
 */
export function useAppThemeSync(): void {
  const library = useLibraryStore()
  let observer: Observer | null = null

  const start = (): void => {
    observer?.stop()
    observer = null
    const access = library.access()
    const session = library.session
    if (access === null || session === null) {
      const cached = readCachedAppTheme()
      currentTheme.value = cached
      applyAppTheme(cached)
      return
    }
    const { libraryId } = session
    observer = observe(
      () => access.library(),
      (db) => readStoredPreference(db, libraryId, 'app.theme'),
      (stored) => {
        if ((inFlightByLibrary.get(libraryId) ?? 0) > 0) return
        const resolved = stored ?? readCachedAppTheme()
        currentTheme.value = resolved
        applyAppTheme(resolved)
        writeCachedAppTheme(resolved)
      },
      () => undefined,
    )
  }

  watch(() => library.session, start, { immediate: true })
  onScopeDispose(() => {
    observer?.stop()
    observer = null
  })
}

/** Reactive app-wide theme control usable on both signed-out and enrolled Settings screens. */
export function useAppTheme(): {
  value: Ref<AppTheme>
  set: (next: AppTheme) => Promise<void>
} {
  const library = useLibraryStore()
  const readiness = useReadinessStore()

  async function set(next: AppTheme): Promise<void> {
    if (readiness.resuming) return
    currentTheme.value = next
    applyAppTheme(next)
    writeCachedAppTheme(next)
    const access = library.access()
    const session = library.session
    if (access === null || session === null) return
    const { libraryId } = session
    adjustInFlight(libraryId, 1)
    const previous = writeChains.get(libraryId) ?? Promise.resolve()
    const current = previous
      .catch(() => undefined)
      .then(async () => {
        await writePreference(access, session, 'app.theme', next)
      })
      .finally(() => {
        adjustInFlight(libraryId, -1)
        if (writeChains.get(libraryId) === current) writeChains.delete(libraryId)
      })
    writeChains.set(libraryId, current)
    await current
  }

  return { value: currentTheme, set }
}
