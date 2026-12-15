import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { exportFullBackup } from '@/backup/archive'
import { BackupError } from '@/backup/schema'
import AccountSection from '@/components/AccountSection.vue'
import BackupRestoreDialog from '@/components/backup/BackupRestoreDialog.vue'
import BackupSection from '@/components/backup/BackupSection.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import RemoveLocalDataDialog from '@/components/RemoveLocalDataDialog.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SignOutDialog from '@/components/SignOutDialog.vue'
import { t } from '@/copy/en'
import { readFullBackupSnapshot } from '@/db/library/live'
import { libraryTables } from '@/db/records'
import { registerEditor, resetUnsaved, type OpenEditor } from '@/editor/unsaved'
import AppShell from '@/layouts/AppShell.vue'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import SettingsView from '@/views/SettingsView.vue'

import { enrolledLibrary } from '../support/library-session'
import { mountWithApp } from './mount'

const ALICE = {
  userId: '10000000-0000-4000-8000-000000000001',
  email: 'alice@example.test',
  libraryId: '20000000-0000-4000-8000-000000000001',
}

afterEach(() => {
  resetUnsaved()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Slice C2: Backup, Sign Out & Remove Local Data UI components', () => {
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

  it('offers backup and confirmation for isolated work even with no active edits counted', async () => {
    setActivePinia(createPinia())
    const account = useAccountStore()
    account.profile = ALICE
    account.isolatedWork = true
    account.outbox = 0
    useLibraryStore().session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    useReadinessStore().library = 'complete'
    vi.spyOn(account, 'readOutboxToken').mockResolvedValue({ count: 1, token: 'opaque' })
    const dialog = mount(RemoveLocalDataDialog, { props: { open: true }, attachTo: document.body })
    await flushPromises()
    expect(document.body.textContent).toContain(t('account.remove.unsyncedHeadline'))
    expect(document.body.textContent).toContain(t('action.exportBackupFirst'))
    expect(document.body.querySelector('[data-testid="remove-local-confirm"]')).not.toBeNull()
    dialog.unmount()
  })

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

    const exportCopySpy = vi.fn(() => Promise.resolve())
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
    exportCopyBtn?.click()
    await flushPromises()
    expect(exportCopySpy).toHaveBeenCalledTimes(1)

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
