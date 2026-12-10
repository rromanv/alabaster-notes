import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { chromium, expect, webkit, type BrowserContext, type Page } from '@playwright/test'

import { format, t } from '../../../src/client/copy/en.ts'

/**
 * The browser engine: Chromium, or WebKit when `E2E_BROWSER=webkit` (B3 PLAN.md §18 AM14). CI
 * runs the B3 specs tagged `@webkit` again on WebKit; this host can't install it.
 */
export const ENGINE = process.env.E2E_BROWSER === 'webkit' ? 'webkit' : 'chromium'

/**
 * Persistent browser profiles stand in for app relaunches (PLAN.md §12 E2E).
 * Every page records CSP violations from the first byte, through an init script
 * that CSP cannot block.
 */
const CSP_COLLECTOR = `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push(event.violatedDirective + ' ' + event.blockedURI);
  });
`

export interface LaunchOptions {
  readonly offline?: boolean
  readonly colorScheme?: 'light' | 'dark'
  readonly viewport?: { readonly width: number; readonly height: number }
  readonly touch?: boolean
}

export interface AppSession {
  readonly context: BrowserContext
  readonly page: Page
  /** Failed requests, as "url errorText". */
  readonly failedRequests: string[]
  violations(): Promise<string[]>
  close(): Promise<void>
}

const openContextsByProfile = new Map<string, Set<BrowserContext>>()

export async function newProfile(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'alabaster-e2e-'))
}

export async function removeProfile(profile: string): Promise<void> {
  const open = openContextsByProfile.get(profile)
  if (open !== undefined) {
    openContextsByProfile.delete(profile)
    await Promise.all([...open].map((ctx) => ctx.close().catch(() => undefined)))
  }
  await rm(profile, { recursive: true, force: true })
}

export async function launch(profile: string, options: LaunchOptions = {}): Promise<AppSession> {
  const browser = ENGINE === 'webkit' ? webkit : chromium
  const context = await browser.launchPersistentContext(profile, {
    offline: options.offline ?? false,
    colorScheme: options.colorScheme ?? 'light',
    viewport: options.viewport ?? { width: 1280, height: 800 },
    hasTouch: options.touch ?? false,
    isMobile: options.touch ?? false,
  })
  let tracked = openContextsByProfile.get(profile)
  if (tracked === undefined) {
    tracked = new Set()
    openContextsByProfile.set(profile, tracked)
  }
  tracked.add(context)
  await context.addInitScript({ content: CSP_COLLECTOR })
  const page = context.pages()[0] ?? (await context.newPage())
  const failedRequests: string[] = []
  page.on('requestfailed', (request) => {
    failedRequests.push(`${request.url()} ${request.failure()?.errorText ?? ''}`)
  })
  return {
    context,
    page,
    failedRequests,
    violations: () =>
      page.evaluate(
        () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
      ),
    close: async () => {
      tracked.delete(context)
      await context.close()
    },
  }
}

const shell = (page: Page) => page.getByTestId('app-shell')

export async function waitForShell(page: Page, state: string): Promise<void> {
  await expect(shell(page)).toHaveAttribute('data-shell', state, { timeout: 30_000 })
}

async function waitForDatabase(page: Page): Promise<void> {
  await expect(shell(page)).toHaveAttribute('data-database', 'open')
}

export async function shellCaches(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await caches.keys()).filter((name) => name.startsWith('alabaster-shell-')).sort(),
  )
}

/** Cache URLs (pathname + search) in one cache, sorted. */
export async function cacheEntries(page: Page, name: string): Promise<string[]> {
  return page.evaluate(async (cacheName) => {
    const cache = await caches.open(cacheName)
    return (await cache.keys())
      .map((request) => {
        const url = new URL(request.url)
        return `${url.pathname}${url.search}`
      })
      .sort()
  }, name)
}

export interface WorkerStates {
  readonly active: string | null
  readonly waiting: string | null
  readonly installing: string | null
}

export async function workerStates(page: Page): Promise<WorkerStates> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    return {
      active: registration?.active?.state ?? null,
      waiting: registration?.waiting?.state ?? null,
      installing: registration?.installing?.state ?? null,
    }
  })
}

export async function checkForUpdate(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    await registration?.update()
  })
}

/** Writes a marker record through a raw IndexedDB connection (never opened at a new version). */
export async function seedMarker(page: Page, value: string): Promise<void> {
  await waitForDatabase(page)
  await page.evaluate(
    (marker) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('alabaster-device')
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('deviceState', 'readwrite')
          tx.objectStore('deviceState').put({ key: 'e2e-marker', value: marker })
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => {
            reject(tx.error ?? new Error('seed failed'))
          }
        }
        request.onerror = () => {
          reject(request.error ?? new Error('open failed'))
        }
      }),
    value,
  )
}

