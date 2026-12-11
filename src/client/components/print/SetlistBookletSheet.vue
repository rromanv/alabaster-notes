<script setup lang="ts">
import PrintChartSheet from '@/components/print/PrintChartSheet.vue'
import { format, formatCalendarDate, t } from '@/copy'
import {
  formatPrintKeySummary,
  formatPrintTempo,
  type FloorSheetRow,
  type PrintColumns,
  type PrintTextSize,
} from '@/print/layout'
import type { BookletChartPage } from '@/print/prepare'

const props = defineProps<{
  setlistName: string
  date: string | null
  notes: string | null
  runtimeLabel: string | null
  tocRows: readonly FloorSheetRow[]
  chartPages: readonly BookletChartPage[]
  includeToc: boolean
  columns: PrintColumns
  textSize: PrintTextSize
}>()

function rowKeyText(row: FloorSheetRow): string {
  return (
    formatPrintKeySummary(row.effectiveKey, row.effectiveCapo, row.shapeKey) ??
    t('print.meta.emptyCell')
  )
}

function rowTempoText(row: FloorSheetRow): string {
  return formatPrintTempo(row.tempo, row.tempoIsBpm) ?? t('print.meta.emptyCell')
}
</script>

<template>
  <div class="flex flex-col gap-8 print:block" data-testid="setlist-booklet-sheet">
    <section
      v-if="props.includeToc"
      class="flex flex-col gap-4 print:block print:space-y-4"
      data-testid="booklet-toc"
    >
      <header class="flex flex-col gap-1.5 border-b-2 border-foreground pb-3">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 class="text-2xl font-bold tracking-tight text-foreground wrap-anywhere">
            {{ props.setlistName }}
          </h2>
          <p class="shrink-0 text-sm font-semibold text-muted-foreground">
            {{ t('print.booklet.tocTitle') }}
          </p>
        </div>

        <div
          v-if="props.date || props.runtimeLabel"
          class="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground tabular-nums"
        >
          <time v-if="props.date" :datetime="props.date">{{ formatCalendarDate(props.date) }}</time>
          <span v-if="props.date && props.runtimeLabel" aria-hidden="true">{{
            t('print.meta.separator')
          }}</span>
          <span v-if="props.runtimeLabel" data-testid="booklet-runtime">{{
            props.runtimeLabel
          }}</span>
        </div>

        <p
          v-if="props.notes"
          class="mt-1 rounded-md border border-border bg-raised px-3 py-2 text-sm text-foreground whitespace-pre-wrap"
          data-print-badge=""
        >
          {{ props.notes }}
        </p>
      </header>

      <div class="overflow-x-auto print:overflow-visible">
        <table class="w-full border-collapse text-sm">
          <thead>
            <tr
              class="border-b border-foreground text-left text-xs font-semibold text-muted-foreground"
            >
              <th scope="col" class="w-9 py-2 pr-2 tabular-nums">
                {{ t('print.booklet.colNumber') }}
              </th>
              <th scope="col" class="py-2 pr-3">{{ t('print.booklet.colSong') }}</th>
              <th scope="col" class="py-2 pr-3 whitespace-nowrap">
                {{ t('print.booklet.colKey') }}
              </th>
              <th scope="col" class="py-2 pr-3 whitespace-nowrap">
                {{ t('print.booklet.colTempo') }}
              </th>
              <th scope="col" class="py-2 text-right whitespace-nowrap">
                {{ t('print.booklet.colLength') }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            <tr v-for="row in props.tocRows" :key="row.entryId" data-testid="booklet-toc-row">
              <td class="py-2.5 pr-2 align-top font-semibold text-muted-foreground tabular-nums">
                {{ row.position }}
              </td>
              <td class="py-2.5 pr-3 align-top">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="font-semibold text-foreground wrap-anywhere">{{ row.title }}</span>
                  <span
                    v-if="row.arrangementName && row.arrangementName !== row.title"
                    class="text-xs text-muted-foreground"
                  >
                    {{ row.arrangementName }}
                  </span>
                  <span
                    v-if="row.status === 'archived'"
                    class="rounded border border-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
                    data-print-badge=""
                  >
                    {{ t('song.archived') }}
                  </span>
                  <span
                    v-else-if="row.status === 'missing'"
                    class="rounded border border-destructive px-1.5 py-0.5 text-[11px] font-medium text-destructive"
                    data-print-badge=""
                  >
                    {{ t('print.missingBadge') }}
                  </span>
                </div>
                <p v-if="row.cue" class="mt-0.5 text-xs text-muted-foreground whitespace-pre-wrap">
                  {{ row.cue }}
                </p>
              </td>
              <td
                class="py-2.5 pr-3 align-top font-mono text-xs font-semibold whitespace-nowrap text-key-pill-fg tabular-nums"
              >
                {{ rowKeyText(row) }}
              </td>
              <td
                class="py-2.5 pr-3 align-top text-xs whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {{ rowTempoText(row) }}
              </td>
              <td
                class="py-2.5 text-right align-top text-xs whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {{ row.durationLabel ?? t('print.meta.emptyCell') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <PrintChartSheet
      v-for="(page, chartIndex) in props.chartPages"
      :key="page.entryId"
      :title="page.title"
      :alternate-title="page.alternateTitle"
      :credits="page.credits"
      :arrangement-name="page.arrangementName"
      :sounding-key-label="page.soundingKeyDisplay"
      :effective-capo="page.effectiveCapo"
      :shape-key-label="page.shapeKeyDisplay"
      :tempo="page.tempo"
      :tempo-is-bpm="page.tempoIsBpm"
      :time="page.time"
      :duration-label="page.durationLabel"
      :copyright="page.copyright"
      :cue="page.cue"
      :archived="page.status === 'archived'"
      :running-header="
        format('print.booklet.runningHeader', {
          setlist: props.setlistName,
          position: page.position,
          total: page.totalEntries,
        })
      "
      :layout="page.layout"
      :columns="props.columns"
      :text-size="props.textSize"
      :page-break="props.includeToc || chartIndex > 0"
      data-testid="booklet-chart-page"
    />
  </div>
</template>
