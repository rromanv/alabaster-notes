import { readdirSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import {
  cacheEntries,
  launch,
  newProfile,
  openSettings,
  removeProfile,
  shellCaches,
  waitForShell,
  workerStates,
} from './support/app.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { StaticServer, substitute } from './support/static-server.ts'

let server: StaticServer
let profile: string

test.beforeEach(async () => {
  server = await StaticServer.start(BUILD_A.dir)
  profile = await newProfile()
})

test.afterEach(async () => {
  await server.stop()
  await removeProfile(profile)
})

/** Deletes one entry (matched by pathname) from the build's shell cache. */
async function evict(page: Page, cacheName: string, pathname: string): Promise<string> {
  return page.evaluate(
    async ({ name, path }) => {
      const cache = await caches.open(name)
      const key = (await cache.keys()).find((request) => new URL(request.url).pathname === path)
      if (key === undefined) throw new Error(`${path} is not cached`)
      await cache.delete(key)
      const url = new URL(key.url)
      return `${url.pathname}${url.search}`
    },
    { name: cacheName, path: pathname },
  )
}

async function installed(page: Page): Promise<string> {
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  const [cache] = await shellCaches(page)
  if (cache === undefined) throw new Error('not installed')
  return cache
}

test('7(a). an evicted shell is restored by navigations, with integrity', async () => {
  const session = await launch(profile)
  const { page } = session
  const cache = await installed(page)
  const evicted = await evict(page, cache, '/')
  expect(await cacheEntries(page, cache)).not.toContain(evicted)

  await page.goto(`${server.origin}/`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  expect(await cacheEntries(page, cache)).toContain(evicted)
  await page.goto(`${server.origin}/setlists`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
  await waitForShell(page, 'verified')
  expect(await session.violations()).toEqual([])
  await session.close()
})

test('7(b). substituted HTML is shown uncached and the app line reads incomplete', async () => {
  const session = await launch(profile)
  const { page } = session
  const cache = await installed(page)
  const before = await cacheEntries(page, cache)
  const evicted = await evict(page, cache, '/')

  // A's index.html with exactly one byte changed fails the integrity check.
  const original = await server.readFile('/')
  const changed = Buffer.from(
    original
      .toString('utf8')
      .replace('<title>Alabaster Notes</title>', '<title>Alabaster notes</title>'),
  )
  expect(changed.length).toBe(original.length)
  expect([...changed].filter((byte, index) => byte !== original[index])).toHaveLength(1)
  server.fault('/', substitute(changed))
  server.fault('/settings', substitute(changed))

  // Both navigations show the network response, byte for byte: the substituted page,
  // never the cached one (PLAN.md §17 A6; PR Council Round 1).
  const root = await page.goto(`${server.origin}/`)
  expect(Buffer.from((await root?.body()) ?? Buffer.alloc(0)).equals(changed)).toBe(true)
  const settings = await page.goto(`${server.origin}/settings`)
  expect(Buffer.from((await settings?.body()) ?? Buffer.alloc(0)).equals(changed)).toBe(true)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  await waitForShell(page, 'incomplete')
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appIncomplete'))

  // Try Again while the network still substitutes the page: nothing unverified is saved.
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await waitForShell(page, 'incomplete')
  // Cache Storage gained nothing.
  expect(await cacheEntries(page, cache)).toEqual(before.filter((entry) => entry !== evicted))
  expect(await shellCaches(page)).toEqual([cache])

  // Once the network serves the real page again, Try Again saves it.
  server.clearFaults()
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await waitForShell(page, 'verified')
  expect(await cacheEntries(page, cache)).toEqual(before)
  expect(await session.violations()).toEqual([])
  await session.close()
})

test('7(c). a tampered asset on a miss is refused and shows the chunk recovery', async () => {
  const session = await launch(profile)
  const { page } = session
  const cache = await installed(page)
  const chunk = readdirSync(`${BUILD_A.dir}/assets`).find((name) =>
    name.startsWith('SetlistsView-'),
  )
  const path = `/assets/${chunk ?? ''}`
  await evict(page, cache, path)
  server.fault(path, substitute('export default {} // tampered'))

  await page.getByRole('link', { name: 'Setlists', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: t('recovery.chunkFailed') }),
  ).toBeVisible()
  expect(await cacheEntries(page, cache)).not.toContain(path)

  // Settings reports the missing file, and Try Again saves it once the network
  // serves the right bytes again, with no reload.
  await openSettings(page)
  await waitForShell(page, 'incomplete')
  server.clearFaults()
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await waitForShell(page, 'verified')
  expect(await cacheEntries(page, cache)).toContain(path)

  // The recovery notice's Reload then brings the screen back.
  await page.getByRole('button', { name: t('action.reload') }).click()
  await page.getByRole('link', { name: 'Setlists', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
  expect(await session.violations()).toEqual([])
  await session.close()
})

test('7(d). after the whole shell cache is evicted, Try Again saves the app again and it opens offline', async () => {
  let session = await launch(profile)
  const { page } = session
  const evicted = await installed(page)
  // Storage pressure (or a person clearing site data) can remove the cache itself
  // while the worker registration survives.
  await page.evaluate((name) => caches.delete(name), evicted)
  expect(await shellCaches(page)).toEqual([])

  await openSettings(page)
  await waitForShell(page, 'incomplete')
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appIncomplete'))
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await waitForShell(page, 'verified')
  const [fresh] = await shellCaches(page)
  expect(fresh).toBeDefined()
  expect(fresh).not.toBe(evicted)
  expect(await session.violations()).toEqual([])
  await session.close()

  // The fresh attempt carries offline launch again, with the server down.
  await server.stop()
  session = await launch(profile, { offline: true })
  await session.page.goto(`${server.origin}/drafts`)
  await expect(session.page.getByRole('heading', { level: 1 })).toHaveText('Drafts')
  await openSettings(session.page)
  await waitForShell(session.page, 'verified')
  await session.close()
})

test('11. mid-deploy with the saved page evicted: Try Again, never a Reload loop', async () => {
  const session = await launch(profile)
  const { page } = session
  await page.goto(`${server.origin}/settings`)
  await waitForShell(page, 'verified')
  const [cache] = await shellCaches(page)
  expect(
    await page.evaluate(async (name) => {
      if (name === undefined) return false
      const opened = await caches.open(name)
      const root = (await opened.keys()).find((key) => new URL(key.url).pathname === '/')
      return root !== undefined && (await opened.delete(root))
    }, cache),
  ).toBe(true)

  // B's page is live, but sw.js is still A's: A cannot repair `/` (B's bytes fail A's
  // integrity), so this window gets B's page through the worker's uncached fallback.
  server.setRoot(BUILD_B.dir)
  server.serveFileFrom('/sw.js', BUILD_A.dir)
  await page.goto(`${server.origin}/settings`)
  await expect(page.getByTestId('app-version')).toContainText(BUILD_B.id)
  await waitForShell(page, 'incomplete')
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appIncomplete'))
  await expect(
    page.getByTestId('app-line').getByRole('button', { name: t('action.reload') }),
  ).toHaveCount(0)

  // Once the deployment settles on A's files again, Try Again repairs the shell.
  server.setRoot(BUILD_A.dir)
  server.serveFileFrom('/sw.js', null)
  await openSettings(page)
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await expect(page.getByTestId('app-shell')).not.toHaveAttribute('data-shell', 'checking')
  // Repaired, but this window still runs B's page under A's worker: only `outdated`
  // is honest here, and Reload lands on the saved build A.
  await waitForShell(page, 'outdated')
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.reload') })
    .click()
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('app-version')).toContainText(BUILD_A.id)
  expect(await session.violations()).toEqual([])
  await session.close()
})

test('12. a forward deployment while the saved page is missing: close and reopen, never a Try Again loop', async () => {
  let session = await launch(profile)
  const { page } = session
  await page.goto(`${server.origin}/settings`)
  await waitForShell(page, 'verified')
  const [cache] = await shellCaches(page)
  expect(
    await page.evaluate(async (name) => {
      if (name === undefined) return false
      const opened = await caches.open(name)
      const root = (await opened.keys()).find((key) => new URL(key.url).pathname === '/')
      return root !== undefined && (await opened.delete(root))
    }, cache),
  ).toBe(true)

  // A normal deployment: every file, sw.js included, is now B's. This window gets B's
  // page through A's uncached fallback, and B installs and waits behind A.
  server.setRoot(BUILD_B.dir)
  await page.goto(`${server.origin}/settings`)
  await expect(page.getByTestId('app-version')).toContainText(BUILD_B.id)
  await expect
    .poll(() => workerStates(page), { timeout: 20_000 })
    .toEqual({ active: 'activated', waiting: 'installed', installing: null })
  await waitForShell(page, 'superseded')
  const line = page.getByTestId('app-line')
  await expect(line).toContainText(t('readiness.appSuperseded'))
  await expect(line).not.toContainText(t('readiness.appIncomplete'))
  await expect(line.getByRole('button')).toHaveCount(0)
  expect(await session.violations()).toEqual([])

  // Closing every window lets the browser activate B (no skipWaiting); B is complete.
  await session.close()
  session = await launch(profile)
  await session.page.goto(`${server.origin}/settings`)
  await waitForShell(session.page, 'verified')
  await expect(session.page.getByTestId('app-version')).toContainText(BUILD_B.id)
  await session.close()

  // And B cold-launches offline.
  await server.stop()
  session = await launch(profile, { offline: true })
  await session.page.goto(`${server.origin}/library`)
  await expect(session.page.getByRole('heading', { level: 1 })).toHaveText('Library')
  await session.close()
})
