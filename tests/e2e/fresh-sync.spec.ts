import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'
import { localD1SqlitePath } from '../worker/support/paths.ts'
import { AccessProxy } from './support/access-proxy.ts'
import {
  launch,
  newProfile,
  openSettings,
  readDatabase,
  removeProfile,
  waitForShell,
} from './support/app.ts'
import { BUILD_FRESH } from './support/builds.ts'
import { startWranglerDev } from './support/wrangler-dev.ts'

const library = '20000000-0000-4000-8000-000000000001'
const owner = '10000000-0000-4000-8000-000000000001'
const database = `alabaster-library-${library}`
const counts = async (page: Page) => (await readDatabase(page, database))?.counts

async function localInventory(page: Page) {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onupgradeneeded = () => {
        request.transaction?.abort()
      }
      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(request.error ?? new Error('Missing library'))
      }
    })
    try {
      const tx = db.transaction(['intents', 'shadow', 'arrangements'])
      const intents = tx.objectStore('intents')
      const rows = intents.getAll()
      const accepted = intents.index('acceptedVersions').count()
      const shadow = tx.objectStore('shadow').getAll()
      const arrangements = tx.objectStore('arrangements').getAll()
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => {
          resolve()
        }
        tx.onabort = () => {
          reject(tx.error ?? new Error('Inventory failed'))
        }
      })
      const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).length
      const sources = (arrangements.result as { source: string }[]).map((row) => row.source)
      return {
        intentBytes: bytes(rows.result),
        shadowBytes: bytes(shadow.result),
        acceptedVersions: accepted.result,
        both: sources.includes('First inspection') && sources.includes('Later offline inspection'),
      }
    } finally {
      db.close()
    }
  }, database)
}

// Read the running local clone, never a configured remote binding. Only aggregate counters leave it.
function inventory(persist: string) {
  const db = new DatabaseSync(localD1SqlitePath(persist), { readOnly: true })
  try {
    return db
      .prepare(
        `SELECT
      50000-writes_left AS writes, 2500000-reads_left AS reads,
      50000-requests_left AS requests, 10000000-bytes_left AS growth,
      (SELECT COUNT(*) FROM devices) AS devices,
      (SELECT COUNT(*) FROM sync_v2_versions) AS versions,
      (SELECT COUNT(*) FROM sync_v2_activity) AS activity,
      (SELECT COUNT(*) FROM sync_v2_ledger) AS outcomes,
      (SELECT COUNT(*) FROM sync_v2_ledger WHERE user_id<>? OR library_id<>?) AS foreignWork,
      (SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size) AS bytes
      FROM sync_v2_control WHERE library_id=?`,
      )
      .get(owner, library, library)
  } finally {
    db.close()
  }
}

async function edit(page: Page, text: string, previous?: string) {
  await page.getByRole('link', { name: /Inventory 1/ }).click()
  await page.getByTestId('edit-chart').click()
  await page.getByTestId('mode-source').click()
  await page.locator('[data-testid="source-editor"] .cm-content').click()
  await page.keyboard.press('ControlOrMeta+A')
  if (previous) {
    await page.keyboard.insertText(previous)
    await expect.poll(() => counts(page)).toMatchObject({ commands: 1 })
    await page.keyboard.press('ControlOrMeta+A')
  }
  await page.keyboard.insertText(text)
  await page.getByTestId('editor-done').click()
  await expect(page.getByRole('heading', { name: 'Inventory 1' })).toBeVisible()
  await expect.poll(() => counts(page)).toMatchObject({ commands: previous ? 2 : 1 })
  await openSettings(page)
}

