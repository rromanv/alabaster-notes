<script setup lang="ts">
import { computed } from 'vue'

import ChartSectionCard from '@/components/music/ChartSectionCard.vue'
import { format, t } from '@/copy'
import { notationShortName } from '@/library/notation-options'
import { expandDisplaySections, sectionHeading, sectionTone } from '@/library/section-map'
import type { ChartLayout, ChartNotice, DisplayChord } from '@/music'

/**
 * Renders a `ChartLayout` (B1 PLAN.md §5, E0-08, E1 §3.1, E4 §3.4) and nothing else: no controls,
 * no storage. Named/typed sections (including standard `{comment: Verse 1}` headings and expanded
 * `{chorus}` recalls) render as unified full-border tinted cards; pre-lyric `{comment}` notes
 * render as a calm setup banner; `{soh}…{eoh}` vocal cues render as top-level cards or nested
 * callouts. Keeps `@/music` strictly type-only so light screens never bundle the parser/Tonal.
 */
const props = defineProps<{
  layout: ChartLayout
  performance?: boolean
  sectionIdPrefix?: string
  interactiveChords?: boolean
  songLang?: string | null
}>()

const emit = defineEmits<{
  selectChord: [payload: { readonly mark: DisplayChord; readonly anchor: HTMLElement }]
}>()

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

const highlightAsWritten = computed(
  () => props.layout.changed || props.layout.notation !== 'english',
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
    case 'notationNeedsKey':
      return format('chart.notationNeedsKey', {
        notation: notationShortName(props.layout.notation),
      })
    case 'notationUnsupportedQuality':
      return t('chart.notationUnsupportedQuality')
  }
}

const notices = computed(() => props.layout.notices.map(noticeText))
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
    <ChartSectionCard
      v-for="{ block, blockIndex, label, tone } in renderedBlocks"
      :key="`block-${blockIndex}`"
      :block="block"
      :block-index="blockIndex"
      :label="label"
      :tone="tone"
      :performance="props.performance"
      :section-id-prefix="props.sectionIdPrefix"
      :interactive-chords="props.interactiveChords"
      :highlight-as-written="highlightAsWritten"
      :song-lang="props.songLang"
      @select-chord="(payload) => emit('selectChord', payload)"
    />
  </article>
</template>
