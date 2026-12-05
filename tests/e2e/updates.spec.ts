import { readdirSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import {
  cacheEntries,
  checkForUpdate,
  expectNoForbiddenCopy,
  launch,
  newProfile,
  openSettings,
  readMarker,
  removeProfile,
  seedMarker,
  shellCaches,
  waitForShell,
  workerStates,
} from './support/app.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { redirectOnce, StaticServer, substitute } from './support/static-server.ts'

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

const cacheOf = (build: { id: string }) => (name: string) =>
  name.startsWith(`alabaster-shell-${build.id}--`)

/** A lazy chunk that exists only in build B. */
function bOnlyChunk(): string {
  const inA = new Set(readdirSync(`${BUILD_A.dir}/assets`))
  const chunk = readdirSync(`${BUILD_B.dir}/assets`).find(
    (name) => name.startsWith('DraftsView-') && !inA.has(name),
  )
  if (chunk === undefined) throw new Error('No B-only chunk found')
  return `/assets/${chunk}`
}

async function versionLine(page: Page): Promise<string> {
  await openSettings(page)
  return (await page.getByTestId('app-version').textContent()) ?? ''
}

async function installA(page: Page): Promise<string[]> {
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  const caches = await shellCaches(page)
  expect(caches).toHaveLength(1)
  expect(caches.every(cacheOf(BUILD_A))).toBe(true)
  return caches
}

/** Waits until no worker is installing, then reports the registration's workers. */
async function settledWorkers(page: Page) {
  await expect
    .poll(async () => (await workerStates(page)).installing, { timeout: 20_000 })
    .toBeNull()
  return workerStates(page)
}

test('4. an update installs in the background and never disrupts the running window', async () => {
  let session = await launch(profile)
  let { page } = session
  await installA(page)
  await seedMarker(page, 'before-update')
  const settingsBefore = await versionLine(page)
  expect(settingsBefore).toContain(BUILD_A.id)
  const appLine = await page.getByTestId('app-line').textContent()
  await page.evaluate(() => {
    ;(window as unknown as { __windowMarker: string }).__windowMarker = 'still-here'
  })

  server.setRoot(BUILD_B.dir)
  await checkForUpdate(page)
  expect(await settledWorkers(page)).toEqual({
    active: 'activated',
    waiting: 'installed',
    installing: null,
  })
  const caches = await shellCaches(page)
  expect(caches.filter(cacheOf(BUILD_A))).toHaveLength(1)
  expect(caches.filter(cacheOf(BUILD_B))).toHaveLength(1)

  // The page never reloaded and nothing on screen changed.
  expect(
    await page.evaluate(() => (window as unknown as { __windowMarker?: string }).__windowMarker),
  ).toBe('still-here')
  await expect(page.getByTestId('app-line')).toHaveText(appLine ?? '')
  await expect(page.getByTestId('app-version')).toHaveText(settingsBefore)

  // Offline, the page still opens an A route it never visited.
  await server.stop()
  await page.getByRole('link', { name: 'Drafts', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Drafts')
  // A3: the browser is still online and the API answered signed out at launch (§15 C7).
  await expect(page.getByTestId('library-gate').locator('p')).toHaveText(t('enroll.signInToFinish'))
  expect(await session.violations()).toEqual([])
  await session.close()

  // Relaunch: B is active, Settings shows build B, A's cache is gone, data is intact.
  await server.start()
  session = await launch(profile)
  page = session.page
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  expect(await versionLine(page)).toContain(BUILD_B.id)
  const after = await shellCaches(page)
  expect(after).toHaveLength(1)
  expect(after.every(cacheOf(BUILD_B))).toBe(true)
  expect(await readMarker(page)).toEqual({ key: 'e2e-marker', value: 'before-update' })
  expect(await session.violations()).toEqual([])
  await session.close()
})

test.describe('5. failed updates leave the working build untouched', () => {
  async function expectFailedUpdate(arrangeFault: () => void): Promise<void> {
    let session = await launch(profile)
    const { page } = session
    const [cacheA = ''] = await installA(page)
    const entriesBefore = await cacheEntries(page, cacheA)

    server.setRoot(BUILD_B.dir)
    arrangeFault()
    await checkForUpdate(page).catch(() => undefined)
    expect(await settledWorkers(page)).toEqual({
      active: 'activated',
      waiting: null,
      installing: null,
    })
    expect(await shellCaches(page)).toEqual([cacheA])
    expect(await cacheEntries(page, cacheA)).toEqual(entriesBefore)
    await session.close()

    // A still launches offline.
    await server.stop()
    session = await launch(profile, { offline: true })
    await session.page.goto(`${server.origin}/setlists`)
    await expect(session.page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
    await waitForShell(session.page, 'verified')
    expect(await versionLine(session.page)).toContain(BUILD_A.id)
    await session.close()
  }

  test("(a) B's / answered with different HTML fails integrity", async () => {
    await expectFailedUpdate(() => {
      server.fault('/', substitute('<!doctype html><title>Something else</title>'))
    })
    // The install did fetch the substituted shell; nothing else failed first.
    expect(server.log.some((entry) => entry.path === '/' && !entry.navigate)).toBe(true)
  })

  test('(b) a B-only chunk redirected to ?r=1 with identical bytes fails the redirect check', async () => {
    const chunk = bOnlyChunk()
    await expectFailedUpdate(() => {
      server.fault(chunk, redirectOnce())
    })
    // The redirect was followed and the identical bytes were served, so only the
    // redirect check (not integrity) could have rejected the response.
    expect(server.log).toContainEqual(expect.objectContaining({ path: chunk, status: 307 }))
    expect(server.log).toContainEqual(
      expect.objectContaining({ path: `${chunk}?r=1`, status: 200 }),
    )
  })
})

test('6. a failed first install shows the app error, and Try again recovers it', async () => {
  const chunk = readdirSync(`${BUILD_A.dir}/assets`).find((name) => name.startsWith('LibraryGate-'))
  server.fault(`/assets/${chunk ?? ''}`, redirectOnce())
  const session = await launch(profile)
  const { page } = session
  await page.goto(`${server.origin}/settings`)
  await waitForShell(page, 'error')
  expect(server.log).toContainEqual(
    expect.objectContaining({ path: `/assets/${chunk ?? ''}`, status: 307 }),
  )
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appError'))
  expect(await workerStates(page)).toEqual({ active: null, waiting: null, installing: null })
  expect(await shellCaches(page)).toEqual([])
  await page.evaluate(() => {
    ;(window as unknown as { __windowMarker: string }).__windowMarker = 'no-reload'
  })

  server.clearFaults()
  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('app-line')).toHaveText(t('readiness.appSaved'))
  expect(
    await page.evaluate(() => (window as unknown as { __windowMarker?: string }).__windowMarker),
  ).toBe('no-reload')
  await expectNoForbiddenCopy(page, true)
  expect(await session.violations()).toEqual([])
  await session.close()
})

test('8. a page loaded outside the worker reports outdated, and Reload returns to the saved build', async () => {
  const session = await launch(profile)
  const { page, context } = session
  await installA(page)
  await openSettings(page)

  // Mid-deploy: B's page and assets are live, but sw.js is still A's.
  server.setRoot(BUILD_B.dir)
  server.serveFileFrom('/sw.js', BUILD_A.dir)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Page.reload', { ignoreCache: true })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()
  await waitForShell(page, 'outdated')
  await expect(page.getByTestId('app-version')).toContainText(BUILD_B.id)
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appOutdated'))
  expect(await workerStates(page)).toEqual({ active: 'activated', waiting: null, installing: null })

  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.reload') })
    .click()
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('app-version')).toContainText(BUILD_A.id)
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
  expect(await session.violations()).toEqual([])
  await session.close()
})
