<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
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
import { format, t } from '@/copy/en'
import { localRevOf, TABLE_OF } from '@/db/library/records'
import { resolveConflict, type ConflictResolutionChoice } from '@/db/library/sync-operations'
import type { ConflictRecord } from '@/db/records'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import {
  buildComparisonRows,
  conflictDisplayTitle,
  formatSyncTimestamp,
  isLiveArrangementConflict,
  orderConflicts,
} from '@/sync/conflict-display'

import { EntityTypeSchema } from '../../../shared/entities'

/**
 * Side-by-side sync conflict resolver (C3 PLAN.md §3.4, SYN-05, EDT-08, AM3, AM10).
 * Orders parent conflicts before children, verifies live local/remote preconditions before writing,
 * keeps Cancel/Done/Escape interactive during BFCache resume, and restores focus cleanly on finish.
 */
const open = defineModel<boolean>('open', { required: true })

const account = useAccountStore()
const library = useLibraryStore()
const readiness = useReadinessStore()

const resolving = ref(false)
const feedback = ref<string | null>(null)
const announcement = ref<string | null>(null)
const currentIndex = ref(0)

const orderedConflicts = computed<ConflictRecord[]>(() =>
  orderConflicts(library.syncSummary?.openConflicts ?? []),
)

const setlistsById = computed(() => library.syncSummary?.setlistsById ?? new Map())

watch(
  () => [open.value, account.focusedConflictId, orderedConflicts.value.length] as const,
  ([isOpen, focusedId]) => {
    if (!isOpen) return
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

const displayTitle = computed(() =>
  active.value === null
    ? ''
    : conflictDisplayTitle(active.value, library.songsById, setlistsById.value),
)

const isLiveArr = computed(
  () => active.value !== null && isLiveArrangementConflict(active.value, library.songsById),
)

const headline = computed(() => {
  const c = active.value
  if (c === null) return ''
  if (c.conflictReason === 'live-children') {
    return format('sync.conflict.liveChildrenHeadline', { title: displayTitle.value })
  }
  if (c.remoteDeleted === true || c.conflictReason === 'parent-deleted') {
    return format('sync.conflict.remoteDeletedHeadline', { title: displayTitle.value })
  }
  if (c.localDeleted === true) {
    return format('sync.conflict.localDeletedHeadline', { title: displayTitle.value })
  }
  return format('sync.conflict.headline', { title: displayTitle.value })
})

const bodyText = computed(() => {
  const c = active.value
  if (c === null) return ''
  if (c.conflictReason === 'live-children') return t('sync.conflict.liveChildrenBody')
  if (c.remoteDeleted === true || c.conflictReason === 'parent-deleted') {
    return t('sync.conflict.remoteDeletedBody')
  }
  if (c.localDeleted === true) return t('sync.conflict.localDeletedBody')
  if (isLiveArr.value) return t('sync.conflict.body')
  if (c.entityType === 'song') return t('sync.conflict.songBody')
  return t('sync.conflict.entityBody')
})

const comparisonRows = computed(() =>
  active.value === null ? [] : buildComparisonRows(active.value),
)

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
  if (conflict === null || actionsDisabled.value) return
  const deps = library.writeDeps()
  const db = library.access()?.library()?.db ?? null
  if (deps === null || db === null) return
  const parsedType = EntityTypeSchema.safeParse(conflict.entityType)
  if (!parsedType.success) return

  resolving.value = true
  feedback.value = null
  try {
    const liveRec = await db
      .table<{ readonly deletedAt: number | null; readonly localRev?: number }, string>(
        TABLE_OF[parsedType.data],
      )
      .get(conflict.entityId)
    const expectedLocalRev = liveRec === undefined ? null : localRevOf(liveRec)
    const expectedLocalDeleted = liveRec === undefined ? true : liveRec.deletedAt !== null

    const result = await resolveConflict(deps, {
      conflictId: conflict.id,
      choice,
      expectedLocalRev,
      expectedLocalDeleted,
      expectedRemoteRevision: conflict.remoteRevision ?? null,
      copySuffix: t('sync.conflict.copySuffix'),
    })
    if (result.kind === 'changed') {
      feedback.value = t('sync.conflict.changedRetry')
      return
    }
    if (result.kind !== 'ok') {
      feedback.value =
        result.kind === 'storage-full' ? t('storage.full') : t('sync.conflict.failed')
      return
    }
    announcement.value = t('sync.conflict.resolved')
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
        {{ t('sync.conflict.empty') }}
      </div>

      <div v-else class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-col gap-1">
            <h3 class="text-base font-semibold" data-testid="conflict-headline">{{ headline }}</h3>
            <p class="text-sm leading-relaxed text-muted-foreground" data-testid="conflict-body">
              {{ bodyText }}
            </p>
            <p
              v-if="active.conflictReason === 'parent-deleted'"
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

        <Alert v-if="feedback !== null" role="alert" data-testid="conflict-feedback">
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

        <div class="flex flex-wrap items-center gap-2 pt-2" data-testid="conflict-actions">
          <Spinner v-if="resolving" class="size-4" aria-hidden="true" />

          <!-- Case 1: Live children conflict -->
          <template v-if="active.conflictReason === 'live-children'">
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
              data-testid="conflict-delete-anyway"
              @click="choose('keep-deleted')"
            >
              {{ t('action.deleteAnyway') }}
            </Button>
          </template>

          <!-- Case 2: Remote deleted or parent deleted -->
          <template v-else-if="active.remoteDeleted || active.conflictReason === 'parent-deleted'">
            <Button
              v-if="!active.localDeleted"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-restore-mine"
              @click="choose('restore-mine')"
            >
              {{ t('action.saveAsNewCopy') }}
            </Button>
            <Button
              variant="outline"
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
              :disabled="actionsDisabled"
              data-testid="conflict-keep-local"
              @click="choose('keep-mine')"
            >
              {{ t('action.keepThisDevice') }}
            </Button>
            <Button
              variant="outline"
              class="min-h-11"
              :disabled="actionsDisabled"
              data-testid="conflict-keep-remote"
              @click="choose('use-server')"
            >
              {{ t('action.keepOtherDevice') }}
            </Button>
          </template>
        </div>
      </div>

      <LiveRegion :text="announcement" data-testid="conflict-announcement" />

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
