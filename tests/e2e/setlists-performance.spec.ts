import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  checkForUpdate,
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  readDatabase,
  removeProfile,
  waitForShell,
  workerStates,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const ALICE_SONG_1 = '50000001-0000-4000-8000-000000000001'
const ALICE_ARR_1 = '60000001-0000-4000-8000-000000000001'

test.describe('Slice C1: offline setlists & performance mode', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'c1-setlists-perf',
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
    profile = await newProfile()
  })

  test.afterEach(async () => {
    await session?.close()
    session = undefined
    await removeProfile(profile)
  })

  test('1. offline setlist CRUD, duplicate song overrides, reorder, SET-04 resolution, and SET-05 ZIP round-trip', async () => {
    // Enroll online, then switch completely offline
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    const originalArrRecord = await readDatabase(
      session.page,
      `alabaster-library-${ALICE_LIBRARY}`,
      { store: 'arrangements', key: ALICE_ARR_1 },
    )
    const originalSource = (originalArrRecord?.record as { source?: string } | undefined)?.source
    expect(originalSource).toBeTruthy()
    await session.close()

    session = await launch(profile, { offline: true })
    const { page } = session
    await page.goto(`${proxy.origin}/setlists`)
    await expect(page.getByTestId('setlist-count')).toHaveText(
      format('setlists.count.other', { count: 3 }),
    )

    // Verify seeded SET-04 missing arrangement displays COPY.md notice without silent deletion
    await page.getByTestId('setlist-row').last().locator('a').first().click()
    await expect(page.getByTestId('entry-missing-notice')).toBeVisible()
    await expect(page.getByTestId('entry-pick-another')).toBeVisible()

    // Create a new setlist offline with date & notes
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('Sunday Morning')
    await page.getByTestId('setlist-date-input').fill('2026-12-20')
    await page.getByTestId('setlist-notes-input').fill('Keep transitions calm')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sunday Morning')
    await expect(page.getByTestId('setlist-date')).toHaveText('2026-12-20')
    await expect(page.getByTestId('setlist-notes')).toContainText('Keep transitions calm')

    // Add the SAME song twice (SET-02) with independent key/capo/notes overrides (SET-03)
    await page.getByTestId('add-song-to-setlist').click()
    await expect(page.getByTestId('song-picker-row').first()).toBeVisible()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)

    const firstRow = page.getByTestId('setlist-entry-row').nth(0)
    await firstRow.getByTestId('entry-expand').click()
    await firstRow.getByTestId('entry-key-select').selectOption('A')
    await firstRow.getByTestId('entry-capo-select').selectOption('2')
    await expect(firstRow.getByTestId('entry-override-note')).toHaveText(t('setlist.overrideNote'))
    await firstRow.getByTestId('entry-notes-input').fill('Acoustic opener')
    await firstRow.getByTestId('entry-save-notes').click()

    // Reorder entries using touch-accessible Move Down button
    await firstRow.getByTestId('entry-move-down').click()
    await expect(
      page.getByTestId('setlist-entry-row').nth(1).getByTestId('entry-key-badge'),
    ).toHaveText('A')

    // Canonical arrangement stays completely untouched
    const afterOverrideArr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterOverrideArr?.record as { source?: string } | undefined)?.source).toBe(
      originalSource,
    )

    // Export portable setlist bundle (.zip) offline and import it back (SET-05)
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.exportBundle') }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: t('export.save') }).click()
    const download = await downloadPromise
    const zipPath = await download.path()
    expect(zipPath).toBeTruthy()
    const zipBytes = await readFile(zipPath)

    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('import-setlist').click()
    await page.getByTestId('setlist-import-input').setInputFiles({
      name: 'sunday-morning-setlist.zip',
      mimeType: 'application/zip',
      buffer: zipBytes,
    })
    await expect(page.getByTestId('setlist-import-preview')).toBeVisible()
    await page.getByTestId('setlist-import-confirm').click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Sunday Morning')
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)

    expect(await seriousAxeViolations(page, 'setlist-detail')).toEqual([])
    expect(await session.violations()).toEqual([])
  })

  test('2. offline Performance Mode: display prefs, transposition + Save as New, auto-scroll, simulated Wake Lock failure/reacquire, zero API requests, light+dark axe', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    const beforeSong1Arr = await readDatabase(session.page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    const canonicalSource = (beforeSong1Arr?.record as { source?: string } | undefined)?.source
    await session.close()

    // Launch offline with simulated Wake Lock that fails while __wakeLockFail is true, then succeeds on visibility return
    session = await launch(profile, { offline: true })
    const { page, context } = session
    await context.addInitScript(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = true
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: () => {
            if ((window as unknown as { __wakeLockFail?: boolean }).__wakeLockFail === true) {
              return Promise.reject(new Error('Simulated low-power denial'))
            }
            return Promise.resolve({
              released: false,
              release: () => Promise.resolve(),
              addEventListener: () => undefined,
              removeEventListener: () => undefined,
            })
          },
        },
      })
    })

    const apiRequests: string[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests.push(req.url())
    })

    // Direct cold URL launch into Performance Mode for Alice's first seeded setlist
    await page.goto(`${proxy.origin}/perform/setlist/70000001-0000-4000-8000-000000000001`)
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await expect(page.getByTestId('sidebar')).toHaveCount(0)
    await expect(page.getByTestId('tab-bar')).toHaveCount(0)
    await expect(page.getByTestId('chart')).toBeVisible()

    // Simulated Wake Lock failure displays COPY.md banner; visibility return reacquires cleanly
    await expect(page.getByTestId('wake-lock-banner')).toContainText(
      t('perform.wakeLockUnavailable'),
    )
    await page.evaluate(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = false
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('wake-lock-banner')).toHaveCount(0)

    // Light theme axe check
    expect(await seriousAxeViolations(page, 'perf-light')).toEqual([])

    // Navigate Next / Previous song & Song Jump
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')
    await page.getByTestId('perf-next-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('2 of 2')
    await page.getByTestId('perf-prev-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')

    // Adjust Display Preferences: larger font, Dark + High Contrast theme, Lyrics only -> check dark dialog axe
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-font-increase').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-perf-contrast', 'high')
    // Dark high-contrast axe check WITH portaled dialog open!
    expect(await seriousAxeViolations(page, 'perf-dark-dialog')).toEqual([])
    await page.getByTestId('perf-mode-lyrics').click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('chart-chord')).toHaveCount(0)

    // Reload offline -> display preferences persist!
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')

    // Switch back to chords and test Key & Capo + Save as New Arrangement (PERF-07)
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-mode-chords').click()
    await page.getByRole('button', { name: t('action.done') }).click()

    await page.getByTestId('perf-open-key').click()
    // Seeded song is keyless -> Save to This Setlist Entry is hidden per PLAN.md §4.
    await expect(page.getByTestId('perf-apply-setlist')).toHaveCount(0)
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-save-as-new').click()
    await page.getByTestId('perf-new-arr-name').fill('Performance Copy')
    await page.getByTestId('perf-save-transposed-confirm').click()
    await expect(page.getByTestId('perf-save-transposed-dialog')).toHaveCount(0)

    // Auto-scroll start, manual wheel pause, and reset
    await page.getByTestId('perf-autoscroll-toggle').click()
    await page.getByTestId('perf-scroll-area').dispatchEvent('wheel')
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await page.getByTestId('perf-autoscroll-reset').click()

    // Original arrangement untouched and zero API requests ever fired during performance
    const afterSong1Arr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterSong1Arr?.record as { source?: string } | undefined)?.source).toBe(canonicalSource)
    expect(apiRequests).toEqual([])
    expect(await session.violations()).toEqual([])
  })
})