async function checkBackup(page: Page) {
  const panel = page.getByTestId('backup-section').getByTestId('export-panel')
  await panel.getByRole('button', { name: t('backup.exportAction') }).click()
  await expect(panel).toHaveAttribute('data-state', 'ready')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: t('export.save') }).click(),
  ])
  const bytes = readFileSync(await download.path())
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const manifest = await zip.file('backup.json')?.async('string')
  expect(JSON.parse(manifest ?? 'null')).toMatchObject({
    schemaVersion: 2,
    coverage: 'complete',
    counts: { entities: 12 },
  })
  const contents = (
    await Promise.all(Object.values(zip.files).map((file) => file.async('string')))
  ).join('\n')
  expect(contents.includes('First inspection')).toBe(true)
  expect(contents.includes('Initial offline inspection')).toBe(true)
  expect(contents.includes('Later offline inspection')).toBe(true)
  expect(contents.includes(owner) || contents.includes(library)).toBe(false)
  await expect(page.getByTestId('backup-last-exported')).not.toHaveText(t('backup.neverExported'))
  // Inspect the actual ZIP offline, without resolving the live conflict or
  // submitting its historical changes. This device already has local work.
  const before = await counts(page)
  const open = page.getByTestId('backup-restore-open')
  await open.click()
  const dialog = page.getByTestId('backup-restore-dialog')
  await dialog.getByTestId('backup-file-input').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/zip',
    buffer: bytes,
  })
  const include = dialog.getByTestId('include-archived')
  await expect(include).toHaveAttribute('aria-checked', 'false')
  await expect(dialog.getByTestId('archived-local')).toContainText('Initial offline inspection')
  await expect(dialog.getByTestId('archived-remote')).toContainText('First inspection')
  await include.focus()
  await include.press('Space')
  await expect(include).toHaveAttribute('aria-checked', 'true')
  for (const side of ['local', 'remote']) {
    const version = dialog.getByTestId(`archived-${side}`)
    await expect(version).toContainText(t('backup.archived.draft'))
    await expect(version).toContainText(`Inventory 1 ${t('backup.archived.recoveredSuffix')}`)
  }
  await dialog.getByRole('button', { name: t('action.cancel') }).click()
  await expect(dialog).toBeHidden()
  expect(await counts(page)).toEqual(before)
  await expect(page.getByTestId('backup-restored-status')).toBeEmpty()
  return bytes.length
}

