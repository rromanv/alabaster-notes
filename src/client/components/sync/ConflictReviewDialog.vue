<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { format, formatPlural, t } from '@/copy'
import { resolveConflict, type ConflictResolutionChoice } from '@/db/library/sync-operations'
import type { ConflictRecord } from '@/db/records'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import {
  buildComparisonRows,
  conflictSummaryCopy,
  formatSyncTimestamp,
  isLiveArrangementConflict,
  keepEntityActionKey,
  orderConflicts,
} from '@/sync/conflict-display'

/**
 * Side-by-side sync conflict resolver (C3 PLAN.md §3.4, SYN-05, EDT-08, AM3, AM10).
 * Captures the exact rendered local/remote preconditions when each conflict loads so an unseen
 * sibling-tab edit can never be silently overwritten, orders parent conflicts before children,
 * keeps Cancel/Done/Escape interactive during BFCache resume, and restores focus cleanly on finish.
 */
const open = defineModel<boolean>('open', { required: true })

const account = useAccountStore()
const library = useLibraryStore()
const readiness = useReadinessStore()

const resolving = ref(false)
const feedback = ref<string | null>(null)
const currentIndex = ref(0)
const hintId = useId()

interface ShownPrecondition {
  readonly conditional: boolean
  readonly conflictId: string
  readonly expectedLocalRev: number | null
  readonly expectedLocalDeleted: boolean
  readonly expectedRemoteRevision: number | null
  readonly expectedDependentToken: string
}

/** Frozen precondition captured from the exact version rendered on screen (Sol #8, Neon #5). */
const shownPrecondition = ref<ShownPrecondition | null>(null)

const orderedConflicts = computed<ConflictRecord[]>(() =>
  orderConflicts(library.syncSummary?.openConflicts ?? []),
)

const setlistsById = computed(() => library.syncSummary?.setlistsById ?? new Map())

watch(
  () => [open.value, account.focusedConflictId, orderedConflicts.value.length] as const,
  ([isOpen, focusedId]) => {
    if (!isOpen) {
      shownPrecondition.value = null
      return
    }
    feedback.value = null
    if (focusedId !== null) {
      const idx = orderedConflicts.value.findIndex((c) => c.id === focusedId)
      if (idx >= 0) {
        currentIndex.value = idx
        return
      }
    }
    if (currentIndex.value >= orderedConflicts.value.length) {
      currentIndex.value = Math.max(0, orderedConflicts.value.length - 1)
    }
  },
  { immediate: true },
)

const active = computed<ConflictRecord | null>(
  () => orderedConflicts.value[currentIndex.value] ?? null,
)

function captureShownForActive(): void {
  const c = active.value
  if (c === null) {
    shownPrecondition.value = null
    return
  }
  const snap = library.syncSummary?.openConflictSnapshots.get(c.id)
  shownPrecondition.value = {
    conditional: !!snap?.decision,
    conflictId: c.id,
    expectedLocalRev: snap?.localRev ?? null,
    expectedLocalDeleted: snap?.localDeleted ?? c.localDeleted === true,
    expectedRemoteRevision: c.remoteRevision ?? null,
    expectedDependentToken: snap?.dependentToken ?? '',
  }
}

watch(
  () => [open.value, active.value?.id] as const,
  ([isOpen, activeId]) => {
    if (!isOpen || activeId === undefined) {
      shownPrecondition.value = null
      return
    }
    if (shownPrecondition.value?.conflictId !== activeId) {
      captureShownForActive()
    }
  },
  { immediate: true },
)

const summaryCopy = computed(() =>
  active.value === null
    ? { headline: '', body: '' }
    : conflictSummaryCopy(
        [active.value],
        library.songsById,
        setlistsById.value,
        library.syncSummary?.openConflictSnapshots,
      ),
)

const isLiveArr = computed(
  () => active.value !== null && isLiveArrangementConflict(active.value, library.songsById),
)

const comparisonRows = computed(() =>
  active.value === null
    ? []
    : buildComparisonRows(active.value, library.songsById, library.tagLabels),
)

