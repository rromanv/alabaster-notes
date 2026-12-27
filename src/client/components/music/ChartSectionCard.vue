<script setup lang="ts">
import { computed } from 'vue'

import ChartLyricLine from '@/components/music/ChartLyricLine.vue'
import { t } from '@/copy'
import type { DisplaySection, SectionTone } from '@/library/section-map'
import { cn } from '@/lib/utils'
import type { DisplayChord, LayoutLine } from '@/music'

/**
 * Renders one chart section card (or a fragment of a section split across columns/sheets).
 * Shared by `ChartView` (scroll mode) and `ChartSheetPager` (two-column sheets mode) so chords,
 * lyrics, vocal cues, comments, and WCAG contrast tokens stay identical across layouts.
 */
const props = defineProps<{
  block: DisplaySection<LayoutLine>
  blockIndex: number
  lines?: readonly LayoutLine[]
  label: string | null
  shortCode?: string | null
  tone: SectionTone | null
  performance?: boolean
  sectionIdPrefix?: string
  interactiveChords?: boolean
  highlightAsWritten?: boolean
  songLang?: string | null
  /** True when this fragment continues a section from the previous column or sheet (open top). */
  continuesFromPrev?: boolean
  /** True when this fragment continues into the next column or sheet (open bottom). */
  continuesToNext?: boolean
  /** Internal flag used by the hidden sheet-measurement probe to tag line elements 1:1. */
  probe?: boolean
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
  chorus: 'border-section-chorus-border bg-section-chorus-bg text-section-chorus-fg',
  bridge: 'border-section-bridge-border bg-section-bridge-bg text-section-bridge-fg',
  verse: 'border-border bg-section-verse-bg text-section-verse-fg',
  muted: 'border-border bg-raised text-muted-foreground',
}

const COMMENT_CLASSES = {
  plain: 'text-muted-foreground',
  italic: 'italic text-muted-foreground',
  box: 'inline-block rounded border px-2 text-muted-foreground',
  highlight: 'inline-block rounded bg-accent px-2 text-accent-foreground',
} as const

const renderedLines = computed(() => props.lines ?? props.block.lines)
const isCard = computed(
  () => props.block.setup !== true && props.label !== null && props.tone !== null,
)
const showHeader = computed(() => isCard.value && !props.continuesFromPrev)

const cardBorderClasses = computed(() => {
  if (!isCard.value) return ''
  const fromPrev = props.continuesFromPrev
  const toNext = props.continuesToNext
  if (fromPrev && toNext) {
    return 'rounded-none border-x border-y-0 py-2'
  }
  if (fromPrev) {
    return 'rounded-b-xl rounded-t-none border-x border-b border-t-0 pt-2 pb-3'
  }
  if (toNext) {
    return 'rounded-t-xl rounded-b-none border-x border-t border-b-0 pt-3 pb-2'
  }
  return 'rounded-xl border py-3'
})
</script>

