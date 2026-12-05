<script setup lang="ts">
import { computed } from 'vue'

import { format, type CopyKey } from '@/copy/en'

export type CountKind = 'songs' | 'drafts' | 'setlists'

const props = defineProps<{ kind: CountKind; count: number }>()

const KEYS = {
  songs: { one: 'saved.songs.one', other: 'saved.songs.other' },
  drafts: { one: 'saved.drafts.one', other: 'saved.drafts.other' },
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
