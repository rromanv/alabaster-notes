import 'fake-indexeddb/auto'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NoticeContent from '@/components/NoticeContent.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import ConflictReviewDialog from '@/components/sync/ConflictReviewDialog.vue'
import SyncSection from '@/components/sync/SyncSection.vue'
import { format, t } from '@/copy/en'
import { setActiveLocale, t as localized, format as localFormat } from '@/copy'
import { claimCommands, pinSurvivors, settleCommands } from '@/db/library/commands'
import { inspectPins } from '@/db/library/recovery'
import { readGeneration } from '@/db/write-generation'
import { nextChanges, stageChanges } from '@/db/library/replica-pages'
import { readFullBackupSnapshot, readSyncSummary } from '@/db/library/live'
import { updateSetlist } from '@/db/library/setlist-operations'
import { resolveConflict } from '@/db/library/sync-operations'
import { libraryTables, type ConflictRecord, type OutboxEntry, type SongRecord } from '@/db/records'
import AppShell from '@/layouts/AppShell.vue'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import { deferred } from '../support/idb'
import { enrolledLibrary } from '../support/library-session'
import {
  changes,
  conflictingArrangement,
  conflictingEntry,
  conflictingSetlist,
  receipt,
  freshReplica,
  incoming,
} from '../support/replica'
import { mountWithApp } from './mount'

const ALICE = {
  userId: '10000000-0000-4000-8000-000000000001',
  email: 'alice@example.test',
  libraryId: '20000000-0000-4000-8000-000000000001',
}

const SONG_ID = '30000000-0000-4000-8000-000000000010'
const ARR_ID = '30000000-0000-4000-8000-000000000011'

function makeSong(overrides: Partial<SongRecord> = {}): SongRecord {
  return {
    id: SONG_ID,
    libraryId: ALICE.libraryId,
    title: 'Amazing Grace',
    titleSort: 'amazing grace',
    language: 'en',
    isFavorite: 0,
    isDraft: 0,
    isArchived: 0,
    revision: 1,
    updatedAt: 1_767_225_600_000,
    deletedAt: null,
    localRev: 1,
    touchRev: 1,
    touchedAt: 1_767_225_600_000,
    ...overrides,
  }
}

function makeConflict(overrides: Partial<ConflictRecord> = {}): ConflictRecord {
  return {
    id: '40000000-0000-4000-8000-000000000001',
    libraryId: ALICE.libraryId,
    entityType: 'arrangement',
    entityId: ARR_ID,
    status: 'open',
    baseRevision: 1,
    local: { songId: SONG_ID, name: 'Acoustic', source: '[G]Local version' },
    remote: { songId: SONG_ID, name: 'Acoustic', source: '[D]Remote version' },
    createdAt: 1_767_225_600_000,
    localDeleted: false,
    remoteDeleted: false,
    remoteRevision: 2,
    remoteUpdatedAt: 1_767_225_660_000,
    remoteDeletedAt: null,
    localUpdatedAt: 1_767_225_610_000,
    conflictReason: 'revision-mismatch',
    ...overrides,
  }
}

function seedStores(
  options: {
    online?: boolean
    conflicts?: ConflictRecord[]
    failedEntries?: OutboxEntry[]
    pendingCount?: number
  } = {},
) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const account = useAccountStore()
  const readiness = useReadinessStore()
  const library = useLibraryStore()

  account.profile = ALICE
  account.session = 'signed-in'
  account.deviceLabel = 'iPad Safari'
  account.pendingCount = options.pendingCount ?? 0
  account.failedCount = options.failedEntries?.length ?? 0
  account.conflictCount = options.conflicts?.length ?? 0
  readiness.online = options.online ?? true
  readiness.database = 'open'
  readiness.library = 'complete'
  readiness.libraryStorage = null
  readiness.resuming = false
  library.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
  library.lists = {
    songs: [makeSong()],
    tags: [
      {
        id: '30000000-0000-4000-8000-000000000099',
        libraryId: ALICE.libraryId,
        label: 'Worship',
        normalizedLabel: 'worship',
        revision: 1,
        updatedAt: 1_767_225_600_000,
        deletedAt: null,
      },
    ],
    songTags: [],
  }
  const openConflictSnapshots = new Map(
    (options.conflicts ?? []).map((c) => [
      c.id,
      { localRev: 1, localDeleted: c.localDeleted === true, dependentToken: '' },
    ]),
  )
  library.syncSummary = {
    ownershipBlocked: false,
    unsyncedCount: account.pendingCount + account.failedCount + openConflictSnapshots.size,
    pendingCount: options.pendingCount ?? 0,
    failedCount: options.failedEntries?.length ?? 0,
    failedEntries: options.failedEntries ?? [],
    discardFingerprints: new Map(),
    openConflicts: options.conflicts ?? [],
    openConflictSnapshots,
    setlistsById: new Map(),
    syncMeta: {
      cursor: '10',
      lastSyncedAt: account.lastSyncedAt,
      lastAttemptAt: null,
      consecutiveFailures: 0,
      nextRetryAt: null,
      resyncRequired: false,
      discardedKeys: [],
      pullIncomplete: false,
    },
  }
  return { pinia, account, readiness, library }
}