const decision = computed(() =>
  active.value
    ? library.syncSummary?.openConflictSnapshots.get(active.value.id)?.decision
    : undefined,
)
const history = computed(
  () =>
    decision.value?.history.map((version) => ({
      date: version.remoteUpdatedAt,
      revision: version.remoteRevision,
      rows: buildComparisonRows(version, library.songsById, library.tagLabels),
    })) ?? [],
)
const emptyMessage = computed(() => {
  const state = library.syncSummary
  if (state?.ownershipBlocked) return t('sync.error.server')
  if (state?.resolutionPending) return t('sync.resolution.pending')
  if (state?.pendingResolutions && state.unsyncedCount) return t('sync.paused')
  return t('sync.conflict.empty')
})

const actionsDisabled = computed(
  () =>
    resolving.value ||
    readiness.resuming ||
    readiness.database !== 'open' ||
    readiness.libraryStorage !== null,
)

const canKeepBoth = computed(() => {
  const c = active.value
  if (c === null) return false
  if (decision.value) return decision.value.copyAllowed
  if (c.localDeleted === true || c.remoteDeleted === true) return false
  if (c.conflictReason === 'parent-deleted' || c.conflictReason === 'live-children') return false
  return (
    isLiveArr.value ||
    c.entityType === 'song' ||
    c.entityType === 'setlist' ||
    c.entityType === 'setlistEntry' ||
    c.entityType === 'tag'
  )
})

/** `songTag` cannot create a standalone copy when a parent song or tag was deleted (Neon #2). */
const canRestoreAsCopy = computed(() => {
  const c = active.value
  if (c === null || c.localDeleted === true) return false
  if (decision.value) return decision.value.copyAllowed
  return !(c.entityType === 'songTag' && c.conflictReason === 'parent-deleted')
})

const keepBothLabel = computed(() => {
  const c = active.value
  if (c === null) return t('action.saveAsNewCopy')
  if (isLiveArr.value) return t('action.keepBothArrangements')
  if (c.entityType === 'song') return t('action.keepBothSongs')
  if (c.entityType === 'setlist') return t('action.keepBothSetlists')
  return t('action.saveAsNewCopy')
})

function onDismissAttempt(event: Event): void {
  if (resolving.value) event.preventDefault()
}

function focusMainAfterClose(): void {
  const heading = document.querySelector<HTMLElement>('h1') ?? document.getElementById('main')
  heading?.focus()
}

async function choose(choice: ConflictResolutionChoice): Promise<void> {
  const conflict = active.value
  const shown = shownPrecondition.value
  if (
    conflict === null ||
    shown === null ||
    shown.conflictId !== conflict.id ||
    actionsDisabled.value
  ) {
    return
  }
  const deps = library.writeDeps()
  if (deps === null) return

  resolving.value = true
  feedback.value = null
  try {
    const result = await resolveConflict(deps, {
      conflictId: conflict.id,
      choice,
      expectedLocalRev: shown.expectedLocalRev,
      expectedLocalDeleted: shown.expectedLocalDeleted,
      expectedRemoteRevision: shown.expectedRemoteRevision,
      expectedDependentToken: shown.expectedDependentToken,
      copySuffix: t('sync.conflict.copySuffix'),
      fallbackSongTitle: t('sync.entity.song'),
      fallbackSetlistName: t('sync.entity.setlist'),
    })
    if (library.session !== deps.session) return
    if (result.kind === 'changed') {
      // Refresh captured precondition to the latest observed version so the user reviews it before choosing again.
      captureShownForActive()
      feedback.value = t('sync.conflict.changedRetry')
      return
    }
    if (result.kind !== 'ok') {
      feedback.value =
        result.kind === 'storage-full' ? t('storage.full') : t('sync.conflict.failed')
      return
    }
    account.announceSync(
      t(shown.conditional ? 'sync.resolution.pending' : 'sync.conflict.resolved'),
    )
    if (readiness.online) void account.syncNow()

    // Close and restore focus cleanly once the final conflict resolves.
    const remainingAfter = orderedConflicts.value.filter((c) => c.id !== conflict.id)
    if (remainingAfter.length === 0) {
      account.closeConflictDialog()
      await nextTick()
      focusMainAfterClose()
    }
  } finally {
    resolving.value = false
  }
}

