import { readdirSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import {
  AccessProxy,
  BLOCK,
  envelopeResponse,
  HTML_PAGE,
  isApi,
  isLaterSnapshotPage,
  isSnapshot,
  OUTAGE,
  SIGNED_OUT,
  signedIn,
  type Mode,
} from './support/access-proxy.ts'
import {
  launch,
  newProfile,
  openSettings,
  removeProfile,
  waitForShell,
  type AppSession,
} from './support/app.ts'
import { BUILD_A } from './support/builds.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { auditCaches } from './support/cache-audit.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * Enrollment and offline bootstrap (A3 PLAN.md §9.4, §15 C1, C3, C4, C6): build A served by a
 * real `wrangler dev` with local mock auth, behind a stand-in for Cloudflare Access. The app
 * never sends an identity header; the simulator adds it, as Access adds its own.
 */
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const BOB_LIBRARY = '20000000-0000-4000-8000-000000000002'
/** alice's live content in seed-content.sql. */
const ALICE = { songs: 150, drafts: 20, setlists: 3, items: 321 }

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'a3-enrollment',
    env: 'production',
    assets: BUILD_A.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
    seeds: ['tests/fixtures/d1/seed-content.sql'],
  })
  proxy = await AccessProxy.start(dev.origin)
})

test.afterAll(async () => {
  await proxy.stop()
  await dev.stop()
})

test.beforeEach(async () => {
  proxy.mode = signedIn('alice')
  proxy.overrides = []
  proxy.faults = []
  proxy.log.length = 0
  profile = await newProfile()
})

test.afterEach(async () => {
  await session?.close()
  session = undefined
  await removeProfile(profile)
})

async function open(options: { offline?: boolean } = {}): Promise<AppSession> {
  await session?.close()
  session = await launch(profile, options)
  return session
}

const gateLine = (page: Page) => page.getByTestId('library-gate').locator('p').first()

/** Store counts of a library database, read raw (never opened at a new version), or null. */
async function libraryStores(
  page: Page,
  libraryId: string,
): Promise<Record<string, number> | null> {
  return page.evaluate(async (name) => {
    const names = (await indexedDB.databases()).map((info) => info.name)
    if (!names.includes(name)) return null
    return new Promise<Record<string, number>>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onsuccess = () => {
        const db = request.result
        const stores = [...db.objectStoreNames]
        const tx = db.transaction(stores)
        const counts: Record<string, number> = {}
        for (const store of stores) {
          const count = tx.objectStore(store).count()
          count.onsuccess = () => {
            counts[store] = count.result
          }
        }
        tx.oncomplete = () => {
          db.close()
          resolve(counts)
        }
        tx.onerror = () => {
          reject(tx.error ?? new Error('count failed'))
        }
      }
      request.onerror = () => {
        reject(request.error ?? new Error('open failed'))
      }
    })
  }, `alabaster-library-${libraryId}`)
}

async function firstSongTitle(page: Page, libraryId: string, id: string): Promise<string | null> {
  return page.evaluate(
    async ([name, key]) =>
      new Promise<string | null>((resolve) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => {
          const db = request.result
          const get = db.transaction('songs').objectStore('songs').get(key)
          get.onsuccess = () => {
            db.close()
            resolve((get.result as { title?: string } | undefined)?.title ?? null)
          }
        }
        request.onerror = () => {
          resolve(null)
        }
      }),
    [`alabaster-library-${libraryId}`, id] as const,
  )
}

async function enrollAlice(page: Page): Promise<void> {
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
    { timeout: 30_000 },
  )
}

async function expectReadyOffline(page: Page): Promise<void> {
  await openSettings(page)
  await expect(page.getByTestId('overall-line')).toContainText(t('readiness.readyOffline.title'))
}

/** A service-worker update check that may fail (signed out); it must never break the app. */
async function tryUpdate(page: Page): Promise<string> {
  return page.evaluate(async () => {
    try {
      await (await navigator.serviceWorker.getRegistration())?.update()
      return 'updated'
    } catch {
      return 'failed'
    }
  })
}

