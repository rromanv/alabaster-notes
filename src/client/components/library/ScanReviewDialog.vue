<script setup lang="ts">
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Highlighter,
  Trash2,
  ZoomIn,
  ZoomOut,
} from '@lucide/vue'
import { computed, ref, shallowRef, watch } from 'vue'

import SegmentRecovery from '@/components/library/SegmentRecovery.vue'
import ChartView from '@/components/music/ChartView.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t, type CopyKey } from '@/copy'
import { chartProblems, type ChartProblem } from '@/editor/source/lint'
import type { ScanQueueItem, UncertainToken, UncertaintyReason } from '@/import/ocr/types'
import { layoutChart, parseChart, type ChartLayout } from '@/music'

const props = defineProps<{
  open: boolean
  item: ScanQueueItem | null
  batchIndex: number
  batchTotal: number
  busy: boolean
  accepting: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update-text': [id: string, text: string]
  'select-part': [index: number]
  'discard-part': []
  accept: [id: string]
  discard: [id: string]
  navigate: [delta: -1 | 1]
}>()

type MobilePane = 'both' | 'original' | 'chart'

const mobilePane = ref<MobilePane>('both')
const currentPage = ref(1)
const zoomed = ref(false)
const showHighlights = ref(true)
const chartPreview = ref(false)
const layout = shallowRef<ChartLayout | null>(null)

const REASON_KEYS: Record<UncertaintyReason, CopyKey> = {
  slashChord: 'import.scan.reason.slashChord',
  accidental: 'import.scan.reason.accidental',
  handwrittenMark: 'import.scan.reason.handwrittenMark',
  lowConfidence: 'import.scan.reason.lowConfidence',
  ambiguousChord: 'import.scan.reason.ambiguousChord',
}

const activeText = computed(() => {
  if (props.item === null) return ''
  const review = props.item.review
  return review.remaining[review.current]?.text ?? ''
})

const totalPages = computed(() => Math.max(1, props.item?.previewPages.length ?? 1))

const currentPreview = computed(() => {
  if (props.item === null || props.item.previewPages.length === 0) return null
  return (
    props.item.previewPages.find((page) => page.pageNumber === currentPage.value) ??
    props.item.previewPages[0] ??
    null
  )
})

const pageHighlights = computed<readonly UncertainToken[]>(() => {
  if (props.item === null || !showHighlights.value) return []
  const pageNum = currentPreview.value?.pageNumber ?? 1
  return props.item.uncertainTokens.filter((token) => token.page === pageNum)
})

const sourceBadgeKey = computed<CopyKey | null>(() => {
  const kind = props.item?.sourceKind
  if (kind === 'pdf-text') return 'import.scan.source.pdfText'
  if (kind === 'ocr') return 'import.scan.source.image'
  if (kind === 'mixed') return 'import.scan.source.mixed'
  if (kind === 'ai') return 'import.scan.source.ai'
  return null
})

const isSmartScanResult = computed(
  () => props.item?.sourceKind === 'ai' || props.item?.sourceKind === 'mixed',
)

const parserWarnings = computed<readonly ChartProblem[]>(() => {
  if (!isSmartScanResult.value || activeText.value.trim() === '') return []
  return chartProblems(parseChart(activeText.value))
})

watch(
  () => props.item?.id,
  () => {
    currentPage.value = 1
    zoomed.value = false
    chartPreview.value = false
  },
)

watch(
  () => props.item?.review,
  (review) => {
    if (review && review.added !== null) {
      chartPreview.value = false
      if (mobilePane.value === 'original') mobilePane.value = 'chart'
    }
  },
)

watch(
  [chartPreview, activeText],
  () => {
    layout.value = chartPreview.value ? layoutChart(parseChart(activeText.value), {}) : null
  },
  { immediate: true },
)

function onMobilePaneChange(value: unknown): void {
  if (value === 'both' || value === 'original' || value === 'chart') {
    mobilePane.value = value
  }
}

function onTextInput(value: string | number): void {
  if (props.item === null) return
  emit('update-text', props.item.id, String(value))
}

function formatFlagLine(token: UncertainToken): string {
  return format('import.scan.review.flagLine', {
    line: token.line,
    token: token.token,
    reason: t(REASON_KEYS[token.reason]),
  })
}

