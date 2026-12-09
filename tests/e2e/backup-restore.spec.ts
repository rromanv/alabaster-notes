import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'

import { t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  removeProfile,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

test.describe('Slice C2: backup, restore, sign-out & guarded local removal', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'c2-backup-restore',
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

  test('exports a full backup offline, updates Last backup only on handoff, and restores accurately offline', async () => {
    session = await launch(profile)
    const { page, context } = session
    await enrollAlice(page, proxy.origin)

    // Go offline and create a new song so we test real offline backup & restore!
    await context.setOffline(true)
    await page.getByRole('link', { name: t('action.newSong') }).click()
    await page.getByLabel(t('form.title'), { exact: true }).fill('Offline Backup Anthem')
    await page.getByRole('button', { name: t('action.save') }).click()
    await expect(page.getByRole('heading', { name: 'Offline Backup Anthem' })).toBeVisible()

    // Open Settings -> verify package SemVer and Backup & Restore section (zero axe violations!).
    const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version
    await openSettings(page)
    await expect(page.getByTestId('app-version')).toContainText(`v${appVersion}`)
    await expect(page.getByTestId('backup-section')).toBeVisible()
    await expect(page.getByTestId('backup-last-exported')).toHaveText(t('backup.neverExported'))
    expect(await seriousAxeViolations(page, 'Settings with Backup & Account')).toEqual([])

    // Prepare full backup -> Last backup MUST still say "No backup exported yet"!
    const exportPanel = page.getByTestId('backup-section').getByTestId('export-panel')
    await exportPanel.getByRole('button', { name: t('backup.exportAction') }).click()
    await expect(exportPanel).toHaveAttribute('data-state', 'ready')
    await expect(page.getByTestId('backup-last-exported')).toHaveText(t('backup.neverExported'))

    // Click Save -> browser hands off the ZIP and Last backup updates!
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportPanel.getByRole('button', { name: t('export.save') }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^alabaster-backup-\d{4}-\d{2}-\d{2}\.zip$/)
    const zipPath = await download.path()
    expect(zipPath.length).toBeGreaterThan(0)
    const zipBuffer = await readFile(zipPath)
    expect(zipBuffer.byteLength).toBeGreaterThan(200)
    await expect(page.getByTestId('backup-last-exported')).toContainText('Last backup:')

    // Delete "Offline Backup Anthem" locally, then restore from the exported backup ZIP offline!
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await page.getByRole('link', { name: 'Offline Backup Anthem' }).click()
    await page.getByTestId('song-more').click()
    await page
      .getByTestId('song-menu')
      .getByRole('menuitem', { name: t('action.deleteSong') })
      .click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: t('action.deleteSong') })
      .click()
    await expect(page.getByRole('link', { name: 'Offline Backup Anthem' })).toHaveCount(0)

    await openSettings(page)
    await page.getByTestId('backup-restore-open').click()
    await expect(page.getByTestId('backup-restore-dialog')).toBeVisible()
    expect(await seriousAxeViolations(page, 'BackupRestoreDialog open')).toEqual([])
    await page.getByTestId('backup-file-input').setInputFiles({
      name: download.suggestedFilename(),
      mimeType: 'application/zip',
      buffer: zipBuffer,
    })
    await expect(page.getByTestId('backup-preview-summary')).toBeVisible()
    await page.getByTestId('backup-restore-confirm').click()
    await expect(page.getByTestId('backup-restore-dialog')).toHaveCount(0)
    await expect(page.getByTestId('backup-restored-status')).toContainText(t('backup.restored'))

    // Restored song is back in Library offline!
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await expect(page.getByRole('link', { name: 'Offline Backup Anthem' })).toBeVisible()
  })

  test('Sign Out ends online session via /cdn-cgi/access/logout while leaving local songbook usable offline', async () => {
    session = await launch(profile)
    const { page, context } = session
    await enrollAlice(page, proxy.origin)

    await openSettings(page)
    await page.getByTestId('account-sign-out').click()
    await expect(page.getByTestId('sign-out-dialog')).toBeVisible()
    await page.getByTestId('sign-out-confirm').click()

    await expect(page).toHaveURL(/\/cdn-cgi\/access\/logout/)
    expect(proxy.requests((p) => p.startsWith('/cdn-cgi/access/logout'))).toHaveLength(1)

    // Go offline and reopen the app -> local songbook is still completely intact!
    await context.setOffline(true)
    await page.goto(`${proxy.origin}/`)
    await expect(page.getByRole('heading', { name: t('nav.library') })).toBeVisible()
  })

  test('Remove Local Data blocks while a peer tab is open, succeeds once peer closes, and stays paused until Sign In', async () => {
    session = await launch(profile)
    const { page, context } = session
    await enrollAlice(page, proxy.origin)

    // Open a second tab on the same library -> holds shared alabaster-open:<libraryId> lock.
    const peer = await context.newPage()
    await peer.goto(`${proxy.origin}/`)
    await expect(peer.getByRole('heading', { name: t('nav.library') })).toBeVisible()

    // Attempt Remove Local Data in Tab 1 -> MUST refuse with other-tabs-open and mutate nothing!
    await openSettings(page)
    await page.getByTestId('account-remove-local').click()
    await expect(page.getByTestId('remove-local-dialog')).toBeVisible()
    await page.getByTestId('remove-local-confirm').click()
    await expect(page.getByTestId('remove-local-error')).toContainText(
      t('account.remove.error.otherTabs'),
    )
    await expect(page.getByTestId('account-section')).toBeVisible()

    // Close peer tab -> retry Remove Local Data -> succeeds!
    await peer.close()
    await page.getByTestId('remove-local-confirm').click()
    await expect(page.getByTestId('remove-local-dialog')).toHaveCount(0)
    await expect(page.getByTestId('account-section')).toHaveCount(0)
    await expect(page.getByTestId('settings-removed-status')).toContainText(
      t('account.remove.done'),
    )

    // Reloading online MUST stay paused (no silent re-enrollment) and show Sign In!
    const snapshotBefore = proxy.requests((p) => p.startsWith('/api/sync/snapshot')).length
    await page.reload()
    await expect(page.getByTestId('songbook-line')).toContainText(t('account.removedPaused'))
    await expect(
      page.getByTestId('songbook-line').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    expect(proxy.requests((p) => p.startsWith('/api/sync/snapshot')).length).toBe(snapshotBefore)
  })
})
