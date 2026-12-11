<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import type { BassDiagram, Unavailable } from '@/music'
import { formatKeyLabelInNotation, type NotationSystem } from '@/music/light'

const props = defineProps<{
  diagram: BassDiagram | Unavailable
  chord: string
  notation?: NotationSystem
}>()

const STRING_X = [21, 41, 61, 81] as const
const STRING_NAMES = ['E', 'A', 'D', 'G'] as const
const STRING_WIDTHS = [1.75, 1.5, 1.25, 1] as const
const TOP = 24
const ROW = 17
const ROWS = 5
const VIEW_WIDTH = 132

const ok = computed(() => (props.diagram.status === 'ok' ? props.diagram : null))
const activeNotation = computed<NotationSystem>(() => props.notation ?? 'english')

const formattedBassNote = computed(() =>
  ok.value === null ? '' : formatKeyLabelInNotation(ok.value.bassNote, activeNotation.value),
)

const formattedSlashBass = computed(() =>
  ok.value?.slashBass == null
    ? null
    : formatKeyLabelInNotation(ok.value.slashBass, activeNotation.value),
)

const frettedDots = computed(() => {
  const diagram = ok.value
  if (diagram === null) return []
  return diagram.frets.flatMap((fret, string) =>
    fret > 0
      ? [
          {
            x: STRING_X[string] ?? 0,
            y: TOP + (fret - diagram.baseFret + 0.5) * ROW,
            string,
            isBass: string === diagram.bassString,
          },
        ]
      : [],
  )
})

const openMarks = computed(() => {
  const diagram = ok.value
  if (diagram === null) return []
  return diagram.frets.flatMap((fret, string) =>
    fret === 0 ? [{ x: STRING_X[string] ?? 0, string, isBass: string === diagram.bassString }] : [],
  )
})

const mutedMarks = computed(() => {
  const diagram = ok.value
  if (diagram === null) return []
  return diagram.frets.flatMap((fret, string) => (fret === -1 ? [STRING_X[string] ?? 0] : []))
})

const label = computed(() => format('diagram.bass.label', { chord: props.chord }))

const description = computed(() => {
  const diagram = ok.value
  if (diagram === null) return ''
  const frets = diagram.frets
    .map((fret) => (fret < 0 ? t('diagram.guitar.muted') : String(fret)))
    .join(', ')
  return format('diagram.bass.strings', { note: formattedBassNote.value, frets })
})
</script>

<template>
  <figure class="inline-flex flex-col items-center gap-1" data-testid="bass-diagram">
    <svg
      v-if="ok !== null"
      role="img"
      :aria-label="label"
      :viewBox="`0 0 ${VIEW_WIDTH} 130`"
      class="h-36 w-32 stroke-foreground"
    >
      <desc>{{ description }}</desc>
      <line
        v-for="(x, index) in STRING_X"
        :key="`string-${x}`"
        :x1="x"
        :x2="x"
        :y1="TOP"
        :y2="TOP + ROWS * ROW"
        :stroke-width="STRING_WIDTHS[index]"
      />
      <line
        v-for="row in ROWS + 1"
        :key="`fret-${row}`"
        :x1="STRING_X[0]"
        :x2="STRING_X[3]"
        :y1="TOP + (row - 1) * ROW"
        :y2="TOP + (row - 1) * ROW"
        :stroke-width="row === 1 && ok.baseFret === 1 ? 4 : 1"
      />
      <template v-for="dot in frettedDots" :key="`dot-${dot.string}`">
        <rect
          v-if="dot.isBass"
          :x="dot.x - 5"
          :y="dot.y - 5"
          width="10"
          height="10"
          rx="2"
          class="fill-primary stroke-none"
          data-testid="bass-root"
        />
        <circle
          v-else
          :cx="dot.x"
          :cy="dot.y"
          r="5"
          class="fill-foreground stroke-none"
          data-testid="bass-dot"
        />
      </template>
      <template v-for="mark in openMarks" :key="`open-${mark.string}`">
        <rect
          v-if="mark.isBass"
          :x="mark.x - 4"
          :y="TOP - 13"
          width="8"
          height="8"
          rx="1.5"
          fill="none"
          stroke-width="1.75"
          class="stroke-primary"
          data-testid="bass-root-open"
        />
        <circle
          v-else
          :cx="mark.x"
          :cy="TOP - 9"
          r="4"
          fill="none"
          stroke-width="1.5"
          data-testid="bass-open"
        />
      </template>
      <g v-for="x in mutedMarks" :key="`muted-${x}`" data-testid="bass-muted" stroke-width="1.5">
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 13" :y2="TOP - 5" />
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 5" :y2="TOP - 13" />
      </g>
      <text
        v-if="ok.baseFret > 1"
        :x="STRING_X[3] + 6"
        :y="TOP + ROW * 0.65"
        class="fill-muted-foreground stroke-none text-[9px]"
        data-testid="bass-base-fret"
      >
        {{ format('diagram.baseFret', { fret: ok.baseFret }) }}
      </text>
      <text
        v-for="(name, index) in STRING_NAMES"
        :key="`label-${name}`"
        :x="STRING_X[index]"
        :y="TOP + ROWS * ROW + 15"
        text-anchor="middle"
        aria-hidden="true"
        class="fill-muted-foreground stroke-none text-[9px] font-medium"
        data-testid="bass-string-label"
      >
        {{ name }}
      </text>
    </svg>
    <figcaption
      v-if="ok !== null && formattedSlashBass !== null"
      class="text-xs text-muted-foreground"
      data-testid="bass-slash-note"
    >
      {{ format('diagram.bass.note', { note: formattedSlashBass }) }}
    </figcaption>
    <p v-if="ok === null" class="text-sm text-muted-foreground" data-testid="diagram-unavailable">
      {{ t('diagram.unavailable') }}
    </p>
  </figure>
</template>
