import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NoticeContent from '@/components/NoticeContent.vue'
import ConflictReviewDialog from '@/components/sync/ConflictReviewDialog.vue'
import SyncSection from '@/components/sync/SyncSection.vue'
import { format, t } from '@/copy/en'
import type { ConflictRecord, OutboxEntry, SongRecord } from '@/db/records'
import AppShell from '@/layouts/AppShell.vue'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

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
    pendingCount: options.pendingCount ?? 0,
    failedCount: options.failedEntries?.length ?? 0,
    failedEntries: options.failedEntries ?? [],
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
  vi.useRealTimers()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Slice C3: SyncSection, NoticeContent cooldown, ConflictReviewDialog & AppShell', () => {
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
      pendingCount: 0,
      failedCount: 0,
      failedEntries: [],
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
