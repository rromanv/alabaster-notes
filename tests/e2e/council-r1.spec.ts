import { expect, test } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import {
  checkForUpdate,
  launch,
  newProfile,
  openSettings,
  removeProfile,
  shellCaches,
  waitForShell,
  workerStates,
} from './support/app.ts'
import { BUILD_A, BUILD_B, BUILD_C } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'

/**
 * PR Council Round 1 (Sol) scenarios, in Chromium: activation order, pages loaded
 * outside the worker, and Reload offered only into a launchable shell.
 */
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

test('9. B activating keeps C installing, though C’s BUILD_ID sorts lower in the same second', async () => {
  let session = await launch(profile)
  const { page, context } = session
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  // A second window keeps the registration reachable after the A page closes. A hard
  // reload leaves it uncontrolled, so it never holds A's worker active.
  const inspect = await context.newPage()
  await inspect.goto(`${server.origin}/robots.txt`)
  const cdp = await context.newCDPSession(inspect)
  await cdp.send('Page.reload', { ignoreCache: true })
  await expect(inspect.locator('body')).toContainText('User-agent')
  expect(await inspect.evaluate(() => navigator.serviceWorker.controller)).toBeNull()

  server.setRoot(BUILD_B.dir)
  await checkForUpdate(page)
  await expect
    .poll(() => workerStates(page), { timeout: 20_000 })
    .toEqual({ active: 'activated', waiting: 'installed', installing: null })

  // C's install pauses at its first fetch, so B activates while C is installing.
  server.setRoot(BUILD_C.dir)
  let arrive = (): void => undefined
  const arrived = new Promise<undefined>((resolve) => {
    arrive = () => {
      resolve(undefined)
    }
  })
  let release = (): void => undefined
  const released = new Promise<undefined>((resolve) => {
    release = () => {
      resolve(undefined)
    }
  })
  server.fault('/', async () => {
    arrive()
    await released
    return false
  })
  await checkForUpdate(page)
  await arrived
  const staging = (await shellCaches(page)).find((name) =>
    name.startsWith(`alabaster-shell-${BUILD_C.id}--`),
  )
  expect(staging).toBeDefined()

  await page.close() // A no longer controls a window: B activates.
  await expect
    .poll(() => workerStates(inspect), { timeout: 20_000 })
    .toEqual({ active: 'activated', waiting: null, installing: 'installing' })
  await expect
    .poll(async () => (await shellCaches(inspect)).some((name) => name.includes(BUILD_A.id)))
    .toBe(false)
  expect(await shellCaches(inspect)).toContain(staging)

  release()
  server.clearFaults()
  await expect
    .poll(() => workerStates(inspect), { timeout: 20_000 })
    .toEqual({ active: 'activated', waiting: 'installed', installing: null })
  expect(await shellCaches(inspect)).toContain(staging)
  await session.close()

  // C becomes active at the next launch, then cold-launches offline.
  session = await launch(profile)
  await session.page.goto(`${server.origin}/settings`)
  await waitForShell(session.page, 'verified')
  await expect(session.page.getByTestId('app-version')).toContainText(BUILD_C.id)
  await session.close()
  await server.stop()
  session = await launch(profile, { offline: true })
  await session.page.goto(`${server.origin}/settings`)
  await expect(session.page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  await expect(session.page.getByTestId('app-version')).toContainText(BUILD_C.id)
  await session.close()
})

test('10. a same-build page loaded outside the worker is detached, and Reload restores offline use', async () => {
  const session = await launch(profile)
  const { page, context } = session
  await page.goto(`${server.origin}/settings`)
  await waitForShell(page, 'verified')

  // A hard reload bypasses the worker: this window is not controlled.
  const cdp = await context.newCDPSession(page)
  await cdp.send('Page.reload', { ignoreCache: true })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()
  await waitForShell(page, 'detached')
  await expect(page.getByTestId('app-line')).toContainText(t('readiness.appDetached'))
  await expect(page.getByTestId('app-line')).not.toContainText(t('readiness.appSaved'))

  await page
    .getByTestId('app-line')
    .getByRole('button', { name: t('action.reload') })
    .click()
  await waitForShell(page, 'verified')
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

  // Controlled again: a screen it never opened loads with the server down.
  await server.stop()
  await page.getByRole('link', { name: 'Setlists', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
  expect(await session.violations()).toEqual([])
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
  // is honest here (PR Council R2), and Reload lands on the saved build A.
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
