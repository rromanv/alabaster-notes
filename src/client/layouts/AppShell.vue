<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'

import BrandMark from '@/components/BrandMark.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import RecoveryNotice from '@/components/RecoveryNotice.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { currentLocale, documentTitle, t, type CopyKey } from '@/copy'
import { resolveConflict } from '@/db/library/sync-operations'
import { isChunkLoadError } from '@/lib/chunk-error'
import { useAppLocaleSync } from '@/lib/locale'
import { useAppThemeSync } from '@/lib/theme'
import { currentOf, navItems } from '@/nav/items'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import {
  conflictSongId,
  conflictSummaryCopy,
  isLiveArrangementConflict,
  orderConflicts,
} from '@/sync/conflict-display'
import { deriveSyncStatus } from '@/sync/state'

const RemoveLocalDataDialog = defineAsyncComponent(
  () => import('@/components/RemoveLocalDataDialog.vue'),
)

const readiness = useReadinessStore()
const route = useRoute()
const account = useAccountStore()
const library = useLibraryStore()
useAppLocaleSync()
useAppThemeSync()

watch(currentLocale, () => {
  if (route.meta.dynamicTitle !== true) {
    document.title = documentTitle(route.meta.titleKey ?? 'app.name')
  }
})

const ConflictReviewDialog = defineAsyncComponent(() =>
  import('@/components/sync/ConflictReviewDialog.vue').catch((error: unknown) => {
    account.closeConflictDialog()
    if (isChunkLoadError(error)) readiness.reportChunkFailure()
    throw error
  }),
)

const songbookKey = computed(() =>
  account.profile === null ? 'none' : `${account.profile.userId}:${account.profile.libraryId}`,
)
const isPerformance = computed(() => route.meta.performance === true)
/** Focused editing, print preview, or performance hides the mobile bottom tab bar. */
const hideTabBar = computed(
  () => route.name === 'song-chart' || route.meta.print === true || isPerformance.value,
)

// Non-disruptive Update Ready banner (C1 PERF-08, AM1, AM2): shown strictly outside Performance Mode.
const dismissedBuildId = ref<string | null>(null)
const applyingUpdate = ref(false)
const updateMessage = ref<CopyKey | null>(null)

watch(
  () => readiness.waitingBuildId,
  (next) => {
    if (next === null || next !== dismissedBuildId.value) updateMessage.value = null
  },
)

watch(
  () =>
    account.profile === null ? null : `${account.profile.userId}:${account.profile.libraryId}`,
  (nextKey, prevKey) => {
    // Opus R3 B1: only clear announcements & close review dialog on an actual account/library
    // change — never when `refresh()` reassigns an identical profile object during sync!
    if (nextKey === prevKey) return
    if (nextKey !== null) account.removedNotice = null
    account.syncAnnouncement = null
    account.closeConflictDialog()
  },
)

watch(isPerformance, (performing) => {
  if (performing) account.closeConflictDialog()
})

const showUpdateBanner = computed(
  () =>
    !isPerformance.value &&
    readiness.updateReady &&
    readiness.waitingBuildId !== null &&
    dismissedBuildId.value !== readiness.waitingBuildId,
)

// Calm global sync conflict & auth/paused notices (C3 PLAN.md §3.4, SYN-05, OFF-05).
const openConflicts = computed(() => orderConflicts(library.syncSummary?.openConflicts ?? []))
const setlistsById = computed(() => library.syncSummary?.setlistsById ?? new Map())