test('E1. enrollment: progress, saved counts, Ready offline, one device, the whole snapshot', async () => {
  const { page } = await open()
  proxy.hold(isLaterSnapshotPage)
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('readiness.downloading'))
  await expect(page.getByTestId('download-progress')).toHaveAttribute('max', String(ALICE.items))
  proxy.release()
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
  )
  await page.getByRole('link', { name: 'Drafts', exact: true }).click()
  await expect(page.getByTestId('song-count')).toHaveText(
    format('drafts.count.other', { count: ALICE.drafts }),
  )
  await page.getByRole('link', { name: 'Setlists', exact: true }).click()
  await expect(page.getByTestId('saved-count')).toHaveText(
    format('saved.setlists.other', { count: ALICE.setlists }),
  )
  await waitForShell(page, 'verified')
  await expectReadyOffline(page)
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'alice@example.test' }),
  )
  await expect(page.getByTestId('account-id')).toHaveText('10000000-0000-4000-8000-000000000001')

  expect(await libraryStores(page, ALICE_LIBRARY)).toMatchObject({
    songs: 150,
    arrangements: 150,
    setlists: 3,
    setlistEntries: 6,
    tags: 4,
    songTags: 8,
    meta: 1,
    outbox: 0,
    conflicts: 0,
  })
  expect(await firstSongTitle(page, ALICE_LIBRARY, '50000001-0000-4000-8000-000000000003')).toBe(
    'Canción de Ñandú 3',
  )
  expect(proxy.requests((p) => p === '/api/devices', 200)).toHaveLength(1)
  expect(proxy.requests(isSnapshot, 200).length).toBe(4)
  // The app never sent an identity header: the simulator strips and adds its own.
  expect(proxy.requests((p) => p === '/api/me', 200).length).toBeGreaterThan(0)
  await auditCaches(page, proxy.origin, BUILD_A.dir)
})

test('E2. offline reload: songbook and Ready offline with no API request attempted', async () => {
  let { page } = await open()
  await enrollAlice(page)
  await session?.close()

  const apiAttempts: string[] = []
  ;({ page } = await open({ offline: true }))
  session?.context.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api')) apiAttempts.push(request.url())
  })
  await page.goto(`${proxy.origin}/library`)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
  )
  await waitForShell(page, 'verified')
  await expectReadyOffline(page)
  await page.reload()
  await expectReadyOffline(page)
  expect(apiAttempts).toEqual([])
  expect(await session?.violations()).toEqual([])
})

test('E3a. fresh and signed out: Access answers, nothing of the app is saved', async () => {
  proxy.mode = SIGNED_OUT
  const { page, context } = await open()
  await page.goto(`${proxy.origin}/library`)
  await expect(page.locator('h1')).toHaveText('Access login')
  expect(new URL(page.url()).origin).toBe(proxy.loginOrigin)
  // No app byte ever reached the browser: no worker, and every request was redirected.
  expect(context.serviceWorkers()).toEqual([])
  expect(proxy.log.every((entry) => entry.status === 302)).toBe(true)
})

test('E3b. session expires before enrollment: the saved app asks to sign in; Sign In returns and finishes', async () => {
  proxy.overrides = [{ match: isApi, mode: SIGNED_OUT }]
  let { page } = await open()
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(gateLine(page)).toHaveText(t('enroll.signInToFinish'))
  expect(await libraryStores(page, ALICE_LIBRARY)).toBeNull()
  await auditCaches(page, proxy.origin, BUILD_A.dir)

  // Everything signed out now, as when an Access session ends: the cached app still opens.
  proxy.overrides = []
  proxy.mode = SIGNED_OUT
  ;({ page } = await open())
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('enroll.signInToFinish'))
  await auditCaches(page, proxy.origin, BUILD_A.dir)

  await page
    .getByTestId('library-gate')
    .getByRole('button', { name: t('action.signIn') })
    .click()
  await expect(page.locator('h1')).toHaveText('Access login')
  // The person signs in; Access sends the browser back to /api/me, which returns to the app.
  proxy.mode = signedIn('alice')
  await page.goto(`${proxy.origin}/api/me`)
  await expect(page).toHaveURL(`${proxy.origin}/library`)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
  )
  expect(proxy.requests((p) => p === '/api/me', 303)).toHaveLength(1)
})

