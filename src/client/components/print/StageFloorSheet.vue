<script setup lang="ts">
import { format, formatCalendarDate, t } from '@/copy'
import {
  formatPrintKeySummary,
  formatPrintTempo,
  type FloorSheetPage,
  type FloorSheetRow,
} from '@/print/layout'

const props = defineProps<{
  pages: readonly FloorSheetPage[]
  date: string | null
  runtimeLabel: string | null
  showTiming: boolean
  showCues: boolean
}>()

function rowKeySummary(row: FloorSheetRow): string | null {
  return formatPrintKeySummary(row.effectiveKey, row.effectiveCapo, row.shapeKey)
}

function rowTimingParts(row: FloorSheetRow): readonly string[] {
  const parts: string[] = []
  const tempoText = formatPrintTempo(row.tempo, row.tempoIsBpm)
  if (tempoText !== null) parts.push(tempoText)
  if (row.time !== null) parts.push(row.time)
  if (row.durationLabel !== null) parts.push(row.durationLabel)
  return parts
}

function titleClampClass(tier: FloorSheetPage['tier']): string {
  if (tier === 'sm') return 'line-clamp-1'
  if (tier === 'md') return 'line-clamp-2'
  return ''
}
</script>

<template>
  <div class="flex flex-col gap-6 print:block" data-testid="stage-floor-sheet">
    <section
      v-for="(page, pageIndex) in props.pages"
      :key="`${page.setName}-${page.pageInSet}`"
      :class="['flex flex-col print:block', pageIndex > 0 ? 'print-page-break' : '']"
      :data-floor-tier="page.tier"
      data-testid="floor-sheet-page"
    >
      <header class="flex flex-col gap-1 border-b-2 border-foreground pb-2.5">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 class="text-2xl font-bold tracking-tight text-foreground wrap-anywhere">
            {{ page.setName }}
          </h2>
          <div
            v-if="props.date || props.runtimeLabel || page.totalPagesInSet > 1"
            class="flex flex-wrap items-center gap-x-2 text-sm font-medium text-muted-foreground tabular-nums"
          >
            <time v-if="props.date" :datetime="props.date">{{
              formatCalendarDate(props.date)
            }}</time>
            <span v-if="props.date && props.runtimeLabel" aria-hidden="true">{{
              t('print.meta.separator')
            }}</span>
            <span v-if="props.runtimeLabel">{{ props.runtimeLabel }}</span>
            <span
              v-if="(props.date || props.runtimeLabel) && page.totalPagesInSet > 1"
              aria-hidden="true"
            >
              {{ t('print.meta.separator') }}
            </span>
            <span v-if="page.totalPagesInSet > 1" data-testid="floor-sheet-page-counter">
              {{
                format('print.floor.pageOf', {
                  page: page.pageInSet,
                  total: page.totalPagesInSet,
                })
              }}
            </span>
          </div>
        </div>

        <p
          v-if="page.setNotes"
          class="line-clamp-2 text-sm text-muted-foreground whitespace-pre-wrap"
          data-testid="floor-sheet-notes"
        >
          {{ page.setNotes }}
        </p>
      </header>

      <ol class="divide-y divide-border">
        <li
          v-for="row in page.rows"
          :key="row.entryId"
          class="print-floor-row flex items-baseline justify-between gap-3"
          data-testid="floor-sheet-row"
        >
          <div class="flex min-w-0 flex-1 items-baseline gap-3">
            <span
              class="print-floor-number min-w-[2.2ch] shrink-0 text-right font-bold text-muted-foreground tabular-nums"
            >
              {{ row.position }}
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-2">
                <span
                  :class="[
                    'print-floor-title font-bold tracking-tight text-foreground wrap-anywhere',
                    titleClampClass(page.tier),
                  ]"
                >
                  {{ row.title }}
                </span>
                <span
                  v-if="row.status === 'archived'"
                  class="rounded border border-border px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
                  data-print-badge=""
                >
                  {{ t('song.archived') }}
                </span>
                <span
                  v-else-if="row.status === 'missing'"
                  class="rounded border border-destructive px-1.5 py-0.5 text-xs font-medium text-destructive"
                  data-print-badge=""
                >
                  {{ t('print.missingBadge') }}
                </span>
              </div>
              <p
                v-if="props.showCues && row.cue"
                class="print-floor-cue mt-0.5 line-clamp-1 text-muted-foreground"
                data-testid="floor-sheet-cue"
              >
                {{ row.cue }}
              </p>
            </div>
          </div>

          <div class="flex shrink-0 flex-col items-end gap-0.5 text-right">
            <span
              v-if="rowKeySummary(row) !== null"
              class="print-floor-key rounded border border-border bg-key-pill px-2 py-0.5 font-mono font-bold text-key-pill-fg tabular-nums"
              data-print-badge=""
              data-testid="floor-sheet-key"
            >
              {{ rowKeySummary(row) }}
            </span>
            <span
              v-if="props.showTiming && rowTimingParts(row).length > 0"
              class="print-floor-meta text-muted-foreground tabular-nums"
              data-testid="floor-sheet-timing"
            >
              {{ rowTimingParts(row).join(` ${t('print.meta.separator')} `) }}
            </span>
          </div>
        </li>
      </ol>
    </section>
  </div>
</template>
