<script setup lang="ts">
import { computed } from 'vue'

import ChartLyricLine from '@/components/music/ChartLyricLine.vue'
import { format, t } from '@/copy'
import { notationShortName } from '@/library/notation-options'
import {
  expandDisplaySections,
  sectionHeading,
  sectionTone,
  type SectionTone,
} from '@/library/section-map'
import { cn } from '@/lib/utils'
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
    <template
      v-for="{ block, blockIndex, label, tone } in renderedBlocks"
      :key="`block-${blockIndex}`"
    >
      <aside
        v-if="block.setup === true"
        :lang="props.songLang || undefined"
        :aria-label="t('chart.setupBanner')"
        class="space-y-1 rounded-xl border border-border bg-raised px-3.5 py-2.5 text-sm"
        data-testid="chart-setup-banner"
      >
        <p class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {{ t('chart.setupBanner') }}
        </p>
        <template v-for="(line, lineIndex) in block.lines" :key="`setup-${lineIndex}`">
          <p v-if="line.kind === 'comment'" :class="COMMENT_CLASSES[line.style]">
            {{ line.text }}
          </p>
        </template>
      </aside>
      <section
        v-else
        :id="
          label !== null && props.sectionIdPrefix
            ? `${props.sectionIdPrefix}-${blockIndex}`
            : undefined
        "
        :lang="props.songLang || undefined"
        :data-block-index="label !== null ? blockIndex : undefined"
        :data-section="block.kind ?? undefined"
        :data-recalled="block.recalled === true ? 'true' : undefined"
        :data-testid="label !== null ? 'chart-section-card' : undefined"
        :class="
          label !== null && tone !== null
            ? cn(
                'scroll-mt-[calc(1rem+env(safe-area-inset-top))] space-y-1 rounded-xl border',
                props.performance ? 'px-3 py-3 sm:px-4' : 'px-3.5 py-3',
                block.kind === 'harmony' ? 'border-border bg-raised' : CARD_CLASSES[tone],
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
              block.kind === 'harmony' ? 'bg-card text-muted-foreground' : BADGE_CLASSES[tone],
            )
          "
        >
          {{ label }}
        </h3>
        <template v-for="(line, lineIndex) in block.lines" :key="`line-${lineIndex}`">
          <ChartLyricLine
            v-if="line.kind === 'lyrics'"
            :items="line.items"
            :interactive-chords="props.interactiveChords"
            :highlight-as-written="highlightAsWritten"
            @select-chord="(payload) => emit('selectChord', payload)"
          />
          <aside
            v-else-if="line.kind === 'vocalCue'"
            class="my-1.5 space-y-1 rounded-lg border border-border bg-raised px-3 py-2"
            data-testid="chart-vocal-cue"
          >
            <p
              class="inline-flex items-center rounded-md bg-card px-2 py-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ line.label ?? t('section.harmony') }}
            </p>
            <template v-for="(cueLine, cueIndex) in line.lines" :key="`cue-${cueIndex}`">
              <ChartLyricLine
                v-if="cueLine.kind === 'lyrics'"
                :items="cueLine.items"
                :interactive-chords="props.interactiveChords"
                :highlight-as-written="highlightAsWritten"
                @select-chord="(payload) => emit('selectChord', payload)"
              />
              <p v-else-if="cueLine.kind === 'comment'" :class="COMMENT_CLASSES[cueLine.style]">
                {{ cueLine.text }}
              </p>
              <p
                v-else-if="cueLine.kind === 'chorusRecall'"
                class="font-semibold text-muted-foreground"
              >
                {{ cueLine.label ?? t('chart.chorusRecall') }}
              </p>
              <pre
                v-else-if="cueLine.kind === 'literal'"
                class="overflow-x-auto font-mono text-sm whitespace-pre"
                >{{ cueLine.text }}</pre>
              <pre
                v-else-if="cueLine.kind === 'unreadable'"
                class="whitespace-pre-wrap font-sans text-muted-foreground"
                data-testid="chart-unreadable"
                >{{ cueLine.text }}</pre>
              <div v-else-if="cueLine.kind === 'spacer'" class="h-3" aria-hidden="true" />
            </template>
          </aside>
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
    </template>
  </article>
</template>
