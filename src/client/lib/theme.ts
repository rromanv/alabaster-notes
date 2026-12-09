import { onScopeDispose, ref, watch, type Ref } from 'vue'

import { observe, type Observer } from '@/db/library/live'
import { readPreference, writePreference, type AppTheme } from '@/db/library/preferences'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

export const APP_THEME_STORAGE_KEY = 'alabaster:theme'

const LIGHT_THEME_COLOR = '#FCF8F3'
const DARK_THEME_COLOR = '#141210'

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

export function applyAppTheme(theme: AppTheme): void {
  if (typeof document === 'undefined') return
  if (theme === 'system') {
    delete document.documentElement.dataset.theme
  } else {
    document.documentElement.dataset.theme = theme
  }
  updateThemeColorMeta(theme)
}

const currentTheme = ref<AppTheme>('system')
let inFlightWrites = 0

export function initAppTheme(): AppTheme {
  const initial = readCachedAppTheme()
  currentTheme.value = initial
  applyAppTheme(initial)
  return initial
}

/**
 * Mounted once in `AppShell` to observe the active songbook's `app.theme` preference without
 * clobbering the pre-mount cached value before Dexie finishes reading.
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
    observer = observe(
      () => access.library(),
      (db) => readPreference(db, session.libraryId, 'app.theme'),
      (stored) => {
        if (inFlightWrites > 0) return
        currentTheme.value = stored
        applyAppTheme(stored)
        writeCachedAppTheme(stored)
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
    inFlightWrites += 1
    try {
      await writePreference(access, session, 'app.theme', next)
    } finally {
      inFlightWrites -= 1
    }
  }

  return { value: currentTheme, set }
}
