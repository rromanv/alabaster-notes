<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'

import LiveRegion from '@/components/LiveRegion.vue'
import RecoveryNotice from '@/components/RecoveryNotice.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { t, type CopyKey } from '@/copy/en'
import { currentOf, navItems } from '@/nav/items'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

const RemoveLocalDataDialog = defineAsyncComponent(
  () => import('@/components/RemoveLocalDataDialog.vue'),
)

const readiness = useReadinessStore()
const route = useRoute()
const account = useAccountStore()
const songbookKey = computed(() =>
  account.profile === null ? 'none' : `${account.profile.userId}:${account.profile.libraryId}`,
)
const isPerformance = computed(() => route.meta.performance === true)
/** Focused editing or performance hides the mobile bottom tab bar. */
const hideTabBar = computed(() => route.name === 'song-chart' || isPerformance.value)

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
  () => account.profile,
  (next) => {
    if (next !== null) account.removedNotice = null
  },
)

const showUpdateBanner = computed(
  () =>
    !isPerformance.value &&
    readiness.updateReady &&
    readiness.waitingBuildId !== null &&
    dismissedBuildId.value !== readiness.waitingBuildId,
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
      class="sr-only focus:not-sr-only focus:fixed focus:top-[max(1rem,env(safe-area-inset-top))] focus:left-[max(1rem,env(safe-area-inset-left))] focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary focus:px-4 focus:text-primary-foreground"
    >
      {{ t('a11y.skipToContent') }}
    </a>

    <nav
      v-if="!isPerformance"
      :aria-label="t('nav.landmark')"
      data-testid="sidebar"
      class="sticky top-0 hidden h-dvh shrink-0 flex-col gap-1 border-r bg-background pt-[max(1rem,env(safe-area-inset-top))] pr-3 pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] md:flex md:w-20 lg:w-60"
    >
      <p class="hidden px-3 pb-3 text-base font-semibold tracking-tight lg:block">
        {{ t('app.name') }}
      </p>
      <RouterLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="currentOf(item, route.path)"
        class="flex min-h-11 min-w-11 items-center justify-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-[current=page]:bg-secondary aria-[current=page]:text-foreground aria-[current=true]:bg-secondary aria-[current=true]:text-foreground lg:justify-start"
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
              'min-w-0 flex-1 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:pt-[max(1.5rem,env(safe-area-inset-top))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pb-10 md:pl-8',
              hideTabBar
                ? 'pb-[max(1.5rem,env(safe-area-inset-bottom))]'
                : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))]',
            ]
      "
    >
      <Alert
        v-if="showUpdateBanner"
        role="status"
        class="mx-auto mb-4 flex max-w-3xl flex-wrap items-center justify-between gap-3"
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

      <RecoveryNotice
        v-if="readiness.recovery === 'chunk-failed' && !isPerformance"
        class="mx-auto mb-6 max-w-3xl"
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

      <RemoveLocalDataDialog
        v-if="account.removeDialogOpen"
        v-model:open="account.removeDialogOpen"
      />
    </main>

    <nav
      v-if="!hideTabBar"
      :aria-label="t('nav.landmark')"
      data-testid="tab-bar"
      class="fixed inset-x-0 bottom-0 z-10 flex border-t bg-background pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
    >
      <RouterLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="currentOf(item, route.path)"
        class="flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground aria-[current=page]:text-foreground aria-[current=true]:text-foreground"
      >
        <component :is="item.icon" class="size-5" aria-hidden="true" />
        <span>{{ t(item.label) }}</span>
      </RouterLink>
    </nav>
  </div>
</template>