test.describe('E3c. signed out during a real install and repair (§15 C3)', () => {
  const chunk = readdirSync(`${BUILD_A.dir}/assets`).find((name) =>
    name.startsWith('NotFoundView-'),
  )
  const targets: [string, string, Mode, number][] = [
    ['the revisioned manifest signed out', '/manifest.webmanifest', SIGNED_OUT, 302],
    [
      'a chunk the page never requested signed out',
      `/assets/${chunk ?? 'missing'}`,
      SIGNED_OUT,
      302,
    ],
    ['a chunk answered by a sign-in page', `/assets/${chunk ?? 'missing'}`, HTML_PAGE, 200],
  ]
  for (const [name, target, mode, status] of targets) {
    test(`install with ${name} fails and caches nothing; the next install completes`, async () => {
      proxy.overrides = [{ match: (p) => p.split('?')[0] === target, mode }]
      const { page } = await open()
      await page.goto(`${proxy.origin}/library`)
      await waitForShell(page, 'error')
      expect(
        proxy.log.some((entry) => entry.path.split('?')[0] === target && entry.status === status),
      ).toBe(true)
      expect(await auditCaches(page, proxy.origin, BUILD_A.dir)).toBe(0)
      proxy.overrides = []
      await openSettings(page)
      await page
        .getByTestId('app-line')
        .getByRole('button', { name: t('action.tryAgain') })
        .click()
      await waitForShell(page, 'verified')
      await auditCaches(page, proxy.origin, BUILD_A.dir)
    })
  }

  test('a repair while signed out is refused and caches nothing; signed in, it repairs', async () => {
    const { page } = await open()
    await enrollAlice(page)
    const target = `/assets/${chunk ?? 'missing'}`
    const isTarget = (p: string) => p.split('?')[0] === target
    await page.evaluate(async (path) => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name)
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname === path) await cache.delete(request)
        }
      }
    }, target)
    await openSettings(page)
    await page.reload()
    await waitForShell(page, 'incomplete')
    for (const mode of [SIGNED_OUT, HTML_PAGE]) {
      proxy.overrides = [{ match: isTarget, mode }]
      const before = proxy.requests(isTarget).length
      await page
        .getByTestId('app-line')
        .getByRole('button', { name: t('action.tryAgain') })
        .click()
      await expect.poll(() => proxy.requests(isTarget).length).toBeGreaterThan(before)
      await waitForShell(page, 'incomplete')
      await auditCaches(page, proxy.origin, BUILD_A.dir)
    }
    proxy.overrides = []
    await page
      .getByTestId('app-line')
      .getByRole('button', { name: t('action.tryAgain') })
      .click()
    await waitForShell(page, 'verified')
    await auditCaches(page, proxy.origin, BUILD_A.dir)
  })
})

test('E4. session expired after enrollment: songbook and Ready offline stay; nothing redirects', async () => {
  let { page } = await open()
  await enrollAlice(page)
  for (const [mode, body, action] of [
    [SIGNED_OUT, t('account.signedOut'), t('action.signIn')],
    [HTML_PAGE, t('account.signedOut'), t('action.signIn')],
    [BLOCK, t('access.denied'), t('action.signIn')],
  ] as const) {
    proxy.mode = mode
    ;({ page } = await open())
    await page.goto(`${proxy.origin}/library`)
    await expect(page.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: ALICE.songs }),
    )
    await expectReadyOffline(page)
    const notice = page.getByTestId('account-notice')
    await expect(notice).toContainText(t('account.safe'))
    await expect(notice).toContainText(body)
    await expect(notice.getByRole('button')).toHaveText(action)
    expect(new URL(page.url()).origin).toBe(proxy.origin)
    expect(await tryUpdate(page)).toBe('failed')
    expect(proxy.log.some((entry) => entry.path.startsWith('/sw.js'))).toBe(true)
    await auditCaches(page, proxy.origin, BUILD_A.dir)
    if (mode === BLOCK) {
      // Blocked stops automatic checks (§15 C4): coming back online or into view asks nothing.
      const before = proxy.requests((p) => p === '/api/me').length
      await session?.context.setOffline(true)
      await session?.context.setOffline(false)
      await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForTimeout(500)
      expect(proxy.requests((p) => p === '/api/me').length).toBe(before)
    }
  }
})

