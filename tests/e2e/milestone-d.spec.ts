import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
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

const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const BOB_LIBRARY = '20000000-0000-4000-8000-000000000002'
const CORPUS_DIR = resolve(process.cwd(), 'tests/fixtures/chordpro/public-domain')

function envelopeBody(code: string, message: string): string {
  return JSON.stringify({ error: { code, message } })
}

async function targetsAtLeast44(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const small: string[] = []
    for (const element of document.querySelectorAll<HTMLElement>(
      'a[href], button:not([data-chord-button]), summary, input[type="radio"], input[type="checkbox"]',
    )) {
      const role = element.getAttribute('role')
      const isBoxInput =
        role === 'checkbox' ||
        (element.tagName === 'INPUT' &&
          ((element as HTMLInputElement).type === 'radio' ||
            (element as HTMLInputElement).type === 'checkbox'))
      const target = isBoxInput ? (element.closest('label') ?? element) : element
      const box = target.getBoundingClientRect()
      const style = getComputedStyle(target)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        box.width <= 1 ||
        box.height <= 1
      ) {
        continue
      }
      if (box.width < 44 || box.height < 44) {
        const label =
          target.getAttribute('aria-label') ??
          target.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)
        small.push(
          `${target.tagName.toLowerCase()}[${label}] ${box.width.toFixed(1)}×${box.height.toFixed(1)}`,
        )
      }
    }
    return small
  })
}

async function assertResponsiveAndClean(
  page: Page,
  screen: string,
  viewportWidth: number,
): Promise<void> {
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(scrollWidth, `${screen} horizontal overflow`).toBeLessThanOrEqual(viewportWidth)
  expect(await targetsAtLeast44(page), `${screen} <44×44 targets`).toEqual([])
  expect(await seriousAxeViolations(page, `${screen} (light)`)).toEqual([])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await seriousAxeViolations(page, `${screen} (dark)`)).toEqual([])
  await page.emulateMedia({ colorScheme: 'light' })
}

