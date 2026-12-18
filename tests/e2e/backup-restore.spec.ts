import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'
import { format as formatEs, t as tEs } from '../../src/client/copy/es.ts'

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

async function tagBackup(
  label: string,
  link?: { songId: string; tagId: string },
  archived = false,
) {
  const zip = new JSZip()
  zip.file(
    'backup.json',
    JSON.stringify({
      format: 'alabaster-backup',
      schemaVersion: 1,
      exportedAt: '2026-12-14T00:00:00Z',
      appVersion: '1.9.0',
      songs: link
        ? [
            {
              id: link.songId,
              title: 'Box',
              language: null,
              alternateTitle: null,
              sourceReference: null,
              notes: null,
              isDraft: false,
              isArchived: false,
              isFavorite: false,
              updatedAt: 1,
            },
          ]
        : [],
      arrangements: [],
      setlists: [],
      setlistEntries: [],
      tags: archived ? [] : [{ id: link?.tagId ?? crypto.randomUUID(), label, updatedAt: 1 }],
      songTags: link ? [{ ...link, id: crypto.randomUUID(), updatedAt: 1 }] : [],
      openConflicts: archived
        ? [
            {
              id: crypto.randomUUID(),
              entityId: crypto.randomUUID(),
              entityType: 'tag',
              createdAt: 1,
              localDeleted: true,
              local: { label: 'Old' },
              remote: { label },
            },
          ]
        : [],
      preferences: {},
    }),
  )
  return {
    name: 'probe.zip',
    mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  }
}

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

  for (const locale of ['en', 'es']) {
    const localized = locale === 'es' ? tEs : t
    const localizedFormat = locale === 'es' ? formatEs : format

    test(`Replace protects tag identity and focuses stale conflict guidance (${locale}) @webkit`, async () => {
      session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
      const { page, context } = session
      await enrollAlice(page, proxy.origin)
      await context.setOffline(true)
      await page
        .getByRole('link', { name: t('nav.settings'), exact: true })
        .first()
        .click()
      if (locale === 'es') await page.getByTestId('settings-language-es').click()
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      const libraryId = '20000000-0000-4000-8000-000000000001'
      const database = `alabaster-library-${libraryId}`
      const dialog = page.getByTestId('backup-restore-dialog')
      const replace = dialog.getByTestId('backup-mode-replace')
      const confirm = dialog.getByTestId('backup-restore-confirm')
      const cancel = dialog.getByRole('button', { name: localized('action.cancel') })
      async function preview(label: string) {
        await page.getByTestId('backup-restore-open').click()
        await dialog.getByTestId('backup-file-input').setInputFiles(await tagBackup(label))
        await expect(dialog.getByTestId('backup-preview-summary')).toBeVisible()
      }

      const initial = await readDatabase(page, database)
      // The existing Adoración tag has a different ID and no local duplicate.
      await preview('ADORACION')
      await expect(confirm).toHaveCount(0)
      await replace.click()
      const warning = dialog.locator('#backup-replace-cleanup')
      const guidance = localizedFormat('backup.restore.tagIdentityConflict', { tag: 'Adoración' })
      await expect(warning).toHaveText(guidance)
      await expect(warning).toBeFocused()
      await expect(replace).toHaveAccessibleDescription(guidance)
      await expect(confirm).toHaveCount(0)
      await expect(dialog.getByTestId('backup-preview-effect')).toHaveCount(0)
      await dialog.getByTestId('backup-mode-merge').click()
      await expect(confirm).toHaveCount(0)
      await expect(dialog.locator('#backup-no-changes')).toBeFocused()
      await expect(warning).toBeEmpty()
      await dialog.getByRole('button', { name: localized('action.done') }).click()
      expect(await readDatabase(page, database)).toEqual(initial)

      for (const mode of ['merge', 'replace'] as const) {
        const label = `Incoming ${mode}`
        await preview(label)
        if (mode === 'replace') await replace.click()
        await expect(confirm).toBeEnabled()
        // Simulate an open conflict arriving from a peer while this preview is paused.
        await page.evaluate(
          ({ database, libraryId, label, mode }) =>
            new Promise<void>((resolve, reject) => {
              const request = indexedDB.open(database)
              request.onerror = () => {
                reject(request.error ?? new Error('Open failed'))
              }
              request.onsuccess = () => {
                const db = request.result
                const tx = db.transaction('conflicts', 'readwrite')
                const suffix = mode === 'merge' ? '3' : '4'
                tx.objectStore('conflicts').add({
                  id: crypto.randomUUID(),
                  libraryId,
                  entityType: 'tag',
                  entityId: `90000001-0000-4000-8000-00000000000${suffix}`,
                  status: 'open',
                  baseRevision: 1,
                  remoteRevision: 2,
                  createdAt: 1,
                  local: { label: mode === 'merge' ? 'Fast' : 'Slow' },
                  remote: { label },
                })
                tx.oncomplete = () => {
                  resolve()
                }
                tx.onabort = () => {
                  reject(tx.error ?? new Error('Conflict insert failed'))
                }
                db.close()
              }
            }),
          { database, libraryId, label, mode },
        )
        const before = await readDatabase(page, database)
        await confirm.focus()
        await confirm.press('Enter')
        const alert = dialog.getByTestId('backup-tag-conflict')
        await expect(alert).toHaveRole('alert')
        await expect(alert).toHaveText(localized('backup.restore.tagConflict'))
        await expect(alert).toBeFocused()
        await expect(dialog.getByTestId(`backup-mode-${mode}`)).toHaveAccessibleDescription(
          localized('backup.restore.tagConflict'),
        )
        await expect(dialog.getByTestId('backup-restore-error')).toBeEmpty()
        await expect(confirm).toHaveCount(0)
        expect(await readDatabase(page, database)).toEqual(before)
        await cancel.click()
      }
    })

    test(`Outstanding deletions block restore and stale guidance receives focus (${locale}) @webkit`, async () => {
      session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
      const { page, context } = session
      await enrollAlice(page, proxy.origin)
      await context.setOffline(true)
      await page
        .getByRole('link', { name: t('nav.settings'), exact: true })
        .first()
        .click()
      if (locale === 'es') await page.getByTestId('settings-language-es').click()
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      const libraryId = '20000000-0000-4000-8000-000000000001'
      const database = `alabaster-library-${libraryId}`
      const dialog = page.getByTestId('backup-restore-dialog')
      const confirm = dialog.getByTestId('backup-restore-confirm')
      const error = dialog.getByTestId('backup-restore-error')
      const warning = dialog.locator('#backup-replace-cleanup')
      const open = async (file: Awaited<ReturnType<typeof tagBackup>>) => {
        await page.getByTestId('backup-restore-open').click()
        await dialog.getByTestId('backup-file-input').setInputFiles(file)
        await expect(dialog.getByTestId('backup-preview-summary')).toBeVisible()
      }
      for (const type of ['tag', 'songTag', 'recovered'] as const) {
        const label = `Sample ${type}`
        const songId = crypto.randomUUID()
        const tagId = crypto.randomUUID()
        const id = crypto.randomUUID()
        const file = await tagBackup(
          label,
          type === 'songTag' ? { songId, tagId } : undefined,
          type === 'recovered',
        )
        // A separate connection changes only the queue after the preview has read its tombstones.
        const change = async (queue: boolean) => {
          await page.evaluate(
            ({ database, libraryId, label, songId, tagId, id, type, queue }) =>
              new Promise<void>((resolve, reject) => {
                const request = indexedDB.open(database)
                request.onerror = () => {
                  reject(request.error ?? new Error('Open failed'))
                }
                request.onsuccess = () => {
                  const db = request.result
                  const tx = db.transaction(['tags', 'songs', 'songTags', 'outbox'], 'readwrite')
                  const row = { libraryId, revision: 1, updatedAt: 1, deletedAt: null }
                  const tag = { ...row, label, normalizedLabel: label.toLowerCase() }
                  if (type === 'recovered') {
                    tx.objectStore('tags').add({ ...tag, id })
                  } else if (queue) {
                    tx.objectStore('outbox').add({
                      libraryId,
                      userId: '10000000-0000-4000-8000-000000000001',
                      entityType: type,
                      entityId: id,
                      opId: crypto.randomUUID(),
                      baseRevision: 1,
                      mutation: { op: 'delete' },
                      status: 'pending',
                      attempts: 0,
                      createdAt: 2,
                    })
                  } else if (type === 'tag') {
                    tx.objectStore('tags').add({ ...tag, id, deletedAt: 2 })
                  } else {
                    tx.objectStore('tags').add({ ...tag, id: tagId })
                    tx.objectStore('songs').add({
                      ...row,
                      id: songId,
                      title: 'Box',
                      titleSort: 'box',
                      language: null,
                      isDraft: 0,
                      isArchived: 0,
                      isFavorite: 0,
                    })
                    tx.objectStore('songTags').add({ ...row, id, songId, tagId, deletedAt: 2 })
                  }
                  tx.oncomplete = () => {
                    resolve()
                  }
                  tx.onabort = () => {
                    reject(tx.error ?? new Error('Peer update failed'))
                  }
                  db.close()
                }
              }),
            { database, libraryId, label, songId, tagId, id, type, queue },
          )
        }
        if (type !== 'recovered') await change(false)
        await open(file)
        if (type === 'tag') await dialog.getByTestId('backup-mode-replace').click()
        if (type === 'recovered') await dialog.getByTestId('include-archived').click()
        await expect(confirm).toBeEnabled()
        await change(true)
        const before = await readDatabase(page, database)
        await confirm.focus()
        await confirm.press('Enter')
        if (type === 'recovered') {
          await expect(error).toHaveText(localized('backup.restore.staleNoChanges'))
          await expect(error).toBeFocused()
          await expect(confirm).toHaveCount(0)
          await expect(dialog.getByTestId('include-archived')).toHaveCount(0)
          await dialog.getByRole('button', { name: localized('action.done') }).click()
        } else {
          const guidance = localizedFormat(
            type === 'tag' ? 'backup.restore.pendingTagDelete' : 'backup.restore.pendingLinkDelete',
            { tag: label },
          )
          await expect(warning).toHaveText(guidance)
          await expect(warning).toBeFocused()
          await expect(error).toBeEmpty()
          await expect(confirm).toHaveCount(0)
          await expect(dialog.getByTestId('backup-preview-effect')).toHaveCount(0)
          const cancel = dialog.getByRole('button', { name: localized('action.cancel') })
          await cancel.click()
          await open(file)
          for (const mode of ['merge', 'replace']) {
            const toggle = dialog.getByTestId(`backup-mode-${mode}`)
            if (mode === 'replace') await toggle.click()
            await expect(toggle).toHaveAccessibleDescription(guidance)
            await expect(confirm).toHaveCount(0)
          }
          await cancel.click()
        }
        await expect(dialog).toHaveCount(0)
        expect(await readDatabase(page, database)).toEqual(before)
      }
    })

    for (const rename of [false, true]) {
      const scenario = rename
        ? 'Replace protects a pending cleanup rename'
        : 'Replace requires explicit catalog cleanup and a fresh preview'
      test(`${scenario} (${locale}) @webkit`, async () => {
        session = await launch(profile, { viewport: { width: 390, height: 844 }, touch: true })
        const { page, context } = session
        await enrollAlice(page, proxy.origin)
        await context.setOffline(true)
        await page
          .getByRole('link', { name: t('nav.settings'), exact: true })
          .first()
          .click()
        if (locale === 'es') await page.getByTestId('settings-language-es').click()
        await expect(page.locator('html')).toHaveAttribute('lang', locale)

        // The file itself is clean and would discard every duplicate on this device.
        const file = await tagBackup('Rehearsal')
        const dialog = page.getByTestId('backup-restore-dialog')
        const replace = dialog.getByTestId('backup-mode-replace')
        const confirm = dialog.getByTestId('backup-restore-confirm')
        const warning = dialog.locator('#backup-replace-cleanup')
        async function preview() {
          await page.getByTestId('backup-restore-open').click()
          await dialog.getByTestId('backup-file-input').setInputFiles(file)
          await expect(confirm).toBeEnabled()
          await replace.click()
        }
        await preview()
        await expect(dialog.getByTestId('backup-replace-warning')).toBeVisible()
        const database = 'alabaster-library-20000000-0000-4000-8000-000000000001'
        // A peer adds an independent duplicate group and a duplicate of a seeded link.
        await page.evaluate(async (name) => {
          await new Promise<void>((resolve, reject) => {
            const request = indexedDB.open(name)
            request.onerror = () => {
              reject(request.error ?? new Error('open'))
            }
            request.onsuccess = () => {
              const db = request.result
              const tx = db.transaction(['tags', 'songTags'], 'readwrite')
              const links = tx.objectStore('songTags')
              const cursor = links.openCursor()
              cursor.onsuccess = () => {
                if (!cursor.result) {
                  tx.abort()
                  return
                }
                const row = cursor.result.value as { libraryId: string }
                links.add({ ...row, id: crypto.randomUUID() })
                // Cleanup keeps the lowest ID regardless of the chosen spelling.
                for (const [id, label] of [
                  ['90000002-0000-4000-8000-000000000001', 'Tour'],
                  ['90000002-0000-4000-8000-000000000002', 'tour'],
                ] as const) {
                  tx.objectStore('tags').add({
                    id,
                    libraryId: row.libraryId,
                    label,
                    normalizedLabel: 'tour',
                    revision: 1,
                    updatedAt: 1,
                    deletedAt: null,
                  })
                }
              }
              tx.oncomplete = () => {
                resolve()
              }
              tx.onabort = () => {
                reject(tx.error ?? new Error('Missing seeded association'))
              }
              db.close()
            }
          })
        }, database)
        const before = await readDatabase(page, database)
        await confirm.click()
        for (const kind of ['duplicateTags', 'duplicateTagLinks'] as const) {
          const guidance = localized(`backup.restore.${kind}`)
          await expect(warning).toHaveRole('alert')
          await expect(warning).toHaveText(guidance)
          await expect(replace).toHaveAccessibleDescription(guidance)
          await expect(confirm).toHaveCount(0)
          await expect(dialog.getByTestId('backup-preview-effect')).toHaveCount(0)
          await expect(dialog.getByTestId('backup-replace-warning')).toHaveCount(0)
          await expect(dialog.getByTestId('backup-tag-conflict')).toBeEmpty()
          if (kind === 'duplicateTags') {
            await expect(warning).toBeFocused()
            expect(await readDatabase(page, database)).toEqual(before)
          }
          await dialog.getByTestId('backup-mode-merge').click()
          await expect(warning).toBeEmpty()
          await expect(confirm).toBeEnabled()
          await replace.click()
          await expect(warning).toHaveText(guidance)
          await dialog.getByRole('button', { name: localized('action.cancel') }).click()
          await page.getByTestId('settings-open-catalog-audit').click()
          const duplicateGroup = page
            .getByTestId('audit-tag-group')
            .filter({ has: page.getByTestId('audit-duplicate-tags') })
          if (kind === 'duplicateTags')
            await duplicateGroup.getByTestId('audit-tag-input').fill(rename ? 'tour' : 'Tour')
          const action =
            kind === 'duplicateTags'
              ? duplicateGroup.getByTestId('audit-tag-unify')
              : page.getByTestId('audit-keep-one-link')
          await action.click()
          await expect(action).toHaveCount(0)
          await page.getByTestId('audit-back-settings').click()
          await preview()
        }
        await expect(warning).toBeEmpty()
        const afterCleanup = await readDatabase(page, database)
        if (rename) {
          const alert = dialog.getByTestId('backup-tag-conflict')
          await expect(alert).toHaveText(localized('backup.restore.protectedTags'))
          await expect(replace).toHaveAccessibleDescription(
            localized('backup.restore.protectedTags'),
          )
          await expect(alert).toBeFocused()
          await expect(confirm).toHaveCount(0)
          await expect(dialog.getByTestId('backup-replace-warning')).toHaveCount(0)
          await dialog.getByTestId('backup-mode-merge').click()
          await expect(alert).toBeEmpty()
          await expect(confirm).toBeEnabled()
        } else {
          await expect(confirm).toHaveText(localized('backup.restore.confirmReplace'))
          await expect(confirm).toBeEnabled()
        }
        await dialog.getByRole('button', { name: localized('action.cancel') }).click()
        expect(await readDatabase(page, database)).toEqual(afterCleanup)
      })
    }

    for (const width of [320, 390, 1280]) {
      test(`backup tag cleanup reflows at ${width}px with empty, visible and cleared alerts (${locale}) @webkit`, async () => {
        session = await launch(profile, { viewport: { width, height: 800 }, touch: width < 768 })
        const { page, context } = session
        await enrollAlice(page, proxy.origin)
        await context.setOffline(true)
        // Model two synced duplicates and a separate punctuation-only spelling suggestion.
        await page.evaluate(async () => {
          const libraryId = '20000000-0000-4000-8000-000000000001'
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open(`alabaster-library-${libraryId}`)
            request.onsuccess = () => {
              resolve(request.result)
            }
            request.onerror = () => {
              reject(request.error ?? new Error('open'))
            }
          })
          try {
            const tx = db.transaction('tags', 'readwrite')
            for (const label of [
              'Project Notes',
              'project notes',
              'Project-Notes',
              'Project/Notes',
            ]) {
              tx.objectStore('tags').add({
                id: crypto.randomUUID(),
                libraryId,
                label,
                normalizedLabel: label.toLowerCase(),
                revision: 1,
                updatedAt: 1,
                deletedAt: null,
              })
            }
            await new Promise<void>((resolve, reject) => {
              tx.oncomplete = () => {
                resolve()
              }
              tx.onabort = () => {
                reject(tx.error ?? new Error('seed tags'))
              }
            })
          } finally {
            db.close()
          }
        })
        await page
          .getByRole('link', { name: t('nav.settings'), exact: true })
          .first()
          .click()
        if (locale === 'es') await page.getByTestId('settings-language-es').click()
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await page.getByTestId('settings-open-catalog-audit').click()
        const marker = page.getByTestId('audit-duplicate-tags')
        await expect(marker).toHaveText(localized('audit.duplicateTags'))
        const groups = page.getByTestId('audit-tag-group')
        const group = groups.filter({ hasText: 'Project-Notes', hasNot: marker })
        const input = group.getByTestId('audit-tag-input')
        const submit = group.getByTestId('audit-tag-unify')
        const alert = group.getByRole('alert')
        await expect(input).toBeVisible()
        const alertId = await alert.getAttribute('id')
        expect(alertId).toBeTruthy()
        async function checkLayout(state: string) {
          // Mobile innerWidth can grow to include overflow and hide this regression.
          const size = await page.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            client: document.documentElement.clientWidth,
          }))
          expect.soft(size.scroll, state).toBeLessThanOrEqual(size.client + 1)
          expect(await alert.getAttribute('id')).toBe(alertId)
          expect(await input.getAttribute('aria-describedby')).toBe(alertId)
        }
        await expect(alert).toBeEmpty()
        await expect(submit).toBeEnabled()
        await checkLayout('initial')
        await input.fill('project notes')
        await expect.soft(input).toHaveAttribute('aria-invalid', 'true', { timeout: 2000 })
        expect.soft(await submit.isDisabled()).toBe(true)
        const guidance = localized('audit.ambiguousTagName')
        expect(guidance).toContain(localized('audit.duplicateTags'))
        await expect(alert).toBeVisible()
        await expect(alert).toHaveText(guidance)
        await expect(input).toHaveAccessibleName(localized('audit.customSpellingLabel'))
        await expect(input).toHaveAccessibleDescription(guidance)
        await checkLayout('error')
        await input.fill('')
        await expect(alert).toBeEmpty()
        await expect(input).not.toHaveAttribute('aria-invalid', 'true')
        await expect(submit).toBeDisabled()
        await checkLayout('cleared')
        await input.fill('Project/Notes')
        await expect(submit).toBeEnabled()
        await expect(alert).toBeEmpty()
        await expect(input).not.toHaveAttribute('aria-invalid', 'true')
        await checkLayout('corrected')

        const marked = groups.filter({ has: marker })
        await marked.getByTestId('audit-tag-input').fill('Project-Notes')
        await expect(marked.getByTestId('audit-tag-unify')).toBeDisabled()
        await expect(marked.getByRole('alert')).toHaveText(
          localizedFormat('audit.tagNameTaken', { name: 'Project-Notes' }),
        )
        await checkLayout('single outside tag')
      })
    }
  }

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

