<script setup lang="ts">
import { computed, ref } from 'vue'

import type { CopyKey } from '@/copy/en'
import { libraryGateCopy, type RecoveryAction } from '@/readiness/copy-map'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import EmptyState from './EmptyState.vue'
import ReadinessNotice from './ReadinessNotice.vue'
import SavedCount, { type CountKind } from './SavedCount.vue'
import StorageErrorNotice from './StorageErrorNotice.vue'
import SwitchAccountDialog from './SwitchAccountDialog.vue'

/**
 * Shows library content only once the library is complete (PLAN.md §6.3). It reads the
 * database, library and account signals only, never the shell. Library screens pass their
 * content as the default slot (B2 PLAN.md §6.1); Setlists still shows a count or empty state.
 *
 * Once a songbook's content is on screen, a storage reconnect keeps it mounted, so a form being
 * filled in or an import being reviewed survives (B2 §17 AM8). The slot is keyed by library, so
 * another account's songbook always starts fresh (AM16).
 */
const props = defineProps<{ emptyHeadline?: CopyKey; emptyBody?: CopyKey; countKind?: CountKind }>()
const slots = defineSlots<{ default?: () => unknown }>()

const readiness = useReadinessStore()
const account = useAccountStore()
const library = useLibraryStore()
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
const count = computed(() =>
  props.countKind === undefined ? 0 : (account.counts?.[props.countKind] ?? 0),
)
const libraryId = computed(() => library.session?.libraryId ?? null)
/** Content stays mounted through a reconnect of the same songbook. */
const keepContent = computed(
  () =>
    slots.default !== undefined &&
    libraryId.value !== null &&
    libraryId.value === account.profile?.libraryId &&
    (view.value.kind === 'content' ||
      view.value.kind === 'pending' ||
      view.value.kind === 'storage-error'),
)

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
    <div v-if="keepContent" :key="libraryId ?? ''" data-testid="library-content">
      <slot />
    </div>
    <template v-else-if="view.kind === 'content' && props.countKind !== undefined">
      <SavedCount v-if="count > 0" :kind="props.countKind" :count="count" />
      <EmptyState
        v-else-if="props.emptyHeadline !== undefined && props.emptyBody !== undefined"
        :headline="props.emptyHeadline"
        :body="props.emptyBody"
      />
    </template>
    <SwitchAccountDialog v-model:open="switching" />
  </div>
</template>
