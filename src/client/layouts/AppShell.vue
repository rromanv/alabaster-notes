<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'

import RecoveryNotice from '@/components/RecoveryNotice.vue'
import { t } from '@/copy/en'
import { currentOf, navItems } from '@/nav/items'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()
const route = useRoute()
const account = useAccountStore()
const songbookKey = computed(() =>
  account.profile === null ? 'none' : `${account.profile.userId}:${account.profile.libraryId}`,
)
/** Focused editing hides the mobile bottom tab bar so it never floats above the iOS keyboard. */
const hideTabBar = computed(() => route.name === 'song-chart')
</script>

<template>
  <div
    class="flex min-h-dvh flex-col md:flex-row"
    data-testid="app-shell"
    :data-state="readiness.readiness.state"
    :data-shell="readiness.shell"
    :data-database="readiness.database"
    :data-library="readiness.library"
  >
    <a
      href="#main"
      class="sr-only focus:not-sr-only focus:fixed focus:top-[max(1rem,env(safe-area-inset-top))] focus:left-[max(1rem,env(safe-area-inset-left))] focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary focus:px-4 focus:text-primary-foreground"
    >
      {{ t('a11y.skipToContent') }}
    </a>

    <nav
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
      :class="[
        'min-w-0 flex-1 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:pt-[max(1.5rem,env(safe-area-inset-top))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pb-10 md:pl-8',
        hideTabBar
          ? 'pb-[max(1.5rem,env(safe-area-inset-bottom))]'
          : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))]',
      ]"
    >
      <RecoveryNotice
        v-if="readiness.recovery === 'chunk-failed'"
        class="mx-auto mb-6 max-w-3xl"
        @reload="readiness.reload()"
      />
      <!-- Every screen belongs to one account's songbook: a switch remounts it, so nothing typed
           for one account can be saved into another (B2 PLAN.md §4.1, AUTH-10). -->
      <RouterView v-slot="{ Component }">
        <component :is="Component" :key="songbookKey" />
      </RouterView>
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