test('@webkit #47 fresh sync: six records, three devices, stale offline edit and complete backup', async () => {
  const dev = await startWranglerDev({
    name: 'fresh-sync',
    env: 'production',
    assets: BUILD_FRESH.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
  })
  const proxy = await AccessProxy.start(dev.origin)
  const profiles: string[] = []
  const enroll = async () => {
    const profile = await newProfile()
    profiles.push(profile)
    const session = await launch(profile)
    await session.page.goto(`${proxy.origin}/library`)
    await waitForShell(session.page, 'verified')
    await expect(session.page.getByRole('link', { name: t('action.newSong') })).toBeVisible()
    return session
  }
  const requests = () => proxy.requests((path) => path.startsWith('/api/'))
  try {
    const first = await enroll()
    await expect.poll(() => counts(first.page)).toMatchObject({ songs: 0, commands: 0 })
    await first.context.setOffline(true)
    for (let index = 1; index <= 6; index++) {
      const title = `Inventory ${String(index)}`
      await first.page.getByRole('link', { name: t('action.newSong') }).click()
      await first.page.locator('input[name="title"]').fill(title)
      await first.page.getByRole('button', { name: t('action.save') }).click()
      await expect(first.page.getByRole('heading', { name: title })).toBeVisible()
      await first.page
        .getByRole('link', { name: t('nav.library'), exact: true })
        .first()
        .click()
    }
    expect(await counts(first.page)).toMatchObject({ songs: 6, arrangements: 6, commands: 6 })
    await openSettings(first.page)
    await first.context.setOffline(false)
    await expect(first.page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'))
    expect(await counts(first.page)).toMatchObject({ commands: 0, shadow: 12, intents: 6 })
    const second = await enroll()
    const third = await enroll()
    for (const { page } of [second, third]) {
      await expect(page.getByTestId('song-count')).toHaveText(
        format('library.count.other', { count: 6 }),
      )
      expect(await counts(page)).toMatchObject({ arrangements: 6, shadow: 12, commands: 0 })
    }
    const populated = inventory(dev.persist)
    expect(populated).toMatchObject({ devices: 3, versions: 12, outcomes: 6, foreignWork: 0 })
    const initialLocal = await localInventory(first.page)
    expect(initialLocal.acceptedVersions).toBe(12)
    const initialRequests = requests().map(({ path }) => path)
    await third.context.setOffline(true)
    await second.context.setOffline(true)
    await edit(second.page, 'First inspection')
    await second.context.setOffline(false)
    await expect(second.page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'))
    await first.page.getByTestId('sync-now-button').click()
    await expect.poll(() => inventory(dev.persist)).toMatchObject({ versions: 13, outcomes: 7 })
    await first.page
      .getByRole('link', { name: t('nav.library'), exact: true })
      .first()
      .click()
    await first.page.getByRole('link', { name: /Inventory 1/ }).click()
    await expect(first.page.getByTestId('chart')).toContainText('First inspection')

    await edit(third.page, 'Later offline inspection', 'Initial offline inspection')
    await third.context.setOffline(false)
    await expect(third.page.getByTestId('sync-conflict-compare')).toBeVisible()
    await expect(third.page.getByTestId('sync-status-line')).not.toHaveText(t('sync.upToDate'))
    await third.context.setOffline(true)
    const zipBytes = await checkBackup(third.page)
    expect(await counts(third.page)).toMatchObject({ commands: 2, arrangements: 6 })
    await third.page.getByTestId('sync-conflict-compare').click()
    await expect(third.page.getByTestId('conflict-side-local')).toContainText(
      'Later offline inspection',
    )
    await expect(third.page.getByTestId('conflict-side-remote')).toContainText('First inspection')
    await third.page.getByTestId('conflict-keep-both').click()
    await expect(third.page.getByTestId('conflict-review-dialog')).toBeHidden()
    expect(await counts(third.page)).toMatchObject({ arrangements: 6, commands: 3 })
    // The rejected operation stops automatic retries. Reconnecting cannot approve the choice.
    const pending = third.page.getByTestId('resolution-pending')
    await expect(pending).toHaveText(t('sync.resolution.pending'))
    await third.context.setOffline(false)
    const sync = third.page.getByTestId('sync-now-button')
    await expect(sync).toBeEnabled()
    await expect(pending).toBeVisible()
    expect(inventory(dev.persist)).toMatchObject({ versions: 13, outcomes: 8 })
    await sync.click()
    await expect(third.page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'))
    await expect(pending).toBeHidden()
    expect(await counts(third.page)).toMatchObject({
      commands: 0,
      alternatives: 0,
      arrangements: 7,
    })
    await openSettings(first.page)
    for (const { page } of [second, first]) {
      await page.getByTestId('sync-now-button').click()
      await expect
        .poll(() => counts(page))
        .toMatchObject({ songs: 6, arrangements: 7, commands: 0 })
      await expect(page.getByTestId('sync-status-line')).toHaveText(t('sync.upToDate'))
    }
    const recovered = inventory(dev.persist)
    expect(recovered).toMatchObject({ devices: 3, versions: 14, outcomes: 9, foreignWork: 0 })
    const local = await Promise.all([first, second, third].map(({ page }) => localInventory(page)))
    expect(local.map((profile) => profile.both)).toEqual([true, true, true])
    expect(
      requests().filter(
        ({ path }) => path.startsWith('/api/sync/') && !path.startsWith('/api/sync/v2/'),
      ),
    ).toEqual([])
    await test.info().attach('fresh-capacity', {
      contentType: 'application/json',
      body: JSON.stringify({
        populated,
        initialLocal,
        initialRequests,
        recovered,
        local,
        zipBytes,
        totalRequests: requests().length,
      }),
    })
  } finally {
    await Promise.all(profiles.map(removeProfile))
    await proxy.stop()
    await dev.stop()
  }
})