test('E5. an HTML sign-in page on /api during enrollment: sign-in line, nothing cached or written', async () => {
  proxy.overrides = [{ match: isApi, mode: HTML_PAGE }]
  const { page } = await open()
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(gateLine(page)).toHaveText(t('enroll.signInToFinish'))
  expect(await libraryStores(page, ALICE_LIBRARY)).toBeNull()
  await auditCaches(page, proxy.origin, BUILD_A.dir)
})

test('E6. account switch: nothing changes until confirmed; each account keeps its own songbook', async () => {
  let { page } = await open()
  await enrollAlice(page)
  const aliceStores = await libraryStores(page, ALICE_LIBRARY)

  proxy.mode = signedIn('bob')
  ;({ page } = await open())
  const snapshotsBefore = proxy.requests(isSnapshot).length
  await page.goto(`${proxy.origin}/settings`)
  const notice = page.getByTestId('account-notice')
  await expect(notice).toContainText(
    format('account.mismatch', { current: 'bob@example.test', owner: 'alice@example.test' }),
  )
  expect(proxy.requests(isSnapshot).length).toBe(snapshotsBefore)

  await notice
    .getByRole('button', { name: format('account.switchAction', { current: 'bob@example.test' }) })
    .click()
  const dialog = page.getByTestId('switch-dialog')
  await expect(dialog).toContainText(format('account.switch.body', { owner: 'alice@example.test' }))
  await dialog.getByRole('button', { name: t('action.cancel') }).click()
  await expect(dialog).toBeHidden()
  expect(proxy.requests(isSnapshot).length).toBe(snapshotsBefore)
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'alice@example.test' }),
  )

  await notice.getByRole('button').click()
  await page
    .getByTestId('switch-dialog')
    .getByRole('button', { name: t('account.switch.confirm') })
    .click()
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'bob@example.test' }),
  )
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: 12 }),
  )
  expect(await libraryStores(page, BOB_LIBRARY)).toMatchObject({ songs: 12, meta: 1 })
  expect(await libraryStores(page, ALICE_LIBRARY)).toEqual(aliceStores)

  // Back to alice: her songbook returns without a download.
  proxy.mode = signedIn('alice')
  ;({ page } = await open())
  await page.goto(`${proxy.origin}/settings`)
  const back = page.getByTestId('account-notice')
  await expect(back).toContainText(
    format('account.mismatch', { current: 'alice@example.test', owner: 'bob@example.test' }),
  )
  const beforeBack = proxy.requests(isSnapshot).length
  await back.getByRole('button').click()
  await page
    .getByTestId('switch-dialog')
    .getByRole('button', { name: t('account.switch.confirm') })
    .click()
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'alice@example.test' }),
  )
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
  )
  expect(proxy.requests(isSnapshot).length).toBe(beforeBack)
})

test('E7. denied: the 403 line, no automatic retries, Try Again asks exactly once', async () => {
  proxy.mode = signedIn('carol')
  const { page } = await open()
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('access.denied'))
  const before = proxy.requests((p) => p === '/api/me').length
  await session?.context.setOffline(true)
  await session?.context.setOffline(false)
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(500)
  expect(proxy.requests((p) => p === '/api/me').length).toBe(before)
  await page
    .getByTestId('library-gate')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await expect.poll(() => proxy.requests((p) => p === '/api/me').length).toBe(before + 1)
  expect(await libraryStores(page, ALICE_LIBRARY)).toBeNull()
})

test('E7b. denied survives going offline: back online, the 403 line and Try Again are there', async () => {
  proxy.mode = signedIn('carol')
  const { page } = await open()
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('access.denied'))
  const before = proxy.requests((p) => p === '/api/me').length
  await session?.context.setOffline(true)
  // A check attempted while offline must not replace the denial (PR #5 round 3).
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await session?.context.setOffline(false)
  await page.waitForTimeout(500)
  expect(proxy.requests((p) => p === '/api/me').length).toBe(before)
  await expect(gateLine(page)).toHaveText(t('access.denied'))
  await page
    .getByTestId('library-gate')
    .getByRole('button', { name: t('action.tryAgain') })
    .click()
  await expect.poll(() => proxy.requests((p) => p === '/api/me').length).toBe(before + 1)
  expect(await libraryStores(page, ALICE_LIBRARY)).toBeNull()
})

