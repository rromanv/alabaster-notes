<script setup lang="ts">
import type { HTMLAttributes } from 'vue'

import { cn } from '@/lib/utils'

/**
 * An always-mounted live region (MR F12). Screen readers, VoiceOver on WebKit especially, often
 * skip a status element that's inserted with its text; they announce text that changes inside
 * one that was already there. The role never changes: use one region per role. Empty, it takes
 * no space.
 */
const props = defineProps<{
  text: string | null
  role?: 'status' | 'alert'
  class?: HTMLAttributes['class']
}>()
</script>

<template>
  <p
    :role="props.role ?? 'status'"
    aria-atomic="true"
    :class="cn(props.text === null || props.text === '' ? 'sr-only' : '', props.class)"
  >
    {{ props.text ?? '' }}
  </p>
</template>
