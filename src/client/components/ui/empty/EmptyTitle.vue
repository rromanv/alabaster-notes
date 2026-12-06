<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { cn } from '@/lib/utils'

const props = defineProps<{
  class?: HTMLAttributes['class']
}>()
</script>

<!-- Owned: a heading, so an empty screen keeps its outline (MR F19). -->
<template>
  <h2 data-slot="empty-title" :class="cn('text-lg font-medium tracking-tight', props.class)">
    <slot />
  </h2>
</template>
