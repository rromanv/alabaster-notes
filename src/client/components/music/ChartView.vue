<script setup lang="ts">
import { computed } from 'vue'

import { format, t, type CopyKey } from '@/copy/en'
import type { ChartLayout, ChartNotice, LayoutBlock, LayoutLine } from '@/music'

/**
 * Renders a `ChartLayout` (B1 PLAN.md §5) and nothing else: no controls, no storage. Every chord
 * is bound to its word, so lines wrap only at the gaps between words. All content is text
 * interpolation; nothing is ever rendered as HTML.
 */
const props = defineProps<{ layout: ChartLayout; performance?: boolean }>()

const HEADINGS: Readonly<Record<string, CopyKey>> = {
  verse: 'section.verse',
  chorus: 'section.chorus',
  bridge: 'section.bridge',
  tab: 'section.tab',
  grid: 'section.grid',
  intro: 'section.intro',
  instrumental: 'section.instrumental',
  outro: 'section.outro',
}

function heading(block: LayoutBlock): string | null {
  if (block.label !== null) return block.label
  if (block.kind === null || !Object.hasOwn(HEADINGS, block.kind)) return null
  const key = HEADINGS[block.kind]
  return key === undefined ? null : t(key)
}

function noticeText(notice: ChartNotice): string {
  switch (notice) {
    case 'keptAsWritten':
      return t('chart.keptAsWritten')
    case 'linesAsWritten':
      return t('chart.linesAsWritten')
    case 'transposeInstruction':
      return t('chart.transposeInstruction')
    case 'capoHint':
      return format('chart.capoHint', { fret: props.layout.capoHint ?? 0 })
    case 'gridNotChanged':
      return t('chart.gridNotChanged')
  }
}

const notices = computed(() => props.layout.notices.map(noticeText))

function hasMarks(line: LayoutLine): boolean {
  return (
    line.kind === 'lyrics' &&
    line.items.some((item) => item.kind === 'unit' && item.segments.some((s) => s.mark !== null))
  )
}

const COMMENT_CLASSES = {
  plain: 'text-muted-foreground',
  italic: 'italic text-muted-foreground',
  box: 'inline-block rounded border px-2 text-muted-foreground',
  highlight: 'inline-block rounded bg-accent px-2 text-accent-foreground',
} as const
</script>

<template>
  <article
    class="flex flex-col gap-4 text-base leading-relaxed"
    data-testid="chart"
    :data-perf-chart="props.performance ? '' : undefined"
  >
    <p
      v-for="(notice, index) in notices"
      :key="`notice-${index}`"
      class="rounded-lg border bg-card p-3 text-sm text-card-foreground"
      data-testid="chart-notice"
    >
      {{ notice }}
    </p>
    <section
      v-for="(block, blockIndex) in layout.blocks"
      :key="`block-${blockIndex}`"
      class="space-y-1"
      :data-section="block.kind ?? undefined"
    >
      <h3 v-if="heading(block) !== null" class="text-sm font-semibold text-muted-foreground">
        {{ heading(block) }}
      </h3>
      <template v-for="(line, lineIndex) in block.lines" :key="`line-${lineIndex}`">
        <p
          v-if="line.kind === 'lyrics'"
          class="flex flex-wrap items-end"
          data-testid="chart-lyrics"
        >
          <template v-for="(item, itemIndex) in line.items" :key="`item-${itemIndex}`">
            <span v-if="item.kind === 'gap'" class="whitespace-pre" data-testid="chart-gap">{{
              item.text
            }}</span>
            <span v-else class="inline-flex whitespace-nowrap" data-testid="chart-unit">
              <span
                v-for="(segment, segmentIndex) in item.segments"
                :key="`segment-${segmentIndex}`"
                class="inline-flex flex-col"
              >
                <span
                  v-if="hasMarks(line)"
                  class="min-h-lh pr-1"
                  :class="[
                    segment.mark?.status === 'annotation'
                      ? 'italic text-muted-foreground'
                      : 'font-semibold text-primary',
                    {
                      'underline decoration-dotted':
                        layout.changed && segment.mark?.status === 'asWritten',
                    },
                  ]"
                  :data-chord-status="segment.mark?.status ?? undefined"
                  data-testid="chart-chord"
                  >{{ segment.mark?.text ?? '' }}</span
                >
                <span class="whitespace-pre" data-testid="chart-text">{{ segment.text }}</span>
              </span>
            </span>
          </template>
        </p>
        <p v-else-if="line.kind === 'comment'" :class="COMMENT_CLASSES[line.style]">
          {{ line.text }}
        </p>
        <p v-else-if="line.kind === 'chorusRecall'" class="font-semibold text-muted-foreground">
          {{ line.label ?? t('chart.chorusRecall') }}
        </p>
        <pre
          v-else-if="line.kind === 'literal'"
          class="overflow-x-auto font-mono text-sm whitespace-pre"
          >{{ line.text }}</pre>
        <pre
          v-else-if="line.kind === 'unreadable'"
          class="whitespace-pre-wrap font-sans text-muted-foreground"
          data-testid="chart-unreadable"
          >{{ line.text }}</pre>
        <div v-else class="h-4" aria-hidden="true" />
      </template>
    </section>
  </article>
</template>
