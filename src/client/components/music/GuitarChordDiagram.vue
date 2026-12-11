<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import type { GuitarDiagram, Unavailable } from '@/music'

/**
 * A guitar chord diagram (MUS-05, B1 PLAN.md §7.4): six strings, five frets, dots, open and muted
 * marks, the base fret and the capo. When no shape exists it says so; it never invents one.
 */
const props = defineProps<{
  diagram: GuitarDiagram | Unavailable
  chord: string
  hideCapoCaption?: boolean
}>()

const STRING_X = [15, 29, 43, 57, 71, 85] as const
const TOP = 24
const ROW = 18
const ROWS = 5
/** Wide enough for "Fret 12" to the right of the high e string. */
const VIEW_WIDTH = 132

const ok = computed(() => (props.diagram.status === 'ok' ? props.diagram : null))

const dots = computed(() => {
  const diagram = ok.value
  if (diagram === null) return []
  return diagram.frets.flatMap((fret, string) =>
    fret > 0
      ? [{ x: STRING_X[string] ?? 0, y: TOP + (fret - diagram.baseFret + 0.5) * ROW, string }]
      : [],
  )
})

const marks = computed(() => {
  const diagram = ok.value
  if (diagram === null) return { open: [], muted: [] }
  const at = (wanted: number) =>
    diagram.frets.flatMap((fret, string) => (fret === wanted ? [STRING_X[string] ?? 0] : []))
  return { open: at(0), muted: at(-1) }
})

const barre = computed(() => {
  const diagram = ok.value
  if (diagram?.barre == null) return null
  const from = STRING_X[diagram.barre.fromString] ?? 0
  const to = STRING_X[diagram.barre.toString] ?? 0
  return {
    x: from - 5,
    width: to - from + 10,
    y: TOP + (diagram.barre.fret - diagram.baseFret) * ROW + 4,
  }
})

const label = computed(() => format('diagram.guitar.label', { chord: props.chord }))

const description = computed(() => {
  const diagram = ok.value
  if (diagram === null) return ''
  const frets = diagram.frets
    .map((fret) => (fret < 0 ? t('diagram.guitar.muted') : String(fret)))
    .join(', ')
  const parts = [format('diagram.guitar.strings', { frets })]
  if (diagram.capo > 0) parts.push(format('diagram.capo', { fret: diagram.capo }))
  return parts.join('. ')
})
</script>

<template>
  <figure class="inline-flex flex-col items-center gap-1" data-testid="guitar-diagram">
    <svg
      v-if="ok !== null"
      role="img"
      :aria-label="label"
      :viewBox="`0 0 ${VIEW_WIDTH} 130`"
      class="h-36 w-32 stroke-foreground"
    >
      <desc>{{ description }}</desc>
      <line
        v-for="x in STRING_X"
        :key="`string-${x}`"
        :x1="x"
        :x2="x"
        :y1="TOP"
        :y2="TOP + ROWS * ROW"
        stroke-width="1"
      />
      <line
        v-for="row in ROWS + 1"
        :key="`fret-${row}`"
        :x1="STRING_X[0]"
        :x2="STRING_X[5]"
        :y1="TOP + (row - 1) * ROW"
        :y2="TOP + (row - 1) * ROW"
        :stroke-width="row === 1 && ok.baseFret === 1 ? 4 : 1"
      />
      <rect
        v-if="barre !== null"
        :x="barre.x"
        :y="barre.y"
        :width="barre.width"
        height="10"
        rx="5"
        class="fill-foreground stroke-none"
        data-testid="guitar-barre"
      />
      <circle
        v-for="dot in dots"
        :key="`dot-${dot.string}`"
        :cx="dot.x"
        :cy="dot.y"
        r="5"
        class="fill-foreground stroke-none"
        data-testid="guitar-dot"
      />
      <circle
        v-for="x in marks.open"
        :key="`open-${x}`"
        :cx="x"
        :cy="TOP - 9"
        r="4"
        fill="none"
        stroke-width="1.5"
        data-testid="guitar-open"
      />
      <g v-for="x in marks.muted" :key="`muted-${x}`" data-testid="guitar-muted" stroke-width="1.5">
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 13" :y2="TOP - 5" />
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 5" :y2="TOP - 13" />
      </g>
      <text
        v-if="ok.baseFret > 1"
        :x="STRING_X[5] + 6"
        :y="TOP + ROW * 0.65"
        class="fill-muted-foreground stroke-none text-[9px]"
        data-testid="guitar-base-fret"
      >
        {{ format('diagram.baseFret', { fret: ok.baseFret }) }}
      </text>
    </svg>
    <figcaption
      v-if="ok !== null && (ok.source === 'custom' || (ok.capo > 0 && !props.hideCapoCaption))"
      class="flex flex-wrap items-center justify-center gap-x-2 text-xs text-muted-foreground"
    >
      <span v-if="ok.source === 'custom'" data-testid="guitar-custom-shape">
        {{ t('diagram.guitar.customShape') }}
      </span>
      <span v-if="ok.capo > 0 && !props.hideCapoCaption" data-testid="guitar-capo">
        {{ format('diagram.capo', { fret: ok.capo }) }}
      </span>
    </figcaption>
    <p v-if="ok === null" class="text-sm text-muted-foreground" data-testid="diagram-unavailable">
      {{ t('diagram.unavailable') }}
    </p>
  </figure>
</template>
