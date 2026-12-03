import { expect, test } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import {
  launch,
  newProfile,
  removeProfile,
  shellCaches,
  waitForShell,
  workerStates,
} from './support/app.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'

/**
 * PR Council Round 2 (Sol) scenario, in Chromium: the saved app is missing a file
 * when a normal deployment moves forward. A cannot repair itself from B's files, and
 * B cannot take over while A's window is open, so Try Again would loop.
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
