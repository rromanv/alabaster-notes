import 'fake-indexeddb/auto'
import { flushPromises, mount } from '@vue/test-utils'
import JSZip from 'jszip'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { exportFullBackup } from '@/backup/archive'
import { BackupError } from '@/backup/schema'
import { backupErrorCopy } from '@/backup/use-backup-export'
import AccountSection from '@/components/AccountSection.vue'
import BackupRestoreDialog from '@/components/backup/BackupRestoreDialog.vue'
import BackupSection from '@/components/backup/BackupSection.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import RemoveLocalDataDialog from '@/components/RemoveLocalDataDialog.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SetlistImportDialog from '@/components/setlists/SetlistImportDialog.vue'
import SignOutDialog from '@/components/SignOutDialog.vue'
import { format as localizedFormat, setActiveLocale, t as localized } from '@/copy'
import { t } from '@/copy/en'
import { readFullBackupSnapshot, readOutboxToken } from '@/db/library/live'
import { createSong } from '@/db/library/operations'
import { libraryTables } from '@/db/records'
import { registerEditor, resetUnsaved, type OpenEditor } from '@/editor/unsaved'
import AppShell from '@/layouts/AppShell.vue'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import SettingsView from '@/views/SettingsView.vue'

import { enrolledLibrary } from '../support/library-session'
import { chart, libraryApp, song } from './library-harness'
import { mountWithApp } from './mount'

const ALICE = {
  userId: '10000000-0000-4000-8000-000000000001',
  email: 'alice@example.test',
  libraryId: '20000000-0000-4000-8000-000000000001',
}

