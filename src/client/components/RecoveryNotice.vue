<script setup lang="ts">
import { Alert } from '@/components/ui/alert'

import NoticeContent from './NoticeContent.vue'

const emit = defineEmits<{ reload: [] }>()
</script>

<template>
  <Alert role="status" class="flex flex-col p-4 text-base">
    <NoticeContent
      :entry="{ body: 'recovery.chunkFailed', action: 'reload' }"
      @action="emit('reload')"
    />
  </Alert>
</template>
