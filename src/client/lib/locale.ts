import { onScopeDispose, watch, type Ref } from 'vue'

import { currentLocale, isAppLocale, setActiveLocale, type AppLocale } from '@/copy'
import { observe, type Observer } from '@/db/library/live'
import {
  PREFERENCE_DEFAULTS,
  readStoredPreference,
  writePreference,
} from '@/db/library/preferences'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

export const APP_LOCALE_STORAGE_KEY = 'alabaster:locale'
export const APP_LOCALE_OWNER_STORAGE_KEY = 'alabaster:locale-owner'

export function readCachedAppLocale(): AppLocale {
  try {
    const raw = window.localStorage.getItem(APP_LOCALE_STORAGE_KEY)
    return isAppLocale(raw) ? raw : 'en'
  } catch {
    return 'en'
  }
}

export function readCachedAppLocaleOwner(): string | null {
  try {
    const raw = window.localStorage.getItem(APP_LOCALE_OWNER_STORAGE_KEY)
    return raw !== null && raw !== '' ? raw : null
  } catch {
    return null
  }
}

export function writeCachedAppLocale(locale: AppLocale, ownerLibraryId: string | null): void {
  try {
    if (locale === 'en') window.localStorage.removeItem(APP_LOCALE_STORAGE_KEY)
    else window.localStorage.setItem(APP_LOCALE_STORAGE_KEY, locale)
    if (ownerLibraryId === null) window.localStorage.removeItem(APP_LOCALE_OWNER_STORAGE_KEY)
    else window.localStorage.setItem(APP_LOCALE_OWNER_STORAGE_KEY, ownerLibraryId)
  } catch {
    // Private browsing or blocked storage: runtime locale still applies for this session.
  }
}

export function applyAppLocale(locale: AppLocale): void {
  setActiveLocale(locale)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale
  }
}

const inFlightByLibrary = new Map<string, number>()
const writeChains = new Map<string, Promise<void>>()

function adjustInFlight(libraryId: string, delta: 1 | -1): void {
  const next = (inFlightByLibrary.get(libraryId) ?? 0) + delta
  if (next <= 0) inFlightByLibrary.delete(libraryId)
  else inFlightByLibrary.set(libraryId, next)
}

function enqueueLibraryLocaleWrite(
  access: NonNullable<ReturnType<ReturnType<typeof useLibraryStore>['access']>>,
  session: NonNullable<ReturnType<typeof useLibraryStore>['session']>,
  next: AppLocale,
): Promise<void> {
  const { libraryId } = session
  adjustInFlight(libraryId, 1)
  const previous = writeChains.get(libraryId) ?? Promise.resolve()
  const current = previous
    .catch(() => undefined)
    .then(async () => {
      await writePreference(access, session, 'app.language', next)
    })
    .finally(() => {
      adjustInFlight(libraryId, -1)
      if (writeChains.get(libraryId) === current) writeChains.delete(libraryId)
    })
  writeChains.set(libraryId, current)
  return current
}

export function initAppLocale(): AppLocale {
  const initial = readCachedAppLocale()
  applyAppLocale(initial)
  return initial
}

/**
 * Mounted once in `AppShell` to observe the active songbook's `app.language` preference.
 * Preserves a signed-out choice on first enrollment (persisting it into that library's Dexie
 * preferences table) while isolating distinct enrolled libraries across account switches (`AUTH-10`).
 */
export function useAppLocaleSync(): void {
  const library = useLibraryStore()
  const readiness = useReadinessStore()
  let observer: Observer | null = null
  let lastEnrolledLibraryId: string | null = null

  const start = (): void => {
    observer?.stop()
    observer = null
    const access = library.access()
    const session = library.session
    if (access === null || session === null) {
      const cached = readCachedAppLocale()
      applyAppLocale(cached)
      return
    }
    const { libraryId } = session
    const switchedFromAnotherLibrary =
      lastEnrolledLibraryId !== null && lastEnrolledLibraryId !== libraryId
    lastEnrolledLibraryId = libraryId
    let adoptedSignedOutChoice = false

    observer = observe(
      () => access.library(),
      (db) => readStoredPreference(db, libraryId, 'app.language'),
      (stored) => {
        if ((inFlightByLibrary.get(libraryId) ?? 0) > 0) return
        if (stored !== null) {
          applyAppLocale(stored)
          writeCachedAppLocale(stored, libraryId)
          return
        }
        const cachedOwner = readCachedAppLocaleOwner()
        const ownedByAnotherLibrary =
          switchedFromAnotherLibrary || (cachedOwner !== null && cachedOwner !== libraryId)
        const resolved = ownedByAnotherLibrary
          ? PREFERENCE_DEFAULTS['app.language']
          : readCachedAppLocale()
        applyAppLocale(resolved)
        writeCachedAppLocale(resolved, libraryId)
        if (
          !ownedByAnotherLibrary &&
          resolved !== PREFERENCE_DEFAULTS['app.language'] &&
          !adoptedSignedOutChoice &&
          !readiness.resuming
        ) {
          adoptedSignedOutChoice = true
          void enqueueLibraryLocaleWrite(access, session, resolved)
        }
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

/** Reactive app-wide language control usable on both signed-out and enrolled Settings screens. */
export function useAppLocale(): {
  value: Ref<AppLocale>
  set: (next: AppLocale) => Promise<void>
} {
  const library = useLibraryStore()
  const readiness = useReadinessStore()

  async function set(next: AppLocale): Promise<void> {
    if (readiness.resuming) return
    const access = library.access()
    const session = library.session
    applyAppLocale(next)
    writeCachedAppLocale(next, session?.libraryId ?? null)
    if (access === null || session === null) return
    await enqueueLibraryLocaleWrite(access, session, next)
  }

  return { value: currentLocale, set }
}