afterEach(() => {
  setActiveLocale('en')
  resetUnsaved()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Slice C2: Backup, Sign Out & Remove Local Data UI components', () => {
  it.each(['en', 'es'] as const)(
    'distinguishes a protected prerequisite from a stale replace preview in %s',
    async (locale) => {
      setActiveLocale(locale)
      const env = await enrolledLibrary()
      const { access, handle } = await env.connection()
      if (!handle.db) throw new Error('Missing storage')
      const { outbox, songs } = libraryTables(handle.db)
      const { file } = await exportFullBackup(await readFullBackupSnapshot(access, env.session), {
        fallbackName: 'List',
        appVersion: '1.0.0',
      })
      const created = await createSong(
        { access, session: env.session },
        {
          fields: {
            title: 'Pending',
            alternateTitle: null,
            language: null,
            notes: null,
            sourceReference: null,
          },
          draft: false,
          tags: [],
          arrangementName: 'Default',
          source: '',
        },
      )
      if (created.kind !== 'ok') throw new Error('Missing offline record')
      const child = (await outbox.toArray()).find((row) => row.entityType === 'arrangement')
      if (!child?.seq) throw new Error('Missing prerequisite')
      await outbox.update(child.seq, { userId: crypto.randomUUID() })
      const original = await outbox.toArray()
      setActivePinia(createPinia())
      useAccountStore().profile = { ...ALICE, ...env.session }
      useReadinessStore().library = 'complete'
      useLibraryStore().connect(access)
      const dialog = mount(BackupRestoreDialog, { props: { open: true }, attachTo: document.body })
      try {
        await flushPromises()
        const input = document.querySelector<HTMLInputElement>('[data-testid="backup-file-input"]')
        if (!input) throw new Error('Missing file control')
        Object.defineProperty(input, 'files', {
          value: [
            { name: file.name, size: file.blob.size, arrayBuffer: () => file.blob.arrayBuffer() },
          ],
        })
        input.dispatchEvent(new Event('change', { bubbles: true }))
        const control = (id: string) =>
          document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
        await vi.waitFor(() => {
          expect(control('backup-mode-replace')).not.toBeNull()
        })
        control('backup-mode-replace')?.click()
        await flushPromises()
        expect(control('replace-partial-backup')).not.toBeNull()
        control('backup-restore-confirm')?.click()
        await vi.waitFor(() => {
          expect(control('backup-restore-error')?.textContent).toContain(
            localized('backup.restoreRejected'),
          )
        })
        expect(document.body.textContent).not.toContain(localized('backup.restore.stalePreview'))
        expect(dialog.emitted('restored')).toBeUndefined()
        expect(await outbox.toArray()).toEqual(original)
        expect((await songs.get(created.value))?.deletedAt).toBeNull()
        await outbox.update(child.seq, { userId: env.session.userId })
        control('backup-restore-confirm')?.click()
        await vi.waitFor(() => {
          expect(control('backup-restore-error')?.textContent).toContain(
            localized('backup.restore.staleNoChanges'),
          )
        })
        expect(control('backup-restore-confirm')).toBeNull()
        expect(dialog.emitted('restored')).toBeUndefined()
        expect((await songs.get(created.value))?.deletedAt).toBeNull()
      } finally {
        dialog.unmount()
        useLibraryStore().stop()
        env.close()
      }
    },
  )

  it.each(['library', 'account', 'enrollment', 'queue'])(
    'never offers an unverified setlist import match after %s drift or a failed confirmation',
    async (reason) => {
      const env = await enrolledLibrary()
      const { access, handle } = await env.connection()
      const db = handle.db
      if (!db) throw new Error('Missing database')
      const { songs, arrangements, meta, outbox, setlists } = libraryTables(db)
      const base = { libraryId: env.session.libraryId, revision: 1, updatedAt: 2, deletedAt: null }
      const song = {
        ...base,
        id: crypto.randomUUID(),
        title: 'Local marker',
        titleSort: 'local marker',
        language: null,
        isFavorite: 0,
        isDraft: 0,
        isArchived: 0,
      } as const
      const arr = { ...base, id: crypto.randomUUID(), songId: song.id, name: 'Local', source: '' }
      const bootstrap = await meta.get('bootstrap')
      if (!bootstrap) throw new Error('Missing enrollment')
      await songs.add(song)
      await arrangements.add(arr)
      setActivePinia(createPinia())
      const library = useLibraryStore()
      useAccountStore().profile = { ...ALICE, ...env.session }
      library.session = env.session
      library.connect(access)
      useReadinessStore().library = 'complete'
      const dialog = mount(SetlistImportDialog, { props: { open: true }, attachTo: document.body })
      try {
        await flushPromises()
        const input = document.querySelector<HTMLInputElement>(
          '[data-testid="setlist-import-input"]',
        )
        const confirm = document.querySelector<HTMLButtonElement>(
          '[data-testid="setlist-import-confirm"]',
        )
        if (!input || !confirm) throw new Error('Import controls unavailable')
        const bytes = new TextEncoder().encode('Title,Notes\nLocal marker,Local memo')
        Object.defineProperty(input, 'files', {
          value: [
            {
              name: 'List.csv',
              size: bytes.length,
              arrayBuffer: () => Promise.resolve(bytes.buffer),
            },
          ],
          configurable: true,
        })
        const choose = async () => {
          input.dispatchEvent(new Event('change', { bubbles: true }))
          await flushPromises()
          await vi.waitFor(() => {
            expect(input.disabled).toBe(false)
          })
        }
        let isolatedSeq: number | undefined
        const drift = async () => {
          if (reason === 'enrollment') await meta.delete('bootstrap')
          else if (reason === 'queue') {
            isolatedSeq = await outbox.add({
              ...env.session,
              userId: crypto.randomUUID(),
              opId: crypto.randomUUID(),
              entityType: 'song',
              entityId: song.id,
              mutation: { op: 'delete' },
              baseRevision: 1,
              status: 'pending',
              attempts: 0,
              createdAt: 1,
            })
          } else {
            const foreign = {
              ...song,
              title: 'Private label',
              ...(reason === 'library'
                ? { libraryId: crypto.randomUUID() }
                : { userId: crypto.randomUUID() }),
            }
            await songs.put(foreign)
          }
        }
        const recover = async () => {
          await songs.put(song)
          await meta.put(bootstrap)
          if (isolatedSeq !== undefined)
            await outbox.update(isolatedSeq, { userId: env.session.userId })
        }
        const refused = () => {
          expect(document.body.innerHTML).not.toContain(song.id)
          expect(document.body.textContent).not.toContain('Private label')
          expect(document.querySelector('[data-testid="setlist-helper-preview"]')).toBeNull()
          expect(document.body.textContent).not.toContain(t('setlist.import.stale'))
          expect(confirm.disabled).toBe(true)
          expect(handle.state).toBe('open')
        }
        await choose()
        expect(document.body.innerHTML).toContain(song.id)
        await drift()
        const before = await outbox.toArray()
        confirm.click()
        await vi.waitFor(() => {
          expect(
            document.querySelector('[data-testid="setlist-import-error"]')?.textContent.trim(),
          ).toBeTruthy()
        })
        refused()
        expect(await setlists.count()).toBe(0)
        expect(await outbox.toArray()).toEqual(before)
        await choose()
        refused()
        await recover()
        await choose()
        expect(document.body.innerHTML).toContain(song.id)
        confirm.click()
        await vi.waitFor(() => {
          expect(dialog.emitted('imported')).toHaveLength(1)
        })
        expect(await setlists.count()).toBe(1)
      } finally {
        dialog.unmount()
        env.close()
      }
    },
  )

  it.each(['library', 'user', 'enrollment'])(
    'rejects a mismatched %s before exposing restore preview labels',
    async (source) => {
      const env = await enrolledLibrary()
      try {
        const { access, handle } = await env.connection()
        const db = handle.db
        if (!db) throw new Error('Missing database')
        const { setlists, meta, outbox } = libraryTables(db)
        const list = {
          id: crypto.randomUUID(),
          name: 'Saved list',
          libraryId: env.session.libraryId,
          updatedAt: 2,
          revision: 1,
          deletedAt: null,
        }
        await setlists.add(list)
        const { file } = await exportFullBackup(await readFullBackupSnapshot(access, env.session), {
          fallbackName: 'List',
          appVersion: '1.0.0',
        })
        const upload = {
          name: file.name,
          size: file.blob.size,
          arrayBuffer: () => file.blob.arrayBuffer(),
        }
        const foreign = {
          ...list,
          name: 'Private label',
          ...(source === 'library'
            ? { libraryId: crypto.randomUUID() }
            : source === 'user'
              ? { userId: crypto.randomUUID() }
              : {}),
        }
        await setlists.put(foreign)
        const bootstrap = await meta.get('bootstrap')
        if (!bootstrap) throw new Error('Expected enrollment')
        if (source === 'enrollment') await meta.delete('bootstrap')
        setActivePinia(createPinia())
        const library = useLibraryStore()
        useAccountStore().profile = ALICE
        useReadinessStore().library = 'complete'
        library.session = env.session
        library.connect(access)
        const dialog = mount(BackupRestoreDialog, {
          props: { open: true },
          attachTo: document.body,
        })
        try {
          await flushPromises()
          const input = document.querySelector<HTMLInputElement>(
            '[data-testid="backup-file-input"]',
          )
          if (!input) throw new Error('Missing file input')
          Object.defineProperty(input, 'files', { value: [upload], configurable: true })
          const choose = async () => {
            input.dispatchEvent(new Event('change', { bubbles: true }))
            await flushPromises()
            await vi.waitFor(() => {
              expect(input.disabled).toBe(false)
            })
          }
          await choose()
          expect(document.body.textContent).not.toContain(foreign.name)
          expect(document.body.textContent).toContain(t('backup.restoreRejected'))
          expect(document.querySelector('[data-testid="backup-preview-summary"]')).toBeNull()
          expect(await setlists.get(list.id)).toEqual(foreign)
          expect(await outbox.count()).toBe(0)
          await meta.put(bootstrap)
          await setlists.put({ ...list, name: 'Verified label' })
          await choose()
          await vi.waitFor(() => {
            expect(
              document.querySelector('[data-testid="backup-conflict-list"]')?.textContent,
            ).toContain('Verified label')
          })
        } finally {
          dialog.unmount()
        }
      } finally {
        env.close()
      }
    },
  )

  it.each(['en', 'es'] as const)(
    'distinguishes partial and complete backups in Settings and preserves freshness in %s',
    async (locale) => {
      setActiveLocale(locale)
      const env = await enrolledLibrary()
      const { access, handle } = await env.connection()
      if (!handle.db) throw new Error('Missing database')
      const { preferences, outbox, setlists } = libraryTables(handle.db)
      const list = {
        id: crypto.randomUUID(),
        libraryId: env.session.libraryId,
        name: 'Private label',
        updatedAt: 1,
        revision: 1,
        deletedAt: null,
      }
      await setlists.add(list)
      await setlists.add({ ...list, id: crypto.randomUUID(), name: 'Verified list' })
      const seq = await outbox.add({
        ...env.session,
        userId: crypto.randomUUID(),
        entityType: 'setlist',
        entityId: list.id,
        opId: crypto.randomUUID(),
        mutation: { op: 'delete' },
        baseRevision: 1,
        status: 'pending',
        attempts: 0,
        createdAt: 1,
      })
      const key = 'backup.lastExportedAt'
      await preferences.put({ key, libraryId: env.session.libraryId, value: 1234, updatedAt: 1 })
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
      setActivePinia(createPinia())
      useAccountStore().profile = { ...ALICE, ...env.session }
      useReadinessStore().library = 'complete'
      const library = useLibraryStore()
      library.session = env.session
      library.connect(access)
      const wrapper = mount(BackupSection, { attachTo: document.body })
      try {
        const panel = wrapper.getComponent(ExportPanel)
        await panel.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel.attributes('data-state')).toBe('ready')
        })
        expect(wrapper.text()).not.toContain(localized('backup.exportNote'))
        expect(wrapper.text()).not.toContain(list.name)
        expect(wrapper.get('[data-testid="backup-partial"]').text()).toBe(
          localized('backup.partialWarning'),
        )
        expect(panel.attributes('data-label')).toBe(localized('backup.partialAction'))
        const name = panel.text().match(/alabaster-backup-\d{4}-\d{2}-\d{2}\.zip/)?.[0]
        if (!name) throw new Error('Expected dated archive')
        expect(panel.get('[role="status"]').text()).toBe(
          localizedFormat('backup.partialReady', { name }),
        )
        setActiveLocale(locale === 'en' ? 'es' : 'en')
        await flushPromises()
        expect(wrapper.get('[data-testid="backup-partial"]').text()).toBe(
          localized('backup.partialWarning'),
        )
        expect(wrapper.text()).not.toContain(localized('backup.exportNote'))
        setActiveLocale(locale)
        await outbox.update(seq, { userId: env.session.userId })
        await flushPromises()
        expect(wrapper.find('[data-testid="backup-partial"]').exists()).toBe(true)
        await panel.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel.attributes('data-state')).toBe('failed')
        })
        expect(panel.emitted('handed')).toBeUndefined()
        expect(panel.get('[role="alert"]').text()).toBe(localized('export.revalidationFailed'))
        expect((await preferences.get(key))?.value).toBe(1234)
        // Even the same population after an intervening correction needs a newly prepared file.
        await outbox.update(seq, { userId: crypto.randomUUID() })
        await panel.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel.attributes('data-state')).toBe('ready')
        })
        await panel.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel.attributes('data-state')).toBe('handed')
        })
        expect(panel.get('[role="status"]').text()).toBe(
          localizedFormat('backup.partialHanded', { name }),
        )
        expect((await preferences.get(key))?.value).toBe(1234)
        expect(wrapper.find('[data-testid="backup-partial"]').exists()).toBe(true)
        await outbox.update(seq, { userId: env.session.userId })
        wrapper.unmount()
        const verified = mount(BackupSection)
        try {
          const complete = verified.getComponent(ExportPanel)
          await complete.get('button').trigger('click')
          await vi.waitFor(() => {
            expect(complete.attributes('data-state')).toBe('ready')
          })
          expect(verified.text()).toContain(localized('backup.exportNote'))
          expect(complete.attributes('data-label')).toBe(localized('backup.exportAction'))
          expect(verified.find('[data-testid="backup-partial"]').exists()).toBe(false)
          expect((await preferences.get(key))?.value).toBe(1234)
          await complete.get('button').trigger('click')
          await vi.waitFor(async () => {
            expect((await preferences.get(key))?.value).toBeGreaterThan(1234)
          })
        } finally {
          verified.unmount()
        }
      } finally {
        if (wrapper.exists()) wrapper.unmount()
        env.close()
      }
    },
  )

  it.each([
    ['en', true],
    ['es', true],
    ['en', false],
    ['es', false],
  ] as const)(
    'checks coverage and handoff before replacement and removal in %s (partial: %s)',
    async (locale, partial) => {
      setActiveLocale(locale)
      const env = await enrolledLibrary()
      const { access, handle } = await env.connection()
      const db = handle.db
      if (!db) throw new Error('Missing database')
      const { outbox, setlists, preferences } = libraryTables(db)
      const id = crypto.randomUUID()
      const other = crypto.randomUUID()
      const list = {
        id,
        name: 'Local list',
        updatedAt: 1,
        revision: 1,
        deletedAt: null,
        libraryId: env.session.libraryId,
      }
      await setlists.add(list)
      const snapshot = await readFullBackupSnapshot(access, env.session)
      const { file } = await exportFullBackup(snapshot, {
        fallbackName: 'List',
        appVersion: '1.0.0',
      })
      // Exercise a real replacement, not a zero-delta preview.
      await setlists.add({ ...list, id: crypto.randomUUID(), name: 'Later list' })
      await outbox.add({
        ...env.session,
        userId: partial ? other : env.session.userId,
        opId: crypto.randomUUID(),
        entityType: 'setlist',
        entityId: id,
        status: 'pending',
        attempts: 0,
        createdAt: 1,
        baseRevision: 1,
        mutation: { op: 'put', body: { name: partial ? 'Private label' : list.name } },
      })
      const original = await outbox.toArray()
      setActivePinia(createPinia())
      const account = useAccountStore()
      account.profile = { ...ALICE, ...env.session }
      useReadinessStore().library = 'complete'
      const library = useLibraryStore()
      library.session = env.session
      library.connect(access)
      vi.spyOn(account, 'readOutboxToken').mockImplementation(() =>
        readOutboxToken(db, env.session),
      )
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
      const control = (id: string) =>
        document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
      try {
        for (const surface of ['replace', 'remove']) {
          const key = 'backup.lastExportedAt'
          const previous = { key, libraryId: env.session.libraryId, value: 4321, updatedAt: 1 }
          await preferences.put(previous)
          const options = { props: { open: true }, attachTo: document.body }
          const dialog =
            surface === 'replace'
              ? mount(BackupRestoreDialog, options)
              : mount(RemoveLocalDataDialog, options)
          try {
            await flushPromises()
            if (surface === 'replace') {
              const input = document.querySelector<HTMLInputElement>(
                '[data-testid="backup-file-input"]',
              )
              if (!input) throw new Error('Missing file input')
              Object.defineProperty(input, 'files', {
                value: [
                  {
                    name: file.name,
                    size: file.blob.size,
                    arrayBuffer: () => file.blob.arrayBuffer(),
                  },
                ],
              })
              input.dispatchEvent(new Event('change', { bubbles: true }))
              await vi.waitFor(() => {
                expect(control('backup-mode-replace')).not.toBeNull()
              })
              control('backup-mode-replace')?.click()
            }
            const warning = localized(
              surface === 'replace' ? 'backup.partialReplace' : 'backup.partialRemove',
            )
            await vi.waitFor(() => {
              expect(control('export-panel')).not.toBeNull()
            })
            if (partial) {
              expect(control(`${surface}-partial-backup`)?.textContent).toContain(warning)
              expect(document.body.textContent).toContain(localized('backup.partialFirst'))
              expect(document.body.textContent).not.toContain(
                localized('account.remove.unsyncedBody'),
              )
            } else {
              expect(control(`${surface}-partial-backup`)).toBeNull()
              expect(document.body.textContent).toContain(
                localized(
                  surface === 'replace'
                    ? 'backup.restore.replaceWarningTitle'
                    : 'account.remove.unsyncedBody',
                ),
              )
              expect(document.body.textContent).toContain(localized('action.exportBackupFirst'))
            }
            expect(document.body.textContent).not.toContain('Private label')
            expect(document.body.innerHTML).not.toContain(other)
            expect(
              control(surface === 'replace' ? 'backup-restore-confirm' : 'remove-local-confirm'),
            ).not.toBeNull()
            const panel = control('export-panel')
            if (!panel) throw new Error('Expected export panel')
            panel.querySelector('button')?.click()
            await vi.waitFor(() => {
              expect(panel.dataset.state).toBe('ready')
            })
            const name = panel.textContent.match(/alabaster-backup-\d{4}-\d{2}-\d{2}\.zip/)?.[0]
            if (!name) throw new Error('Expected dated archive')
            const status = () => panel.querySelector('[role="status"]')?.textContent.trim()
            expect(status()).toBe(
              localizedFormat(partial ? 'backup.partialReady' : 'export.ready', { name }),
            )
            expect(await preferences.get(key)).toEqual(previous)
            panel.querySelector('button')?.click()
            await vi.waitFor(() => {
              expect(panel.dataset.state).toBe('handed')
            })
            expect(status()).toBe(
              localizedFormat(partial ? 'backup.partialHanded' : 'export.handed', { name }),
            )
            if (partial) {
              expect(document.body.textContent).toContain(warning)
              expect(await preferences.get(key)).toEqual(previous)
            } else {
              expect(document.body.textContent).not.toContain(warning)
              await vi.waitFor(async () => {
                expect((await preferences.get(key))?.value).toBeGreaterThan(previous.value)
              })
            }
            expect(await outbox.toArray()).toEqual(original)
          } finally {
            dialog.unmount()
          }
        }
      } finally {
        env.close()
      }
    },
  )

  it.each(['en', 'es'] as const)(
    'warns about retained evidence separately from pending uploads in %s',
    async (locale) => {
      setActiveLocale(locale)
      setActivePinia(createPinia())
      const account = useAccountStore()
      account.profile = ALICE
      useLibraryStore().session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
      useReadinessStore().library = 'complete'
      const token = { count: 0, token: 'opaque', retained: true as const }
      vi.spyOn(account, 'readOutboxToken').mockResolvedValue(token)
      const dialog = mount(RemoveLocalDataDialog, {
        props: { open: true },
        attachTo: document.body,
      })
      try {
        await flushPromises()
        expect(document.body.textContent).toContain(localized('sync.retained.label'))
        expect(document.body.textContent).toContain(localized('account.remove.unsyncedBody'))
        expect(document.body.textContent).not.toContain(
          localized('account.remove.unsyncedHeadline'),
        )
        expect(document.body.textContent).toContain(localized('action.exportBackupFirst'))
      } finally {
        dialog.unmount()
      }
    },
  )
  it('offers backup and confirmation for isolated work even with no active edits counted', async () => {
    setActivePinia(createPinia())
    const account = useAccountStore()
    account.profile = ALICE
    account.isolatedWork = true
    account.outbox = 0
    useLibraryStore().session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    useReadinessStore().library = 'complete'
    vi.spyOn(account, 'readOutboxToken').mockResolvedValue({
      count: 1,
      token: 'opaque',
      partialBackup: true,
    })
    const title = vi.fn(() => 'Restricted label')
    const unregister = registerEditor({
      flush: () => Promise.resolve(false),
      hasUnsaved: () => true,
      risk: () => 'changes',
      title,
      exportCopy: () => Promise.resolve(true),
      setInert: () => undefined,
      generation: () => 1,
      stored: () => Promise.resolve(true),
    })
    const dialog = mount(RemoveLocalDataDialog, { props: { open: true }, attachTo: document.body })
    await flushPromises()
    expect(document.body.textContent).toContain(t('account.remove.title'))
    expect(document.body.textContent).toContain(t('backup.partialRemove'))
    expect(document.body.textContent).not.toContain('Restricted label')
    expect(document.body.querySelector('[data-testid="remove-export-chart"]')).toBeNull()
    expect(document.body.textContent).toContain(t('backup.partialFirst'))
    expect(document.body.querySelector('[data-testid="remove-local-confirm"]')).not.toBeNull()
    unregister()
    dialog.unmount()
  })

  it.each(['en', 'es'] as const)(
    'distinguishes an unsupported full backup from read failures and revalidation in %s',
    async (locale) => {
      setActiveLocale(locale)
      const panel = mount(ExportPanel, {
        props: {
          label: localized('backup.exportAction'),
          errorCopy: backupErrorCopy,
          prepare: () => Promise.reject(new BackupError('tooLarge', 'Private detail')),
        },
      })
      try {
        await panel.get('button').trigger('click')
        await flushPromises()
        expect(panel.get('[role="alert"]').text()).toBe(localized('backup.error.fullUnavailable'))
        expect(panel.text()).not.toContain('Private detail')
        setActiveLocale(locale === 'en' ? 'es' : 'en')
        await flushPromises()
        expect(panel.get('[role="alert"]').text()).toBe(localized('backup.error.fullUnavailable'))
        await panel.setProps({ prepare: () => Promise.reject(new Error('Unverified read')) })
        await panel.get('button').trigger('click')
        await flushPromises()
        expect(panel.get('[role="alert"]').text()).toBe(localized('backup.creationFailed'))
        expect(panel.emitted('handed')).toBeUndefined()
      } finally {
        panel.unmount()
      }
    },
  )

  it('ExportPanel resets when ownerKey changes, fires handed only on Save/Share, and displays custom errorCopy', async () => {
    const handed = vi.fn()
    const failed = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    const wrapper = mount(ExportPanel, {
      props: {
        label: t('backup.exportAction'),
        ownerKey: 'u1:l1',
        prepare: () =>
          Promise.resolve({
            name: 'alabaster-backup-2026-12-08.zip',
            blob: new Blob(['zip'], { type: 'application/zip' }),
          }),
        onHanded: handed,
        onFailed: failed,
      },
    })

    // Preparing never emits handed.
    await wrapper.find('button').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.attributes('data-state')).toBe('ready')
    })
    expect(handed).not.toHaveBeenCalled()

    // Switching ownerKey resets prepared output immediately before Save can be clicked!
    await wrapper.setProps({ ownerKey: 'u2:l2' })
    await flushPromises()
    expect(wrapper.attributes('data-state')).toBe('idle')

    // Prepare again and click Save -> emits handed once!
    await wrapper.find('button').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.attributes('data-state')).toBe('ready')
    })
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(handed).toHaveBeenCalledTimes(1)
    expect(wrapper.attributes('data-state')).toBe('handed')

    // Oversized draft error surfaces exact custom errorCopy!
    const errWrapper = mount(ExportPanel, {
      props: {
        label: t('action.exportBackupFirst'),
        prepare: () => Promise.reject(new BackupError('draftTooLarge', 'too big')),
        errorCopy: (err) =>
          err instanceof BackupError && err.code === 'draftTooLarge'
            ? t('backup.error.draftTooLarge')
            : t('backup.creationFailed'),
        onFailed: failed,
      },
    })
    await errWrapper.find('button').trigger('click')
    await flushPromises()
    expect(errWrapper.attributes('data-state')).toBe('failed')
    expect(errWrapper.text()).toContain(t('backup.error.draftTooLarge'))
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('AccountSection separates Sign Out (disabled offline) from Remove Local Data and SignOutDialog checks online', async () => {
    setActivePinia(createPinia())
    const account = useAccountStore()
    const readiness = useReadinessStore()
    const signOutSpy = vi.fn()
    account.profile = ALICE
    account.session = 'signed-in'
    readiness.online = false
    readiness.library = 'complete'
    account.connect({
      tryAgain: () => Promise.resolve(),
      signIn: () => Promise.resolve(),
      signOut: signOutSpy,
      switchAccount: () => Promise.resolve('not-switched'),
      removeLocalData: () => Promise.resolve('removed'),
      readOutboxToken: () => Promise.resolve({ count: 0, token: '' }),
      retryPendingRemovals: () => Promise.resolve(),
    })

    const section = mount(AccountSection)
    const signOutBtn = section.get('[data-testid="account-sign-out"]')
    const removeBtn = section.get('[data-testid="account-remove-local"]')
    expect(signOutBtn.attributes('disabled')).toBeDefined()
    expect(removeBtn.attributes('disabled')).toBeUndefined()
    expect(section.text()).toContain(t('account.signOut.offline'))

    readiness.online = true
    await flushPromises()
    expect(signOutBtn.attributes('disabled')).toBeUndefined()

    const dialog = mount(SignOutDialog, {
      props: { open: true },
      attachTo: document.body,
    })
    await flushPromises()
    expect(document.body.textContent).toContain(t('account.signOut.body'))
    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="sign-out-confirm"]',
    )
    expect(confirmBtn).not.toBeNull()
    confirmBtn?.click()
    await flushPromises()
    expect(signOutSpy).toHaveBeenCalledTimes(1)
    dialog.unmount()
  })

  it('RemoveLocalDataDialog shows unsynced warning + Export a Copy, stays open on other-tabs-open/locks-unavailable/blocked & switches to Retry Removal', async () => {
    setActivePinia(createPinia())
    const account = useAccountStore()
    const readiness = useReadinessStore()
    const library = useLibraryStore()
    account.profile = ALICE
    account.session = 'signed-in'
    readiness.online = true
    readiness.library = 'complete'
    library.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }

    let nextOutcome: 'other-tabs-open' | 'locks-unavailable' | 'blocked' = 'other-tabs-open'
    const retryPendingSpy = vi.fn(() => {
      account.pendingDeletion = false
      return Promise.resolve()
    })
    account.connect({
      tryAgain: () => Promise.resolve(),
      signIn: () => Promise.resolve(),
      signOut: () => undefined,
      switchAccount: () => Promise.resolve('not-switched'),
      removeLocalData: () => {
        if (nextOutcome === 'blocked') {
          account.profile = null
          account.pendingDeletion = true
        }
        return Promise.resolve(nextOutcome)
      },
      readOutboxToken: () => Promise.resolve({ count: 2, token: '1:op-a|2:op-b' }),
      retryPendingRemovals: retryPendingSpy,
    })

    const exportCopySpy = vi.fn(() => Promise.resolve(true))
    const fakeEditor: OpenEditor = {
      flush: () => Promise.resolve(false),
      hasUnsaved: () => true,
      risk: () => 'changes',
      title: () => 'Unsaved Hymn',
      exportCopy: exportCopySpy,
      setInert: () => undefined,
      generation: () => 1,
      stored: () => Promise.resolve(true),
    }
    const unregister = registerEditor(fakeEditor)

    const dialog = mount(RemoveLocalDataDialog, {
      props: { open: true },
      attachTo: document.body,
    })
    await flushPromises()

    expect(document.body.textContent).toContain(t('account.remove.unsyncedHeadline'))
    expect(document.body.textContent).toContain('Unsaved Hymn')

    const exportCopyBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="remove-export-chart"]',
    )
    expect(exportCopyBtn).not.toBeNull()
    exportCopySpy.mockResolvedValueOnce(false)
    exportCopyBtn?.click()
    await flushPromises()
    expect(exportCopySpy).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="remove-local-error"]')?.textContent).toContain(
      t('export.failed'),
    )
    exportCopyBtn?.click()
    await flushPromises()
    expect(exportCopySpy).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-testid="remove-local-error"]')?.textContent).not.toContain(
      t('export.failed'),
    )

    // 1. other-tabs-open -> stays open with inline alert
    document.body.querySelector<HTMLButtonElement>('[data-testid="remove-local-confirm"]')?.click()
    await flushPromises()
    expect(
      document.body.querySelector('[data-testid="remove-local-error"]')?.textContent,
    ).toContain(t('account.remove.error.otherTabs'))

    // 2. locks-unavailable -> distinct inline alert
    nextOutcome = 'locks-unavailable'
    document.body.querySelector<HTMLButtonElement>('[data-testid="remove-local-confirm"]')?.click()
    await flushPromises()
    expect(
      document.body.querySelector('[data-testid="remove-local-error"]')?.textContent,
    ).toContain(t('account.remove.error.locksUnavailable'))

    // 3. blocked -> switches primary action to Retry Removal
    nextOutcome = 'blocked'
    document.body.querySelector<HTMLButtonElement>('[data-testid="remove-local-confirm"]')?.click()
    await flushPromises()
    const retryBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="remove-local-retry-pending"]',
    )
    expect(retryBtn).not.toBeNull()
    retryBtn?.click()
    await flushPromises()
    expect(retryPendingSpy).toHaveBeenCalledTimes(1)

    unregister()
    dialog.unmount()
  })

  it('BackupSection shows verbatim COPY.md backup reminder & opens restore dialog', async () => {
    setActivePinia(createPinia())
    const library = useLibraryStore()
    library.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }

    const wrapper = mount(BackupSection, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.text()).toContain(t('backup.reminder.headline'))
    expect(wrapper.text()).toContain(t('backup.neverExported'))

    await wrapper.get('[data-testid="backup-restore-open"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="backup-restore-dialog"]')).not.toBeNull()
    wrapper.unmount()
  })

  it('keeps the last backup unchanged and offers catalog cleanup for duplicate tags', async () => {
    const app = await libraryApp(
      ['Constructor', 'CONSTRUCTOR'].map((label) => ({
        type: 'tag' as const,
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: 1,
        data: JSON.stringify({ label }),
      })),
      '/settings',
    )
    try {
      const section = app.wrapper.getComponent(BackupSection)
      const panel = section.getComponent(ExportPanel)
      await panel.get('button').trigger('click')
      await vi.waitFor(() => {
        expect(panel.attributes('data-state')).toBe('failed')
        expect(panel.get('[role="alert"]').text()).toBe(t('backup.error.duplicateTags'))
      })
      expect(panel.emitted('handed')).toBeUndefined()
      expect(section.get('[data-testid="backup-last-exported"]').text()).toBe(
        t('backup.neverExported'),
      )
      await app.wrapper.get('[data-testid="settings-open-catalog-audit"]').trigger('click')
      await vi.waitFor(() => {
        expect(app.wrapper.find('[data-testid="audit-tag-group"]').exists()).toBe(true)
      })
      const marker = app.wrapper.get('[data-testid="audit-duplicate-tags"]').text()
      expect(marker).toBe(t('audit.duplicateTags'))
      expect(t('backup.error.duplicateTags')).toContain(marker)
      await app.wrapper.get('[data-testid="audit-tag-group"] form').trigger('submit')
      await vi.waitFor(() => {
        expect(app.wrapper.find('[data-testid="audit-status"]').exists()).toBe(true)
      })
      expect(app.wrapper.find('[data-testid="audit-tag-group"]').exists()).toBe(false)
    } finally {
      app.close()
    }
  })

  it.each(['en', 'es'] as const)(
    'blocks duplicate links on an archived song until explicit cleanup (%s)',
    async (locale) => {
      const item = song(1, { title: 'Box', isArchived: true })
      const tagId = crypto.randomUUID()
      const app = await libraryApp(
        [
          item,
          {
            type: 'tag',
            id: tagId,
            revision: 1,
            updatedAt: 1,
            data: JSON.stringify({ label: 'Flag' }),
          },
          ...[1, 2].map((updatedAt) => ({
            type: 'songTag' as const,
            id: crypto.randomUUID(),
            revision: 1,
            updatedAt,
            data: JSON.stringify({ songId: item.id, tagId }),
          })),
        ],
        '/settings',
      )
      try {
        setActiveLocale(locale)
        await flushPromises()
        const section = app.wrapper.getComponent(BackupSection)
        const panel = section.getComponent(ExportPanel)
        await panel.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel.attributes('data-state')).toBe('failed')
        })
        expect(panel.emitted('failed')?.[0]?.[0]).toMatchObject({ code: 'duplicateTagLinks' })
        const message = panel.get('[role="alert"]').text()
        expect(message).toBe(localized('backup.error.duplicateTagLinks'))
        expect(message).toContain(localized('audit.duplicateTagLinks'))
        expect(message).toContain(localized('audit.keepOneLink'))
        expect(message).not.toMatch(/Box|Flag/)
        expect(panel.emitted('handed')).toBeUndefined()
        expect(section.get('[data-testid="backup-last-exported"]').text()).toBe(
          localized('backup.neverExported'),
        )
        const { handle } = await app.enrolled.connection()
        if (!handle.db) throw new Error('Missing library')
        const tables = libraryTables(handle.db)
        expect(await tables.songTags.count()).toBe(2)
        expect(await tables.outbox.count()).toBe(0)
        await app.wrapper.get('[data-testid="settings-open-catalog-audit"]').trigger('click')
        await vi.waitFor(() => {
          expect(app.wrapper.find('[data-testid="audit-tag-links"]').exists()).toBe(true)
        })
        expect(app.wrapper.find('[data-testid="audit-all-clear"]').exists()).toBe(false)
        const links = app.wrapper.get('[data-testid="audit-tag-links"]')
        expect(links.text()).toContain(localized('audit.tagLinkHelp'))
        const keep = links.get<HTMLButtonElement>('[data-testid="audit-keep-one-link"]')
        const description = document.getElementById(keep.attributes('aria-describedby') ?? '')
        expect(description?.textContent).toContain('Box')
        expect(description?.textContent).toContain('Flag')
        expect(keep.text()).toBe(localized('audit.keepOneLink'))
        app.readiness.resuming = true
        await keep.trigger('click')
        expect(await tables.outbox.count()).toBe(0)
        app.readiness.resuming = false
        await flushPromises()
        keep.element.focus()
        await keep.trigger('click')
        await vi.waitFor(() => {
          const status = app.wrapper.get('[data-testid="audit-status"]')
          expect(status.text()).toBe(localized('audit.tagLinkFixed'))
          expect(document.activeElement).toBe(status.element)
          expect(app.wrapper.find('[data-testid="audit-tag-links"]').exists()).toBe(false)
        })
        expect(await tables.outbox.count()).toBe(1)
        expect(
          (await tables.songTags.toArray()).filter((link) => link.deletedAt === null),
        ).toHaveLength(1)
        await app.wrapper.get('[data-testid="audit-back-settings"]').trigger('click')
        await vi.waitFor(() => {
          expect(app.wrapper.findComponent(BackupSection).exists()).toBe(true)
        })
        const restoredSection = app.wrapper.getComponent(BackupSection)
        const retry = restoredSection.getComponent(ExportPanel)
        await retry.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(retry.attributes('data-state')).toBe('ready')
        })
        expect(retry.emitted('handed')).toBeUndefined()
        expect(restoredSection.get('[data-testid="backup-last-exported"]').text()).toBe(
          localized('backup.neverExported'),
        )
      } finally {
        setActiveLocale('en')
        app.close()
      }
    },
  )

  it('refuses a duplicate cleanup name belonging to an unselected tag', async () => {
    const app = await libraryApp(
      ['C', 'c', 'C++'].map((label) => ({
        type: 'tag' as const,
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: 1,
        data: JSON.stringify({ label }),
      })),
      '/settings/catalog-audit',
    )
    try {
      const { handle } = await app.enrolled.connection()
      if (!handle.db) throw new Error('Missing library')
      const tables = libraryTables(handle.db)
      const group = app.wrapper.get('[data-testid="audit-tag-group"]')
      const input = group.get('[data-testid="audit-tag-input"]')
      const submit = group.get('[data-testid="audit-tag-unify"]')
      expect(group.text()).not.toContain('C++')
      setActiveLocale('es')
      await flushPromises()
      const marker = group.get('[data-testid="audit-duplicate-tags"]').text()
      expect(marker).toBe(localized('audit.duplicateTags'))
      expect(localized('backup.error.duplicateTags')).toContain(marker)
      await input.setValue('ć++')
      await flushPromises()
      expect(input.attributes('aria-invalid')).toBe('true')
      expect(group.get('[role="alert"]').text()).toContain('C++')
      const alert = group.get('[role="alert"]')
      expect(alert.text()).toBe(localizedFormat('audit.tagNameTaken', { name: 'C++' }))
      expect(alert.element.closest('label')).toBeNull()
      expect(alert.attributes('id')).toBeTruthy()
      expect(input.attributes('aria-describedby')).toBe(alert.attributes('id'))
      expect(submit.attributes('disabled')).toBeDefined()
      await group.get('form').trigger('submit')
      expect(await tables.outbox.count()).toBe(0)
      await input.setValue('C')
      await flushPromises()
      expect(group.get('[role="alert"]').element).toBe(alert.element)
      expect(alert.text()).toBe('')
      expect(submit.attributes('disabled')).toBeUndefined()
      await group.get('form').trigger('submit')
      await vi.waitFor(() => {
        expect(app.wrapper.find('[data-testid="audit-status"]').exists()).toBe(true)
        const suggestion = app.wrapper.get('[data-testid="audit-tag-group"]')
        expect(suggestion.text()).toContain('C++')
        expect(suggestion.find('[data-testid="audit-duplicate-tags"]').exists()).toBe(false)
      })
      const live = (await tables.tags.toArray()).filter((tag) => tag.deletedAt === null)
      expect(live.map((tag) => tag.label).sort()).toEqual(['C', 'C++'])
    } finally {
      setActiveLocale('en')
      app.close()
    }
  })

  it('keeps a cleared duplicate spelling quiet even if a tag folds to empty', async () => {
    const app = await libraryApp(
      ['C', 'c', '\u0300'].map((label) => ({
        type: 'tag' as const,
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: 1,
        data: JSON.stringify({ label }),
      })),
      '/settings/catalog-audit',
    )
    try {
      const group = app.wrapper.get('[data-testid="audit-tag-group"]')
      const input = group.get('[data-testid="audit-tag-input"]')
      for (const value of ['', '   ']) {
        await input.setValue(value)
        await flushPromises()
        expect(input.attributes('aria-invalid')).not.toBe('true')
        expect(group.get('[role="alert"]').text()).toBe('')
        expect(group.get('[data-testid="audit-tag-unify"]').attributes('disabled')).toBeDefined()
      }
      await input.setValue('\u0301')
      await flushPromises()
      expect(input.attributes('aria-invalid')).toBe('true')
      expect(group.get('[role="alert"]').text()).not.toBe('')
    } finally {
      app.close()
    }
  })

  it('keeps the full selected tag name when a fitted copy ends in a space', async () => {
    const base = 'x'.repeat(59)
    const originalId = crypto.randomUUID()
    const app = await libraryApp(
      [base, `${base} `, `${base.toUpperCase()} `].map((label, index) => ({
        type: 'tag' as const,
        id: index === 0 ? originalId : crypto.randomUUID(),
        revision: 1,
        updatedAt: 1,
        data: JSON.stringify({ label }),
      })),
      '/settings/catalog-audit',
    )
    try {
      const { handle } = await app.enrolled.connection()
      if (!handle.db) throw new Error('Missing library')
      const tables = libraryTables(handle.db)
      const original = await tables.tags.get(originalId)
      const group = app.wrapper.get('[data-testid="audit-tag-group"]')
      await group.get('form').trigger('submit')
      await vi.waitFor(() => {
        expect(app.wrapper.find('[data-testid="audit-status"]').exists()).toBe(true)
      })
      expect(await tables.tags.get(originalId)).toEqual(original)
      const labels = (await tables.tags.toArray()).filter((tag) => tag.deletedAt === null)
      expect(labels.map((tag) => tag.label.toLowerCase()).sort()).toEqual([base, `${base} `])
    } finally {
      app.close()
    }
  })

  it.each(['already restored', 'switch mode', 'failed refresh'] as const)(
    'keeps stale confirmation guidance actionable after a peer edit (%s)',
    async (scenario) => {
      const app = await libraryApp([], '/settings')
      try {
        const { handle } = await app.enrolled.connection()
        if (!handle.db) throw new Error('Missing library')
        const tables = libraryTables(handle.db)
        const conflictOnly = scenario !== 'switch mode'
        const label = 'Beta'
        const zip = new JSZip()
        zip.file(
          'backup.json',
          JSON.stringify({
            format: 'alabaster-backup',
            schemaVersion: 1,
            exportedAt: '2026-12-14T00:00:00Z',
            appVersion: '1.9.0',
            songs: [],
            arrangements: [],
            setlists: [],
            setlistEntries: [],
            tags: conflictOnly ? [] : [{ id: crypto.randomUUID(), label, updatedAt: 1 }],
            songTags: [],
            preferences: {},
            openConflicts: conflictOnly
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
          }),
        )
        const bytes = await zip.generateAsync({ type: 'arraybuffer' })
        await app.wrapper.get('[data-testid="backup-restore-open"]').trigger('click')
        await flushPromises()
        const input = document.querySelector<HTMLInputElement>('[data-testid="backup-file-input"]')
        if (!input) throw new Error('Missing file input')
        Object.defineProperty(input, 'files', {
          value: [
            { name: 'test.zip', size: bytes.byteLength, arrayBuffer: () => Promise.resolve(bytes) },
          ],
        })
        input.dispatchEvent(new Event('change', { bubbles: true }))
        const get = (key: string) => document.querySelector<HTMLElement>(`[data-testid="${key}"]`)
        await vi.waitFor(() => {
          expect(get('backup-restore-confirm')).not.toBeNull()
        })
        await tables.tags.add({
          id: crypto.randomUUID(),
          libraryId: app.enrolled.session.libraryId,
          label,
          normalizedLabel: 'beta',
          revision: 1,
          updatedAt: 1,
          deletedAt: null,
        })
        const confirm = get('backup-restore-confirm')
        if (!confirm) throw new Error('Missing confirmation')
        if (scenario === 'failed refresh') {
          const live = await import('@/db/library/live')
          // The first reread belongs to the transaction. Only fail the UI refresh.
          const read = live.readBackupRestoreSnapshot
          vi.spyOn(live, 'readBackupRestoreSnapshot')
            .mockImplementationOnce(read)
            .mockRejectedValueOnce(new Error('Snapshot unavailable'))
        }
        confirm.focus()
        confirm.click()
        if (scenario === 'failed refresh') {
          await vi.waitFor(() => {
            expect(get('backup-retry-preview')).not.toBeNull()
          })
          expect(get('backup-restore-confirm')).toBeNull()
          expect(get('backup-restore-error')?.textContent).toBe(t('backup.restoreRejected'))
          expect(await tables.outbox.count()).toBe(0)
          get('backup-retry-preview')?.click()
        }
        await vi.waitFor(() => {
          expect(get('backup-restore-error')?.textContent).toBe(t('backup.restore.staleNoChanges'))
        })
        expect(document.activeElement).toBe(get('backup-restore-error'))
        expect(get('backup-restore-dialog')?.textContent).toContain(t('action.done'))
        expect(get('backup-restore-confirm')).toBeNull()
        if (!conflictOnly) {
          get('backup-mode-replace')?.click()
          await vi.waitFor(() => {
            expect(document.getElementById('backup-replace-cleanup')?.textContent).toContain(label)
          })
          expect(get('backup-restore-error')?.textContent).toBe('')
        }
        expect(get('backup-restore-confirm')).toBeNull()
        expect(await tables.outbox.count()).toBe(0)
        expect(await tables.tags.count()).toBe(1)
      } finally {
        app.close()
      }
    },
  )

  it.each(['initial', 'merge', 'replace'] as const)(
    'explains a reserved ordinary tag and offers no restore until the conflict is resolved (%s)',
    async (mode) => {
      const app = await libraryApp(mode === 'initial' ? [] : [song(1)], '/settings')
      try {
        const { handle } = await app.enrolled.connection()
        if (!handle.db) throw new Error('Missing library')
        const tables = libraryTables(handle.db)
        const conflict = {
          id: crypto.randomUUID(),
          libraryId: app.enrolled.session.libraryId,
          entityType: 'tag' as const,
          entityId: crypto.randomUUID(),
          status: 'open' as const,
          baseRevision: 1,
          local: { label: 'Alpha' },
          remote: { label: 'Beta' },
          createdAt: 1,
        }
        if (mode === 'initial') await tables.conflicts.put(conflict)
        else
          await tables.tags.put({
            id: conflict.entityId,
            libraryId: conflict.libraryId,
            label: 'Alpha',
            normalizedLabel: 'alpha',
            revision: 1,
            updatedAt: 1,
            deletedAt: null,
          })
        const zip = new JSZip()
        zip.file(
          'backup.json',
          JSON.stringify({
            format: 'alabaster-backup',
            schemaVersion: 1,
            exportedAt: '2026-12-14T00:00:00Z',
            appVersion: '1.9.0',
            songs: [],
            arrangements: [],
            setlists: [],
            setlistEntries: [],
            tags: [{ id: crypto.randomUUID(), label: 'Béta', updatedAt: 1 }],
            songTags: [],
            preferences: {},
          }),
        )
        const bytes = await zip.generateAsync({ type: 'arraybuffer' })
        await app.wrapper.get('[data-testid="backup-restore-open"]').trigger('click')
        await flushPromises()
        const input = document.querySelector<HTMLInputElement>('[data-testid="backup-file-input"]')
        if (!input) throw new Error('Missing file input')
        Object.defineProperty(input, 'files', {
          value: [
            { name: 'test.zip', size: bytes.byteLength, arrayBuffer: () => Promise.resolve(bytes) },
          ],
        })
        input.dispatchEvent(new Event('change', { bubbles: true }))
        const get = (key: string) => document.querySelector<HTMLElement>(`[data-testid="${key}"]`)
        const state = () =>
          Promise.all([
            tables.songs.toArray(),
            tables.tags.toArray(),
            tables.conflicts.toArray(),
            tables.outbox.toArray(),
          ])
        if (mode !== 'initial') {
          await vi.waitFor(() => {
            expect(get('backup-restore-confirm')).not.toBeNull()
          })
          if (mode === 'replace') {
            get('backup-mode-replace')?.click()
            await vi.waitFor(() => {
              expect(get('backup-replace-warning')).not.toBeNull()
            })
          }
          const alert = get('backup-tag-conflict')
          expect(alert?.textContent).toBe('')
          await tables.conflicts.put(conflict)
          const before = await state()
          const confirm = get('backup-restore-confirm')
          if (!confirm) throw new Error('Missing confirm action')
          confirm.focus()
          expect(document.activeElement).toBe(confirm)
          confirm.click()
          await vi.waitFor(() => {
            expect(alert?.textContent).toContain(t('backup.restore.tagConflict'))
          })
          expect(get('backup-tag-conflict')).toBe(alert)
          expect(get(`backup-mode-${mode}`)?.getAttribute('aria-describedby')).toBe(
            'backup-tag-conflict',
          )
          await flushPromises()
          expect(await state()).toEqual(before)
          expect(get('backup-restore-error')?.textContent).toBe('')
          expect(document.activeElement).toBe(get('backup-tag-conflict'))
        }
        await vi.waitFor(() => {
          expect(
            document.querySelector('[data-testid="backup-tag-conflict"]')?.textContent,
          ).toContain(t('backup.restore.tagConflict'))
        })
        expect(document.querySelector('[data-testid="backup-restore-confirm"]')).toBeNull()
        expect(await tables.outbox.count()).toBe(0)
      } finally {
        app.close()
      }
    },
  )

  it('shows corrective guidance rather than a download for unreadable setlist text', async () => {
    const setlistId = crypto.randomUUID()
    const item = chart(1, 1, 'a\u0000b')
    const app = await libraryApp(
      [
        song(1, { title: 'Folder' }),
        item,
        {
          type: 'setlist',
          id: setlistId,
          revision: 1,
          updatedAt: 1,
          data: JSON.stringify({ name: 'List' }),
        },
        {
          type: 'setlistEntry',
          id: crypto.randomUUID(),
          revision: 1,
          updatedAt: 1,
          data: JSON.stringify({
            setlistId,
            arrangementId: item.id,
            position: 0,
            keyOverride: null,
            capoOverride: null,
          }),
        },
      ],
      `/setlists/${setlistId}`,
    )
    try {
      await vi.waitFor(() => {
        expect(app.wrapper.findComponent(ExportPanel).exists()).toBe(true)
      })
      const panel = app.wrapper.getComponent(ExportPanel)
      panel.vm.start()
      await vi.waitFor(() => {
        expect(panel.text()).toContain(t('setlist.exportInvalidText'))
      })
      expect(panel.attributes('data-state')).toBe('failed')
      expect(panel.text()).not.toContain(t('export.save'))
    } finally {
      app.close()
    }
  })

  it('AppShell keeps RemoveLocalDataDialog mounted on blocked removal across songbookKey remount (Neon R1 #1)', async () => {
    const mounted = await mountWithApp(AppShell, '/settings', () => {
      const account = useAccountStore()
      const readiness = useReadinessStore()
      const library = useLibraryStore()
      readiness.database = 'open'
      readiness.library = 'complete'
      readiness.online = true
      account.profile = ALICE
      account.session = 'signed-in'
      library.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
      account.connect({
        tryAgain: () => Promise.resolve(),
        signIn: () => Promise.resolve(),
        signOut: () => undefined,
        switchAccount: () => Promise.resolve('not-switched'),
        removeLocalData: () => {
          // Simulates commitRemovalIntent clearing account.profile mid-removal before blocked returns!
          account.profile = null
          account.pendingDeletion = true
          return Promise.resolve('blocked')
        },
        readOutboxToken: () => Promise.resolve({ count: 0, token: '' }),
        retryPendingRemovals: () => {
          account.pendingDeletion = false
          return Promise.resolve()
        },
      })
    })
    try {
      await flushPromises()
      const account = useAccountStore()
      account.removeDialogOpen = true
      await vi.waitFor(() => {
        expect(
          document.body.querySelector<HTMLButtonElement>('[data-testid="remove-local-confirm"]'),
        ).not.toBeNull()
      })
      const confirmBtn = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="remove-local-confirm"]',
      )
      confirmBtn?.click()
      await flushPromises()

      // Even though account.profile flipped to null (remounting SettingsView), dialog stayed mounted!
      expect(document.body.querySelector('[data-testid="remove-local-dialog"]')).not.toBeNull()
      expect(
        document.body.querySelector('[data-testid="remove-local-error"]')?.textContent,
      ).toContain(t('account.remove.error.blocked'))
      expect(
        document.body.querySelector('[data-testid="remove-local-retry-pending"]'),
      ).not.toBeNull()

      // When lateDeleted resolves asynchronously (pendingDeletion flips false), dialog closes and announces done (Neon R2 B1)!
      account.pendingDeletion = false
      await flushPromises()
      expect(document.body.querySelector('[data-testid="remove-local-dialog"]')).toBeNull()
      expect(
        document.body.querySelector('[data-testid="settings-removed-status"]')?.textContent,
      ).toContain(t('account.remove.done'))
    } finally {
      mounted.wrapper.unmount()
    }
  })

  it('gates open teleported dialogs and Settings library actions during BFCache resume while keeping dismissal and storage recovery interactive (Sol R3 #1)', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const readiness = useReadinessStore()
    readiness.resuming = true

    // 1. Already-open SetlistFormDialog disables inputs & Save during resuming, while Cancel stays enabled.
    const onSubmit = vi.fn()
    const onUpdateOpen = vi.fn()
    const setlistDialog = mount(SetlistFormDialog, {
      attachTo: document.body,
      global: { plugins: [pinia] },
      props: {
        open: true,
        mode: 'edit',
        initialName: 'Sunday Service',
        onSubmit,
        'onUpdate:open': onUpdateOpen,
      },
    })
    await flushPromises()
    const nameInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="setlist-name-input"]',
    )
    const saveBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="setlist-form-submit"]',
    )
    const form = document.body.querySelector<HTMLFormElement>(
      '[data-testid="setlist-form-dialog"] form',
    )
    const cancelBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        '[data-testid="setlist-form-dialog"] button',
      ),
    ).find((b) => b.textContent.includes(t('action.cancel')))
    expect(nameInput?.disabled).toBe(true)
    expect(nameInput?.closest('[inert]')).not.toBeNull()
    expect(saveBtn?.disabled).toBe(true)
    expect(cancelBtn?.disabled).toBe(false)
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(onSubmit).not.toHaveBeenCalled()
    cancelBtn?.click()
    await flushPromises()
    expect(onUpdateOpen).toHaveBeenCalledWith(false)
    setlistDialog.unmount()

    // 2. SettingsView gates Account, Backup & Preferences while keeping StorageErrorNotice Try Again interactive.
    const retryStorage = vi.fn(() => Promise.resolve())
    const mounted = await mountWithApp(SettingsView, '/settings', () => {
      const sReadiness = useReadinessStore()
      const sAccount = useAccountStore()
      const sLibrary = useLibraryStore()
      sReadiness.database = 'unavailable'
      sReadiness.library = 'unknown'
      sReadiness.resuming = true
      sReadiness.online = true
      sReadiness.connect({
        retryShell: () => Promise.resolve(),
        recheckShell: () => Promise.resolve(),
        retryStorage,
        reload: () => undefined,
        applyUpdate: () => Promise.resolve({ kind: 'unavailable' }),
        setPerformanceActive: () => undefined,
      })
      sAccount.profile = ALICE
      sAccount.session = 'signed-in'
      sLibrary.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    })
    try {
      await flushPromises()
      const el = mounted.wrapper.element as HTMLElement
      expect(el.querySelector('[data-testid="account-section"]')?.hasAttribute('inert')).toBe(true)
      expect(el.querySelector('[data-testid="backup-section"]')?.hasAttribute('inert')).toBe(true)
      expect(el.querySelector('[data-testid="settings-preferences"]')?.hasAttribute('inert')).toBe(
        true,
      )
      expect(
        el.querySelector<HTMLButtonElement>('[data-testid="account-sign-out"]')?.disabled,
      ).toBe(true)
      expect(
        el.querySelector<HTMLButtonElement>('[data-testid="account-remove-local"]')?.disabled,
      ).toBe(true)
      expect(
        el.querySelector<HTMLButtonElement>('[data-testid="backup-restore-open"]')?.disabled,
      ).toBe(true)

      const storageRetryBtn = el.querySelector<HTMLButtonElement>(
        '[data-testid="offline-readiness"] button',
      )
      expect(storageRetryBtn).not.toBeNull()
      expect(storageRetryBtn?.disabled).toBe(false)
      expect(storageRetryBtn?.closest('[inert]')).toBeNull()
      storageRetryBtn?.click()
      await flushPromises()
      expect(retryStorage).toHaveBeenCalledTimes(1)
    } finally {
      mounted.wrapper.unmount()
    }

    // 3. RemoveLocalDataDialog disables Remove Local Data while resuming, but keeps Cancel and storage Try Again enabled.
    const removeAccount = useAccountStore(pinia)
    const removeLibrary = useLibraryStore(pinia)
    readiness.resuming = true
    readiness.database = 'unavailable'
    readiness.library = 'unknown'
    removeAccount.profile = ALICE
    removeAccount.connect({
      tryAgain: () => Promise.resolve(),
      signIn: () => Promise.resolve(),
      signOut: () => undefined,
      switchAccount: () => Promise.resolve('not-switched'),
      removeLocalData: () => Promise.resolve('not-removed'),
      readOutboxToken: () => Promise.resolve(null),
      retryPendingRemovals: () => Promise.resolve(),
    })
    removeLibrary.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    const removeDialog = mount(RemoveLocalDataDialog, {
      attachTo: document.body,
      global: { plugins: [pinia] },
      props: { open: true },
    })
    await vi.waitFor(() => {
      expect(
        document.body.querySelector<HTMLButtonElement>(
          '[data-testid="remove-local-retry-storage"]',
        ),
      ).not.toBeNull()
    })
    const retryStorageInDialog = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="remove-local-retry-storage"]',
    )
    expect(retryStorageInDialog?.disabled).toBe(false)
    removeDialog.unmount()
  })
})