function rectX(token: UncertainToken): number {
  return Math.round(token.normalizedBbox.x0 * 1000)
}
function rectY(token: UncertainToken): number {
  return Math.round(token.normalizedBbox.y0 * 1000)
}
function rectW(token: UncertainToken): number {
  return Math.max(8, Math.round((token.normalizedBbox.x1 - token.normalizedBbox.x0) * 1000))
}
function rectH(token: UncertainToken): number {
  return Math.max(8, Math.round((token.normalizedBbox.y1 - token.normalizedBbox.y0) * 1000))
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="flex max-h-[90dvh] w-[calc(100vw-2rem)] flex-col gap-4 overflow-y-auto p-4 sm:max-w-5xl sm:p-6"
      data-testid="scan-review-dialog"
    >
      <DialogHeader class="shrink-0 gap-1.5 pr-8 text-left">
        <div class="flex flex-wrap items-center gap-2">
          <DialogTitle class="min-w-0 truncate text-lg font-semibold">
            {{ item?.name ?? '' }}
          </DialogTitle>
          <Badge
            v-if="sourceBadgeKey !== null"
            variant="secondary"
            class="shrink-0 whitespace-nowrap"
          >
            {{ t(sourceBadgeKey) }}
          </Badge>
          <div
            v-if="batchTotal > 1"
            class="ml-auto flex items-center gap-1.5"
            data-testid="scan-review-batch-nav"
          >
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="min-h-11"
              :disabled="busy || batchIndex <= 0"
              :aria-label="t('import.scan.review.prevItem')"
              @click="emit('navigate', -1)"
            >
              <ChevronLeft class="size-4" aria-hidden="true" />
            </Button>
            <span class="px-1 text-xs tabular-nums text-muted-foreground">
              {{
                format('import.scan.review.batchPosition', {
                  current: batchIndex + 1,
                  total: batchTotal,
                })
              }}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="min-h-11"
              :disabled="busy || batchIndex >= batchTotal - 1"
              :aria-label="t('import.scan.review.nextItem')"
              @click="emit('navigate', 1)"
            >
              <ChevronRight class="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <DialogDescription class="text-sm text-muted-foreground">
          {{ t('import.scan.review.description') }}
          <span
            v-if="item?.sourceKind === 'ai'"
            class="mt-1 block"
            data-testid="scan-review-ai-reminder"
            >{{ t('import.scan.review.aiReminder') }}</span
          >
          <span v-if="item?.kind === 'pdf'" class="mt-1 block">{{
            t('import.scan.pdfWarning')
          }}</span>
        </DialogDescription>
      </DialogHeader>

      <!-- Mobile pane switcher: toggles CSS visibility so typed edits and scroll never unmount. -->
      <div class="shrink-0 md:hidden">
        <ToggleGroup
          type="single"
          variant="filter"
          :spacing="1"
          :model-value="mobilePane"
          :aria-label="t('import.scan.review.viewModeLabel')"
          class="grid w-full grid-cols-3"
          data-testid="scan-review-mobile-pane"
          @update:model-value="onMobilePaneChange"
        >
          <ToggleGroupItem
            value="both"
            class="min-h-11 min-w-0 px-2 text-center text-xs leading-tight whitespace-normal"
          >
            {{ t('import.scan.review.pane.both') }}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="original"
            class="min-h-11 min-w-0 px-2 text-center text-xs leading-tight whitespace-normal"
          >
            {{ t('import.scan.review.pane.original') }}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="chart"
            class="min-h-11 min-w-0 px-2 text-center text-xs leading-tight whitespace-normal"
          >
            {{ t('import.scan.review.pane.chart') }}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div
        v-if="item !== null"
        class="grid min-h-80 flex-1 grid-cols-1 gap-4 overflow-y-auto md:grid-cols-2"
      >
        <!-- Left pane: Temporary original scan / rendered PDF page -->
        <div
          :class="[
            'min-h-80 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3',
            mobilePane === 'chart' ? 'hidden md:flex' : 'flex',
          ]"
          data-testid="scan-review-original-pane"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div v-if="totalPages > 1" class="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="min-h-11"
                :disabled="currentPage <= 1"
                :aria-label="t('import.scan.review.prevPage')"
                @click="currentPage -= 1"
              >
                <ChevronLeft class="size-4" aria-hidden="true" />
              </Button>
              <span class="px-1 text-xs tabular-nums text-muted-foreground">
                {{
                  format('import.scan.review.pagePosition', {
                    current: currentPage,
                    total: totalPages,
                  })
                }}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="min-h-11"
                :disabled="currentPage >= totalPages"
                :aria-label="t('import.scan.review.nextPage')"
                @click="currentPage += 1"
              >
                <ChevronRight class="size-4" aria-hidden="true" />
              </Button>
            </div>
            <div class="ml-auto flex flex-wrap items-center gap-2">
              <label
                v-if="item.uncertainTokens.length > 0"
                class="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs text-muted-foreground"
              >
                <Checkbox v-model="showHighlights" />
                <Highlighter class="size-3.5" aria-hidden="true" />
                <span>{{ t('import.scan.review.showHighlights') }}</span>
              </label>
              <Button
                v-if="currentPreview !== null"
                type="button"
                variant="outline"
                class="min-h-11"
                @click="zoomed = !zoomed"
              >
                <ZoomOut v-if="zoomed" class="size-4" aria-hidden="true" />
                <ZoomIn v-else class="size-4" aria-hidden="true" />
                <span>{{
                  zoomed ? t('import.scan.review.fitView') : t('import.scan.review.zoomIn')
                }}</span>
              </Button>
            </div>
          </div>

          <div
            class="min-h-48 flex-1 overflow-auto rounded-md border border-border bg-background p-2"
          >
            <div
              v-if="currentPreview !== null"
              :class="['relative mx-auto', zoomed ? 'w-[150%] max-w-none' : 'w-full']"
            >
              <img
                :src="currentPreview.url"
                :alt="
                  format('import.scan.review.previewAlt', {
                    name: item.name,
                    page: currentPreview.pageNumber,
                  })
                "
                class="block h-auto w-full rounded"
                data-testid="scan-review-image"
              />
              <svg
                v-if="pageHighlights.length > 0"
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
                aria-hidden="true"
                class="pointer-events-none absolute inset-0 size-full"
                data-testid="scan-review-highlights"
              >
                <rect
                  v-for="(token, idx) in pageHighlights"
                  :key="`${token.line}-${idx}`"
                  :x="rectX(token)"
                  :y="rectY(token)"
                  :width="rectW(token)"
                  :height="rectH(token)"
                  rx="4"
                  class="fill-amber-500/20 stroke-amber-600 stroke-[4] dark:stroke-amber-400"
                />
              </svg>
            </div>
            <p v-else class="p-4 text-sm text-muted-foreground">
              {{ t('import.scan.review.noPreview') }}
            </p>
          </div>
          <p class="text-xs text-muted-foreground">{{ t('import.scan.review.tempNote') }}</p>
        </div>

        <!-- Right pane: Editable ChordPro text, live chart preview, and Lines to check -->
        <div
          :class="[
            'min-h-80 flex-col gap-3 overflow-y-auto',
            mobilePane === 'original' ? 'hidden md:flex' : 'flex',
          ]"
          data-testid="scan-review-chart-pane"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium">{{ t('import.chartText') }}</span>
            <Button
              type="button"
              variant="outline"
              class="min-h-11"
              data-testid="scan-review-toggle-preview"
              @click="chartPreview = !chartPreview"
            >
              <FileText v-if="chartPreview" class="size-4" aria-hidden="true" />
              <Eye v-else class="size-4" aria-hidden="true" />
              <span>{{
                chartPreview
                  ? t('import.scan.review.editText')
                  : t('import.scan.review.previewChart')
              }}</span>
            </Button>
          </div>

          <SegmentRecovery
            :review="item.review"
            :retrying="accepting"
            :disabled="busy"
            data-testid="scan-recovery"
            @select="emit('select-part', $event)"
            @discard="emit('discard-part')"
          />
          <Textarea
            :model-value="activeText"
            :readonly="busy"
            rows="12"
            :aria-label="t('import.chartText')"
            :class="[
              'min-h-56 flex-1 resize-none font-mono text-sm md:min-h-32',
              chartPreview ? 'hidden' : 'block',
            ]"
            data-testid="scan-review-textarea"
            @update:model-value="onTextInput"
          />

          <div
            v-if="chartPreview && layout !== null"
            class="min-h-56 flex-1 overflow-auto rounded-md border border-border bg-background p-4 md:min-h-0"
            data-testid="scan-review-chart-preview"
          >
            <ChartView :layout="layout" />
          </div>

          <div
            v-if="item.uncertainTokens.length > 0"
            class="max-h-36 shrink-0 overflow-y-auto rounded-lg border border-border bg-muted/30 p-3"
            data-testid="scan-review-flags"
          >
            <p class="text-xs font-semibold text-foreground">{{ t('import.problems') }}</p>
            <ul class="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li v-for="(token, idx) in item.uncertainTokens" :key="`${token.line}-${idx}`">
                {{ formatFlagLine(token) }}
              </li>
            </ul>
          </div>

          <div
            v-if="parserWarnings.length > 0"
            class="max-h-36 shrink-0 overflow-y-auto rounded-lg border border-border bg-muted/30 p-3"
            data-testid="scan-review-parser-warnings"
          >
            <p class="text-xs font-semibold text-foreground">
              {{ t('import.scan.review.parserWarningsHeading') }}
            </p>
            <ul class="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li v-for="(problem, idx) in parserWarnings" :key="`${problem.code}-${idx}`">
                {{
                  problem.line !== null
                    ? format('import.scan.review.parserLine', {
                        line: problem.line + 1,
                        message: problem.message,
                      })
                    : problem.message
                }}
              </li>
            </ul>
          </div>
        </div>
      </div>

      <DialogFooter class="shrink-0 flex-wrap gap-2 border-t border-border pt-3 sm:justify-between">
        <Button
          v-if="item !== null"
          type="button"
          variant="outline"
          class="min-h-11 text-destructive hover:text-destructive"
          :disabled="busy"
          data-testid="scan-review-discard"
          @click="emit('discard', item.id)"
        >
          <Trash2 class="size-4" aria-hidden="true" />
          <span>{{ t('import.scan.review.discardScan') }}</span>
        </Button>
        <div class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            class="min-h-11"
            @click="emit('update:open', false)"
          >
            {{ t('import.scan.review.close') }}
          </Button>
          <Button
            v-if="item !== null"
            type="button"
            class="min-h-11"
            :disabled="busy || (item.review.remaining.length === 1 && activeText.trim() === '')"
            data-testid="scan-review-accept"
            @click="emit('accept', item.id)"
          >
            {{
              item.review.remaining.length > 1
                ? t('import.review.retry')
                : t('import.scan.review.acceptToList')
            }}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
