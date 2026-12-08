<script setup lang="ts">
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import type { CopyEntry, RecoveryAction } from '@/readiness/copy-map'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import DownloadProgress from './DownloadProgress.vue'

const props = defineProps<{ entry: CopyEntry }>()
const emit = defineEmits<{ action: [action: RecoveryAction] }>()

const account = useAccountStore()
const readiness = useReadinessStore()

/** Scope Try Again cooldown strictly to complete-library sync cooldowns (C3 AM15b). */
const actionDisabled = computed(
  () =>
    props.entry.action === 'try-again' &&
    readiness.library === 'complete' &&
    account.retryCoolingDown,
)

const actionLabel = computed<string | null>(() => {
  switch (props.entry.action) {
    case 'reload':
      return t('action.reload')
    case 'try-again':
      return t('action.tryAgain')
    case 'sign-in':
      return t('action.signIn')
    case 'switch':
      return format('account.switchAction', props.entry.actionParams)
    case 'retry-removal':
      return t('action.retryRemoval')
    case undefined:
      return null
  }
})

function onAction(): void {
  const { action } = props.entry
  if (action !== undefined) emit('action', action)
}
</script>

<template>
  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <p class="text-base leading-relaxed">
        <strong v-if="props.entry.title" class="font-semibold">{{ t(props.entry.title) }}</strong>
        {{ format(props.entry.body, props.entry.params) }}
      </p>
      <DownloadProgress v-if="props.entry.progress" />
    </div>
    <Button
      v-if="actionLabel"
      variant="outline"
      class="shrink-0"
      :disabled="actionDisabled"
      @click="onAction"
    >
      {{ actionLabel }}
    </Button>
  </div>
</template>