// =================================================================================================
// MD-1: Offline Backup Export -> Fresh Install Restore, Merge Union & Unsafe Archive Rejection
// =================================================================================================
test.describe('Milestone D — MD-1: fresh-install backup restore, merge union & unsafe ZIP rejection', () => {
  let devSeeded: WranglerDev
  let proxySeeded: AccessProxy
  let devFresh: WranglerDev
  let proxyFresh: AccessProxy
  const profiles: string[] = []
  const sessions: AppSession[] = []

  test.beforeAll(async () => {
    devSeeded = await startWranglerDev({
      name: 'md1-seeded',
      env: 'production',
      assets: BUILD_A.dir,
      vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
      seeds: ['tests/fixtures/d1/seed-content.sql'],
    })
    proxySeeded = await AccessProxy.start(devSeeded.origin)

    // Unseeded instance (only seed-local.sql): Alice starts with a completely empty 0-song library.
    devFresh = await startWranglerDev({
      name: 'md1-fresh',
      env: 'production',
      assets: BUILD_A.dir,
      vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
      seeds: [],
    })
    proxyFresh = await AccessProxy.start(devFresh.origin)
  })

  test.afterAll(async () => {
    await proxyFresh.stop()
    await devFresh.stop()
    await proxySeeded.stop()
    await devSeeded.stop()
  })

  test.afterEach(async () => {
    while (sessions.length > 0) await sessions.pop()?.close()
    while (profiles.length > 0) {
      const dir = profiles.pop()
      if (dir !== undefined) await removeProfile(dir)
    }
  })

  test('exports offline without pushing, restores into a fresh 0-song install, merges cleanly on Bob, and rejects bad archives without mutating IDB', async () => {
    test.setTimeout(150_000)
    proxySeeded.mode = signedIn('alice')
    proxyFresh.mode = signedIn('alice')

    // 1. Profile A: enroll Alice, go offline, create rich entities offline, export full backup.
    const profileA = await newProfile()
    profiles.push(profileA)
    const sessionA = await launch(profileA)
    sessions.push(sessionA)
    const { page: pageA, context: ctxA } = sessionA
    await enrollAlice(pageA, proxySeeded.origin)
    await ctxA.setOffline(true)

    const songTitle = 'MD1 Restored Hymn'
    const secondArrTitle = 'Acoustic Capo'
    const chartSource = '{title: MD1 Restored Hymn}\n{key: G}\n[G]Grace upon [C]grace [D]forever'

    await pageA.getByRole('link', { name: t('action.newSong') }).click()
    await pageA.locator('input[name="title"]').fill(songTitle)
    await pageA.locator('select[name="key"]').selectOption('G')
    await pageA.locator('input[name="newTags"]').fill('MD1Tag')
    await pageA.getByRole('button', { name: t('action.save') }).click()
    await expect(pageA.getByRole('heading', { name: songTitle })).toBeVisible()

    // Edit chart source offline.
    await pageA.getByTestId('edit-chart').click()
    await pageA.getByTestId('mode-source').click()
    const cmA = pageA.locator('[data-testid="source-editor"] .cm-content')
    await cmA.click()
    await pageA.keyboard.press('ControlOrMeta+A')
    await pageA.keyboard.type(chartSource)
    await expect(pageA.getByTestId('save-status')).toContainText(t('save.savedOnDevice'), {
      timeout: 10_000,
    })
    await pageA.getByTestId('editor-done').click()
    await expect(pageA.getByRole('heading', { name: songTitle })).toBeVisible()

    // Add second arrangement offline and rename it.
    await pageA.getByTestId('song-more').click()
    await pageA
      .getByTestId('song-menu')
      .getByRole('menuitem', { name: t('action.addArrangement') })
      .click()
    await expect(pageA.locator('option')).toHaveCount(2)
    await pageA.getByTestId('song-more').click()
    await pageA
      .getByTestId('song-menu')
      .getByRole('menuitem', { name: t('action.renameArrangement') })
      .click()
    await pageA.getByTestId('rename-dialog').locator('input').fill(secondArrTitle)
    await pageA
      .getByTestId('rename-dialog')
      .getByRole('button', { name: t('action.rename') })
      .click()
    await expect(pageA.locator('option', { hasText: secondArrTitle })).toHaveCount(1)

    // Create a multi-entry setlist with explicit key/capo overrides & notes offline.
    await pageA
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await pageA.getByTestId('create-setlist').click()
    await pageA.getByTestId('setlist-name-input').fill('MD1 Sunday Set')
    await pageA.getByTestId('setlist-date-input').fill('2026-12-27')
    await pageA.getByTestId('setlist-notes-input').fill('MD1 set notes')
    await pageA.getByTestId('setlist-form-submit').click()
    await expect(pageA.getByRole('heading', { level: 1 })).toHaveText('MD1 Sunday Set')

    await pageA.getByTestId('add-song-to-setlist').click()
    await pageA.getByTestId('song-picker-search').fill(songTitle)
    await pageA.getByTestId('song-picker-select').first().click()
    await pageA.getByTestId('song-picker-select').first().click()
    await pageA.getByRole('button', { name: t('action.done') }).click()
    await expect(pageA.getByTestId('setlist-entry-row')).toHaveCount(2)

    const entry0 = pageA.getByTestId('setlist-entry-row').nth(0)
    await entry0.getByTestId('entry-expand').click()
    await entry0.getByTestId('entry-key-letter-A').click()
    await expect(entry0.getByTestId('entry-key-badge')).toHaveText('A')
    await entry0.getByTestId('entry-capo-fret-2').click()
    await expect(entry0.getByTestId('entry-capo-badge')).toContainText('2')
    await entry0.getByTestId('entry-notes-input').fill('Capo 2 opener')
    await entry0.getByTestId('entry-save-notes').click()
    await expect(entry0.getByTestId('entry-notes-preview')).toContainText('Capo 2 opener')

    const entry1 = pageA.getByTestId('setlist-entry-row').nth(1)
    await entry1.getByTestId('entry-expand').click()
    await entry1.getByTestId('entry-key-letter-D').click()
    await expect(entry1.getByTestId('entry-key-badge')).toHaveText('D')
    await entry1.getByTestId('entry-notes-input').fill('Reprise in D')
    await entry1.getByTestId('entry-save-notes').click()
    await expect(entry1.getByTestId('entry-notes-preview')).toContainText('Reprise in D')

    // Export full backup offline — never reconnect A!
    await openSettings(pageA)
    const exportPanel = pageA.getByTestId('backup-section').getByTestId('export-panel')
    await exportPanel.getByRole('button', { name: t('backup.exportAction') }).click()
    await expect(exportPanel).toHaveAttribute('data-state', 'ready')
    const [download] = await Promise.all([
      pageA.waitForEvent('download'),
      exportPanel.getByRole('button', { name: t('export.save') }).click(),
    ])
    const backupZipBytes = await readFile(await download.path())
    expect(backupZipBytes.byteLength).toBeGreaterThan(500)

    // Assert Profile A NEVER pushed anything to the server.
    expect(proxySeeded.requests((p) => p.startsWith('/api/sync/push'))).toEqual([])
    await sessionA.close()
    sessions.pop()

    // 2. Profile B: fresh 0-song install on unseeded D1 -> go offline -> restore backup ZIP!
    const profileB = await newProfile()
    profiles.push(profileB)
    const sessionB = await launch(profileB)
    sessions.push(sessionB)
    const { page: pageB, context: ctxB } = sessionB
    await pageB.goto(`${proxyFresh.origin}/library`)
    await waitForShell(pageB, 'verified')
    await expect(pageB.getByText(t('empty.library.headline'))).toBeVisible({ timeout: 30_000 })
    await ctxB.setOffline(true)

    await openSettings(pageB)
    await pageB.getByTestId('backup-restore-open').click()
    await pageB.getByTestId('backup-file-input').setInputFiles({
      name: 'alabaster-backup-2026-12-09.zip',
      mimeType: 'application/zip',
      buffer: backupZipBytes,
    })
    await expect(pageB.getByTestId('backup-preview-summary')).toBeVisible()
    // On an empty target, Merge/Replace mode toggle is hidden and restore runs directly.
    await expect(pageB.getByTestId('backup-restore-mode')).toHaveCount(0)
    await pageB.getByTestId('backup-restore-confirm').click()
    await expect(pageB.getByTestId('backup-restore-dialog')).toHaveCount(0)
    await expect(pageB.getByTestId('backup-restored-status')).toContainText(t('backup.restored'))

    // Verify exact restored counts, arrangement source text, tags, and setlist overrides!
    await pageB
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await expect(pageB.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: 151 }),
    )
    await pageB.getByRole('searchbox').fill(songTitle)
    await pageB.getByRole('link', { name: new RegExp(songTitle) }).click()
    await expect(pageB.getByRole('heading', { name: songTitle })).toBeVisible()
    await expect(pageB.getByTestId('chart')).toContainText('Grace upon')
    await expect(pageB.getByTestId('chart')).toContainText('forever')
    await expect(pageB.locator('option')).toHaveCount(2)
    await pageB.getByTestId('toggle-details').click()
    await expect(pageB.getByTestId('song-details-panel')).toContainText('MD1Tag')

    await pageB
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await pageB
      .getByTestId('setlist-row')
      .filter({ hasText: 'MD1 Sunday Set' })
      .locator('a')
      .first()
      .click()
    await expect(pageB.getByTestId('setlist-date')).toHaveAttribute('datetime', '2026-12-27')
    await expect(pageB.getByTestId('setlist-date')).toContainText('2026')
    await expect(pageB.getByTestId('setlist-notes')).toContainText('MD1 set notes')
    await expect(pageB.getByTestId('setlist-entry-row')).toHaveCount(2)
    await expect(
      pageB.getByTestId('setlist-entry-row').nth(0).getByTestId('entry-key-badge'),
    ).toHaveText('A')
    await expect(
      pageB.getByTestId('setlist-entry-row').nth(0).getByTestId('entry-capo-badge'),
    ).toContainText('2')
    await expect(
      pageB.getByTestId('setlist-entry-row').nth(0).getByTestId('entry-notes-preview'),
    ).toContainText('Capo 2 opener')
    await expect(
      pageB.getByTestId('setlist-entry-row').nth(1).getByTestId('entry-key-badge'),
    ).toHaveText('D')
    await expect(
      pageB.getByTestId('setlist-entry-row').nth(1).getByTestId('entry-notes-preview'),
    ).toContainText('Reprise in D')

    // 3. Unsafe archives rejected offline with exact COPY.md notices and unchanged IDB counts!
    const beforeBad = await readDatabase(pageB, `alabaster-library-${ALICE_LIBRARY}`)
    expect(beforeBad).not.toBeNull()

    // Build zip-slip archive from the real exported backup + `../evil.chordpro` (createFolders: false).
    const loadedZip = await JSZip.loadAsync(backupZipBytes, { createFolders: false })
    loadedZip.file('../evil.chordpro', '{title: Evil}\n[G]Nope', { createFolders: false })
    const zipSlipBuffer = Buffer.from(
      await loadedZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }),
    )

    await openSettings(pageB)
    await pageB.getByTestId('backup-restore-open').click()

    // (a) Non-.zip file -> backup.restore.error.notZip
    await pageB.getByTestId('backup-file-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a zip', 'utf8'),
    })
    await expect(pageB.getByTestId('backup-restore-error')).toHaveText(
      t('backup.restore.error.notZip'),
    )
    expect((await readDatabase(pageB, `alabaster-library-${ALICE_LIBRARY}`))?.counts).toEqual(
      beforeBad?.counts,
    )

    // (b) Corrupted .zip bytes -> backup.restoreRejected
    await pageB.getByTestId('backup-file-input').setInputFiles({
      name: 'corrupt.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('PK\x03\x04corrupted-garbage-bytes', 'utf8'),
    })
    await expect(pageB.getByTestId('backup-restore-error')).toHaveText(t('backup.restoreRejected'))
    expect((await readDatabase(pageB, `alabaster-library-${ALICE_LIBRARY}`))?.counts).toEqual(
      beforeBad?.counts,
    )

    // (c) Valid backup ZIP + `../evil.chordpro` zip-slip entry -> backup.restoreRejected
    await pageB.getByTestId('backup-file-input').setInputFiles({
      name: 'zip-slip.zip',
      mimeType: 'application/zip',
      buffer: zipSlipBuffer,
    })
    await expect(pageB.getByTestId('backup-restore-error')).toHaveText(t('backup.restoreRejected'))
    expect((await readDatabase(pageB, `alabaster-library-${ALICE_LIBRARY}`))?.counts).toEqual(
      beforeBad?.counts,
    )

    await sessionB.close()
    sessions.pop()

    // 4. Profile C: Bob (12 seeded songs) -> offline Merge With Songbook -> union with zero overwrites!
    proxySeeded.mode = signedIn('bob')
    const profileC = await newProfile()
    profiles.push(profileC)
    const sessionC = await launch(profileC)
    sessions.push(sessionC)
    const { page: pageC, context: ctxC } = sessionC
    await pageC.goto(`${proxySeeded.origin}/library`)
    await waitForShell(pageC, 'verified')
    await expect(pageC.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: 12 }),
      { timeout: 30_000 },
    )
    await ctxC.setOffline(true)

    await openSettings(pageC)
    await pageC.getByTestId('backup-restore-open').click()
    await pageC.getByTestId('backup-file-input').setInputFiles({
      name: 'alice-backup.zip',
      mimeType: 'application/zip',
      buffer: backupZipBytes,
    })
    await expect(pageC.getByTestId('backup-restore-mode')).toBeVisible()
    await pageC.getByTestId('backup-mode-merge').click()
    await pageC.getByTestId('backup-restore-confirm').click()
    await expect(pageC.getByTestId('backup-restore-dialog')).toHaveCount(0)

    await pageC
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    // Union: Bob's 12 existing songs + Alice's 151 backed-up songs = 163 total songs!
    await expect(pageC.getByTestId('song-count')).toHaveText(
      format('library.count.other', { count: 163 }),
    )
    const bobDb = await readDatabase(pageC, `alabaster-library-${BOB_LIBRARY}`)
    expect(bobDb?.counts.songs).toBe(163)
    await pageC.getByRole('searchbox').fill('Long 1')
    await expect(pageC.getByRole('link', { name: /^Long 1$/ })).toBeVisible()
    await pageC.getByRole('searchbox').fill(songTitle)
    await expect(pageC.getByRole('link', { name: new RegExp(songTitle) })).toBeVisible()
  })
})

