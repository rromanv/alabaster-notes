<script setup lang="ts">
import { computed } from 'vue'

import ChartView from '@/components/music/ChartView.vue'
import { t } from '@/copy/en'
import { expandDisplaySections } from '@/library/section-map'
import type { ChartLayout, LayoutBlock } from '@/music'
import {
  buildTwoColumnSpreads,
  formatPrintKeySummary,
  formatPrintTempo,
  type PrintColumns,
  type PrintTextSize,
} from '@/print/layout'

const props = defineProps<{
  title: string
  alternateTitle: string | null
  credits: string | null
  arrangementName: string | null
  soundingKeyLabel: string | null
  effectiveCapo: number
  shapeKeyLabel: string | null
  tempo: string | null
  tempoIsBpm: boolean
  time: string | null
  durationLabel: string | null
  copyright: string | null
  cue?: string | null
  archived?: boolean
  runningHeader?: string | null
  layout: ChartLayout
  columns: PrintColumns
  textSize: PrintTextSize
  pageBreak?: boolean
}>()

const keySummary = computed(() =>
  formatPrintKeySummary(props.soundingKeyLabel, props.effectiveCapo, props.shapeKeyLabel),
)

const metaItems = computed(() => {
  const items: string[] = []
  const tempoText = formatPrintTempo(props.tempo, props.tempoIsBpm)
  if (tempoText !== null) items.push(tempoText)
  if (props.time !== null) items.push(props.time)
  if (props.durationLabel !== null) items.push(props.durationLabel)
  return items
})

function sliceLayout(blocks: readonly LayoutBlock[]): ChartLayout {
  return {
    ...props.layout,
    blocks,
    notices: [],
  }
}

const twoColumnSpreads = computed(() => {
  if (props.columns !== 2) return []
  const expanded = expandDisplaySections(props.layout.blocks)
  return buildTwoColumnSpreads(expanded, {
    textSize: props.textSize,
    hasAlternateTitle: Boolean(props.alternateTitle),
    hasCue: Boolean(props.cue),
    hasCopyright: Boolean(props.copyright),
  }).map((spread) => ({
    leftLayout: sliceLayout(spread.left),
    rightLayout: sliceLayout(spread.right),
  }))
})
</script>

<template>
  <article
    :class="[
      'flex flex-col gap-3 print:block print:space-y-2.5',
      props.pageBreak ? 'print-page-break' : '',
    ]"
    data-testid="print-chart-sheet"
  >
    <header class="flex flex-col gap-1.5 border-b border-border pb-2.5 print:gap-1 print:pb-2">
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div class="flex min-w-0 flex-wrap items-baseline gap-2">
          <h2 class="text-xl font-bold tracking-tight text-foreground wrap-anywhere">
            {{ props.title }}
          </h2>
          <span
            v-if="props.archived"
            class="rounded border border-border px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
            data-print-badge=""
          >
            {{ t('song.archived') }}
          </span>
        </div>
        <p
          v-if="props.runningHeader"
          class="shrink-0 text-xs font-medium text-muted-foreground tabular-nums"
          data-testid="booklet-running-header"
        >
          {{ props.runningHeader }}
        </p>
      </div>

      <p v-if="props.alternateTitle" class="text-sm text-muted-foreground wrap-anywhere">
        {{ props.alternateTitle }}
      </p>

      <div
        v-if="props.credits || props.arrangementName"
        class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground"
      >
        <span v-if="props.credits" class="wrap-anywhere">{{ props.credits }}</span>
        <span v-if="props.credits && props.arrangementName" aria-hidden="true">{{
          t('print.meta.separator')
        }}</span>
        <span v-if="props.arrangementName" class="font-medium text-foreground">{{
          props.arrangementName
        }}</span>
      </div>

      <div
        v-if="keySummary !== null || metaItems.length > 0"
        class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
      >
        <span
          v-if="keySummary !== null"
          class="rounded border border-border bg-key-pill px-2 py-0.5 font-mono font-semibold text-key-pill-fg tabular-nums"
          data-print-badge=""
          data-testid="print-chart-key"
        >
          {{ keySummary }}
        </span>
        <template v-for="(item, index) in metaItems" :key="`meta-${index}`">
          <span
            v-if="index > 0 || keySummary !== null"
            class="text-muted-foreground"
            aria-hidden="true"
          >
            {{ t('print.meta.separator') }}
          </span>
          <span class="font-medium text-muted-foreground tabular-nums">{{ item }}</span>
        </template>
      </div>

      <p
        v-if="props.cue"
        class="mt-1 rounded-md border border-border bg-raised px-2.5 py-1.5 text-xs text-foreground whitespace-pre-wrap"
        data-print-badge=""
        data-testid="print-chart-cue"
      >
        {{ props.cue }}
      </p>
    </header>

    <div
      :data-print-columns="String(props.columns)"
      :data-print-size="props.textSize"
      data-print-chart=""
    >
      <div
        v-if="props.columns === 2 && twoColumnSpreads.length > 0"
        class="flex flex-col gap-3 print:block"
        data-testid="print-chart-spreads"
      >
        <div
          v-for="(spread, spreadIndex) in twoColumnSpreads"
          :key="`spread-${spreadIndex}`"
          :class="[
            'print-chart-spread',
            spreadIndex > 0
              ? 'print-page-break border-t border-dashed border-border pt-3 print:border-t-0 print:pt-0'
              : '',
          ]"
          data-testid="print-chart-spread"
        >
          <div class="print-chart-col" data-testid="print-chart-col-left">
            <ChartView :layout="spread.leftLayout" :interactive-chords="false" />
          </div>
          <div class="print-chart-col" data-testid="print-chart-col-right">
            <ChartView
              v-if="spread.rightLayout.blocks.length > 0"
              :layout="spread.rightLayout"
              :interactive-chords="false"
            />
          </div>
        </div>
      </div>
      <ChartView v-else :layout="props.layout" :interactive-chords="false" />
    </div>

    <footer
      v-if="props.copyright"
      class="border-t border-border pt-2 text-xs text-muted-foreground wrap-anywhere"
      data-testid="print-chart-copyright"
    >
      {{ props.copyright }}
    </footer>
  </article>
</template>
