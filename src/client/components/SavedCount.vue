<script setup lang="ts">
import { computed } from 'vue'

import { format, type CopyKey } from '@/copy/en'

/** Setlists only, until C1; songs and drafts show their lists (B2 PLAN.md §6.1). */
export type CountKind = 'setlists'

const props = defineProps<{ kind: CountKind; count: number }>()

const KEYS = {
  setlists: { one: 'saved.setlists.one', other: 'saved.setlists.other' },
} as const satisfies Record<CountKind, { one: CopyKey; other: CopyKey }>

const text = computed(() =>
  props.count === 1
    ? format(KEYS[props.kind].one)
    : format(KEYS[props.kind].other, { count: props.count }),
)
</script>

<template>
  <p data-testid="saved-count" class="rounded-lg border bg-card p-4 text-base text-card-foreground">
    {{ text }}
  </p>
</template>
