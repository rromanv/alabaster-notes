<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import {
  expandDisplaySections,
  sectionHeading,
  sectionTone,
  type SectionTone,
} from '@/library/section-map'
import { cn } from '@/lib/utils'
import type { ChartLayout, ChartNotice, DisplayChord, LayoutLine } from '@/music'

/**
 * Renders a `ChartLayout` (B1 PLAN.md §5, E0-08, E1 §3.1) and nothing else: no controls, no storage.
 * Named/typed sections (including standard `{comment: Verse 1}` / `{comment: Intro}` headings)
 * render as full-border cards with subtle tonal distinction; headerless blocks stay borderless.
 * Every chord stays bound to its word with `min-h-lh` baseline parity (B2-6).
 */
const props = defineProps<{
  layout: ChartLayout
  performance?: boolean
  sectionIdPrefix?: string
  interactiveChords?: boolean
}>()

const emit = defineEmits<{
  selectChord: [payload: { readonly mark: DisplayChord; readonly anchor: HTMLElement }]
}>()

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

const CARD_CLASSES: Readonly<Record<SectionTone, string>> = {
  chorus: 'border-section-chorus-border bg-section-chorus-surface',
  bridge: 'border-section-bridge-border bg-section-bridge-surface',
  verse: 'border-border bg-card',
  muted: 'border-border bg-card',
}

const BADGE_CLASSES: Readonly<Record<SectionTone, string>> = {
  chorus: 'bg-section-chorus-bg text-section-chorus-fg',
  bridge: 'bg-section-bridge-bg text-section-bridge-fg',
  verse: 'bg-section-verse-bg text-section-verse-fg',
  muted: 'bg-raised text-muted-foreground',
}

const renderedBlocks = computed(() =>
  expandDisplaySections(props.layout.blocks).map((block, blockIndex) => {
    const label = sectionHeading(block)
    return {
      block,
      blockIndex,
      label,
      tone: label === null ? null : sectionTone(block),
    }
  }),
)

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
    class="flex flex-col gap-3.5 text-base leading-relaxed"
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
      v-for="{ block, blockIndex, label, tone } in renderedBlocks"
      :id="
        label !== null && props.sectionIdPrefix
          ? `${props.sectionIdPrefix}-${blockIndex}`
          : undefined
      "
      :key="`block-${blockIndex}`"
      :data-block-index="label !== null ? blockIndex : undefined"
      :data-section="block.kind ?? undefined"
      :data-testid="label !== null ? 'chart-section-card' : undefined"
      :class="
        label !== null && tone !== null
          ? cn(
              'scroll-mt-[calc(1rem+env(safe-area-inset-top))] space-y-1 rounded-xl border',
              props.performance ? 'px-3 py-3 sm:px-4' : 'px-3.5 py-3',
              CARD_CLASSES[tone],
            )
          : 'space-y-1'
      "
    >
      <h3
        v-if="label !== null && tone !== null"
        tabindex="-1"
        data-programmatic-focus
        :class="
          cn(
            'mb-2 inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold tracking-wider uppercase',
            BADGE_CLASSES[tone],
          )
        "
      >
        {{ label }}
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
                <button
                  v-if="hasMarks(line) && isTappableChord(segment.mark)"
                  type="button"
                  class="relative min-h-lh cursor-pointer appearance-none rounded border-0 bg-transparent p-0 pr-1 text-left font-semibold text-chord transition-colors after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  :class="{
                    'underline decoration-dotted':
                      layout.changed && segment.mark.status === 'asWritten',
                  }"
                  :aria-label="format('chart.showChordDiagram', { chord: segment.mark.text })"
                  aria-haspopup="dialog"
                  :data-chord-status="segment.mark.status"
                  data-chord-button=""
                  data-testid="chart-chord"
                  @click="onChordClick(segment.mark, $event)"
                >
                  {{ segment.mark.text }}
                </button>
                <span
                  v-else-if="hasMarks(line)"
                  class="min-h-lh pr-1"
                  :class="[
                    segment.mark?.status === 'annotation'
                      ? 'italic text-muted-foreground'
                      : 'font-semibold text-chord',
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
