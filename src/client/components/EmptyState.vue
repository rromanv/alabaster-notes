<script setup lang="ts">
import { format, t, type CopyKey, type CopyParams } from '@/copy/en'

defineProps<{ headline: CopyKey; body: CopyKey; params?: CopyParams }>()
</script>

<template>
  <div class="rounded-lg border border-dashed p-8 text-center">
    <h2 class="text-lg font-semibold">
      {{ params === undefined ? t(headline) : format(headline, params) }}
    </h2>
    <p class="mt-2 text-muted-foreground">{{ t(body) }}</p>
    <div v-if="$slots.default" class="mt-4 flex flex-wrap justify-center gap-2"><slot /></div>
  </div>
</template>