export async function readMarker(page: Page): Promise<unknown> {
  await waitForDatabase(page)
  const read = await readDatabase(page, 'alabaster-device', {
    store: 'deviceState',
    key: 'e2e-marker',
  })
  return read?.record
}

export interface DatabaseRead {
  /** Every store's record count. */
  readonly counts: Record<string, number>
  /** The record asked for, or undefined. */
  readonly record: unknown
}

/**
 * Reads a database through a raw IndexedDB connection (never opened at a new version): every
 * store's count, and one record when asked. Null when the database doesn't exist.
 */
export async function readDatabase(
  page: Page,
  name: string,
  get?: { readonly store: string; readonly key: string },
): Promise<DatabaseRead | null> {
  return page.evaluate(
    async ([database, wanted]) => {
      const names = (await indexedDB.databases()).map((info) => info.name)
      if (!names.includes(database)) return null
      return new Promise<DatabaseRead>((resolve, reject) => {
        const request = indexedDB.open(database)
        request.onsuccess = () => {
          const db = request.result
          const stores = [...db.objectStoreNames]
          const tx = db.transaction(stores)
          const counts: Record<string, number> = {}
          let record: unknown
          for (const store of stores) {
            const count = tx.objectStore(store).count()
            count.onsuccess = () => {
              counts[store] = count.result
            }
          }
          if (wanted !== null) {
            const one = tx.objectStore(wanted.store).get(wanted.key)
            one.onsuccess = () => {
              record = one.result
            }
          }
          tx.oncomplete = () => {
            db.close()
            resolve({ counts, record })
          }
          tx.onerror = () => {
            reject(tx.error ?? new Error('read failed'))
          }
        }
        request.onerror = () => {
          reject(request.error ?? new Error('open failed'))
        }
      })
    },
    [name, get ?? null] as const,
  )
}

/** alice's songs in tests/fixtures/d1/seed-content.sql. */
export const ALICE_SONGS = 150

/** Opens Library and waits until alice's whole songbook is enrolled and on screen. */
export async function enrollAlice(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
    { timeout: 30_000 },
  )
}

/** A1 never shows "Ready offline." and never tells anyone online to connect. */
export async function expectNoForbiddenCopy(page: Page, online: boolean): Promise<void> {
  const text = await page.locator('body').innerText()
  expect(text).not.toContain(t('readiness.readyOffline.title'))
  if (online) expect(text).not.toContain(t('readiness.incompleteSetup'))
}

export async function openSettings(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
}

/** Reads the `src` of the entry script in a build's index.html. */
export function entryScript(indexHtml: string): string {
  const match = /<script\b[^>]*type="module"[^>]*src="([^"]+)"/.exec(indexHtml)
  if (match?.[1] === undefined) throw new Error('No entry script in index.html')
  return match[1]
}

/**
 * Holds a database back the way a slow device would: a second connection keeps a readwrite
 * transaction over every store busy, so the app's reads and writes queue behind it until
 * `release` runs. Nothing in the app is changed or stubbed (MR A20).
 */
export async function holdDatabase(page: Page, name: string): Promise<() => Promise<void>> {
  await page.evaluate(
    (dbName) =>
      new Promise<void>((resolve, reject) => {
        const opened = indexedDB.open(dbName)
        opened.onerror = () => {
          reject(opened.error ?? new Error('open failed'))
        }
        opened.onsuccess = () => {
          const db = opened.result
          const stores = [...db.objectStoreNames]
          const tx = db.transaction(stores, 'readwrite')
          const first = stores[0]
          if (first === undefined) {
            reject(new Error('no stores to hold'))
            return
          }
          const store = tx.objectStore(first)
          const held = window as unknown as {
            __holdRelease?: () => void
            __holdDone?: Promise<void>
          }
          let released = false
          held.__holdRelease = () => {
            released = true
          }
          held.__holdDone = new Promise<void>((done) => {
            tx.oncomplete = () => {
              db.close()
              done()
            }
          })
          const spin = () => {
            if (!released) store.count().onsuccess = spin
          }
          spin()
          resolve()
        }
      }),
    name,
  )
  return () =>
    page.evaluate(async () => {
      const held = window as unknown as { __holdRelease?: () => void; __holdDone?: Promise<void> }
      held.__holdRelease?.()
      await held.__holdDone
    })
}