// =================================================================================================
// MD-2: Quota Exhaustion (429), Service Outage (503), and Stale-Device Deletion Non-Resurrection
// =================================================================================================
test.describe('Milestone D — MD-2: quota/outage resilience (429/503) & stale-device deletion non-resurrection', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  const profiles: string[] = []
  const sessions: AppSession[] = []

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'md2-resilience',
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

  test.beforeEach(() => {
    proxy.mode = signedIn('alice')
    proxy.overrides = []
    proxy.faults = []
  })

  test.afterEach(async () => {
    while (sessions.length > 0) await sessions.pop()?.close()
    while (profiles.length > 0) {
      const dir = profiles.pop()
      if (dir !== undefined) await removeProfile(dir)
    }
  })

  test('honors 429 RATE_LIMITED and 503 SERVICE_UNAVAILABLE Retry-After without losing outbox or blocking Performance Mode', async () => {
    test.setTimeout(120_000)
    const profileA = await newProfile()
    profiles.push(profileA)
    const sessionA = await launch(profileA)
    sessions.push(sessionA)
    const { page, context } = sessionA
    await enrollAlice(page, proxy.origin)

    // Create a brand-new song offline.
    await context.setOffline(true)
    await page.getByRole('link', { name: t('action.newSong') }).click()
    await page.locator('input[name="title"]').fill('MD2 Quota Song')
    await page.getByRole('button', { name: t('action.save') }).click()
    await expect(page.getByRole('heading', { name: 'MD2 Quota Song' })).toBeVisible()

    const outboxBefore = (await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))?.counts
      .outbox
    expect(outboxBefore).toBeGreaterThan(0)

    // Arm 3× 429 RATE_LIMITED (Retry-After: 2) followed by 3× 503 SERVICE_UNAVAILABLE (Retry-After: 1) on /api/sync/push.
    // Both strictly override the 5 s / 10 s default cooldowns while proving Retry-After gaps end-to-end.
    proxy.fault(
      (p) => p.startsWith('/api/sync/push'),
      () => ({
        status: 429,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'retry-after': '2',
          'cache-control': 'no-store',
        },
        body: envelopeBody('RATE_LIMITED', 'Too many requests'),
      }),
      3,
    )
    proxy.fault(
      (p) => p.startsWith('/api/sync/push'),
      () => ({
        status: 503,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'retry-after': '1',
          'cache-control': 'no-store',
        },
        body: envelopeBody('SERVICE_UNAVAILABLE', 'Temporarily unavailable'),
      }),
      3,
    )

    await openSettings(page)
    await context.setOffline(false)

    // After 3× 429 attempts, Settings -> Sync enters paused with truthful COPY.md text (never raw 429/503).
    await expect(page.getByTestId('sync-section')).toHaveAttribute('data-sync-status', 'paused', {
      timeout: 20_000,
    })
    await expect(page.getByTestId('sync-status-line')).toHaveText(t('sync.paused'))
    await expect(page.getByTestId('sync-section')).not.toContainText('429')
    await expect(page.getByTestId('sync-section')).not.toContainText('503')
    await expect(page.getByTestId('sync-now-button')).toBeDisabled()

    // Outbox is completely preserved in IndexedDB!
    const outboxDuringFault = (await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))
      ?.counts.outbox
    expect(outboxDuringFault).toBe(outboxBefore)

    // Verify Performance Mode stays completely usable and fires ZERO /api/* requests while performing.
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await page.getByRole('searchbox').fill('MD2 Quota Song')
    await page.getByRole('link', { name: /MD2 Quota Song/ }).click()
    await page.getByTestId('perform-song').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    const apiBeforePerf = proxy.requests((p) => p.startsWith('/api/')).length
    await expect(page.getByTestId('perf-title')).toHaveText('MD2 Quota Song')
    expect(proxy.requests((p) => p.startsWith('/api/')).length).toBe(apiBeforePerf)
    await page.getByTestId('perf-exit').click()

    // Return to Settings: automatic retry-timer hits the 3× 503 faults, respects Retry-After, then converges cleanly!
    await openSettings(page)
    await expect(page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 25_000,
    })

    // Confirm both 429 and 503 legs executed and respected their Retry-After gaps on /api/sync/push.
    const pushes = proxy.requests((p) => p.startsWith('/api/sync/push'))
    const pushes429 = pushes.filter((e) => e.status === 429)
    const pushes503 = pushes.filter((e) => e.status === 503)
    const pushes200 = pushes.filter((e) => e.status === 200)
    expect(pushes429).toHaveLength(3)
    expect(pushes503).toHaveLength(3)
    expect(pushes200.length).toBeGreaterThanOrEqual(1)
    const last429 = pushes429.at(-1)
    const first503 = pushes503[0]
    expect(last429).toBeDefined()
    expect(first503).toBeDefined()
    expect((first503?.at ?? 0) - (last429?.at ?? 0)).toBeGreaterThanOrEqual(1_900)
    const last503 = pushes503.at(-1)
    const first200 = pushes200[0]
    expect(last503).toBeDefined()
    expect(first200).toBeDefined()
    expect((first200?.at ?? 0) - (last503?.at ?? 0)).toBeGreaterThanOrEqual(900)

    const outboxAfter = (await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))?.counts
      .outbox
    expect(outboxAfter).toBe(0)
  })

  test('tombstones delete cleanly on quiet stale device and never silently resurrect when edited offline on a stale device', async () => {
    test.setTimeout(120_000)
    const profileA = await newProfile()
    const profileB = await newProfile()
    profiles.push(profileA, profileB)
    const sessionA = await launch(profileA)
    const sessionB = await launch(profileB)
    sessions.push(sessionA, sessionB)
    const { page: pageA } = sessionA
    const { page: pageB, context: ctxB } = sessionB

    // Wait for both profiles to enroll (note prior test added 1 song, so wait on song-count visible).
    await pageA.goto(`${proxy.origin}/library`)
    await waitForShell(pageA, 'verified')
    await expect(pageA.getByTestId('song-count')).toBeVisible({ timeout: 30_000 })

    await pageB.goto(`${proxy.origin}/library`)
    await waitForShell(pageB, 'verified')
    await expect(pageB.getByTestId('song-count')).toBeVisible({ timeout: 30_000 })

    const conflictTitle = 'MD2 Delete Conflict Song'
    const cleanTitle = 'MD2 Clean Delete Song'

    // Device A creates two brand-new songs (never mutating seeded rows) and syncs them.
    for (const title of [conflictTitle, cleanTitle]) {
      await pageA
        .getByRole('link', { name: t('nav.library') })
        .first()
        .click()
      await pageA.getByRole('link', { name: t('action.newSong') }).click()
      await pageA.locator('input[name="title"]').fill(title)
      await pageA.getByRole('button', { name: t('action.save') }).click()
      await expect(pageA.getByRole('heading', { name: title })).toBeVisible()
    }
    await openSettings(pageA)
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Device B pulls both songs so both devices hold rev 1.
    await openSettings(pageB)
    await pageB.getByTestId('sync-now-button').click()
    await expect(pageB.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })
    await pageB
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageB.getByRole('searchbox').fill(conflictTitle)
    await expect(pageB.getByRole('link', { name: new RegExp(conflictTitle) })).toBeVisible()

    // Take Device B offline and edit Delete Conflict Song's details (leaving Clean Delete Song untouched).
    await ctxB.setOffline(true)
    await pageB.getByRole('link', { name: new RegExp(conflictTitle) }).click()
    await pageB.getByTestId('song-more').click()
    await pageB
      .getByTestId('song-menu')
      .getByRole('menuitem', { name: t('action.editDetails') })
      .click()
    await pageB.locator('textarea[name="notes"]').fill('Edited offline on stale Device B')
    await pageB.getByRole('button', { name: t('action.save') }).click()
    await expect(pageB.getByRole('heading', { name: conflictTitle })).toBeVisible()

    // Device A deletes BOTH songs and syncs tombstones to the server.
    for (const title of [conflictTitle, cleanTitle]) {
      await pageA
        .getByRole('link', { name: t('nav.library') })
        .first()
        .click()
      await pageA.getByRole('searchbox').fill(title)
      await pageA.getByRole('link', { name: new RegExp(title) }).click()
      await pageA.getByTestId('song-more').click()
      await pageA
        .getByTestId('song-menu')
        .getByRole('menuitem', { name: t('action.deleteSong') })
        .click()
      await pageA
        .getByRole('alertdialog')
        .getByRole('button', { name: t('action.deleteSong') })
        .click()
      await expect(pageA.getByRole('link', { name: new RegExp(title) })).toHaveCount(0)
    }
    await openSettings(pageA)
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })

    // Reconnect stale Device B -> Clean Delete Song vanishes via tombstone, Conflict Song surfaces remoteDeleted!
    await ctxB.setOffline(false)
    await expect(pageB.getByTestId('song-conflict-notice')).toBeVisible({ timeout: 15_000 })
    await expect(pageB.getByTestId('song-conflict-notice')).toContainText(
      format('sync.conflict.remoteDeletedHeadline', { title: conflictTitle }),
    )

    // Verify Device A STILL lacks both deleted songs even after Sync Now (never silently resurrected!).
    await pageA.getByTestId('sync-now-button').click()
    await expect(pageA.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })
    await pageA
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageA.getByRole('searchbox').fill(conflictTitle)
    await expect(pageA.getByRole('link', { name: new RegExp(conflictTitle) })).toHaveCount(0)

    // Verify Clean Delete Song disappeared cleanly on Device B.
    await pageB
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageB.getByRole('searchbox').fill(cleanTitle)
    await expect(pageB.getByRole('link', { name: new RegExp(cleanTitle) })).toHaveCount(0)

    // Open Conflict Review on Device B and explicitly pick Keep Deleted -> tombstones B's copy & clears outbox!
    await pageB.getByTestId('sync-conflict-compare').click()
    await expect(pageB.getByTestId('conflict-review-dialog')).toBeVisible()
    await expect(pageB.getByTestId('conflict-headline')).toHaveText(
      format('sync.conflict.remoteDeletedHeadline', { title: conflictTitle }),
    )
    await pageB.getByTestId('conflict-keep-deleted').click()
    await expect(pageB.getByTestId('conflict-review-dialog')).toBeHidden({ timeout: 15_000 })

    await openSettings(pageB)
    await expect(pageB.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'), {
      timeout: 15_000,
    })
    expect((await readDatabase(pageB, `alabaster-library-${ALICE_LIBRARY}`))?.counts.outbox).toBe(0)
    await pageB
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await pageB.getByRole('searchbox').fill(conflictTitle)
    await expect(pageB.getByRole('link', { name: new RegExp(conflictTitle) })).toHaveCount(0)
  })
})

