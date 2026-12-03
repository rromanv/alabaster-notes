<script setup lang="ts">
import { t, type CopyKey } from '@/copy/en'

defineProps<{ headline: CopyKey; body: CopyKey }>()
</script>

<template>
  <div class="rounded-lg border border-dashed p-8 text-center">
    <h2 class="text-lg font-semibold">{{ t(headline) }}</h2>
    <p class="mt-2 text-muted-foreground">{{ t(body) }}</p>
  </div>
</template>
