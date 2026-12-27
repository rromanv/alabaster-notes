import { expect, test } from '@playwright/test'

import { buildRepresentativeBackupZip } from '../../scripts/generate-test-pack.ts'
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

/**
 * Standalone WebKit smoke suite for Milestone D (`PLAN.md §1.3 MD-4`, CI WebKit job).
 * Kept in its own file so `--grep @webkit` never boots unrelated Wrangler instances.
 */
test.describe('Milestone D — MD-4: WebKit mobile offline performance & backup smoke', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'md4-webkit',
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

  test('MD-4. iPhone offline Setlist -> Performance Mode (transpose + dark/high-contrast a11y) and BackupRestoreDialog preview/rejection @webkit', async () => {
    test.setTimeout(120_000)
    session = await launch(profile, {
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page, context } = session
    await enrollAlice(page, proxy.origin)
    await context.setOffline(true)

    // 1. Offline Setlist -> Performance Mode + transposition + light/dark/high-contrast a11y.
    await page
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await page.getByTestId('setlist-row').first().locator('a').first().click()
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousAxeViolations(page, 'MD-4 WebKit Performance (light)')).toEqual([])

    const firstRealChord = page
      .locator('[data-testid="chart-chord"][data-chord-status="ok"]')
      .first()
    const firstChordBefore = await firstRealChord.innerText()
    expect(firstChordBefore.trim().length).toBeGreaterThan(0)
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(firstRealChord).not.toHaveText(firstChordBefore)

    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(
      await seriousAxeViolations(page, 'MD-4 WebKit Performance (dark high-contrast)'),
    ).toEqual([])
    await page.getByTestId('perf-exit').click()

    // 2. Offline BackupRestoreDialog: valid backup preview, .txt -> notZip, corrupt .zip -> restoreRejected.
    const validBackup = await buildRepresentativeBackupZip(5)
    await openSettings(page)
    await page.getByTestId('backup-restore-open').click()
    await expect(page.getByTestId('backup-restore-dialog')).toBeVisible()

    await page.getByTestId('backup-file-input').setInputFiles({
      name: 'valid-5.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(validBackup.bytes),
    })
    await expect(page.getByTestId('backup-preview-summary')).toBeVisible()

    await page.getByTestId('backup-file-input').setInputFiles({
      name: 'plain.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a backup', 'utf8'),
    })
    await expect(page.getByTestId('backup-restore-error')).toHaveText(
      t('backup.restore.error.notZip'),
    )

    await page.getByTestId('backup-file-input').setInputFiles({
      name: 'broken.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('PK\x03\x04broken', 'utf8'),
    })
    await expect(page.getByTestId('backup-restore-error')).toHaveText(t('backup.restoreRejected'))

    expect(await session.violations()).toEqual([])
  })
})
