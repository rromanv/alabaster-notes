<script setup lang="ts">
import { computed } from 'vue'

import type { CopyKey } from '@/copy/en'
import { libraryGateCopy, type RecoveryAction } from '@/readiness/copy-map'
import { useReadinessStore } from '@/stores/readiness'

import EmptyState from './EmptyState.vue'
import ReadinessNotice from './ReadinessNotice.vue'
import StorageErrorNotice from './StorageErrorNotice.vue'

/**
 * Shows library content only once the library is complete (PLAN.md §6.3). It reads
 * the database and library signals only, never the shell.
 */
const props = defineProps<{ emptyHeadline: CopyKey; emptyBody: CopyKey }>()

const readiness = useReadinessStore()
const view = computed(() => readiness.gate)
const entry = computed(() => libraryGateCopy(readiness.gate, readiness.online))

function onStorageAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryStorage()
}
</script>

<template>
  <div data-testid="library-gate" :data-gate="view.kind">
    <StorageErrorNotice
      v-if="view.kind === 'storage-error' && entry"
      :entry="entry"
      @action="onStorageAction"
    />
    <ReadinessNotice v-else-if="view.kind === 'songbook-line' && entry" :entry="entry" />
    <EmptyState
      v-else-if="view.kind === 'content'"
      :headline="props.emptyHeadline"
      :body="props.emptyBody"
    />
  </div>
</template>