// =================================================================================================
// MD-3: Multi-Viewport Responsive, 44x44 Touch Targets, Light/Dark WCAG 2.2 AA, Headerless & CSP
// =================================================================================================
test.describe('Milestone D — MD-3: multi-viewport responsive, touch-target, a11y & chart-safety sweep', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'md3-a11y-sweep',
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

  test('iPhone (390×844), iPad (820×1180) & Mac (1280×800): all enrolled P0 screens pass a11y, 44×44 targets, overflow, headerless display & CSP/network isolation', async () => {
    test.setTimeout(180_000)
    session = await launch(profile, {
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page, context } = session

    await enrollAlice(page, proxy.origin)
    // Go completely offline BEFORE importing or sweeping so zero /api/me races can occur.
    await context.setOffline(true)

    const externalRequests: string[] = []
    context.on('request', (req) => {
      const url = new URL(req.url())
      if (url.origin !== proxy.origin) externalRequests.push(req.url())
    })

    // Import headerless-hymn.chordpro & joyful-joyful.chordpro offline.
    const [headerlessBytes, joyfulBytes] = await Promise.all([
      readFile(resolve(CORPUS_DIR, 'headerless-hymn.chordpro')),
      readFile(resolve(CORPUS_DIR, 'joyful-joyful.chordpro')),
    ])

    await page.getByRole('link', { name: t('action.importCharts') }).click()
    await expect(page.getByTestId('import-view')).toBeVisible()
    await assertResponsiveAndClean(page, 'iPhone /import', 390)

    await page.getByTestId('import-files').setInputFiles([
      { name: 'headerless-hymn.chordpro', mimeType: 'text/plain', buffer: headerlessBytes },
      { name: 'joyful-joyful.chordpro', mimeType: 'text/plain', buffer: joyfulBytes },
    ])
    await expect(page.getByTestId('import-commit')).toBeEnabled({ timeout: 15_000 })
    await page.getByTestId('import-commit').click()
    await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 15_000 })

    // Sweep /library & /tools (full light/dark axe + 44×44 + overflow at iPhone)
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
    await assertResponsiveAndClean(page, 'iPhone /library', 390)

    await page
      .getByRole('link', { name: t('nav.tools') })
      .first()
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tools')
    await assertResponsiveAndClean(page, 'iPhone /tools', 390)

    // Sweep /songs/:id on headerless-hymn.chordpro (zero header directives, hasExtraDetails === false)
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await page.getByRole('searchbox').fill('headerless-hymn')
    await page.getByRole('link', { name: /^headerless-hymn$/ }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('headerless-hymn')
    await expect(page.getByTestId('song-view')).toContainText('Last edited')
    await expect(page.getByTestId('toggle-details')).toHaveCount(0)
    await expect(page.getByTestId('chart')).toContainText('mighty')
    await expect(page.getByTestId('chart')).toContainText('fortress')
    const headerlessUrl = page.url()
    await assertResponsiveAndClean(page, 'iPhone /songs (headerless)', 390)

    // Verify PerformanceView on the headerless chart: perf-title present, perf-key-summary absent, +/- transpose changes chords!
    await page.getByTestId('perform-song').click()
    await expect(page.getByTestId('perf-title')).toHaveText('headerless-hymn')
    await expect(page.getByTestId('perf-key-summary')).toHaveCount(0)
    const firstRealChord = page
      .locator('[data-testid="chart-chord"][data-chord-status="ok"]')
      .first()
    const firstChordBefore = await firstRealChord.innerText()
    expect(firstChordBefore).toBe('C')
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(firstRealChord).not.toHaveText(firstChordBefore)
    const performUrl = page.url()
    await assertResponsiveAndClean(page, 'iPhone /perform (light/dark)', 390)

    // Check light + high-contrast and dark + high-contrast in PerformanceView (all 4 contrast modes)
    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-theme-light').click()
    await page.getByTestId('perf-contrast-high').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await seriousAxeViolations(page, 'iPhone /perform (light high-contrast)')).toEqual([])

    await page.getByTestId('perf-open-settings').click()
    await page.getByTestId('perf-tab-display').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await page.getByTestId('perf-settings-done').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await seriousAxeViolations(page, 'iPhone /perform (dark high-contrast)')).toEqual([])
    await page.getByTestId('perf-exit').click()

    // Sweep /songs/:id on joyful-joyful.chordpro ({image src="https://example.invalid/..."} + <script> text)
    await page
      .getByRole('link', { name: t('nav.library') })
      .first()
      .click()
    await page.getByRole('searchbox').fill('Joyful, Joyful')
    await page.getByRole('link', { name: /Joyful, Joyful, We Adore Thee/ }).click()
    await expect(page.getByTestId('chart')).toBeVisible()
    await expect(page.getByTestId('chart')).toContainText('<script>alert(1)</script>')
    expect(
      await page.locator('[data-testid="chart"] img, [data-testid="chart"] script').count(),
    ).toBe(0)
    await assertResponsiveAndClean(page, 'iPhone /songs (untrusted chart)', 390)

    // Sweep /setlists & /setlists/:id
    await page
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setlists')
    await assertResponsiveAndClean(page, 'iPhone /setlists', 390)

    await page.getByTestId('setlist-row').first().locator('a').first().click()
    await expect(page.getByTestId('setlist-entry-row').first()).toBeVisible()
    const setlistDetailUrl = page.url()
    await assertResponsiveAndClean(page, 'iPhone /setlists/:id', 390)

    // Sweep /settings (Account, Sync, Backup)
    await openSettings(page)
    await assertResponsiveAndClean(page, 'iPhone /settings', 390)

    // Verify responsive overflow + 44×44 targets across iPad (820×1180) and Mac (1280×800) on all P0 screens
    // without repeating identical DOM axe scans or re-enrolling 150 songs.
    const checkViewportBounds = async (label: string, width: number): Promise<void> => {
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
      expect(scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(width)
      expect(await targetsAtLeast44(page), `${label} <44×44 targets`).toEqual([])
    }

    for (const vp of [
      { name: 'iPad', width: 820, height: 1180 },
      { name: 'Mac', width: 1280, height: 800 },
    ] as const) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      for (const [url, readySelector] of [
        [`${proxy.origin}/import`, '[data-testid="import-view"]'],
        [`${proxy.origin}/library`, '[data-testid="song-row"]'],
        [`${proxy.origin}/tools`, '[data-testid="tools-view"]'],
        [headerlessUrl, '[data-testid="chart"]'],
        [performUrl, '[data-testid="performance-view"]'],
        [`${proxy.origin}/setlists`, '[data-testid="setlist-row"]'],
        [setlistDetailUrl, '[data-testid="setlist-entry-row"]'],
        [`${proxy.origin}/settings`, '[data-testid="settings-appearance"]'],
      ] as const) {
        await page.goto(url)
        await expect(page.locator(readySelector).first()).toBeVisible()
        await checkViewportBounds(`${vp.name} ${new URL(url).pathname}`, vp.width)
      }
    }

    expect(externalRequests).toEqual([])
    expect(await session.violations()).toEqual([])
  })
})
