<script setup lang="ts">
import NoticeContent from './NoticeContent.vue'

const emit = defineEmits<{ reload: [] }>()
</script>

<template>
  <div role="status" class="rounded-lg border bg-card p-4 text-card-foreground">
    <NoticeContent
      :entry="{ body: 'recovery.chunkFailed', action: 'reload' }"
      @action="emit('reload')"
    />
  </div>
</template>