<template>
  <aside
    v-if="props.block.setup === true"
    :lang="props.songLang || undefined"
    :aria-label="t('chart.setupBanner')"
    class="space-y-1 rounded-xl border border-border bg-raised px-3.5 py-2.5 text-sm"
    :data-probe-block="props.probe ? props.blockIndex : undefined"
    :data-testid="props.probe ? undefined : 'chart-setup-banner'"
  >
    <p
      :data-probe-header="props.probe ? '' : undefined"
      class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
    >
      {{ t('chart.setupBanner') }}
    </p>
    <template v-for="(line, lineIndex) in renderedLines" :key="`setup-${lineIndex}`">
      <p
        v-if="line.kind === 'comment'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        :class="COMMENT_CLASSES[line.style]"
      >
        {{ line.text }}
      </p>
      <div v-else-if="props.probe" :data-probe-line="lineIndex" class="h-0" aria-hidden="true" />
    </template>
  </aside>

  <section
    v-else
    :id="
      !props.probe && showHeader && props.sectionIdPrefix
        ? `${props.sectionIdPrefix}-${props.blockIndex}`
        : undefined
    "
    :lang="props.songLang || undefined"
    :data-probe-block="props.probe ? props.blockIndex : undefined"
    :data-block-index="isCard ? props.blockIndex : undefined"
    :data-section="props.block.kind ?? undefined"
    :data-recalled="props.block.recalled === true ? 'true' : undefined"
    :data-continues-from-prev="props.continuesFromPrev === true ? 'true' : undefined"
    :data-continues-to-next="props.continuesToNext === true ? 'true' : undefined"
    :data-testid="!props.probe && isCard ? 'chart-section-card' : undefined"
    :class="
      isCard && props.tone !== null
        ? cn(
            'scroll-mt-[calc(1rem+env(safe-area-inset-top))] space-y-1',
            cardBorderClasses,
            props.performance ? 'px-3 sm:px-4' : 'px-3.5',
            props.block.kind === 'harmony' ? 'border-border bg-raised' : CARD_CLASSES[props.tone],
          )
        : 'space-y-1'
    "
  >
    <div
      v-if="showHeader && props.tone !== null && props.label !== null && props.shortCode"
      :data-probe-header="props.probe ? '' : undefined"
      class="mb-2 flex items-center gap-2"
    >
      <span
        aria-hidden="true"
        :class="
          cn(
            'inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full border px-1.5 text-[10px] font-bold tracking-tight',
            props.block.kind === 'harmony'
              ? 'border-border bg-card text-muted-foreground'
              : BADGE_CLASSES[props.tone],
          )
        "
      >
        {{ props.shortCode }}
      </span>
      <h3
        :tabindex="props.probe ? undefined : -1"
        :data-programmatic-focus="props.probe ? undefined : ''"
        class="text-xs font-semibold tracking-wider text-foreground uppercase"
      >
        {{ props.label }}
      </h3>
    </div>
    <h3
      v-else-if="showHeader && props.tone !== null && props.label !== null"
      :data-probe-header="props.probe ? '' : undefined"
      :tabindex="props.probe ? undefined : -1"
      :data-programmatic-focus="props.probe ? undefined : ''"
      :class="
        cn(
          'mb-2 inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold tracking-wider uppercase',
          props.block.kind === 'harmony'
            ? 'bg-card text-muted-foreground'
            : BADGE_CLASSES[props.tone],
        )
      "
    >
      {{ props.label }}
    </h3>

    <template v-for="(line, lineIndex) in renderedLines" :key="`line-${lineIndex}`">
      <ChartLyricLine
        v-if="line.kind === 'lyrics'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        :items="line.items"
        :interactive-chords="props.probe ? false : props.interactiveChords"
        :highlight-as-written="props.highlightAsWritten"
        :probe="props.probe"
        @select-chord="(payload) => emit('selectChord', payload)"
      />
      <aside
        v-else-if="line.kind === 'vocalCue'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        class="my-1.5 space-y-1 rounded-lg border border-border bg-raised px-3 py-2"
        :data-testid="props.probe ? undefined : 'chart-vocal-cue'"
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
            :interactive-chords="props.probe ? false : props.interactiveChords"
            :highlight-as-written="props.highlightAsWritten"
            :probe="props.probe"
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
            :data-testid="props.probe ? undefined : 'chart-unreadable'"
            >{{ cueLine.text }}</pre>
          <div v-else-if="cueLine.kind === 'spacer'" class="h-3" aria-hidden="true" />
        </template>
      </aside>
      <p
        v-else-if="line.kind === 'comment'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        :class="COMMENT_CLASSES[line.style]"
      >
        {{ line.text }}
      </p>
      <p
        v-else-if="line.kind === 'chorusRecall'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        class="font-semibold text-muted-foreground"
      >
        {{ line.label ?? t('chart.chorusRecall') }}
      </p>
      <pre
        v-else-if="line.kind === 'literal'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        class="overflow-x-auto font-mono text-sm whitespace-pre"
        >{{ line.text }}</pre>
      <pre
        v-else-if="line.kind === 'unreadable'"
        :data-probe-line="props.probe ? lineIndex : undefined"
        class="whitespace-pre-wrap font-sans text-muted-foreground"
        :data-testid="props.probe ? undefined : 'chart-unreadable'"
        >{{ line.text }}</pre>
      <div
        v-else
        :data-probe-line="props.probe ? lineIndex : undefined"
        class="h-4"
        aria-hidden="true"
      />
    </template>
  </section>
</template>