test('E8. retries: two one-shot 503s recover; an outage ends on the unreachable line, never sign-in', async () => {
  const firstPage = (p: string) => isSnapshot(p) && !p.includes('after=')
  proxy.fault(
    firstPage,
    () => envelopeResponse('SERVICE_UNAVAILABLE', 503, { 'retry-after': '1' }),
    2,
  )
  let { page } = await open()
  await enrollAlice(page)
  expect(proxy.requests(firstPage, 503)).toHaveLength(2)

  await session?.close()
  await removeProfile(profile)
  profile = await newProfile()
  proxy.overrides = [{ match: isApi, mode: OUTAGE }]
  ;({ page } = await open())
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('enroll.unreachable'), { timeout: 30_000 })
  await expect(page.getByTestId('library-gate').getByRole('button')).toHaveText(
    t('action.tryAgain'),
  )
  expect(proxy.requests((p) => p === '/api/me', 503)).toHaveLength(3)
  expect(await libraryStores(page, ALICE_LIBRARY)).toBeNull()
})

test('E9. a snapshot restart (410 on page 2) completes with the right counts', async () => {
  proxy.fault(isLaterSnapshotPage, () => envelopeResponse('SNAPSHOT_EXPIRED', 410))
  const { page } = await open()
  await enrollAlice(page)
  expect(proxy.requests(isLaterSnapshotPage, 410)).toHaveLength(1)
  expect(await libraryStores(page, ALICE_LIBRARY)).toMatchObject({ songs: 150, arrangements: 150 })
})

test('E10. two tabs: a switch and its download reach the other tab; bob downloads once', async () => {
  const { page: one } = await open()
  await enrollAlice(one)
  const two = await session?.context.newPage()
  if (two === undefined) throw new Error('no second tab')
  await two.goto(`${proxy.origin}/library`)
  await expect(two.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE.songs }),
  )

  proxy.mode = signedIn('bob')
  proxy.hold(isLaterSnapshotPage)
  await one.goto(`${proxy.origin}/settings`)
  const notice = one.getByTestId('account-notice')
  await notice.getByRole('button').click()
  await one
    .getByTestId('switch-dialog')
    .getByRole('button', { name: t('account.switch.confirm') })
    .click()
  // Tab two follows the switch at once, before bob's songbook has finished downloading.
  await expect(gateLine(two)).toHaveText(t('readiness.notOnDevice'))
  proxy.release()
  await expect(two.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: 12 }),
  )
  await expect(one.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'bob@example.test' }),
  )
  const bobFirstPages = proxy.requests(
    (p) => isSnapshot(p) && p.includes(BOB_LIBRARY) && !p.includes('after='),
    200,
  )
  expect(bobFirstPages).toHaveLength(1)
  expect(await libraryStores(one, ALICE_LIBRARY)).toMatchObject({ songs: 150 })
})

test('E11. the account notice, the switch dialog and the denied line pass axe in light and dark', async () => {
  let { page } = await open()
  await enrollAlice(page)
  proxy.mode = signedIn('bob')
  for (const colorScheme of ['light', 'dark'] as const) {
    await session?.close()
    session = await launch(profile, { colorScheme })
    page = session.page
    await page.goto(`${proxy.origin}/settings`)
    const notice = page.getByTestId('account-notice')
    await expect(notice).toContainText(
      format('account.mismatch', { current: 'bob@example.test', owner: 'alice@example.test' }),
    )
    expect(await seriousAxeViolations(page, `${colorScheme} mismatch`)).toEqual([])

    await notice.getByRole('button').click()
    const dialog = page.getByTestId('switch-dialog')
    await expect(dialog).toBeVisible()
    // Focus moves into the dialog and stays there; Escape closes it without switching.
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    expect(await seriousAxeViolations(page, `${colorScheme} dialog`)).toEqual([])
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('account-owner')).toHaveText(
      format('account.owner', { email: 'alice@example.test' }),
    )
    expect(await session.violations()).toEqual([])
  }

  await session?.close()
  await removeProfile(profile)
  profile = await newProfile()
  proxy.mode = signedIn('carol')
  session = await launch(profile, { colorScheme: 'dark' })
  page = session.page
  await page.goto(`${proxy.origin}/library`)
  await expect(gateLine(page)).toHaveText(t('access.denied'))
  expect(await seriousAxeViolations(page, 'dark denied')).toEqual([])
})