const syncStatus = computed(() =>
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

/** Suppress global conflict banner on SongView when every open conflict belongs to the viewed song. */
const allConflictsOnCurrentSong = computed(() => {
  if (route.name !== 'song' || openConflicts.value.length === 0) return false
  const songId = typeof route.params.songId === 'string' ? route.params.songId : null
  if (songId === null) return false
  return openConflicts.value.every((c) => conflictSongId(c) === songId)
})

const showConflictBanner = computed(
  () => !isPerformance.value && openConflicts.value.length > 0 && !allConflictsOnCurrentSong.value,
)

const singleConflict = computed(() =>
  openConflicts.value.length === 1 ? (openConflicts.value[0] ?? null) : null,
)

const singleLiveArr = computed(
  () =>
    singleConflict.value !== null &&
    isLiveArrangementConflict(singleConflict.value, library.songsById),
)

const conflictBannerCopy = computed(() =>
  conflictSummaryCopy(
    openConflicts.value,
    library.songsById,
    setlistsById.value,
    library.syncSummary?.openConflictSnapshots,
  ),
)

const quickResolving = ref(false)
const quickResolveError = ref<string | null>(null)
const storageBlocked = computed(
  () => readiness.resuming || readiness.database !== 'open' || readiness.libraryStorage !== null,
)

async function onQuickKeepBoth(): Promise<void> {
  const conflict = singleConflict.value
  const snap =
    conflict === null ? undefined : library.syncSummary?.openConflictSnapshots.get(conflict.id)
  if (
    conflict === null ||
    snap === undefined ||
    !singleLiveArr.value ||
    quickResolving.value ||
    storageBlocked.value
  ) {
    return
  }
  const deps = library.writeDeps()
  if (deps === null) return
  if (snap.decision) {
    account.openConflictDialog(conflict.id)
    return
  }
  quickResolving.value = true
  quickResolveError.value = null
  try {
    const res = await resolveConflict(deps, {
      conflictId: conflict.id,
      choice: 'save-as-new',
      expectedLocalRev: snap.localRev,
      expectedLocalDeleted: snap.localDeleted,
      expectedRemoteRevision: conflict.remoteRevision ?? null,
      copySuffix: t('sync.conflict.copySuffix'),
      fallbackSongTitle: t('sync.entity.song'),
      fallbackSetlistName: t('sync.entity.setlist'),
    })
    if (library.session !== deps.session) return
    if (res.kind === 'changed') {
      account.openConflictDialog(conflict.id)
      return
    }
    if (res.kind !== 'ok') {
      quickResolveError.value =
        res.kind === 'storage-full' ? t('storage.full') : t('sync.conflict.failed')
      return
    }
    account.announceSync(t('sync.conflict.resolved'))
    if (readiness.online) void account.syncNow()
  } finally {
    quickResolving.value = false
  }
}

const showAuthSyncBanner = computed(
  () =>
    !isPerformance.value &&
    route.name !== 'settings' &&
    readiness.library === 'complete' &&
    syncStatus.value.kind === 'auth-required',
)

const showPausedSyncBanner = computed(
  () =>
    !isPerformance.value &&
    route.name !== 'settings' &&
    readiness.library === 'complete' &&
    syncStatus.value.kind === 'paused',
)

async function onApplyUpdate(): Promise<void> {
  if (applyingUpdate.value) return
  applyingUpdate.value = true
  updateMessage.value = null
  try {
    const outcome = await readiness.applyUpdate()
    if (outcome.kind === 'unsaved') updateMessage.value = 'update.blocked.unsaved'
    else if (outcome.kind === 'performing') updateMessage.value = 'update.blocked.performing'
    else if (outcome.kind === 'busy') updateMessage.value = 'update.blocked.busy'
    else if (outcome.kind === 'unavailable') updateMessage.value = 'update.blocked.unavailable'
  } finally {
    applyingUpdate.value = false
  }
}

function dismissUpdate(): void {
  dismissedBuildId.value = readiness.waitingBuildId
  updateMessage.value = null
}
</script>

<template>
  <div
    class="flex min-h-dvh flex-col md:flex-row"
    data-testid="app-shell"
    :data-state="readiness.readiness.state"
    :data-shell="readiness.shell"
    :data-database="readiness.database"
    :data-library="readiness.library"
    :data-performance="isPerformance ? 'true' : undefined"
  >
    <a
      href="#main"
      class="sr-only focus:not-sr-only focus:fixed focus:top-[calc(1rem+env(safe-area-inset-top))] focus:left-[max(1rem,env(safe-area-inset-left))] focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary focus:px-4 focus:text-primary-foreground print:hidden"
    >
      {{ t('a11y.skipToContent') }}
    </a>

    <nav
      v-if="!isPerformance"
      :aria-label="t('nav.landmark')"
      data-testid="sidebar"
      class="sticky top-0 hidden h-dvh shrink-0 flex-col gap-1 border-r bg-background pt-[calc(1rem+env(safe-area-inset-top))] pr-3 pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] md:flex md:w-20 lg:w-60 print:hidden"
    >
      <div
        class="flex items-center justify-center gap-2.5 px-2 pb-3 lg:justify-start lg:px-3"
        data-testid="sidebar-brand"
      >
        <BrandMark class="size-7 shrink-0" />
        <p class="hidden text-base font-semibold tracking-tight lg:block">
          {{ t('app.name') }}
        </p>
      </div>
      <RouterLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="currentOf(item, route.path)"
        class="flex min-h-11 min-w-11 items-center justify-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-[current=page]:bg-raised aria-[current=page]:text-primary aria-[current=true]:bg-raised aria-[current=true]:text-primary lg:justify-start"
      >
        <component :is="item.icon" class="size-5 shrink-0" aria-hidden="true" />
        <span class="sr-only lg:not-sr-only">{{ t(item.label) }}</span>
      </RouterLink>
    </nav>

    <main
      id="main"
      tabindex="-1"
      :class="
        isPerformance
          ? 'min-w-0 flex-1'
          : [
              'min-w-0 flex-1 pt-[calc(1.25rem+env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:pt-[calc(1.5rem+env(safe-area-inset-top))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pb-10 md:pl-8',
              hideTabBar
                ? 'pb-[max(1.5rem,env(safe-area-inset-bottom))]'
                : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))]',
            ]
      "
    >
      <Alert
        v-if="showUpdateBanner"
        role="status"
        class="mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3 print:hidden"
        data-testid="update-ready-banner"
      >
        <div class="flex flex-1 flex-col gap-1">
          <p>{{ t('update.ready') }}</p>
          <p v-if="updateMessage" class="text-sm text-foreground" data-testid="update-blocked">
            {{ t(updateMessage) }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <Button :disabled="applyingUpdate" data-testid="update-refresh" @click="onApplyUpdate">
            {{ t('update.refresh') }}
          </Button>
          <Button
            variant="ghost"
            :disabled="applyingUpdate"
            data-testid="update-later"
            @click="dismissUpdate"
          >
            {{ t('update.later') }}
          </Button>
        </div>
      </Alert>

      <Alert
        v-if="showConflictBanner"
        role="status"
        class="mx-auto mb-4 flex max-w-3xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between print:hidden"
        data-testid="sync-conflict-banner"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <p class="font-medium">{{ conflictBannerCopy.headline }}</p>
          <p class="text-sm leading-relaxed text-muted-foreground">{{ conflictBannerCopy.body }}</p>
          <p
            v-if="quickResolveError"
            class="text-sm text-destructive"
            data-testid="sync-quick-error"
          >
            {{ quickResolveError }}
          </p>
        </div>
        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            class="min-h-11"
            :disabled="storageBlocked || quickResolving"
            data-testid="sync-conflict-compare"
            @click="account.openConflictDialog(singleConflict?.id ?? null)"
          >
            {{ t('action.compareVersions') }}
          </Button>
          <Button
            v-if="singleLiveArr"
            variant="outline"
            class="min-h-11"
            :disabled="storageBlocked || quickResolving"
            data-testid="sync-conflict-keep-both"
            @click="onQuickKeepBoth"
          >
            {{ t('action.keepBothArrangements') }}
          </Button>
        </div>
      </Alert>

      <Alert
        v-if="showAuthSyncBanner"
        role="status"
        class="mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3 print:hidden"
        data-testid="sync-auth-banner"
      >
        <p class="min-w-0 flex-1 text-sm leading-relaxed">{{ t('sync.authRequired') }}</p>
        <Button
          variant="outline"
          class="min-h-11 shrink-0"
          :disabled="readiness.resuming || !readiness.online"
          data-testid="sync-auth-sign-in"
          @click="account.signIn()"
        >
          {{ t('action.signIn') }}
        </Button>
      </Alert>

      <Alert
        v-if="showPausedSyncBanner"
        role="status"
        class="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 print:hidden"
        data-testid="sync-paused-banner"
      >
        <p class="text-sm leading-relaxed">{{ t('sync.paused') }}</p>
      </Alert>

      <RecoveryNotice
        v-if="readiness.recovery === 'chunk-failed' && !isPerformance"
        class="mx-auto mb-6 max-w-3xl print:hidden"
        @reload="readiness.reload()"
      />

      <LiveRegion
        v-if="route.name === 'settings'"
        :text="account.removedNotice"
        class="mx-auto mb-4 max-w-3xl text-sm text-muted-foreground"
        data-testid="settings-removed-status"
      />

      <!-- Every screen belongs to one account's songbook: a switch remounts it, so nothing typed
           for one account can be saved into another (B2 PLAN.md §4.1, AUTH-10). -->
      <RouterView v-slot="{ Component }">
        <component :is="Component" :key="songbookKey" />
      </RouterView>

      <LiveRegion
        :text="account.syncAnnouncement"
        class="sr-only"
        data-testid="sync-global-announcement"
      />

      <RemoveLocalDataDialog
        v-if="account.removeDialogOpen"
        v-model:open="account.removeDialogOpen"
      />

      <ConflictReviewDialog
        v-if="account.conflictDialogOpen && !isPerformance"
        v-model:open="account.conflictDialogOpen"
      />
    </main>

    <nav
      v-if="!hideTabBar"
      :aria-label="t('nav.landmark')"
      data-testid="tab-bar"
      class="fixed inset-x-0 bottom-0 z-10 flex border-t bg-background pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden print:hidden"
    >
      <RouterLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="currentOf(item, route.path)"
        class="flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground aria-[current=page]:text-primary aria-[current=true]:text-primary"
      >
        <component :is="item.icon" class="size-5" aria-hidden="true" />
        <span class="max-w-full truncate px-1">{{ t(item.label) }}</span>
      </RouterLink>
    </nav>
  </div>
</template>
