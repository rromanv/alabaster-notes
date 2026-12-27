<script setup lang="ts">
import { computed } from 'vue'

import { format } from '@/copy'
import type { DisplayChord, Gap, Unit } from '@/music'

const props = defineProps<{
  items: readonly (Unit | Gap)[]
  interactiveChords?: boolean
  highlightAsWritten?: boolean
  /** Suppresses test IDs when rendered inside the hidden sheet-measurement probe. */
  probe?: boolean
}>()

const emit = defineEmits<{
  selectChord: [payload: { readonly mark: DisplayChord; readonly anchor: HTMLElement }]
}>()

const hasMarks = computed(() =>
  props.items.some((item) => item.kind === 'unit' && item.segments.some((s) => s.mark !== null)),
)

function isTappableChord(mark: DisplayChord | null): mark is DisplayChord {
  return (
    props.interactiveChords &&
    mark !== null &&
    (mark.status === 'ok' || mark.status === 'asWritten')
  )
}

function onChordClick(mark: DisplayChord, event: MouseEvent): void {
  const anchor = event.currentTarget
  if (anchor instanceof HTMLElement) {
    emit('selectChord', { mark, anchor })
  }
}
</script>

<template>
  <p class="flex flex-wrap items-end" :data-testid="props.probe ? undefined : 'chart-lyrics'">
    <template v-for="(item, itemIndex) in props.items" :key="`item-${itemIndex}`">
      <span
        v-if="item.kind === 'gap'"
        class="whitespace-pre"
        :data-testid="props.probe ? undefined : 'chart-gap'"
        >{{ item.text }}</span
      >
      <span
        v-else
        class="inline-flex whitespace-nowrap"
        :data-testid="props.probe ? undefined : 'chart-unit'"
      >
        <span
          v-for="(segment, segmentIndex) in item.segments"
          :key="`segment-${segmentIndex}`"
          class="inline-flex flex-col"
        >
          <button
            v-if="hasMarks && isTappableChord(segment.mark)"
            type="button"
            class="relative min-h-lh cursor-pointer appearance-none rounded border-0 bg-transparent p-0 pr-1 text-left font-semibold text-chord transition-colors after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="{
              'underline decoration-dotted':
                props.highlightAsWritten === true && segment.mark.status === 'asWritten',
            }"
            :aria-label="format('chart.showChordDiagram', { chord: segment.mark.text })"
            aria-haspopup="dialog"
            :data-chord-status="segment.mark.status"
            data-chord-button=""
            :data-testid="props.probe ? undefined : 'chart-chord'"
            @click="onChordClick(segment.mark, $event)"
          >
            {{ segment.mark.text }}
          </button>
          <span
            v-else-if="hasMarks"
            class="min-h-lh pr-1"
            :class="[
              segment.mark?.status === 'annotation'
                ? 'italic text-muted-foreground'
                : 'font-semibold text-chord',
              {
                'underline decoration-dotted':
                  props.highlightAsWritten === true && segment.mark?.status === 'asWritten',
              },
            ]"
            :data-chord-status="segment.mark?.status ?? undefined"
            :data-testid="props.probe ? undefined : 'chart-chord'"
            >{{ segment.mark?.text ?? '' }}</span
          >
          <span
            class="whitespace-pre"
            :class="
              segment.highlighted === true
                ? 'rounded bg-accent px-0.5 text-accent-foreground'
                : undefined
            "
            :data-highlighted="segment.highlighted === true ? 'true' : undefined"
            :data-testid="props.probe ? undefined : 'chart-text'"
            >{{ segment.text }}</span
          >
        </span>
      </span>
    </template>
  </p>
</template>