afterEach(() => {
  setActiveLocale('en')
  vi.useRealTimers()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('fresh decision feedback', () => {
  it('withdraws an open comparison and pending announcements on an unverified enrollment', async () => {
    const { write } = await conflictingArrangement()
    const { library, account, readiness } = seedStores({ online: false })
    library.session = null
    library.connect(write.access)
    try {
      await vi.waitFor(() => {
        expect(account.conflictCount).toBe(1)
      })
      const pair = library.syncSummary?.openConflicts[0]
      if (!pair) throw new Error('Missing arrangement comparison')
      account.openConflictDialog(pair.id)
      account.announceSync(t('sync.resolution.pending'))
      account.bootstrap = 'occupied-unverified'
      readiness.library = 'incomplete'
      await flushPromises()
      expect(library.writeDeps()).toBeNull()
      expect(library.lists).toBeNull()
      expect(library.syncSummary).toBeNull()
      expect(account.conflictDialogOpen).toBe(false)
      expect(account.focusedConflictId).toBeNull()
      expect(account.syncAnnouncement).toBeNull()
      readiness.library = 'complete'
      await nextTick()
      expect(library.session).toBeNull()
      account.bootstrap = 'idle'
      await vi.waitFor(() => {
        expect(library.syncSummary?.openConflicts).toHaveLength(1)
      })
    } finally {
      library.stop()
    }
  })
  it.each([
    ['en', 'live'],
    ['es', 'live'],
    ['en', 'missing'],
    ['es', 'missing'],
  ] as const)(
    'reviews an entry note without duplicating or reordering the entry (%s, %s)',
    async (locale, target) => {
      setActiveLocale(locale)
      const source = await conflictingEntry(target === 'missing' ? 'missing' : undefined)
      const { db, owner, entryId, write, tables, claim, guardsOf } = source
      const { pinia, library, account } = seedStores({ online: false })
      library.session = null
      library.connect(write.access)
      const dialog = mount(ConflictReviewDialog, {
        props: { open: true },
        attachTo: document.body,
        global: { plugins: [pinia] },
      })
      try {
        await vi.waitFor(() => {
          expect(document.body.textContent).toContain('Other note')
        })
        for (const text of [
          'Schedule',
          'Cached container',
          'Cached box',
          'Local note',
          localized('sync.field.notes'),
        ])
          expect(document.body.textContent).toContain(text)
        expect(document.body.textContent).not.toContain(entryId)
        expect(document.body.textContent).not.toContain(source.arrangementId)
        expect(document.body.textContent.includes(localized('setlist.check.missingRow'))).toBe(
          target === 'missing',
        )
        for (const parent of source.parents)
          expect(document.body.textContent).not.toContain(parent.fact.id)
        expect(document.querySelector('[data-testid="conflict-keep-both"]')).toBeNull()
        const remote = document.querySelector<HTMLButtonElement>(
          '[data-testid="conflict-keep-remote"]',
        )
        if (!remote) throw new Error('Missing review action')
        remote.click()
        await vi.waitFor(() => {
          expect(account.syncAnnouncement).toBe(localized('sync.resolution.pending'))
        })
        expect(await tables.setlistEntries.get(entryId)).toMatchObject({
          position: 17,
          notes: 'Local note',
        })
        const pending = await claim()
        expect(
          await settleCommands(db, owner, pending, [
            { ...(await receipt(pending)), guards: guardsOf(pending) },
          ]),
        ).toBe(1)
        await vi.waitFor(() => {
          expect(account.syncAnnouncement).toBe(localized('sync.resolution.verified'))
        })
        expect(await tables.setlistEntries.toArray()).toMatchObject([
          { id: entryId, position: 17, notes: 'Other note' },
        ])
      } finally {
        dialog.unmount()
        library.stop()
      }
    },
  )
  it('does not report a stale choice to a new session for the same account', async () => {
    const { write, tables, songId, db } = await conflictingArrangement()
    const { pinia, library, account } = seedStores({ online: false })
    const entered = deferred<undefined>()
    const resume = deferred<undefined>()
    const completed = deferred<undefined>()
    library.session = null
    library.connect({
      ...write.access,
      locks: {
        async request(name, options, work) {
          entered.resolve(undefined)
          await resume.promise
          try {
            return await write.access.locks.request(name, options, work)
          } finally {
            completed.resolve(undefined)
          }
        },
      },
    })
    const dialog = mount(ConflictReviewDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    try {
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('Other text')
      })
      const previous = library.session
      const button = document.querySelector<HTMLButtonElement>(
        '[data-testid="conflict-keep-remote"]',
      )
      if (!button) throw new Error('Missing choice')
      button.click()
      await entered.promise
      library.stop()
      await tables.songs.update(songId, { touchRev: 12 })
      library.connect(write.access)
      expect(library.session).toEqual(previous)
      expect(library.session).not.toBe(previous)
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('Other text')
      })
      resume.resolve(undefined)
      await completed.promise
      await flushPromises()
      expect(document.querySelector('[data-testid="conflict-feedback"]')).toBeNull()
      expect(account.syncAnnouncement).toBeNull()
      expect(await db.table('commands').count()).toBe(1)
    } finally {
      resume.resolve(undefined)
      dialog.unmount()
      library.stop()
    }
  })
  it.each(['en', 'es'] as const)(
    'takes fresh arrangement shortcuts through explicit review and only announces pending in %s',
    async (locale) => {
      setActiveLocale(locale)
      const source = await conflictingArrangement()
      const app = await mountWithApp(AppShell, '/settings', (store) => {
        store.online = false
        store.database = 'open'
        store.library = 'complete'
        store.libraryStorage = null
        useAccountStore().profile = ALICE
        useAccountStore().session = 'signed-in'
        useLibraryStore().connect(source.write.access)
      })
      const library = useLibraryStore(),
        account = useAccountStore()
      try {
        const button = '[data-testid="sync-conflict-keep-both"]'
        await vi.waitFor(() => {
          expect(app.wrapper.find(button).exists()).toBe(true)
        })
        await app.wrapper.get(button).trigger('click')
        await vi.waitFor(() => {
          expect(account.conflictDialogOpen).toBe(true)
        })
        expect(await source.db.table('commands').count()).toBe(1)
        await vi.waitFor(() => {
          expect(document.body.textContent).toContain('Local text')
          expect(document.body.textContent).toContain('Other text')
        })
        const keep = document.querySelector<HTMLButtonElement>('[data-testid="conflict-keep-both"]')
        expect(keep?.textContent).toContain(localized('action.keepBothArrangements'))
        keep?.click()
        await vi.waitFor(() => {
          expect(account.syncAnnouncement).toBe(localized('sync.resolution.pending'))
        })
        expect(await source.tables.arrangements.count()).toBe(1)
        const pending = await source.claim()
        expect(pending.push.commands[0]?.members[0]).toMatchObject({
          op: 'put',
          body: { name: `Original ${localized('sync.conflict.copySuffix')}`, source: 'Local text' },
        })
        expect(pending.push.commands[0]?.guards).toHaveLength(2)
      } finally {
        app.wrapper.unmount()
        library.stop()
      }
    },
  )
  it.each(['en', 'es'] as const)(
    'describes the two conditional choices only for exactly equal versions (%s)',
    async (locale) => {
      setActiveLocale(locale)
      const { write, db, owner, remote } = await conflictingSetlist(true)
      const { pinia, library, account } = seedStores({ online: false })
      library.session = null
      library.connect(write.access)
      const dialog = mount(ConflictReviewDialog, {
        props: { open: true },
        attachTo: document.body,
        global: { plugins: [pinia] },
      })
      try {
        await vi.waitFor(() => {
          expect(account.conflictCount).toBe(1)
        })
        expect(document.body.textContent).toContain(localized('sync.conflict.equalHeadline'))
        expect(document.body.textContent).toContain(localized('sync.conflict.equalBody'))
        for (const side of ['local', 'remote']) {
          const action = document.querySelector<HTMLButtonElement>(
            `[data-testid="conflict-keep-${side}"]`,
          )
          const hint = action?.getAttribute('aria-describedby')
          expect(document.getElementById(hint ?? '')?.textContent.trim()).toBe(
            localized(
              side === 'local'
                ? 'sync.conflict.equalKeepThisHint'
                : 'sync.conflict.equalKeepOtherHint',
            ),
          )
        }
        const next = {
          ...remote,
          opId: crypto.randomUUID(),
          body: { name: 'Local box', date: null, isArchived: false },
          fact: { ...remote.fact, seq: 2, revision: 2, editSeq: 2 },
        }
        const third = {
          ...next,
          opId: crypto.randomUUID(),
          fact: { ...next.fact, seq: 3, revision: 3, editSeq: 3 },
        }
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 3, [next, third], 1, null, 2),
        )
        await vi.waitFor(() => {
          expect(document.body.textContent).toContain(
            localFormat('sync.conflict.historyCount.other', { count: 2 }),
          )
        })
        expect(document.body.textContent).not.toContain(localized('sync.conflict.equalHeadline'))
        expect(
          document
            .querySelector('[data-testid="conflict-keep-local"]')
            ?.hasAttribute('aria-describedby'),
        ).toBe(false)
        expect(document.querySelectorAll('[data-testid="conflict-history"] details')).toHaveLength(
          2,
        )
        expect(await db.table('commands').count()).toBe(1)
        expect(await claimCommands(db, owner, 3)).toBeNull()
      } finally {
        dialog.unmount()
        account.profile = null
        await nextTick()
      }
    },
  )

  it.each(['en', 'es'] as const)(
    'distinguishes offline review from verified settlement and resets on switch (%s)',
    async (locale) => {
      setActiveLocale(locale)
      const { write, db, owner, id, remote, claim, tables } = await conflictingSetlist()
      const { pinia, library, account } = seedStores({ online: false })
      library.session = null
      library.connect(write.access)
      const announce = vi.spyOn(account, 'announceSync')
      const section = mount(SyncSection, { global: { plugins: [pinia] } })
      const dialog = mount(ConflictReviewDialog, {
        props: { open: true },
        attachTo: document.body,
        global: { plugins: [pinia] },
      })
      try {
        await vi.waitFor(() => {
          expect(account.conflictCount).toBe(1)
        })
        const next = {
          ...remote,
          opId: crypto.randomUUID(),
          body: { ...remote.body, name: 'Latest box' },
          fact: { ...remote.fact, seq: 2, revision: 2, editSeq: 2, updatedAt: 30 },
        }
        await stageChanges(db, await nextChanges(db, owner), changes(owner, 2, [next], 1, null, 1))
        await vi.waitFor(() => {
          expect(
            document.querySelector('[data-testid="conflict-side-remote"]')?.textContent,
          ).toContain('Latest box')
        })
        expect(document.querySelector('[data-testid="conflict-history"]')?.textContent).toContain(
          'Remote box',
        )
        const history = document.querySelector('[data-testid="conflict-history"]')
        expect(history?.getAttribute('aria-label')).toBe(
          localized('sync.conflict.historyRegionLabel'),
        )
        expect(history?.textContent).toContain(localized('sync.conflict.historyCount.one'))
        expect(history?.textContent).not.toContain(localized('sync.conflict.otherDevice'))
        expect(document.body.textContent).toContain(localized('sync.conflict.historyWarning'))
        expect(section.text()).toContain(
          localFormat('sync.conflict.historyHeadline', { title: 'Local box' }),
        )
        expect(document.body.textContent).not.toContain(id)
        const take = () => {
          const button = document.querySelector<HTMLButtonElement>(
            '[data-testid="conflict-keep-remote"]',
          )
          if (!button) throw new Error('Missing decision action')
          button.click()
        }
        take()
        await vi.waitFor(() => {
          expect(
            document.querySelector('[data-testid="conflict-feedback"]')?.textContent,
          ).toContain(localized('sync.conflict.changedRetry'))
        })
        expect(await db.table('commands').count()).toBe(1)
        take()
        await vi.waitFor(() => {
          expect(section.get('[data-testid="resolution-pending"]').text()).toBe(
            localized('sync.resolution.pending'),
          )
        })
        expect(document.body.textContent).not.toContain(localized('sync.conflict.empty'))
        expect(account.syncAnnouncement).toBe(localized('sync.resolution.pending'))
        expect((await tables.setlists.get(id))?.name).toBe('Local box')
        const check = await claim()
        const accepted = { ...(await receipt(check)), guards: [next.fact] }
        await expect(
          settleCommands(db, owner, check, [{ ...accepted, digest: '0'.repeat(64) }]),
        ).rejects.toThrow()
        expect(announce).toHaveBeenCalledExactlyOnceWith(localized('sync.resolution.pending'))
        await settleCommands(db, owner, check, [accepted])
        await vi.waitFor(() => {
          expect(account.syncAnnouncement).toBe(localized('sync.resolution.verified'))
        })
        expect(section.find('[data-testid="resolution-pending"]').exists()).toBe(false)
        const marker = await tables.meta.get('verified-resolution')
        if (!marker) throw new Error('Missing verified marker')
        await tables.meta.delete('verified-resolution')
        await vi.waitFor(() => {
          expect(library.syncSummary?.verifiedResolution).toBeUndefined()
        })
        await tables.meta.put(marker)
        await vi.waitFor(() => {
          expect(library.syncSummary?.verifiedResolution).toBe(accepted.opId)
        })
        expect(announce).toHaveBeenCalledTimes(2)
        account.profile = null
        await nextTick()
        expect(account.syncAnnouncement).toBeNull()
        account.profile = ALICE
        await vi.waitFor(() => {
          expect(library.syncSummary?.verifiedResolution).toBe(accepted.opId)
        })
        expect(announce).toHaveBeenCalledTimes(2)
      } finally {
        dialog.unmount()
        section.unmount()
        account.profile = null
        await nextTick()
      }
    },
  )

  it('cancels a queued screen-reader announcement when the profile changes before delivery', async () => {
    const { account } = seedStores()
    account.announceSync(localized('sync.resolution.verified'))
    account.profile = null
    await flushPromises()
    expect(account.syncAnnouncement).toBeNull()
  })
})

