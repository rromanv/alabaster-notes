import { readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, envelopeResponse, SIGNED_OUT, signedIn } from './support/access-proxy.ts'
import {
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  readDatabase,
  removeProfile,
  waitForShell,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

test.describe('Slice C3: multi-device incremental sync & conflict recovery', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profileA: string
  let profileB: string
  let sessionA: AppSession | undefined
  let sessionB: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'c3-sync',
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
    profileA = await newProfile()
    profileB = await newProfile()
  })

  test.afterEach(async () => {
    await sessionA?.close()
    await sessionB?.close()
    sessionA = undefined
    sessionB = undefined
    await removeProfile(profileA)
    await removeProfile(profileB)
  })

  test('@webkit #47 a second tab invalidates discard until the newer local work is reviewed', async () => {
    sessionA = await launch(profileA)
    const { page, context } = sessionA
    await enrollAlice(page, proxy.origin)
    const title = 'Pending record'
    const db = 'alabaster-library-20000000-0000-4000-8000-000000000001'
    const queued = async () => (await readDatabase(page, db))?.counts.outbox
    proxy.fault(
      (path) => path === '/api/sync/push',
      () => envelopeResponse('VALIDATION_FAILED', 422),
    )
    await context.setOffline(true)
    await page.getByRole('link', { name: t('action.newSong') }).click()
    await page.getByLabel(t('form.title'), { exact: true }).fill(title)
    await page.getByRole('button', { name: t('action.save') }).click()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    const url = page.url()
    await openSettings(page)
    await context.setOffline(false)
    const discard = page.getByTestId('sync-rejected-discard')
    await expect(discard).toBeVisible()
    expect(await queued()).toBe(2)
    const peer = await context.newPage()
    await peer.goto(url)
    const favorite = peer.getByRole('button', { name: format('song.favorite', { title }) })
    await expect(favorite).toHaveAttribute('aria-pressed', 'false')
    await context.setOffline(true)
    await discard.click()
    const confirm = page
      .getByTestId('confirm-dialog')
      .getByRole('button', { name: t('action.deleteLocalCopy') })
    await expect(confirm).toBeVisible()
    await favorite.click()
    await expect(favorite).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(queued).toBe(3)
    await confirm.click()
    await expect(page.getByTestId('sync-announcement')).toHaveText(t('sync.rejected.actionFailed'))
    expect(await queued()).toBe(3)
    await expect(favorite).toHaveAttribute('aria-pressed', 'true')

    await discard.click()
    await confirm.click()
    await expect.poll(queued).toBe(0)
    await expect(discard).toHaveCount(0)
    await expect(peer.getByRole('heading', { name: t('song.notFound') })).toBeVisible()
  })

  test('propagates offline edits between two devices, resolves arrangement conflict with Keep Both, and passes axe in light & dark', async () => {
    sessionA = await launch(profileA)
    sessionB = await launch(profileB)
    const { page: pageA, context: ctxA } = sessionA
    const { page: pageB, context: ctxB } = sessionB

    await enrollAlice(pageA, proxy.origin)
    await enrollAlice(pageB, proxy.origin)

    // 1. Both devices go offline and create distinct songs independently.
    await ctxA.setOffline(true)
    await ctxB.setOffline(true)

    await pageA.getByRole('link', { name: t('action.newSong') }).click()
    await pageA.getByLabel(t('form.title'), { exact: true }).fill('O Come All Ye Faithful')
    await pageA.getByRole('button', { name: t('action.save') }).click()
    await expect(pageA.getByRole('heading', { name: 'O Come All Ye Faithful' })).toBeVisible()

    await pageB.getByRole('link', { name: t('action.newSong') }).click()
    await pageB.getByLabel(t('form.title'), { exact: true }).fill('Joyful Joyful We Adore Thee')
    await pageB.getByRole('button', { name: t('action.save') }).click()
    await expect(pageB.getByRole('heading', { name: 'Joyful Joyful We Adore Thee' })).toBeVisible()

    // Verify offline status line in Settings -> Sync on Device A.
    const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version
    await openSettings(pageA)
    await expect(pageA.getByTestId('app-version')).toContainText(`v${appVersion}`)
    await expect(pageA.getByTestId('sync-section')).toHaveAttribute('data-sync-status', 'offline')
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.offline'))

    // 2. Reconnect Device A, then Device B -> both converge with zero duplicates!
    await ctxA.setOffline(false)
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    await ctxB.setOffline(false)
    await openSettings(pageB)
    await expect(pageB.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Trigger Sync Now on Device A so A pulls Device B's song too.
    await pageA.getByTestId('sync-now-button').click()
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Verify both songs appear on Device A and Device B.
    await pageA
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageA.getByRole('searchbox').fill('Joyful Joyful')
    await expect(pageA.getByRole('link', { name: /Joyful Joyful We Adore Thee/ })).toBeVisible()

    await pageB
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageB.getByRole('searchbox').fill('O Come All Ye Faithful')
    await expect(pageB.getByRole('link', { name: /O Come All Ye Faithful/ })).toBeVisible()

    // 3. True offline conflict on the same arrangement of "O Come All Ye Faithful"!
    await pageA.getByRole('searchbox').fill('O Come All Ye Faithful')
    await pageA.getByRole('link', { name: /O Come All Ye Faithful/ }).click()
    await expect(pageA.getByRole('heading', { name: 'O Come All Ye Faithful' })).toBeVisible()

    await pageB.getByRole('link', { name: /O Come All Ye Faithful/ }).click()
    await expect(pageB.getByRole('heading', { name: 'O Come All Ye Faithful' })).toBeVisible()

    // Go offline on BOTH devices and edit the chart differently in Source mode.
    await ctxA.setOffline(true)
    await ctxB.setOffline(true)

    await pageA.getByTestId('edit-chart').click()
    await pageA.getByTestId('mode-source').click()
    const cmA = pageA.locator('[data-testid="source-editor"] .cm-content')
    await cmA.click()
    await pageA.keyboard.press('ControlOrMeta+A')
    await pageA.keyboard.type('[G]O come all ye faithful from Device A')
    await expect(pageA.getByTestId('save-status')).toContainText(t('save.savedOnDevice'), {
      timeout: 10_000,
    })

    await pageB.getByTestId('edit-chart').click()
    await pageB.getByTestId('mode-source').click()
    const cmB = pageB.locator('[data-testid="source-editor"] .cm-content')
    await cmB.click()
    await pageB.keyboard.press('ControlOrMeta+A')
    await pageB.keyboard.type('[E]O come all ye faithful from Device B')
    await expect(pageB.getByTestId('save-status')).toContainText(t('save.savedOnDevice'), {
      timeout: 10_000,
    })

    // Reconnect Device A first so Device A wins rev 2 cleanly.
    await ctxA.setOffline(false)
    await openSettings(pageA)
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Reconnect Device B -> push detects conflict, preserves BOTH versions, and shows conflict banner!
    await ctxB.setOffline(false)
    await expect(pageB.getByTestId('sync-conflict-banner')).toBeVisible({ timeout: 15_000 })
    await pageB.getByTestId('sync-conflict-compare').click()
    await expect(pageB.getByTestId('conflict-review-dialog')).toBeVisible()
    await expect(pageB.getByTestId('conflict-side-local')).toContainText('Device B')
    await expect(pageB.getByTestId('conflict-side-remote')).toContainText('Device A')

    // Light + dark axe checks on open ConflictReviewDialog!
    expect(await seriousAxeViolations(pageB, 'ConflictReviewDialog (light)')).toEqual([])
    await pageB.emulateMedia({ colorScheme: 'dark' })
    expect(await seriousAxeViolations(pageB, 'ConflictReviewDialog (dark)')).toEqual([])
    await pageB.emulateMedia({ colorScheme: 'light' })

    // Choose Keep Both as Arrangements -> resolves conflict and syncs copy back to server!
    await pageB.getByTestId('conflict-keep-both').click()
    await expect(pageB.getByTestId('conflict-review-dialog')).toBeHidden({ timeout: 15_000 })
    await openSettings(pageB)
    await expect(pageB.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Sync Device A and verify BOTH arrangements now exist on Device A!
    await pageA.getByTestId('sync-now-button').click()
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })
    await pageA
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageA.getByRole('searchbox').fill('O Come All Ye Faithful')
    await pageA.getByRole('link', { name: /O Come All Ye Faithful/ }).click()
    await expect(pageA.locator('option')).toHaveCount(2, { timeout: 10_000 })
  })

  test('preserves offline edits across 401 expiry and sends zero sync requests during Performance Mode', async () => {
    sessionA = await launch(profileA)
    const { page, context } = sessionA
    await page.goto(`${proxy.origin}/library`)
    await waitForShell(page, 'verified')
    await expect(page.getByTestId('song-count')).toBeVisible({ timeout: 30_000 })

    // Create a song offline, expire Access session (SIGNED_OUT), reconnect -> local work preserved + auth banner!
    await context.setOffline(true)
    await page.getByRole('link', { name: t('action.newSong') }).click()
    await page.getByLabel(t('form.title'), { exact: true }).fill('Expired Session Anthem')
    await page.getByRole('button', { name: t('action.save') }).click()
    await expect(page.getByRole('heading', { name: 'Expired Session Anthem' })).toBeVisible()

    proxy.mode = SIGNED_OUT
    await context.setOffline(false)
    await expect(page.getByTestId('sync-auth-banner')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('heading', { name: 'Expired Session Anthem' })).toBeVisible()

    // Enter Performance Mode while signed back in -> ZERO /api/sync/ requests while performing!
    proxy.mode = signedIn('alice')
    await page.getByTestId('perform-song').click()
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-performance', 'true')
    const syncCallsBefore = proxy.requests(
      (p) => p.startsWith('/api/sync/push') || p.startsWith('/api/sync/changes'),
    ).length
    await context.setOffline(true)
    await context.setOffline(false)
    await page.waitForTimeout(450)
    const syncCallsDuring = proxy.requests(
      (p) => p.startsWith('/api/sync/push') || p.startsWith('/api/sync/changes'),
    ).length
    expect(syncCallsDuring).toBe(syncCallsBefore)

    // Exit Performance Mode -> deferred sync finishes automatically and uploads our song!
    await page.getByTestId('perf-exit').click()
    await openSettings(page)
    await expect(page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })
  })
})
