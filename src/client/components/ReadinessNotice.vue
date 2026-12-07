<script setup lang="ts">
import { Alert } from '@/components/ui/alert'
import type { CopyEntry, RecoveryAction } from '@/readiness/copy-map'

import NoticeContent from './NoticeContent.vue'

defineProps<{ entry: CopyEntry }>()
const emit = defineEmits<{ action: [action: RecoveryAction] }>()
</script>

<template>
  <Alert role="status" class="flex flex-col p-4 text-base">
    <NoticeContent :entry="entry" @action="(action) => emit('action', action)" />
  </Alert>
</template>
