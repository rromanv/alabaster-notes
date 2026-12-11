<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import type { UkuleleDiagram, Unavailable } from '@/music'

const props = defineProps<{
  diagram: UkuleleDiagram | Unavailable
  chord: string
  hideCapoCaption?: boolean
}>()

const STRING_X = [21, 41, 61, 81] as const
const STRING_NAMES = ['G', 'C', 'E', 'A'] as const
const TOP = 24
const ROW = 17
const ROWS = 5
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
    y: TOP + (diagram.barre.fret - diagram.baseFret) * ROW + (ROW - 10) / 2,
  }
})

const label = computed(() => format('diagram.ukulele.label', { chord: props.chord }))

const description = computed(() => {
  const diagram = ok.value
  if (diagram === null) return ''
  const frets = diagram.frets
    .map((fret) => (fret < 0 ? t('diagram.guitar.muted') : String(fret)))
    .join(', ')
  const parts = [format('diagram.ukulele.strings', { frets })]
  if (diagram.capo > 0) parts.push(format('diagram.capo', { fret: diagram.capo }))
  return parts.join('. ')
})
</script>

<template>
  <figure class="inline-flex flex-col items-center gap-1" data-testid="ukulele-diagram">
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
        :x2="STRING_X[3]"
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
        data-testid="ukulele-barre"
      />
      <circle
        v-for="dot in dots"
        :key="`dot-${dot.string}`"
        :cx="dot.x"
        :cy="dot.y"
        r="5"
        class="fill-foreground stroke-none"
        data-testid="ukulele-dot"
      />
      <circle
        v-for="x in marks.open"
        :key="`open-${x}`"
        :cx="x"
        :cy="TOP - 9"
        r="4"
        fill="none"
        stroke-width="1.5"
        data-testid="ukulele-open"
      />
      <g
        v-for="x in marks.muted"
        :key="`muted-${x}`"
        data-testid="ukulele-muted"
        stroke-width="1.5"
      >
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 13" :y2="TOP - 5" />
        <line :x1="x - 4" :x2="x + 4" :y1="TOP - 5" :y2="TOP - 13" />
      </g>
      <text
        v-if="ok.baseFret > 1"
        :x="STRING_X[3] + 6"
        :y="TOP + ROW * 0.65"
        class="fill-muted-foreground stroke-none text-[9px]"
        data-testid="ukulele-base-fret"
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
        data-testid="ukulele-string-label"
      >
        {{ name }}
      </text>
    </svg>
    <figcaption
      v-if="ok !== null && ok.capo > 0 && !props.hideCapoCaption"
      class="text-xs text-muted-foreground"
      data-testid="ukulele-capo"
    >
      {{ format('diagram.capo', { fret: ok.capo }) }}
    </figcaption>
    <p v-if="ok === null" class="text-sm text-muted-foreground" data-testid="diagram-unavailable">
      {{ t('diagram.unavailable') }}
    </p>
  </figure>
</template>