function closeDialog(): void {
  if (resolving.value) return
  account.closeConflictDialog()
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
      data-testid="conflict-review-dialog"
      @interact-outside="onDismissAttempt"
      @escape-key-down="onDismissAttempt"
    >
      <DialogHeader>
        <DialogTitle>{{ t('sync.conflict.dialogTitle') }}</DialogTitle>
        <DialogDescription>{{ t('sync.conflict.dialogDescription') }}</DialogDescription>
      </DialogHeader>

      <div
        v-if="active === null"
        class="py-4 text-sm text-muted-foreground"
        data-testid="conflict-empty"
      >
        {{ emptyMessage }}
      </div>

      <div v-else class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-col gap-1">
            <h3 class="text-base font-semibold" data-testid="conflict-headline">
              {{ summaryCopy.headline }}
            </h3>
            <p class="text-sm leading-relaxed text-muted-foreground" data-testid="conflict-body">
              {{ summaryCopy.body }}
            </p>
            <p v-if="history.length && decision?.equal" class="text-sm">
              {{ t('sync.conflict.equalBody') }}
            </p>
            <p v-if="decision?.missingArrangement" class="text-sm font-medium">
              {{ t('setlist.check.missingRow') }}
            </p>
            <p
              v-if="active.conflictReason === 'parent-deleted' && canRestoreAsCopy"
              class="text-sm text-muted-foreground"
              data-testid="conflict-parent-deleted-note"
            >
              {{ t('sync.conflict.parentDeletedNote') }}
            </p>
          </div>
          <p
            v-if="orderedConflicts.length > 1"
            class="shrink-0 text-sm text-muted-foreground"
            data-testid="conflict-step-count"
          >
            {{
              format('sync.conflict.stepCount', {
                current: currentIndex + 1,
                total: orderedConflicts.length,
              })
            }}
          </p>
        </div>

        <Alert
          v-if="feedback !== null"
          role="alert"
          class="flex flex-col"
          data-testid="conflict-feedback"
        >
          <p class="text-sm">{{ feedback }}</p>
        </Alert>

        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div
            class="flex flex-col gap-2 rounded-lg border bg-card p-3"
            data-testid="conflict-side-local"
          >
            <div class="flex flex-col gap-0.5 border-b pb-2">
              <p class="text-sm font-semibold">{{ t('sync.conflict.thisDevice') }}</p>
              <p v-if="active.localDeleted" class="text-xs text-muted-foreground">
                {{ t('sync.conflict.deletedOnThis') }}
              </p>
              <p
                v-else-if="active.localUpdatedAt !== undefined"
                class="text-xs text-muted-foreground"
              >
                {{
                  format('sync.conflict.editedAt', {
                    date: formatSyncTimestamp(active.localUpdatedAt),
                  })
                }}
              </p>
            </div>
            <div
              v-for="row in comparisonRows"
              :key="`local-${row.label}`"
              :class="[
                'flex flex-col gap-0.5 rounded px-2 py-1 text-sm',
                row.differs ? 'bg-accent/50' : '',
              ]"
            >
              <span class="text-xs font-medium text-muted-foreground">{{ row.label }}</span>
              <span class="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{{
                row.localText
              }}</span>
            </div>
          </div>

          <div
            class="flex flex-col gap-2 rounded-lg border bg-card p-3"
            data-testid="conflict-side-remote"
          >
            <div class="flex flex-col gap-0.5 border-b pb-2">
              <p class="text-sm font-semibold">{{ t('sync.conflict.otherDevice') }}</p>
              <p v-if="active.remoteDeleted" class="text-xs text-muted-foreground">
                {{ t('sync.conflict.deletedOnOther') }}
              </p>
              <p
                v-else-if="active.remoteUpdatedAt !== undefined"
                class="text-xs text-muted-foreground"
              >
                {{
                  format('sync.conflict.editedAt', {
                    date: formatSyncTimestamp(active.remoteUpdatedAt),
                  })
                }}
              </p>
            </div>
            <div
              v-for="row in comparisonRows"
              :key="`remote-${row.label}`"
              :class="[
                'flex flex-col gap-0.5 rounded px-2 py-1 text-sm',
                row.differs ? 'bg-accent/50' : '',
              ]"
            >
              <span class="text-xs font-medium text-muted-foreground">{{ row.label }}</span>
              <span class="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{{
                row.remoteText
              }}</span>
            </div>
          </div>
        </div>

        <section
          v-if="history.length"
          class="flex flex-col gap-2"
          data-testid="conflict-history"
          :aria-label="t('sync.conflict.historyRegionLabel')"
        >
          <h4 class="text-sm font-semibold">
            {{
              formatPlural(history.length, {
                one: 'sync.conflict.historyCount.one',
                other: 'sync.conflict.historyCount.other',
              })
            }}
          </h4>
          <details
            v-for="(version, index) in history"
            :key="version.revision ?? 0"
            class="rounded-lg border p-3 text-sm"
          >
            <summary class="cursor-pointer font-medium">
              {{ format('sync.conflict.historyVersionLabel', { index: index + 1 }) }}
              <span v-if="version.date !== undefined" class="text-xs text-muted-foreground">
                {{ format('sync.conflict.editedAt', { date: formatSyncTimestamp(version.date) }) }}
              </span>
            </summary>
            <dl class="mt-2 grid gap-1">
              <div v-for="row in version.rows" :key="row.label">
                <dt class="text-xs text-muted-foreground">{{ row.label }}</dt>
                <dd class="font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                  {{ row.remoteText }}
                </dd>
              </div>
            </dl>
          </details>
        </section>

        <div v-if="decision?.equal" class="sr-only">
          <p :id="`${hintId}-local`">{{ t('sync.conflict.equalKeepThisHint') }}</p>
          <p :id="`${hintId}-remote`">{{ t('sync.conflict.equalKeepOtherHint') }}</p>
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-2" data-testid="conflict-actions">
          <Spinner v-if="resolving" class="size-4" aria-hidden="true" />

          <!-- Case 1 (AM10): Live children conflict — restore parent live so remote children finish syncing. -->
          <template v-if="active.conflictReason === 'live-children'">
            <Button
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-remote"
              @click="choose('use-server')"
            >
              {{ t(keepEntityActionKey(active.entityType)) }}
            </Button>
          </template>

          <!-- Case 2: Remote deleted or parent deleted -->
          <template v-else-if="active.remoteDeleted || active.conflictReason === 'parent-deleted'">
            <Button
              v-if="canRestoreAsCopy"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-restore-mine"
              @click="choose('restore-mine')"
            >
              {{ t('action.saveAsNewCopy') }}
            </Button>
            <Button
              :variant="canRestoreAsCopy ? 'outline' : 'default'"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-deleted"
              @click="choose('use-server')"
            >
              {{ t('action.keepDeleted') }}
            </Button>
          </template>

          <!-- Case 3: Local deleted vs remote edited -->
          <template v-else-if="active.localDeleted">
            <Button
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-remote"
              @click="choose('use-server')"
            >
              {{ t('action.keepOtherDevice') }}
            </Button>
            <Button
              variant="destructive"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-deleted"
              @click="choose('keep-deleted')"
            >
              {{ t('action.keepDeleted') }}
            </Button>
          </template>

          <!-- Case 4: Live vs live edit conflict -->
          <template v-else>
            <Button
              v-if="canKeepBoth"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-both"
              @click="choose('save-as-new')"
            >
              {{ keepBothLabel }}
            </Button>
            <Button
              :variant="canKeepBoth ? 'outline' : 'default'"
              class="min-h-11"
              :aria-describedby="decision?.equal ? `${hintId}-local` : undefined"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-local"
              @click="choose('keep-mine')"
            >
              {{ t('action.keepThisDevice') }}
            </Button>
            <Button
              variant="outline"
              class="min-h-11"
              :aria-describedby="decision?.equal ? `${hintId}-remote` : undefined"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-remote"
              @click="choose('use-server')"
            >
              {{ t('action.keepOtherDevice') }}
            </Button>
          </template>
        </div>
      </div>

      <DialogFooter class="gap-2">
        <Button
          variant="ghost"
          class="min-h-11"
          :disabled="resolving"
          data-testid="conflict-close"
          @click="closeDialog"
        >
          {{ active === null ? t('action.done') : t('action.cancel') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
