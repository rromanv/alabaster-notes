<script setup lang="ts">
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import { t, type CopyKey } from '@/copy/en'
import type { CopyEntry, RecoveryAction } from '@/readiness/copy-map'

const props = defineProps<{ entry: CopyEntry }>()
const emit = defineEmits<{ action: [action: RecoveryAction] }>()

const actionLabel = computed<CopyKey | null>(() => {
  switch (props.entry.action) {
    case 'reload':
      return 'action.reload'
    case 'try-again':
      return 'action.tryAgain'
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
    <p class="text-base leading-relaxed">
      <strong v-if="props.entry.title" class="font-semibold">{{ t(props.entry.title) }}</strong>
      {{ t(props.entry.body) }}
    </p>
    <Button v-if="actionLabel" variant="outline" class="shrink-0" @click="onAction">
      {{ t(actionLabel) }}
    </Button>
  </div>
</template>
