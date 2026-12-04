<script setup lang="ts">
import { computed, ref } from 'vue'

import type { CopyKey } from '@/copy/en'
import { libraryGateCopy, type RecoveryAction } from '@/readiness/copy-map'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import EmptyState from './EmptyState.vue'
import ReadinessNotice from './ReadinessNotice.vue'
import SavedCount, { type CountKind } from './SavedCount.vue'
import StorageErrorNotice from './StorageErrorNotice.vue'
import SwitchAccountDialog from './SwitchAccountDialog.vue'

/**
 * Shows library content only once the library is complete (PLAN.md §6.3). It reads the
 * database, library and account signals only, never the shell. A complete songbook shows how
 * many records are saved, or the empty state when there are none (A3 PLAN.md §4.6).
 */
const props = defineProps<{ emptyHeadline: CopyKey; emptyBody: CopyKey; countKind: CountKind }>()

const readiness = useReadinessStore()
const account = useAccountStore()
const switching = ref(false)

const view = computed(() => readiness.gate)
const entry = computed(() =>
  libraryGateCopy(readiness.gate, readiness.online, {
    session: account.session,
    bootstrap: account.bootstrap,
    mismatch: account.mismatch,
    ownerEmail: account.profile?.email ?? null,
  }),
)
const count = computed(() => account.counts?.[props.countKind] ?? 0)

function onStorageAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryStorage()
}

function onSongbookAction(action: RecoveryAction): void {
  if (action === 'sign-in') account.signIn()
  else if (action === 'switch') switching.value = true
  else void account.tryAgain()
}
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
    <template v-else-if="view.kind === 'content'">
      <SavedCount v-if="count > 0" :kind="props.countKind" :count="count" />
      <EmptyState v-else :headline="props.emptyHeadline" :body="props.emptyBody" />
    </template>
    <SwitchAccountDialog v-model:open="switching" />
  </div>
</template>
