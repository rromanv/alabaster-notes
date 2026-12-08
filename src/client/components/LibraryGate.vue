<script setup lang="ts">
import { computed, ref } from 'vue'

import { libraryGateCopy } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import ReadinessNotice from './ReadinessNotice.vue'
import StorageErrorNotice from './StorageErrorNotice.vue'
import SwitchAccountDialog from './SwitchAccountDialog.vue'

/**
 * Shows library content only once the library is complete (PLAN.md §6.3, C1 PLAN.md §4).
 * Once a songbook's content is on screen, a storage reconnect keeps it mounted, so a form or
 * setlist editor survives (B2 §17 AM8). Keyed by library so switching accounts starts fresh.
 */
const slots = defineSlots<{ default?: () => unknown }>()

const readiness = useReadinessStore()
const account = useAccountStore()
const library = useLibraryStore()
const switching = ref(false)

const view = computed(() => readiness.gate)
const { signals, onSongbookAction, onStorageAction } = useSongbookNotices(() => {
  switching.value = true
})
const entry = computed(() => libraryGateCopy(readiness.gate, readiness.online, signals.value))
const libraryId = computed(() => library.session?.libraryId ?? null)
const keepContent = computed(
  () =>
    slots.default !== undefined &&
    libraryId.value !== null &&
    libraryId.value === account.profile?.libraryId &&
    (view.value.kind === 'content' ||
      view.value.kind === 'pending' ||
      view.value.kind === 'storage-error'),
)
</script>

<template>
  <div data-testid="library-gate" :data-gate="view.kind">
    <StorageErrorNotice
      v-if="view.kind === 'storage-error' && entry"
      :entry="entry"
      @action="onStorageAction"
    />
    <ReadinessNotice
      v-else-if="view.kind === 'songbook-line' && entry"
      :entry="entry"
      @action="onSongbookAction"
    />
    <div
      v-if="keepContent"
      :key="libraryId ?? ''"
      :inert="readiness.resuming"
      data-testid="library-content"
    >
      <slot />
    </div>
    <SwitchAccountDialog v-model:open="switching" />
  </div>
</template>