async function protectedFixture(linked: boolean) {
  const source = await freshReplica()
  const { db, owner } = source
  const root = incoming(1, 'Unused')
  root.fact.type = 'setlist'
  root.body = { name: 'Protected box', notes: 'Protected notes' }
  const entry = incoming(2, 'Unused')
  entry.fact.type = 'setlistEntry'
  entry.body = {
    setlistId: root.fact.id,
    arrangementId: crypto.randomUUID(),
    position: 2,
    keyOverride: null,
    capoOverride: null,
    songTitle: 'Cached label',
  }
  const versions = linked ? [root, entry] : [root]
  await stageChanges(db, await nextChanges(db, owner), changes(owner, versions.length, versions))
  const { id, type } = linked ? entry.fact : root.fact
  await db.transaction('rw', db.tables, async () =>
    pinSurvivors(db, owner, [{ id, type }], [], 3, linked ? 'replace' : 'merge'),
  )
  return { ...source, root, entry }
}

describe('protected restore versions', () => {
  it('shows divergence without applying the incoming item, and blocks release without locks', async () => {
    const { write, db, owner, root } = await protectedFixture(false)
    const { library: getHandle, registry } = write.access
    const changed = {
      ...root,
      opId: crypto.randomUUID(),
      body: { name: 'New box' },
      fact: { ...root.fact, seq: 2, revision: 2, editSeq: 2, updatedAt: 10 },
    }
    expect(
      await stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, 2, [changed], 1, null, 1),
      ),
    ).toBe('held')
    const { pinia, account, library } = seedStores({ online: false })
    library.session = null
    library.connect({ library: getHandle, registry })
    const section = mount(SyncSection, { global: { plugins: [pinia] } })
    try {
      await vi.waitFor(() => {
        expect(section.find('[data-testid="protected-inspect"]').exists()).toBe(true)
      })
      await section.get('[data-testid="protected-inspect"]').trigger('click')
      await vi.waitFor(() => {
        expect(section.text()).toContain(t('sync.protected.status.diverged'))
      })
      expect(section.text()).toContain(t('sync.error.locksUnavailable'))
      expect(section.text()).not.toContain('New box')
      expect(section.get('[data-testid="protected-release"]').attributes('disabled')).toBeDefined()
      await db
        .table('pins')
        .toCollection()
        .modify({ owner: { ...owner, userId: crypto.randomUUID() } })
      await vi.waitFor(() => {
        expect(section.text()).toContain(t('sync.protected.releaseFailed'))
      })
      expect(section.text()).not.toContain('Protected notes')
      expect(section.text()).not.toContain(t('sync.protected.empty'))
      expect(section.find('[data-testid="protected-release"]').exists()).toBe(false)
      expect(await db.table('alternatives').count()).toBe(1)
    } finally {
      section.unmount()
      account.profile = null
      await nextTick()
    }
  })
  it.each([
    ['en', false],
    ['es', false],
    ['en', true],
    ['es', true],
  ] as const)(
    'inspects, cancels, invalidates and confirms a reviewed release in %s (linked %s)',
    async (locale, linked) => {
      setActiveLocale(locale)
      const { write, db, owner, root, entry, tables } = await protectedFixture(linked)
      const { pinia, account, library } = seedStores({ online: false })
      library.session = null
      library.connect(write.access)
      const section = mount(SyncSection, { attachTo: document.body, global: { plugins: [pinia] } })
      try {
        const before = await readGeneration(db)
        await vi.waitFor(() => {
          expect(section.find('[data-testid="protected-inspect"]').exists()).toBe(true)
        })
        await section.get('[data-testid="protected-inspect"]').trigger('click')
        const list = '[data-testid="protected-list"]'
        const release = '[data-testid="protected-release"]'
        await vi.waitFor(() => {
          expect(section.find(list).exists()).toBe(true)
        })
        const container = section.get(list)
        expect(container.attributes('aria-label')).toBe(localized('sync.protected.listLabel'))
        expect(container.text()).toContain(
          localized(linked ? 'sync.protected.scope.replace' : 'sync.protected.scope.merge'),
        )
        expect(container.text()).toContain(
          linked
            ? localFormat('sync.protected.count.other', { count: 2 })
            : localized('sync.protected.count.one'),
        )
        expect(container.text()).toContain(localized('sync.protected.status.matches'))
        expect(container.text()).toContain('Protected box')
        expect(container.text()).toContain('Protected notes')
        if (linked) expect(container.text()).toContain('Cached label')
        expect(container.text()).not.toContain(root.fact.id)
        expect(container.text()).not.toContain(entry.fact.id)
        const ask = async () => {
          if (!section.get(`${list} details`).element.hasAttribute('open'))
            await section.get(`${list} summary`).trigger('click')
          await section.get(release).trigger('click')
          await flushPromises()
          const dialog = document.querySelector('[role="alertdialog"]')
          if (!dialog) throw new Error('Missing release review')
          expect(dialog.textContent).toContain(
            linked
              ? localFormat('sync.protected.releaseTitle.other', { count: 2 })
              : localized('sync.protected.releaseTitle.one'),
          )
          expect(dialog.textContent).toContain(localized('sync.protected.releaseBody'))
          expect(dialog.textContent).toContain('Protected box')
          const buttons = [...dialog.querySelectorAll('button')]
          const cancel = buttons.find(
            (button) => button.textContent.trim() === localized('sync.protected.releaseCancel'),
          )
          const confirm = buttons.find(
            (button) => button.textContent.trim() === localized('sync.protected.releaseAction'),
          )
          if (!cancel || !confirm) throw new Error('Incomplete confirmation')
          expect(document.activeElement).toBe(cancel)
          return { cancel, confirm }
        }
        const first = await ask()
        first.cancel.click()
        await flushPromises()
        expect(await readGeneration(db)).toEqual(before)
        expect(await inspectPins(write)).toHaveLength(1)
        const stale = await ask()
        await tables.preferences.put({
          key: 'app.theme',
          libraryId: owner.libraryId,
          value: 'dark',
          updatedAt: 5,
        })
        stale.confirm.click()
        await vi.waitFor(() => {
          expect(section.text()).toContain(localized('sync.protected.releaseChanged'))
        })
        expect(await inspectPins(write)).toHaveLength(1)
        await vi.waitFor(() => {
          expect(section.find(release).exists()).toBe(true)
        })
        const current = await ask()
        current.confirm.click()
        await vi.waitFor(() => {
          expect(section.text()).toContain(
            linked
              ? localFormat('sync.protected.released.other', { count: 2 })
              : localized('sync.protected.released.one'),
          )
        })
        expect(section.text()).toContain(localized('sync.protected.empty'))
        expect(await inspectPins(write)).toEqual([])
        expect((await tables.setlists.get(root.fact.id))?.name).toBe('Protected box')
        expect(await db.table('commands').count()).toBe(0)
      } finally {
        section.unmount()
        account.profile = null
        await nextTick()
      }
    },
  )
})

