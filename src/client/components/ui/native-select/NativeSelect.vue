<script setup lang="ts">
import { ChevronDown } from '@lucide/vue'
import type { HTMLAttributes } from 'vue'

import { cn } from '@/lib/utils'

/**
 * A styled native `<select>`, so iOS keeps its own picker. Written in the shape of shadcn-vue's
 * `new-york-v4` NativeSelect, which the `new-york` registry doesn't carry (MR W3a). Attributes go
 * to the `<select>` itself, so `id`, `name`, `aria-*` and `data-*` work as on a plain select.
 */
defineOptions({ inheritAttrs: false })
const props = defineProps<{ class?: HTMLAttributes['class'] }>()
const model = defineModel<string>()
</script>

<template>
  <div data-slot="native-select-wrapper" :class="cn('relative w-full', props.class)">
    <select
      v-model="model"
      data-slot="native-select"
      v-bind="$attrs"
      class="min-h-11 w-full appearance-none rounded-md border border-input bg-background py-2 pr-9 pl-3 text-base disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive"
    >
      <slot />
    </select>
    <ChevronDown
      aria-hidden="true"
      class="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
    />
  </div>
</template>
