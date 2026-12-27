<script setup lang="ts">
import { computed, useSlots, useTemplateRef, watch } from 'vue'

import ChartSectionCard from '@/components/music/ChartSectionCard.vue'
import { format, t } from '@/copy'
import type { PerfFontSize, PerfLineSpacing } from '@/db/library/preferences'
import { notationShortName } from '@/library/notation-options'
import { cn } from '@/lib/utils'
import type { ChartLayout, ChartNotice, DisplayChord } from '@/music'
import { buildSheetRenderBlocks, type SheetPaginationResult } from '@/performance/sheet-paginate'
import { useSheetPagination } from '@/performance/use-sheet-pagination'

/**
 * Two-column (responsive 1-column on narrow phones), non-scrolling paginated sheet reader
 * for Performance Mode. Renders measured sheets with open split-section borders across columns
 * and sheets, bottom pagination dots, and zero vertical scrolling.
 */
const props = defineProps<{
  layout: ChartLayout
  sheetIndex: number
  fontSize: PerfFontSize
  lineSpacing: PerfLineSpacing
  sectionIdPrefix?: string
  interactiveChords?: boolean
  songLang?: string | null
  hasLeadIn?: boolean
}>()

const emit = defineEmits<{
  selectChord: [payload: { readonly mark: DisplayChord; readonly anchor: HTMLElement }]
  'update:sheetIndex': [index: number]
  paginationChange: [
    payload: {
      readonly result: SheetPaginationResult
      readonly columnCount: 1 | 2
      readonly measured: boolean
    },
  ]
}>()

const slots = useSlots()

const viewportRef = useTemplateRef<HTMLElement>('viewportRef')
const probeRef = useTemplateRef<HTMLElement>('probeRef')
const leadInRef = useTemplateRef<HTMLElement>('leadInRef')

const renderBlocks = computed(() => buildSheetRenderBlocks(props.layout.blocks))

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
const showLeadInBlock = computed(
  () => notices.value.length > 0 || props.hasLeadIn || Boolean(slots['lead-in']),
)

const displayKey = computed(
  () =>
    `${props.layout.notation}:${props.layout.capo}:${props.layout.changed ? 1 : 0}:${notices.value.length}:${props.hasLeadIn ? 1 : 0}`,
)

const { columnCount, columnWidthPx, result, measured } = useSheetPagination({
  viewportEl: viewportRef,
  probeEl: probeRef,
  leadInEl: leadInRef,
  hasLeadIn: showLeadInBlock,
  blocks: renderBlocks,
  fontSize: computed(() => props.fontSize),
  lineSpacing: computed(() => props.lineSpacing),
  displayKey,
})

watch(
  [result, columnCount, measured],
  ([nextResult, nextCols, isMeasured]) => {
    emit('paginationChange', { result: nextResult, columnCount: nextCols, measured: isMeasured })
  },
  { immediate: true },
)

const sheetCount = computed(() => Math.max(1, result.value.sheets.length))

const clampedSheetIndex = computed(() =>
  Math.max(0, Math.min(sheetCount.value - 1, props.sheetIndex)),
)

const activeSheet = computed(() => result.value.sheets[clampedSheetIndex.value] ?? null)

const MAX_VISIBLE_DOTS = 7

const visibleDotIndices = computed<readonly number[]>(() => {
  const total = sheetCount.value
  if (total <= MAX_VISIBLE_DOTS) {
    return Array.from({ length: total }, (_, i) => i)
  }
  const half = Math.floor(MAX_VISIBLE_DOTS / 2)
  const start = Math.max(0, Math.min(total - MAX_VISIBLE_DOTS, clampedSheetIndex.value - half))
  return Array.from({ length: MAX_VISIBLE_DOTS }, (_, i) => start + i)
})

function onSelectDot(index: number): void {
  if (index === clampedSheetIndex.value) return
  emit('update:sheetIndex', index)
}
</script>

