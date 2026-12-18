<script setup lang="ts">
import { RefreshCw } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

import LiveRegion from '@/components/LiveRegion.vue'
import ProtectedVersions from './ProtectedVersions.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy'
import { sameOwner } from '@/db/library/ownership'
import { discardFailedOutbox, retryFailedOutbox } from '@/db/library/sync-operations'
import type { OutboxEntry } from '@/db/records'
import { cn } from '@/lib/utils'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import {
  conflictSummaryCopy,
  entityLabelKey,
  formatSyncTimestamp,
  orderConflicts,
  rejectedItemInfo,
} from '@/sync/conflict-display'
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
interface DiscardReview {
  readonly entry: OutboxEntry
  readonly fingerprint: string | undefined
}
const pendingDiscard = ref<DiscardReview | null>(null)
const workingOpId = ref<string | null>(null)

const openConflicts = computed(() => orderConflicts(library.syncSummary?.openConflicts ?? []))
const failedEntries = computed(() => library.syncSummary?.failedEntries ?? [])
const setlistsById = computed(() => library.syncSummary?.setlistsById ?? new Map())

const rejectedItems = computed(() =>
  failedEntries.value.map((entry) => ({
    entry,
    fingerprint: library.syncSummary?.discardFingerprints.get(entry.opId),
    info: rejectedItemInfo(entry, library.songsById, setlistsById.value),
  })),
)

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
    ownershipBlocked: account.isolatedWork || account.ownershipStopped,
    syncError: account.syncError,
    retryCoolingDown: account.retryCoolingDown,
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
      return conflictSummaryCopy(
        openConflicts.value,
        library.songsById,
        setlistsById.value,
        library.syncSummary?.openConflictSnapshots,
      ).headline
    case 'syncing':
      return t('sync.syncing')
    case 'paused':
      return t('sync.paused')
    case 'error':
      if (status.value.errorReason === 'locks-unavailable') {
        return t('sync.error.locksUnavailable')
      }
      if (status.value.errorReason === 'validation') {
        return t('sync.error.validation')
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

const storageBlocked = computed(
  () => readiness.resuming || readiness.database !== 'open' || readiness.libraryStorage !== null,
)

const syncNowDisabled = computed(
  () =>
    storageBlocked.value ||
    !readiness.online ||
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
const reviewConflictsDisabled = computed(() => storageBlocked.value)

const showBackupShortcut = computed(
  () =>
    status.value.kind === 'storage-full' ||
    status.value.kind === 'paused' ||
    status.value.errorReason === 'locks-unavailable',
)

const discardBody = computed(() =>
  pendingDiscard.value?.entry.baseRevision === null
    ? t('sync.rejected.discardBodyLocal')
    : t('sync.rejected.discardBodySynced'),
)

const discardConfirmLabel = computed(() =>
  pendingDiscard.value?.entry.baseRevision === null
    ? t('action.deleteLocalCopy')
    : t('action.discardAndReload'),
)

const discardOpen = ref(false)
// The dialog closes before emitting confirm in the same click. Clear cancelled selections after it.
watch(discardOpen, (open) => {
  if (!open) pendingDiscard.value = null
})

function askDiscard({ entry, fingerprint }: DiscardReview): void {
  pendingDiscard.value = { entry, fingerprint }
  discardOpen.value = true
}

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

async function recoverFailed(
  entry: OutboxEntry,
  action: 'retry' | { fingerprint: string },
): Promise<void> {
  if (storageBlocked.value || workingOpId.value !== null) return
  const deps = library.writeDeps()
  if (deps === null || !sameOwner(deps.session, entry)) {
    actionAnnouncement.value = t('sync.rejected.actionFailed')
    return
  }
  workingOpId.value = entry.opId
  actionAnnouncement.value = null
  try {
    const res =
      action === 'retry'
        ? await retryFailedOutbox(deps, [entry.opId])
        : await discardFailedOutbox(deps, new Map([[entry.opId, action.fingerprint]]))
    if (!sameOwner(library.session, entry)) return
    if (res.kind === 'ok' && res.value > 0) {
      if (readiness.online) void account.syncNow()
    } else {
      actionAnnouncement.value =
        res.kind === 'storage-full' ? t('storage.full') : t('sync.rejected.actionFailed')
    }
  } finally {
    workingOpId.value = null
  }
}

async function confirmDiscard(): Promise<void> {
  const pending = pendingDiscard.value
  pendingDiscard.value = null
  if (!pending?.fingerprint) {
    actionAnnouncement.value = t('sync.rejected.actionFailed')
    return
  }
  await recoverFailed(pending.entry, { fingerprint: pending.fingerprint })
}
</script>

<template>
  <section
    v-if="library.session !== null"
    aria-labelledby="sync-heading"
    :inert="readiness.resuming"
    class="flex flex-col gap-2"
    data-testid="sync-section"
    :data-sync-status="status.kind"
  >
    <h2 id="sync-heading" class="flex items-center gap-2 text-sm font-semibold">
      <RefreshCw class="size-4 text-muted-foreground" aria-hidden="true" />
      <span>{{ t('sync.heading') }}</span>
    </h2>
    <div class="divide-y divide-border rounded-xl border bg-card">
      <div class="flex flex-col gap-1.5 p-4">
        <p
          v-if="statusLine !== null"
          class="flex items-center gap-2 text-sm leading-relaxed font-medium"
          data-testid="sync-status-line"
        >
          <Spinner v-if="status.kind === 'syncing'" class="size-4 shrink-0" aria-hidden="true" />
          <span
            v-else
            class="size-2 shrink-0 rounded-full"
            :class="
              status.kind === 'error' ||
              status.kind === 'storage-error' ||
              status.kind === 'storage-full' ||
              status.kind === 'denied' ||
              status.kind === 'blocked'
                ? 'bg-destructive'
                : status.kind === 'conflict' || status.kind === 'auth-required'
                  ? 'bg-bridge'
                  : status.kind === 'up-to-date'
                    ? 'bg-primary'
                    : 'bg-muted-foreground'
            "
            aria-hidden="true"
          />
          <span>{{ statusLine }}</span>
        </p>
        <p
          v-if="library.syncSummary?.resolutionPending"
          class="text-sm leading-relaxed"
          data-testid="resolution-pending"
        >
          {{ t('sync.resolution.pending') }}
        </p>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <p
            v-if="status.kind !== 'idle' || account.lastSyncedAt !== null"
            class="tabular-nums"
            data-testid="sync-last-synced"
          >
            {{ lastSyncedLine }}
          </p>
          <p v-if="account.deviceLabel" data-testid="sync-device">
            {{
              account.deviceLabel === 'This device'
                ? t('sync.thisDevice')
                : format('sync.device', { label: account.deviceLabel })
            }}
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 p-4">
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

      <ProtectedVersions
        v-if="library.syncSummary?.reviewToken"
        :token="library.syncSummary.reviewToken"
        :blocked="storageBlocked"
      />
      <div
        v-if="rejectedItems.length > 0"
        class="flex flex-col gap-2 p-4"
        data-testid="sync-rejected-list"
      >
        <h3 class="text-sm font-semibold">{{ t('sync.rejected.heading') }}</h3>
        <ul class="flex flex-col gap-2">
          <li
            v-for="item in rejectedItems"
            :key="item.entry.opId"
            class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-raised px-3 py-2 text-sm"
            data-testid="sync-rejected-item"
          >
            <span class="min-w-0 break-words">
              {{
                format('sync.rejected.item', {
                  kind: t(entityLabelKey(item.entry.entityType)),
                  title: item.info.title,
                })
              }}
            </span>
            <div class="flex flex-wrap items-center gap-2">
              <RouterLink
                v-if="item.info.editTo !== null"
                :to="item.info.editTo"
                :class="cn(buttonVariants({ variant: 'outline' }), 'min-h-11')"
                data-testid="sync-rejected-edit"
              >
                {{ t('action.editItem') }}
              </RouterLink>
              <Button
                variant="outline"
                class="min-h-11"
                :disabled="storageBlocked || workingOpId !== null"
                data-testid="sync-rejected-retry"
                @click="recoverFailed(item.entry, 'retry')"
              >
                {{ t('action.tryAgain') }}
              </Button>
              <Button
                variant="destructive"
                class="min-h-11"
                :disabled="storageBlocked || workingOpId !== null"
                data-testid="sync-rejected-discard"
                @click="askDiscard(item)"
              >
                {{
                  item.entry.baseRevision === null
                    ? t('action.deleteLocalCopy')
                    : t('action.discardAndReload')
                }}
              </Button>
            </div>
          </li>
        </ul>
      </div>
    </div>

    <LiveRegion
      :text="actionAnnouncement"
      class="text-sm empty:hidden"
      data-testid="sync-announcement"
    />

    <ConfirmDialog
      v-model:open="discardOpen"
      :title="t('sync.rejected.discardTitle')"
      :body="discardBody"
      :confirm="discardConfirmLabel"
      destructive
      @confirm="confirmDiscard"
    />
  </section>
</template>
