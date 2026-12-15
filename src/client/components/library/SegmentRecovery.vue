<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { computed } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import { Button } from '@/components/ui/button'
import { format, t } from '@/copy'
import { unreadableAt, type SegmentReview } from '@/import/segments'

const props = defineProps<{
  review: SegmentReview
  disabled: boolean
  name?: string
  compact?: boolean
  retrying?: boolean
}>()
defineEmits<{ select: [index: number]; discard: [] }>()

const problemKeys = {
  empty: 'import.review.empty',
  pasteLimit: 'import.review.pasteLimit',
  tooLarge: 'import.review.tooLarge',
  tooMany: 'import.review.tooMany',
  readFailed: 'import.review.readFailed',
} as const

const active = computed(() => props.review.remaining[props.review.current])
const message = computed(() => {
  const part = active.value
  if (!part || props.review.added === null) return null
  const position = part.position ?? '1'
  const label = [props.name, format('import.review.position', { position })]
    .filter(Boolean)
    .join(' · ')
  if (part.problem === null) return label
  const reason =
    part.problem === 'unreadable'
      ? format('import.review.unreadable', {
          position: Array.from(part.text.slice(0, unreadableAt(part.text))).length + 1,
        })
      : t(problemKeys[part.problem])
  return `${label}: ${reason}`
})
</script>

<template>
  <div class="flex shrink-0 flex-col gap-1 text-sm" :class="{ 'sr-only': !message }">
    <p v-if="compact">{{ message }}</p>
    <template v-else>
      <LiveRegion
        :text="
          retrying || review.added === null
            ? null
            : format('import.review.summary', {
                added: review.added,
                remaining: review.remaining.length,
              })
        "
      />
      <LiveRegion :text="retrying ? null : message" />
      <div v-if="message !== null" class="flex flex-wrap items-center gap-2">
        <template v-if="review.remaining.length > 1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            class="size-11"
            :aria-label="t('import.review.previous')"
            :disabled="disabled || review.current === 0"
            @click="$emit('select', review.current - 1)"
            ><ChevronLeft aria-hidden="true"
          /></Button>
          <span class="tabular-nums">{{
            format('import.scan.review.batchPosition', {
              current: review.current + 1,
              total: review.remaining.length,
            })
          }}</span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            class="size-11"
            :aria-label="t('import.review.next')"
            :disabled="disabled || review.current === review.remaining.length - 1"
            @click="$emit('select', review.current + 1)"
            ><ChevronRight aria-hidden="true"
          /></Button>
        </template>
        <Button
          v-if="name || review.remaining.length > 1"
          type="button"
          variant="ghost"
          class="min-h-11 text-destructive"
          :disabled="disabled"
          @click="$emit('discard')"
        >
          {{ t('import.review.discard') }}
        </Button>
      </div>
    </template>
  </div>
</template>
