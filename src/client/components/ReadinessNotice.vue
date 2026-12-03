<script setup lang="ts">
import type { CopyEntry, RecoveryAction } from '@/readiness/copy-map'

import NoticeContent from './NoticeContent.vue'

defineProps<{ entry: CopyEntry }>()
const emit = defineEmits<{ action: [action: RecoveryAction] }>()
</script>

<template>
  <div role="status" class="rounded-lg border bg-card p-4 text-card-foreground">
    <NoticeContent :entry="entry" @action="(action) => emit('action', action)" />
  </div>
</template>
