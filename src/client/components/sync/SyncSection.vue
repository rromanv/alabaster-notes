<script setup lang="ts">
import { computed, ref } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy/en'
import { discardFailedOutbox, retryFailedOutbox } from '@/db/library/sync-operations'
import type { OutboxEntry } from '@/db/records'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import { entityLabelKey, formatSyncTimestamp } from '@/sync/conflict-display'
import { deriveSyncStatus } from '@/sync/state'

/**
 * Settings → Sync (C3 PLAN.md §3.4, SYN-04, OFF-05, AM6, AM15b, AM15c).
 * Displays exhaustive 14-state sync status, manual Sync Now, Review Conflicts, and per-item
 * recovery for rejected outbox changes without duplicating AccountSection's denied/mismatch chrome.
 */
const account = useAccountStore()
const library = useLibraryStore()
const readiness = useReadinessStore()

const actionAnnouncement = ref<string | null>(null)
const pendingDiscard = ref<OutboxEntry | null>(null)
const workingOpId = ref<string | null>(null)

const openConflicts = computed(() => library.syncSummary?.openConflicts ?? [])
const failedEntries = computed(() => library.syncSummary?.failedEntries ?? [])

const status = computed(() =>
  deriveSyncStatus({
    online: readiness.online,
    database: readiness.database,
    libraryStorage: readiness.libraryStorage,
    performanceActive: readiness.performanceActive,
    session: account.session,
    bootstrap: account.bootstrap,
    mismatch: account.mismatch,
    syncPhase: account.syncPhase,
    syncError: account.syncError,
    pendingCount: account.pendingCount,
    failedCount: account.failedCount,
    conflictCount: openConflicts.value.length,
    lastSyncedAt: account.lastSyncedAt,
    pullIncomplete: account.pullIncomplete,
    resyncRequired: account.resyncRequired,
  }),
)

const statusLine = computed<string | null>(() => {
  switch (status.value.kind) {
    case 'storage-error':
      return t('storage.unavailable')
    case 'storage-full':
      return t('storage.full')
    case 'denied':
    case 'blocked':
      return t('access.denied')
    case 'mismatch':
      return null
    case 'auth-required':
      return t('sync.authRequired')
    case 'conflict':
      return openConflicts.value.length === 1
        ? t('sync.conflict.entityBody')
        : format('sync.conflict.multipleHeadline', { count: openConflicts.value.length })
    case 'syncing':
      return t('sync.syncing')
    case 'paused':
      return t('sync.paused')
    case 'error':
      if (status.value.errorReason === 'locks-unavailable') {
        return t('sync.error.locksUnavailable')
      }
      if (status.value.errorReason === 'failed-items') {
        return t('sync.error.failedItems')
      }
      return t('sync.error.server')
    case 'offline':
      return t('sync.offline')
    case 'pending':
      if (account.pullIncomplete && account.pendingCount === 0) return t('sync.pullingMore')
      return account.pendingCount === 1
        ? t('sync.pending.one')
        : format('sync.pending.other', { count: Math.max(1, account.pendingCount) })
    case 'up-to-date':
      return t('sync.upToDate')
    case 'idle':
      return t('sync.neverSynced')
  }
})

const lastSyncedLine = computed(() => {
  const ts = account.lastSyncedAt
  if (ts === null) return t('sync.neverSynced')
  return format('sync.lastSynced', { date: formatSyncTimestamp(ts) })
})

const syncNowDisabled = computed(
  () =>
    readiness.resuming ||
    !readiness.online ||
    readiness.database !== 'open' ||
    readiness.libraryStorage !== null ||
    account.retryCoolingDown ||
    status.value.kind === 'syncing' ||
    status.value.kind === 'denied' ||
    status.value.kind === 'blocked' ||
    status.value.kind === 'mismatch' ||
    status.value.kind === 'auth-required' ||
    status.value.kind === 'storage-full' ||
    status.value.errorReason === 'locks-unavailable',
)

/** AM15c: Review Conflicts stays reachable even offline or under higher-precedence statuses. */
const reviewConflictsDisabled = computed(
  () => readiness.resuming || readiness.database !== 'open' || readiness.libraryStorage !== null,
)

const showBackupShortcut = computed(
  () =>
    status.value.kind === 'storage-full' ||
    status.value.kind === 'paused' ||
    status.value.errorReason === 'locks-unavailable',
)

const discardBody = computed(() =>
  pendingDiscard.value?.baseRevision === null
    ? t('sync.rejected.discardBodyLocal')
    : t('sync.rejected.discardBodySynced'),
)

const discardOpen = computed({
  get: () => pendingDiscard.value !== null,
  set: (value: boolean) => {
    if (!value) pendingDiscard.value = null
  },
})

function onSyncNow(): void {
  if (syncNowDisabled.value) return
  void account.syncNow()
}

