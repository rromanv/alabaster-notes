import { expect, test } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import {
  expectNoForbiddenCopy,
  launch,
  newProfile,
  openSettings,
  readMarker,
  removeProfile,
  seedMarker,
  shellCaches,
  waitForShell,
} from './support/app.ts'
import { BUILD_A } from './support/builds.ts'
import { SIGNED_OUT_API, StaticServer } from './support/static-server.ts'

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

async function expectReadinessCopy(
  page: import('@playwright/test').Page,
  online: boolean,
): Promise<void> {
  // A3: online, the app asked `/api/me` and the static server answered signed out (§15 C7).
  const songbook = online ? t('enroll.signInToFinish') : t('readiness.notOnDevice')
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByTestId('library-gate').locator('p')).toHaveText(songbook)
  await openSettings(page)
  await expect(page.getByTestId('songbook-line').locator('p')).toHaveText(songbook)
  await expect(page.getByTestId('app-line')).toHaveText(t('readiness.appSaved'))
  await expectNoForbiddenCopy(page, online)
}

test('1. offline cold launch: deep links, every destination and reload work with the server down', async () => {
  let session = await launch(profile)
  await session.page.goto(`${server.origin}/library`)
  await waitForShell(session.page, 'verified')
  await expectReadinessCopy(session.page, true)
  expect(await shellCaches(session.page)).toHaveLength(1)
  expect(session.failedRequests).toEqual([])
  await session.close()

  await server.stop()
  session = await launch(profile, { offline: true })
  const { page } = session
  // A deep link that was never visited.
  await page.goto(`${server.origin}/setlists`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('library-gate')).toHaveText(t('readiness.notOnDevice'))

  for (const [name, heading] of [
    ['Library', 'Library'],
    ['Drafts', 'Drafts'],
    ['Setlists', 'Setlists'],
    ['Settings', 'Settings'],
  ] as const) {
    await page.getByRole('link', { name, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading)
  }
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  await waitForShell(page, 'verified')
  await page.goto(`${server.origin}/no/such/page`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('notFound.title'))

  await expectReadinessCopy(page, false)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  expect(await session.violations()).toEqual([])
  expect(session.failedRequests).toEqual([])
  await session.close()
})

test('2. reserved paths always reach the network, and are never answered with the shell', async () => {
  const session = await launch(profile)
  const { page } = session
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

  const paths = ['/api', '/api?x=1', '/api/x', '/cdn-cgi/x']
  for (const path of paths) {
    const body = await page.evaluate(async (target) => (await fetch(target)).text(), path)
    expect(body).toBe(path.startsWith('/api') ? SIGNED_OUT_API : '{"fixture":"reserved"}')
  }
  await page.goto(`${server.origin}/api/x?nav=1`)
  await expect(page.locator('body')).toHaveText(SIGNED_OUT_API)
  // The app's own launch-time `GET /api/me` calls are reserved requests too (A3), counted apart.
  const reserved = server.reservedRequests().map((entry) => entry.path)
  expect(reserved.filter((path) => path !== '/api/me')).toEqual([...paths, '/api/x?nav=1'])
  expect(reserved.filter((path) => path === '/api/me').length).toBeGreaterThan(0)

  // Offline (server down): reserved paths fail with a network error, never the shell.
  await page.goto(`${server.origin}/library`)
  await waitForShell(page, 'verified')
  await server.stop()
  for (const path of paths) {
    const outcome = await page.evaluate(async (target) => {
      try {
        await fetch(target)
        return 'answered'
      } catch (error) {
        return error instanceof TypeError ? 'network-error' : 'other'
      }
    }, path)
    expect(outcome).toBe('network-error')
  }
  await expect(page.goto(`${server.origin}/api/x`)).rejects.toThrow(/net::ERR_/)
  await session.close()
})

test('3. IndexedDB records survive a relaunch', async () => {
  let session = await launch(profile)
  await session.page.goto(`${server.origin}/library`)
  await waitForShell(session.page, 'verified')
  await seedMarker(session.page, 'kept-1')
  await session.close()

  await server.stop()
  session = await launch(profile, { offline: true })
  await session.page.goto(`${server.origin}/drafts`)
  expect(await readMarker(session.page)).toEqual({ key: 'e2e-marker', value: 'kept-1' })
  await expect(session.page.getByTestId('library-gate')).toHaveText(t('readiness.notOnDevice'))
  await session.close()
})
