<script setup lang="ts">
import type { CopyEntry, RecoveryAction } from '@/readiness/copy-map'

import NoticeContent from './NoticeContent.vue'

defineProps<{ entry: CopyEntry }>()
const emit = defineEmits<{ action: [action: RecoveryAction] }>()
</script>

<template>
  <div
    role="alert"
    class="rounded-lg border border-destructive/50 bg-card p-4 text-card-foreground"
  >
    <NoticeContent :entry="entry" @action="(action) => emit('action', action)" />
  </div>
</template>