describe('Slice C3: SyncSection, NoticeContent cooldown, ConflictReviewDialog & AppShell', () => {
  it.each(['entity', 'dependent', 'queue'])(
    'rejects stale discard consent after a sibling changes the %s',
    async (mode) => {
      const env = await enrolledLibrary()
      const { handle, access } = await env.connection()
      const peer = await env.connection()
      if (!handle.db || !peer.handle.db) throw new Error('Expected storage')
      const { outbox, setlists, setlistEntries } = libraryTables(handle.db)
      const sibling = libraryTables(peer.handle.db)
      const id = crypto.randomUUID(),
        childId = crypto.randomUUID()
      const revision = mode === 'dependent' ? null : 1
      const base = {
        libraryId: env.session.libraryId,
        revision,
        updatedAt: 1,
        localRev: 1,
        deletedAt: null,
      }
      await setlists.add({ ...base, id, name: 'Local' })
      await setlistEntries.add({
        ...base,
        id: childId,
        setlistId: id,
        arrangementId: crypto.randomUUID(),
        position: 0,
        keyOverride: null,
        capoOverride: null,
      })
      const failed: OutboxEntry = {
        ...env.session,
        entityId: id,
        entityType: 'setlist',
        opId: crypto.randomUUID(),
        baseRevision: revision,
        mutation: { op: 'put', body: { name: 'Local' } },
        status: 'failed',
        attempts: 1,
        createdAt: 1,
        lastErrorCode: 'VALIDATION_FAILED',
      }
      await outbox.add(failed)
      const { pinia, library, account } = seedStores({ failedEntries: [failed] })
      library.session = env.session
      library.syncSummary = await readSyncSummary(handle.db, env.session)
      vi.spyOn(library, 'writeDeps').mockReturnValue({ access, session: env.session })
      const sync = vi.spyOn(account, 'syncNow')
      const wrapper = mount(SyncSection, {
        attachTo: document.body,
        global: { plugins: [pinia], stubs: { RouterLink: true } },
      })
      try {
        await wrapper.get('[data-testid="sync-rejected-discard"]').trigger('click')
        await flushPromises()
        const button = [
          ...document.querySelectorAll<HTMLButtonElement>('[data-testid="confirm-dialog"] button'),
        ].find(
          (item) =>
            item.textContent.trim() ===
            t(mode === 'dependent' ? 'action.deleteLocalCopy' : 'action.discardAndReload'),
        )
        if (!button) throw new Error('Missing confirmation')
        if (mode === 'entity')
          expect(
            (
              await updateSetlist(
                { access: peer.access, session: env.session },
                { setlistId: id, rev: 1, patch: { notes: 'Newer' } },
              )
            ).kind,
          ).toBe('ok')
        else if (mode === 'dependent')
          await sibling.setlistEntries.update(childId, { localRev: 2, notes: 'Newer' })
        else
          await sibling.outbox.add({
            ...env.session,
            entityType: 'setlist',
            entityId: id,
            baseRevision: revision,
            mutation: { op: 'put', body: { name: 'Newer' } },
            opId: crypto.randomUUID(),
            status: 'pending',
            attempts: 0,
            createdAt: 2,
          })
        const before = await outbox.toArray(),
          parent = await setlists.get(id),
          child = await setlistEntries.get(childId)
        library.syncSummary = await readSyncSummary(handle.db, env.session)
        button.click()
        await vi.waitFor(() => {
          expect(
            sync.mock.calls.length > 0 ||
              wrapper.get('[data-testid="sync-announcement"]').text() !== '',
          ).toBe(true)
        })
        expect(await outbox.toArray()).toEqual(before)
        expect(wrapper.get('[data-testid="sync-announcement"]').text()).toBe(
          t('sync.rejected.actionFailed'),
        )
        expect(sync).not.toHaveBeenCalled()
        expect(await setlists.get(id)).toEqual(parent)
        expect(await setlistEntries.get(childId)).toEqual(child)
        expect((await readSyncSummary(handle.db, env.session)).syncMeta.resyncRequired).toBe(false)
      } finally {
        wrapper.unmount()
        env.close()
      }
    },
  )

  it('compares the edit made during isolation and refuses a subsequent unseen revision', async () => {
    const env = await enrolledLibrary()
    try {
      const { handle, access } = await env.connection()
      const db = handle.db
      if (db === null) throw new Error('Expected open fixture')
      const { setlists, conflicts, outbox } = libraryTables(db)
      const id = crypto.randomUUID()
      const local = { name: 'List', notes: 'First version' }
      const remote = { name: 'List', notes: 'Server version' }
      const conflict = makeConflict({ entityId: id, entityType: 'setlist', local, remote })
      await setlists.add({
        ...local,
        id,
        libraryId: env.session.libraryId,
        revision: 1,
        localRev: 1,
        updatedAt: 1,
        deletedAt: null,
      })
      await conflicts.add(conflict)
      const seq = await outbox.add({
        ...env.session,
        userId: crypto.randomUUID(),
        entityType: 'setlist',
        entityId: id,
        opId: crypto.randomUUID(),
        baseRevision: 1,
        mutation: { op: 'put', body: local },
        status: 'failed',
        lastErrorCode: 'CONFLICT',
        attempts: 1,
        createdAt: 1,
      })
      const head = await outbox.get(seq)
      const deps = { access, session: env.session, now: () => 2000 }
      expect(
        (await updateSetlist(deps, { setlistId: id, rev: 1, patch: { notes: 'Second version' } }))
          .kind,
      ).toBe('ok')
      expect((await readSyncSummary(db, env.session)).openConflicts).toEqual([])
      expect(await conflicts.get(conflict.id)).toEqual(conflict)
      expect(await outbox.get(seq)).toEqual(head)
      expect(await outbox.count()).toBe(2)
      await outbox.update(seq, { userId: env.session.userId })
      const { pinia, library } = seedStores({ online: false })
      library.session = null
      library.connect(access)
      const summary = await readSyncSummary(db, env.session)
      await vi.waitFor(() => {
        expect(library.syncSummary?.openConflicts).toEqual(summary.openConflicts)
      })
      const wrapper = mount(ConflictReviewDialog, {
        props: { open: true },
        attachTo: document.body,
        global: { plugins: [pinia] },
      })
      try {
        await flushPromises()
        const localSide = () =>
          document.querySelector('[data-testid="conflict-side-local"]')?.textContent
        const chooseRemote = () => {
          const button = document.querySelector<HTMLButtonElement>(
            '[data-testid="conflict-keep-remote"]',
          )
          if (!button) throw new Error('Missing resolution action')
          button.click()
        }
        expect(localSide()).toContain('Second version')
        expect(localSide()).not.toContain('First version')
        expect(summary.openConflicts[0]).toMatchObject({
          localDeleted: false,
          localUpdatedAt: 2000,
        })
        expect(summary.openConflictSnapshots.get(conflict.id)?.localRev).toBe(2)
        expect(await conflicts.get(conflict.id)).toEqual(conflict)
        expect(
          (await updateSetlist(deps, { setlistId: id, rev: 2, patch: { notes: 'Third version' } }))
            .kind,
        ).toBe('ok')
        const waiting = await outbox.toArray()
        await vi.waitFor(() => {
          expect(localSide()).toContain('Third version')
        })
        chooseRemote()
        await vi.waitFor(() => {
          expect(document.body.textContent).toContain(t('sync.conflict.changedRetry'))
        })
        expect(localSide()).toContain('Third version')
        expect(await outbox.toArray()).toEqual(waiting)
        expect((await setlists.get(id))?.notes).toBe('Third version')
        chooseRemote()
        await vi.waitFor(async () => {
          expect((await conflicts.get(conflict.id))?.status).toBe('resolved')
        })
        expect((await setlists.get(id))?.notes).toBe(remote.notes)
        expect(await outbox.count()).toBe(0)
      } finally {
        wrapper.unmount()
        library.stop()
      }
    } finally {
      env.close()
    }
  })

  it('keeps an unverifiable outgoing count unknown across retries and offers Switch only after recovery', async () => {
    const { pinia, account, readiness } = seedStores()
    account.mismatch = { userId: crypto.randomUUID(), email: 'other@example.test' }
    account.isolatedWork = true
    account.outbox = 0
    readiness.library = 'incomplete'
    const retry = vi.spyOn(readiness, 'retryStorage').mockResolvedValue(undefined)
    const switching = vi.spyOn(account, 'switchAccount')
    const wrapper = mount(SwitchAccountDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    await flushPromises()
    const buttons = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="switch-dialog"] button'),
    ]
    const checkUnknown = () => {
      expect(document.body.textContent).toContain(
        format('account.switch.unsyncedUnknown', { owner: ALICE.email }),
      )
      expect(document.body.textContent).not.toContain(
        format('account.switch.bodyIncomplete', { owner: ALICE.email }),
      )
      expect(document.querySelector('[data-testid="switch-confirm"]')).toBeNull()
    }
    checkUnknown()
    const again = buttons().find((button) => button.textContent.trim() === t('action.tryAgain'))
    if (!again) throw new Error('Missing count retry')
    again.focus()
    again.click()
    await flushPromises()
    checkUnknown()
    expect(document.activeElement).toBe(again)
    retry.mockImplementationOnce(() => {
      readiness.library = 'complete'
      account.outbox = 1
      return Promise.resolve()
    })
    again.click()
    await flushPromises()
    expect(retry).toHaveBeenCalledTimes(2)
    expect(switching).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(
      format('account.switch.unsynced', { owner: ALICE.email }),
    )
    expect(document.activeElement?.textContent.trim()).toBe(t('account.switch.confirm'))
    wrapper.unmount()
  })

  it('renders only attributable conflicts and keeps isolated versions on the device', async () => {
    const env = await enrolledLibrary()
    try {
      const { handle, access } = await env.connection()
      const db = handle.db
      if (db === null) throw new Error('Expected open fixture')
      const tables = libraryTables(db)
      const isolated = makeConflict({
        libraryId: env.session.libraryId,
        entityType: 'tag',
        entityId: crypto.randomUUID(),
        local: { label: 'Private marker' },
        remote: { label: 'Hidden remote' },
      })
      const active = {
        ...isolated,
        id: crypto.randomUUID(),
        entityId: crypto.randomUUID(),
        local: { label: 'Active label', extra: 42 },
        remote: { label: 'Active alternative' },
      }
      const hidden = [
        { local: { label: 'Hidden local', userId: crypto.randomUUID() } },
        { remote: { label: 'Hidden remote', libraryId: crypto.randomUUID() } },
        { local: { label: 'Hidden envelope', revision: 3 } },
      ].map((side) => ({
        ...isolated,
        id: crypto.randomUUID(),
        entityId: crypto.randomUUID(),
        ...side,
      }))
      await tables.conflicts.bulkAdd([isolated, ...hidden, active])
      await tables.outbox.add({
        libraryId: env.session.libraryId,
        userId: crypto.randomUUID(),
        opId: crypto.randomUUID(),
        entityType: 'tag',
        entityId: isolated.entityId,
        baseRevision: 1,
        mutation: { op: 'put', body: isolated.local },
        status: 'failed',
        lastErrorCode: 'CONFLICT',
        attempts: 1,
        createdAt: 5,
      })
      const summary = await readSyncSummary(db, env.session)
      expect(summary.ownershipBlocked).toBe(true)
      expect(summary.openConflicts).toEqual([active])
      expect([...summary.openConflictSnapshots.keys()]).toEqual([active.id])
      expect(JSON.stringify(summary)).not.toContain('Private marker')
      expect((await readFullBackupSnapshot(access, env.session)).openConflicts).toEqual([active])
      for (const conflict of hidden) {
        expect(
          await resolveConflict(
            { access, session: env.session },
            {
              conflictId: conflict.id,
              choice: 'use-server',
              expectedLocalRev: null,
              expectedLocalDeleted: true,
              expectedRemoteRevision: 2,
            },
          ),
        ).toEqual({ kind: 'failed' })
        expect(await tables.conflicts.get(conflict.id)).toEqual(conflict)
      }
      const { pinia, library, account } = seedStores()
      library.syncSummary = summary
      account.isolatedWork = true
      account.conflictCount = summary.openConflicts.length
      const wrapper = mount(ConflictReviewDialog, {
        props: { open: true },
        attachTo: document.body,
        global: { plugins: [pinia] },
      })
      await flushPromises()
      expect(document.body.textContent).toContain('Active label')
      expect(document.body.textContent).not.toContain('Private marker')
      expect(document.body.textContent).not.toContain('Hidden remote')
      expect(document.body.textContent).not.toContain('Hidden local')
      expect(document.body.textContent).not.toContain('Hidden envelope')
      await tables.outbox.add({
        ...env.session,
        userId: crypto.randomUUID(),
        opId: crypto.randomUUID(),
        entityType: 'tag',
        entityId: active.entityId,
        mutation: { op: 'delete' },
        baseRevision: 1,
        status: 'pending',
        attempts: 0,
        createdAt: 6,
      })
      library.syncSummary = await readSyncSummary(db, env.session)
      await nextTick()
      expect(document.body.textContent).not.toContain('Active label')
      expect(document.body.textContent).not.toContain(t('sync.conflict.empty'))
      expect(document.body.textContent).toContain(t('sync.error.server'))
      expect(await tables.conflicts.get(active.id)).toEqual(active)
      wrapper.unmount()
      expect(await tables.conflicts.get(isolated.id)).toEqual(isolated)
    } finally {
      env.close()
    }
  })

  it.each(['retry', 'discard', 'confirm owned discard', 'cancel'])(
    'handles %s only for confirmed, still-owned rejected work',
    async (action) => {
      const env = await enrolledLibrary()
      try {
        const { handle, access } = await env.connection()
        if (handle.db === null) throw new Error('Expected open fixture')
        const { outbox } = libraryTables(handle.db)
        const failed: OutboxEntry = {
          ...env.session,
          entityId: crypto.randomUUID(),
          entityType: 'tag',
          opId: crypto.randomUUID(),
          baseRevision: 1,
          mutation: { op: 'put', body: { label: 'Active' } },
          status: 'failed',
          attempts: 1,
          createdAt: 1,
          lastErrorCode: 'VALIDATION_FAILED',
        }
        const seq = await outbox.add(failed)
        const { pinia, library, account } = seedStores({ failedEntries: [failed] })
        library.session = env.session
        library.syncSummary = await readSyncSummary(handle.db, env.session)
        vi.spyOn(library, 'writeDeps').mockReturnValue({ access, session: env.session })
        const sync = vi.spyOn(account, 'syncNow')
        const wrapper = mount(SyncSection, {
          attachTo: document.body,
          global: { plugins: [pinia], stubs: { RouterLink: true } },
        })
        if (action !== 'retry') {
          await wrapper.get('[data-testid="sync-rejected-discard"]').trigger('click')
          await flushPromises()
        }
        const refused = action === 'retry' || action === 'discard'
        const userId = refused ? crypto.randomUUID() : env.session.userId
        if (refused) await outbox.update(seq, { userId })
        if (action === 'retry')
          await wrapper.get('[data-testid="sync-rejected-retry"]').trigger('click')
        else {
          const button = [
            ...document.querySelectorAll<HTMLButtonElement>(
              '[data-testid="confirm-dialog"] button',
            ),
          ].find(
            (element) =>
              element.textContent.trim() ===
              t(action === 'cancel' ? 'action.cancel' : 'action.discardAndReload'),
          )
          if (!button) throw new Error('Missing discard confirmation')
          button.click()
          await flushPromises()
        }
        if (action === 'confirm owned discard') {
          await vi.waitFor(() => {
            expect(sync).toHaveBeenCalledTimes(1)
          })
          expect(await outbox.get(seq)).toBeUndefined()
        } else {
          if (refused)
            await vi.waitFor(() => {
              expect(wrapper.get('[data-testid="sync-announcement"]').text()).toBe(
                t('sync.rejected.actionFailed'),
              )
            })
          expect(sync).not.toHaveBeenCalled()
          expect(await outbox.get(seq)).toEqual({ ...failed, seq, userId })
        }
        wrapper.unmount()
      } finally {
        env.close()
      }
    },
  )

  it.each([
    ['locks-unavailable', 0, 'sync.error.locksUnavailable'],
    ['validation', 1, 'sync.error.validation'],
    [null, 1, 'sync.error.failedItems'],
    ['server-error', 1, 'sync.error.failedItems'],
  ] as const)(
    'preserves actionable guidance during isolation: %s, %i failed',
    (reason, count, copy) => {
      const { pinia, account } = seedStores()
      account.isolatedWork = true
      account.syncPhase = 'error'
      account.syncError = reason
      account.failedCount = count
      const wrapper = mount(SyncSection, {
        global: { plugins: [pinia], stubs: { RouterLink: true } },
      })
      try {
        expect(wrapper.text()).toContain(t(copy))
        const locked = reason === 'locks-unavailable'
        expect(
          wrapper.get<HTMLButtonElement>('[data-testid="sync-now-button"]').element.disabled,
        ).toBe(locked)
        expect(wrapper.find('[data-testid="sync-backup-shortcut"]').exists()).toBe(locked)
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('keeps an ownership stop visible after performance without disabling manual recovery', async () => {
    const { pinia, account, readiness } = seedStores()
    account.lastSyncedAt = 100
    account.isolatedWork = true
    const wrapper = mount(SyncSection, {
      global: { plugins: [pinia], stubs: { RouterLink: true } },
    })
    const status = () => wrapper.get('[data-testid="sync-section"]').attributes('data-sync-status')
    expect(status()).toBe('error')
    expect(wrapper.text()).not.toContain(t('sync.upToDate'))
    readiness.performanceActive = true
    await nextTick()
    expect(status()).toBe('paused')
    account.isolatedWork = false
    account.ownershipStopped = true
    readiness.performanceActive = false
    await nextTick()
    expect(status()).toBe('error')
    expect(wrapper.get('[data-testid="sync-now-button"]').attributes('disabled')).toBeUndefined()
    account.ownershipStopped = false
    await nextTick()
    expect(status()).toBe('up-to-date')
    wrapper.unmount()
  })

  it('SyncSection renders OFF-05 states, honors AM15b retryCoolingDown timer, AM15c libraryStorage disable, and ConfirmDialog for Discard', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)

    const failedEntry: OutboxEntry = {
      seq: 1,
      opId: '50000000-0000-4000-8000-000000000001',
      userId: ALICE.userId,
      libraryId: ALICE.libraryId,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: 1,
      mutation: { op: 'put', body: { title: 'Bad' } },
      status: 'failed',
      attempts: 1,
      createdAt: 90_000,
      lastErrorCode: 'VALIDATION_FAILED',
    }
    const { pinia, account, readiness } = seedStores({
      conflicts: [makeConflict()],
      failedEntries: [failedEntry],
    })
    const syncNowSpy = vi.fn(() => Promise.resolve())
    account.connect({
      tryAgain: () => Promise.resolve(),
      signIn: () => undefined,
      signOut: () => undefined,
      switchAccount: () => Promise.resolve('not-switched'),
      removeLocalData: () => Promise.resolve('not-removed'),
      readOutboxToken: () => Promise.resolve(null),
      retryPendingRemovals: () => Promise.resolve(),
      syncNow: syncNowSpy,
    })

    const wrapper = mount(SyncSection, {
      global: {
        plugins: [pinia],
        stubs: { RouterLink: { template: '<a :href="to"><slot /></a>', props: ['to'] } },
      },
    })
    expect(wrapper.find('[data-testid="sync-section"]').attributes('data-sync-status')).toBe(
      'conflict',
    )
    expect(wrapper.find('[data-testid="sync-review-conflicts"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sync-rejected-list"]').exists()).toBe(true)

    // AM15c: libraryStorage !== null disables Review Conflicts while keeping it visible.
    readiness.libraryStorage = 'unavailable'
    await nextTick()
    expect(
      (wrapper.find('[data-testid="sync-review-conflicts"]').element as HTMLButtonElement).disabled,
    ).toBe(true)
    readiness.libraryStorage = null
    await nextTick()

    // AM15b: Setting syncRetryAfterAt disables Sync Now AND NoticeContent Try Again (complete library only!),
    // then re-enables reactively once the one-shot store timer elapses!
    account.syncRetryAfterAt = 115_000
    await nextTick()
    expect(account.retryCoolingDown).toBe(true)
    expect(
      (wrapper.find('[data-testid="sync-now-button"]').element as HTMLButtonElement).disabled,
    ).toBe(true)

    const notice = mount(NoticeContent, {
      props: { entry: { body: 'enroll.unreachable', action: 'try-again' } },
      global: { plugins: [pinia] },
    })
    expect((notice.find('button').element as HTMLButtonElement).disabled).toBe(true)

    // Incomplete library (A3 enrollment) is NOT disabled by sync cooldown (AM15b)!
    readiness.library = 'incomplete'
    await nextTick()
    expect((notice.find('button').element as HTMLButtonElement).disabled).toBe(false)
    readiness.library = 'complete'
    await nextTick()

    vi.advanceTimersByTime(15_000)
    await nextTick()
    expect(account.retryCoolingDown).toBe(false)
    expect(
      (wrapper.find('[data-testid="sync-now-button"]').element as HTMLButtonElement).disabled,
    ).toBe(false)
    expect((notice.find('button').element as HTMLButtonElement).disabled).toBe(false)

    // Storage-full shows COPY.md storage.full verbatim + Backup shortcut; Offline never promises sync when denied!
    account.syncError = 'storage-full'
    await nextTick()
    expect(wrapper.find('[data-testid="sync-status-line"]').text()).toBe(t('storage.full'))
    expect(wrapper.find('[data-testid="sync-backup-shortcut"]').exists()).toBe(true)

    account.syncError = null
    account.session = 'denied'
    readiness.online = false
    await nextTick()
    expect(wrapper.find('[data-testid="sync-section"]').attributes('data-sync-status')).toBe(
      'denied',
    )
    expect(wrapper.find('[data-testid="sync-status-line"]').text()).toBe(t('access.denied'))

    // Clicking Discard & Reload opens ConfirmDialog (never deletes immediately).
    account.session = 'signed-in'
    readiness.online = true
    await nextTick()
    await wrapper.find('[data-testid="sync-rejected-discard"]').trigger('click')
    await nextTick()
    expect(document.body.textContent).toContain(t('sync.rejected.discardTitle'))
    notice.unmount()
    wrapper.unmount()
  })

  it('ConflictReviewDialog orders parent conflicts before children, shows verbatim COPY.md copy for live arrangement, and keeps Close interactive while resuming', async () => {
    const parentConflict = makeConflict({
      id: '40000000-0000-4000-8000-000000000099',
      entityType: 'song',
      entityId: SONG_ID,
      local: {
        title: 'Amazing Grace (Mine)',
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
      },
      remote: {
        title: 'Amazing Grace (Other)',
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
      },
      createdAt: 200,
    })
    const arrConflict = makeConflict({ createdAt: 100 })
    const { pinia, readiness } = seedStores({ conflicts: [arrConflict, parentConflict] })

    const wrapper = mount(ConflictReviewDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    await flushPromises()

    // Parent (`song`) is ordered FIRST despite later createdAt!
    expect(document.body.textContent).toContain(t('sync.conflict.songBody'))
    expect(document.body.textContent).toContain(
      format('sync.conflict.stepCount', { current: 1, total: 2 }),
    )
    expect(document.body.textContent).toContain(t('sync.conflict.thisDevice'))
    expect(document.body.textContent).toContain(t('sync.conflict.otherDevice'))

    // During BFCache resume (`readiness.resuming`), resolution buttons disable while Cancel stays interactive!
    readiness.resuming = true
    await nextTick()
    const keepBothBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="conflict-keep-both"]',
    )
    const closeBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="conflict-close"]',
    )
    expect(keepBothBtn?.disabled).toBe(true)
    expect(closeBtn?.disabled).toBe(false)
    wrapper.unmount()

    // Single live arrangement conflict shows verbatim COPY.md body + Keep Both as Arrangements!
    const liveArr = seedStores({ conflicts: [arrConflict] })
    const wrapper2 = mount(ConflictReviewDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [liveArr.pinia] },
    })
    await flushPromises()
    expect(document.body.textContent).toContain(t('sync.conflict.body'))
    expect(document.body.textContent).toContain(t('action.keepBothArrangements'))
    wrapper2.unmount()
  })

  it('AppShell hides sync banners and auto-closes ConflictReviewDialog in Performance Mode', async () => {
    const mounted = await mountWithApp(AppShell, '/library')
    const account = useAccountStore()
    const library = useLibraryStore()
    const readiness = useReadinessStore()

    account.profile = ALICE
    account.session = 'signed-in'
    readiness.library = 'complete'
    readiness.online = true
    library.session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    library.lists = { songs: [makeSong()], tags: [], songTags: [] }
    library.syncSummary = {
      ownershipBlocked: false,
      unsyncedCount: 1,
      pendingCount: 0,
      failedCount: 0,
      failedEntries: [],
      discardFingerprints: new Map(),
      openConflicts: [makeConflict()],
      openConflictSnapshots: new Map([
        [
          '40000000-0000-4000-8000-000000000001',
          { localRev: 1, localDeleted: false, dependentToken: '' },
        ],
      ]),
      setlistsById: new Map(),
      syncMeta: {
        cursor: '1',
        lastSyncedAt: null,
        lastAttemptAt: null,
        consecutiveFailures: 0,
        nextRetryAt: null,
        resyncRequired: false,
        discardedKeys: [],
        pullIncomplete: false,
      },
    }
    await flushPromises()
    account.openConflictDialog(null)
    await flushPromises()

    expect(mounted.wrapper.find('[data-testid="sync-conflict-banner"]').exists()).toBe(true)
    expect(account.conflictDialogOpen).toBe(true)

    // Opus R3 B1: reassigning an identical profile object during `refresh()` / `syncNow()` MUST NOT
    // wipe `syncAnnouncement` or close `ConflictReviewDialog`, while switching accounts DOES clear both!
    account.announceSync(t('sync.conflict.resolved'))
    await flushPromises()
    account.profile = { ...ALICE }
    await flushPromises()
    expect(mounted.wrapper.find('[data-testid="sync-global-announcement"]').text()).toBe(
      t('sync.conflict.resolved'),
    )
    expect(account.conflictDialogOpen).toBe(true)

    // Entering Performance Mode hides the banner AND immediately auto-closes ConflictReviewDialog!
    await mounted.router.push(`/perform/song/${SONG_ID}`)
    await flushPromises()
    expect(mounted.wrapper.find('[data-testid="sync-conflict-banner"]').exists()).toBe(false)
    expect(account.conflictDialogOpen).toBe(false)

    // Switching to another account clears `syncAnnouncement`.
    account.profile = {
      userId: '10000000-0000-4000-8000-000000000099',
      email: 'bob@example.test',
      libraryId: '20000000-0000-4000-8000-000000000099',
    }
    await flushPromises()
    expect(account.syncAnnouncement).toBeNull()
    mounted.wrapper.unmount()
  })

  it('SyncSection shows Delete Local Copy + Open Item link for local-only rejected items, and ConflictReviewDialog honors live-children & songTag human labels', async () => {
    const localRejected: OutboxEntry = {
      seq: 2,
      opId: '50000000-0000-4000-8000-000000000002',
      userId: ALICE.userId,
      libraryId: ALICE.libraryId,
      entityType: 'song',
      entityId: SONG_ID,
      baseRevision: null,
      mutation: { op: 'put', body: { title: 'Amazing Grace' } },
      status: 'failed',
      attempts: 1,
      createdAt: 90_000,
      lastErrorCode: 'VALIDATION_FAILED',
    }
    const { pinia } = seedStores({ failedEntries: [localRejected] })
    const wrapper = mount(SyncSection, {
      global: {
        plugins: [pinia],
        stubs: { RouterLink: { template: '<a :href="to"><slot /></a>', props: ['to'] } },
      },
    })
    expect(wrapper.find('[data-testid="sync-rejected-item"]').text()).toContain('Amazing Grace')
    expect(wrapper.find('[data-testid="sync-rejected-edit"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sync-rejected-discard"]').text()).toBe(
      t('action.deleteLocalCopy'),
    )
    wrapper.unmount()

    // live-children conflict offers ONLY Keep Song (no Delete Everything loop, AM10)!
    const liveChildConflict = makeConflict({
      id: '40000000-0000-4000-8000-000000000077',
      entityType: 'song',
      entityId: SONG_ID,
      conflictReason: 'live-children',
      local: {
        title: 'Amazing Grace',
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
      },
      remote: {
        title: 'Amazing Grace',
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
      },
      localDeleted: true,
      remoteDeleted: false,
    })
    const envLive = seedStores({ conflicts: [liveChildConflict] })
    const dlg1 = mount(ConflictReviewDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [envLive.pinia] },
    })
    await flushPromises()
    const keepBtn = document.body.querySelector('[data-testid="conflict-keep-remote"]')
    expect(keepBtn?.textContent.trim()).toBe(t('action.keepSong'))
    expect(document.body.querySelector('[data-testid="conflict-delete-anyway"]')).toBeNull()
    dlg1.unmount()

    // songTag + parent-deleted renders human Song title & Tag label (zero raw UUIDs) and ONLY Keep Deleted!
    const tagId = '30000000-0000-4000-8000-000000000099'
    const songTagConflict = makeConflict({
      id: '40000000-0000-4000-8000-000000000088',
      entityType: 'songTag',
      entityId: '30000000-0000-4000-8000-000000000089',
      conflictReason: 'parent-deleted',
      local: { songId: SONG_ID, tagId },
      remote: { songId: SONG_ID, tagId },
      remoteDeleted: true,
    })
    const envTag = seedStores({ conflicts: [songTagConflict] })
    const dlg2 = mount(ConflictReviewDialog, {
      props: { open: true },
      attachTo: document.body,
      global: { plugins: [envTag.pinia] },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('Amazing Grace')
    expect(document.body.textContent).toContain('Worship')
    expect(document.body.textContent).not.toContain(tagId)
    expect(document.body.querySelector('[data-testid="conflict-restore-mine"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="conflict-keep-deleted"]')).not.toBeNull()
    dlg2.unmount()
  })
})