test('archived alternatives: inspect, cancel, restore into an empty library and reopen offline', async () => {
  const dev = await startWranglerDev({
    name: 'backup-archived-fresh',
    env: 'production',
    assets: BUILD_A.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
  })
  const proxy = await AccessProxy.start(dev.origin)
  const profile = await newProfile()
  const database = 'alabaster-library-20000000-0000-4000-8000-000000000001'
  try {
    proxy.mode = signedIn('alice')
    const session = await launch(profile)
    const { page } = session
    await page.goto(`${proxy.origin}/library`)
    await waitForShell(page, 'verified')
    await expect(page.getByText(t('empty.library.headline'))).toBeVisible()
    await session.context.setOffline(true)
    await openSettings(page)
    const empty = await readDatabase(page, database)
    expect(empty?.counts).toMatchObject({ songs: 0, setlists: 0, outbox: 0, conflicts: 0 })

    const songId = crypto.randomUUID()
    const local = {
      title: 'Box A',
      language: 'en',
      isDraft: false,
      isArchived: false,
      isFavorite: false,
      notes: 'Initial record',
    }
    const remote = { ...local, title: 'Box B', language: 'es', notes: 'Alternative record' }
    const song = {
      id: crypto.randomUUID(),
      entityId: songId,
      entityType: 'song',
      createdAt: 1,
      local,
      remote,
    }
    const list = {
      id: crypto.randomUUID(),
      entityId: crypto.randomUUID(),
      entityType: 'setlist',
      createdAt: 1,
      localDeleted: true,
      local: { name: 'Discarded list' },
      remote: { name: 'Recovered list', notes: 'Index 12' },
    }
    const createFile = async (deletedOnly: boolean, alternative = song) => {
      const zip = new JSZip()
      zip.file(
        'backup.json',
        JSON.stringify({
          format: 'alabaster-backup',
          schemaVersion: 1,
          exportedAt: '2026-12-14T00:00:00Z',
          appVersion: '1.9.0',
          songs: deletedOnly
            ? []
            : [{ ...local, id: songId, updatedAt: 1, alternateTitle: null, sourceReference: null }],
          arrangements: [],
          setlists: [],
          setlistEntries: [],
          tags: [],
          songTags: [],
          preferences: {},
          openConflicts: deletedOnly ? [{ ...list, remoteDeleted: true }] : [alternative, list],
        }),
      )
      return {
        name: 'synthetic.zip',
        mimeType: 'application/zip',
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
      }
    }
    const file = await createFile(false)
    const open = page.getByTestId('backup-restore-open')
    const input = page.getByTestId('backup-file-input')
    const dialog = page.getByTestId('backup-restore-dialog')
    const confirm = page.getByTestId('backup-restore-confirm')
    await open.click()
    await input.setInputFiles(await createFile(true))
    await expect(dialog).toContainText(t('backup.archived.noChanges'))
    await expect(dialog.getByTestId('include-archived')).toHaveCount(0)
    await expect(confirm).toHaveCount(0)
    await dialog.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('backup-restored-status')).toBeEmpty()

    await open.click()
    await input.setInputFiles(file)
    const selected = dialog.getByTestId('include-archived')
    await expect(selected).toHaveAttribute('aria-checked', 'true')
    await expect(dialog.getByTestId('backup-conflict-strategy')).toHaveCount(0)
    await expect(dialog.getByTestId('backup-restore-unresolved')).toHaveCount(0)
    await expect(dialog.getByTestId('archived-local')).toContainText('Box A')
    await expect(dialog.getByTestId('archived-remote')).toContainText('Alternative record')
    await expect(dialog.getByTestId('archived-local')).toContainText(t('form.languageEnglish'))
    await expect(dialog.getByTestId('archived-remote')).toContainText(t('form.languageSpanish'))
    expect(await seriousAxeViolations(page, 'Populated archived comparison')).toEqual([])
    const next = dialog.getByTestId('archived-next')
    await next.press('Enter')
    await expect(next).toBeFocused()
    await expect(next).toHaveAttribute('aria-disabled', 'true')
    await next.press('Enter')
    await expect(dialog.getByTestId('archived-local')).toContainText(t('backup.archived.deleted'))
    await expect(dialog.getByTestId('archived-remote')).toContainText('Recovered list')
    await selected.click()
    await expect(dialog.getByTestId('archived-remote')).toContainText(t('backup.archived.skipped'))
    await dialog.getByRole('button', { name: t('action.cancel') }).click()
    await expect(dialog).toHaveCount(0)
    expect((await readDatabase(page, database))?.counts).toEqual(empty?.counts)

    await open.click()
    await input.setInputFiles(file)
    await expect(selected).toHaveAttribute('aria-checked', 'true')
    const peer = await session.context.newPage()
    await peer.goto(`${proxy.origin}/library`)
    await openSettings(peer)
    await peer.getByTestId('backup-restore-open').click()
    await peer
      .getByTestId('backup-file-input')
      .setInputFiles(await createFile(false, { ...song, remote: { ...remote, title: 'Box C' } }))
    await expect(peer.getByTestId('include-archived')).toHaveAttribute('aria-checked', 'true')
    await confirm.click()
    await expect(page.getByTestId('backup-restored-status')).toHaveText(t('backup.restored'))
    await peer.getByTestId('backup-restore-confirm').click()
    await expect(peer.getByTestId('backup-restore-error')).toHaveText(
      t('backup.restore.staleNoChanges'),
    )
    await expect(peer.getByTestId('backup-restore-error')).toBeFocused()
    await expect(peer.getByTestId('include-archived')).toHaveAttribute('aria-checked', 'false')
    await expect(peer.getByTestId('backup-restore-confirm')).toHaveCount(0)
    await peer.getByTestId('include-archived').click()
    await expect(peer.getByTestId('backup-restore-confirm')).toBeEnabled()
    await expect(peer.getByTestId('backup-restore-error')).toHaveText(
      t('backup.restore.stalePreview'),
    )
    await peer.close()
    await session.close()
    const reopened = await launch(profile, { offline: true })
    await reopened.page.goto(`${proxy.origin}/library`)
    await expect(reopened.page.getByRole('link', { name: 'Box A' })).toBeVisible()
    await reopened.page.getByRole('link', { name: 'Box B' }).click()
    await reopened.page.getByTestId('toggle-details').click()
    await expect(reopened.page.getByTestId('song-details-panel')).toContainText(
      'Alternative record',
    )
    await reopened.page
      .getByRole('link', { name: t('nav.setlists') })
      .first()
      .click()
    await expect(reopened.page.getByTestId('setlist-row')).toContainText('Recovered list')
    await expect(reopened.page.getByText('Discarded list')).toHaveCount(0)
    const result = await readDatabase(reopened.page, database, {
      store: 'setlists',
      key: list.entityId,
    })
    expect(result?.record).toBeUndefined()
    expect(result?.counts).toMatchObject({ songs: 2, setlists: 1, conflicts: 0, outbox: 3 })
  } finally {
    await removeProfile(profile)
    await proxy.stop()
    await dev.stop()
  }
})