test.describe('Slice C1: multi-tab Update Ready guard & SemVer About visibility', () => {
  let server: StaticServer
  let profile: string
  let session: AppSession | undefined

  test.beforeEach(async () => {
    server = await StaticServer.start(BUILD_A.dir)
    profile = await newProfile()
  })

  test.afterEach(async () => {
    await session?.close()
    session = undefined
    await server.stop()
    await removeProfile(profile)
  })

  test('3. Settings shows package SemVer (<sha>) + build ID, and Refresh refuses while another tab performs via in-app navigation', async () => {
    session = await launch(profile)
    const { page: tab1, context } = session

    const isPerformingLockHeld = () =>
      tab1.evaluate(async () => {
        const snapshot = await navigator.locks.query()
        return (snapshot.held ?? []).some((lock) => lock.name === 'alabaster-performing')
      })

    // Install Build A and verify Settings -> About semantic version & build ID
    const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version
    const versionPattern = new RegExp(`^v${appVersion.replaceAll('.', '\\.')} \\([0-9a-f]{7}\\)$`)
    await tab1.goto(`${server.origin}/settings`)
    await waitForShell(tab1, 'verified')
    await expect(tab1.getByRole('button', { name: t('action.signIn') })).toBeVisible()
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Open Tab 2 on /library and enter Performance via in-app client-side navigation (AM1)
    const tab2 = await context.newPage()
    await tab2.goto(`${server.origin}/library`)
    await waitForShell(tab2, 'verified')
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await tab2.evaluate((id) => {
      // Navigate through Vue Router via link click simulation on same-document history
      const a = document.createElement('a')
      a.href = `/perform/song/${id}`
      document.body.append(a)
      window.history.pushState({}, '', `/perform/song/${id}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
      a.remove()
    }, ALICE_SONG_1)
    await expect(tab2.getByTestId('performance-view')).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(true)

    // Stage Build B in background -> Update Ready shows on Tab 1, stays hidden on performing Tab 2
    server.setRoot(BUILD_B.dir)
    await checkForUpdate(tab1)
    await expect
      .poll(() => workerStates(tab1), { timeout: 20_000 })
      .toEqual({ active: 'activated', waiting: 'installed', installing: null })

    await expect(tab1.getByTestId('update-ready-banner')).toContainText(t('update.ready'))
    await expect(tab2.getByTestId('update-ready-banner')).toHaveCount(0)

    // Tab 1 clicks Refresh while Tab 2 is performing -> refused calmly, Build A stays active
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('update-blocked')).toHaveText(t('update.blocked.performing'))
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Tab 2 exits Performance Mode via in-app Back button -> wait for route exit, SongView LibraryGate mount & shared lock release
    await tab2.getByTestId('perf-exit').click()
    await expect(tab2.getByTestId('performance-view')).toHaveCount(0)
    await expect(tab2).not.toHaveURL(/\/perform\//)
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(false)

    // Tab 1 clicks Refresh again -> Build B activates and Tab 1 reloads cleanly onto Build B
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_B.id, { timeout: 20_000 })
    await waitForShell(tab1, 'verified')
    await openSettings(tab1)
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    expect(await session.violations()).toEqual([])
  })
})