function onReviewConflicts(): void {
  if (reviewConflictsDisabled.value) return
  account.openConflictDialog(null)
}

function jumpToBackup(): void {
  const heading = document.getElementById('backup-heading')
  if (heading === null) return
  heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
  heading.focus()
}

async function onRetryFailed(entry: OutboxEntry): Promise<void> {
  if (readiness.resuming || workingOpId.value !== null) return
  const deps = library.writeDeps()
  if (deps === null) return
  workingOpId.value = entry.opId
  try {
    const res = await retryFailedOutbox(deps, [entry.opId])
    if (res.kind === 'ok' && readiness.online) {
      void account.syncNow()
    }
  } finally {
    workingOpId.value = null
  }
}

async function confirmDiscard(): Promise<void> {
  const entry = pendingDiscard.value
  pendingDiscard.value = null
  if (entry === null || readiness.resuming) return
  const deps = library.writeDeps()
  if (deps === null) return
  workingOpId.value = entry.opId
  try {
    const res = await discardFailedOutbox(deps, [entry.opId])
    if (res.kind === 'ok' && readiness.online) {
      void account.syncNow()
    }
  } finally {
    workingOpId.value = null
  }
}
</script>

<template>
  <section
    v-if="library.session !== null"
    aria-labelledby="sync-heading"
    :inert="readiness.resuming"
    class="mt-8 flex flex-col gap-3"
    data-testid="sync-section"
    :data-sync-status="status.kind"
  >
    <h2 id="sync-heading" class="text-lg font-semibold">{{ t('sync.heading') }}</h2>
    <div class="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <div class="flex flex-col gap-1.5">
        <p
          v-if="statusLine !== null"
          class="flex items-center gap-2 text-base leading-relaxed font-medium"
          data-testid="sync-status-line"
        >
          <Spinner v-if="status.kind === 'syncing'" class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ statusLine }}</span>
        </p>
        <p
          v-if="status.kind !== 'idle' || account.lastSyncedAt !== null"
          class="text-sm text-muted-foreground"
          data-testid="sync-last-synced"
        >
          {{ lastSyncedLine }}
        </p>
        <p
          v-if="account.deviceLabel"
          class="text-sm text-muted-foreground"
          data-testid="sync-device"
        >
          {{ format('sync.device', { label: account.deviceLabel }) }}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          class="min-h-11"
          :disabled="syncNowDisabled"
          data-testid="sync-now-button"
          @click="onSyncNow"
        >
          {{ t('action.syncNow') }}
        </Button>

        <Button
          v-if="openConflicts.length > 0"
          class="min-h-11"
          :disabled="reviewConflictsDisabled"
          data-testid="sync-review-conflicts"
          @click="onReviewConflicts"
        >
          {{ t('action.reviewConflicts') }}
        </Button>

        <Button
          v-if="status.kind === 'auth-required'"
          class="min-h-11"
          :disabled="readiness.resuming || !readiness.online"
          data-testid="sync-sign-in"
          @click="account.signIn()"
        >
          {{ t('action.signIn') }}
        </Button>

        <Button
          v-if="showBackupShortcut"
          variant="outline"
          class="min-h-11"
          :disabled="readiness.resuming"
          data-testid="sync-backup-shortcut"
          @click="jumpToBackup"
        >
          {{ t('sync.error.storageFullBackup') }}
        </Button>
      </div>

      <div
        v-if="failedEntries.length > 0"
        class="flex flex-col gap-2 border-t pt-3"
        data-testid="sync-rejected-list"
      >
        <h3 class="text-sm font-semibold">{{ t('sync.rejected.heading') }}</h3>
        <ul class="flex flex-col gap-2">
          <li
            v-for="entry in failedEntries"
            :key="entry.opId"
            class="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-sm"
            data-testid="sync-rejected-item"
          >
            <span>{{
              format('sync.rejected.item', { kind: t(entityLabelKey(entry.entityType)) })
            }}</span>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                class="min-h-11"
                :disabled="readiness.resuming || workingOpId !== null"
                data-testid="sync-rejected-retry"
                @click="onRetryFailed(entry)"
              >
                {{ t('action.tryAgain') }}
              </Button>
              <Button
                variant="destructive"
                class="min-h-11"
                :disabled="readiness.resuming || workingOpId !== null"
                data-testid="sync-rejected-discard"
                @click="pendingDiscard = entry"
              >
                {{ t('action.discardAndReload') }}
              </Button>
            </div>
          </li>
        </ul>
      </div>

      <LiveRegion :text="actionAnnouncement" data-testid="sync-announcement" />
    </div>

    <ConfirmDialog
      v-model:open="discardOpen"
      :title="t('sync.rejected.discardTitle')"
      :body="discardBody"
      :confirm="t('action.discardAndReload')"
      destructive
      @confirm="confirmDiscard"
    />
  </section>
</template>