<template>
  <div
    class="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden"
    data-testid="perf-sheet-pager"
    :data-sheet-columns="String(columnCount)"
    :data-sheet-index="String(clampedSheetIndex)"
    :data-sheet-count="String(sheetCount)"
  >
    <!-- Non-scrolling Sheet Viewport -->
    <div
      ref="viewportRef"
      class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col overflow-hidden"
      data-testid="perf-sheet-viewport"
    >
      <!-- Sheet 1 Lead-In Banners (notices, entry notes, archived/mode alerts) -->
      <div
        v-if="showLeadInBlock && clampedSheetIndex === 0"
        ref="leadInRef"
        class="mb-3 flex shrink-0 flex-col gap-2"
        data-testid="perf-sheet-lead-in"
      >
        <slot name="lead-in" />
        <p
          v-for="(notice, index) in notices"
          :key="`notice-${index}`"
          class="rounded-lg border bg-card px-3 py-2 text-sm text-card-foreground"
          data-testid="chart-notice"
        >
          {{ notice }}
        </p>
      </div>

      <!-- Active Sheet Columns -->
      <article
        v-if="activeSheet !== null"
        :key="`sheet-${clampedSheetIndex}`"
        data-testid="chart"
        data-perf-chart=""
        :class="
          cn(
            'grid min-h-0 flex-1 items-start overflow-hidden text-base leading-relaxed',
            columnCount === 2 ? 'grid-cols-2 gap-4' : 'grid-cols-1',
          )
        "
      >
        <div
          v-for="(column, colIndex) in activeSheet.columns"
          :key="`col-${colIndex}`"
          class="perf-sheet-column flex min-h-0 min-w-0 flex-col"
          :data-sheet-column="String(colIndex)"
          data-testid="perf-sheet-column"
        >
          <ChartSectionCard
            v-for="frag in column"
            :key="`frag-${frag.blockIndex}-${frag.fragmentIndex}`"
            :block="frag.block"
            :block-index="frag.blockIndex"
            :lines="frag.lines"
            :label="frag.label"
            :short-code="frag.shortCode"
            :tone="frag.tone"
            :continues-from-prev="frag.continuesFromPrev"
            :continues-to-next="frag.continuesToNext"
            performance
            :section-id-prefix="props.sectionIdPrefix"
            :interactive-chords="props.interactiveChords"
            :highlight-as-written="highlightAsWritten"
            :song-lang="props.songLang"
            @select-chord="(payload) => emit('selectChord', payload)"
          />
        </div>
      </article>
    </div>

    <!-- Bottom Sheet Pagination Dots -->
    <nav
      :aria-label="t('perform.sheet.pagination')"
      class="flex shrink-0 items-center justify-center overflow-x-auto pt-1"
      data-testid="perf-sheet-dots"
    >
      <button
        v-for="idx in visibleDotIndices"
        :key="`dot-${idx}`"
        type="button"
        class="inline-flex size-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="format('perform.sheet.goTo', { number: idx + 1, total: sheetCount })"
        :aria-current="idx === clampedSheetIndex ? 'page' : undefined"
        :data-sheet-dot="String(idx)"
        data-testid="perf-sheet-dot"
        @click="onSelectDot(idx)"
      >
        <span
          aria-hidden="true"
          :class="
            cn(
              'block rounded-full transition-all',
              idx === clampedSheetIndex
                ? 'size-2 bg-foreground'
                : 'size-1.5 border border-muted-foreground/60 bg-muted-foreground/50 hover:bg-muted-foreground/80',
            )
          "
        />
      </button>
      <span
        v-if="sheetCount > MAX_VISIBLE_DOTS"
        class="ml-1.5 text-xs font-medium text-muted-foreground tabular-nums"
        data-testid="perf-sheet-counter"
      >
        {{ clampedSheetIndex + 1 }} / {{ sheetCount }}
      </span>
    </nav>

    <!-- Hidden single-column probe matching exact rendered column width & stage typography -->
    <div
      ref="probeRef"
      aria-hidden="true"
      inert
      data-perf-chart=""
      class="pointer-events-none invisible absolute top-0 left-0 -z-10 flex flex-col text-base leading-relaxed"
      :style="{ width: `${columnWidthPx}px` }"
    >
      <ChartSectionCard
        v-for="rb in renderBlocks"
        :key="`probe-${rb.blockIndex}`"
        :block="rb.block"
        :block-index="rb.blockIndex"
        :label="rb.label"
        :short-code="rb.shortCode"
        :tone="rb.tone"
        performance
        probe
        :highlight-as-written="highlightAsWritten"
        :song-lang="props.songLang"
      />
    </div>
  </div>
</template>
