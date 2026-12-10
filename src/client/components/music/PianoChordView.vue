<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import type { PianoDiagram, Unavailable } from '@/music'

/**
 * A basic piano chord view (MUS-06, B1 PLAN.md §7.4): the chord's keys highlighted on a keyboard.
 * The bass is marked with a square as well as colour, so it doesn't rely on colour alone, and
 * markers on black keys use the contrasting colour so they stay visible in light and dark themes.
 */
const props = defineProps<{ diagram: PianoDiagram | Unavailable; chord: string }>()

const WHITE = 12
const HEIGHT = 60
const BLACK_CHROMAS = new Set([1, 3, 6, 8, 10])

const ok = computed(() => (props.diagram.status === 'ok' ? props.diagram : null))

interface DrawnKey {
  readonly midi: number
  readonly x: number
  readonly black: boolean
}

const keys = computed<DrawnKey[]>(() => {
  const diagram = ok.value
  if (diagram === null) return []
  const drawn: DrawnKey[] = []
  let whiteIndex = 0
  for (let midi = diagram.range.low; midi <= diagram.range.high; midi += 1) {
    const black = BLACK_CHROMAS.has(midi % 12)
    if (black) drawn.push({ midi, x: whiteIndex * WHITE - WHITE * 0.3, black })
    else {
      drawn.push({ midi, x: whiteIndex * WHITE, black })
      whiteIndex += 1
    }
  }
  return drawn
})

const width = computed(() => keys.value.filter((key) => !key.black).length * WHITE)

const marked = computed(() => {
  const diagram = ok.value
  if (diagram === null) return []
  return diagram.keys.flatMap((key) => {
    const drawn = keys.value.find((candidate) => candidate.midi === key.midi)
    if (drawn === undefined) return []
    const w = drawn.black ? WHITE * 0.6 : WHITE
    return [
      {
        ...key,
        black: drawn.black,
        size: drawn.black ? 3 : 4,
        cx: drawn.x + w / 2,
        cy: drawn.black ? HEIGHT * 0.45 : HEIGHT * 0.8,
      },
    ]
  })
})

const label = computed(() => {
  const diagram = ok.value
  if (diagram === null) return ''
  const tones = diagram.slashBass === null ? diagram.keys : diagram.keys.slice(1)
  const notes = tones.map((key) => key.name).join(', ')
  const text = format('diagram.piano.label', { chord: props.chord, notes })
  return diagram.slashBass === null
    ? text
    : `${text}. ${format('diagram.piano.bass', { note: diagram.slashBass })}`
})
</script>

<template>
  <figure class="inline-flex max-w-full flex-col items-center gap-1" data-testid="piano-diagram">
    <svg
      v-if="ok !== null"
      role="img"
      :aria-label="label"
      :viewBox="`0 0 ${width} ${HEIGHT}`"
      class="h-auto max-w-full stroke-foreground"
      :width="width * 1.5"
      :height="HEIGHT * 1.5"
    >
      <rect
        v-for="key in keys.filter((k) => !k.black)"
        :key="`white-${key.midi}`"
        :x="key.x"
        y="0"
        :width="WHITE"
        :height="HEIGHT"
        class="fill-background"
        stroke-width="0.75"
        data-testid="piano-key"
      />
      <rect
        v-for="key in keys.filter((k) => k.black)"
        :key="`black-${key.midi}`"
        :x="key.x"
        y="0"
        :width="WHITE * 0.6"
        :height="HEIGHT * 0.6"
        class="fill-foreground"
        stroke-width="0.75"
        data-testid="piano-key"
      />
      <template v-for="key in marked" :key="`mark-${key.midi}`">
        <rect
          v-if="key.role === 'bass'"
          :x="key.cx - key.size"
          :y="key.cy - key.size"
          :width="key.size * 2"
          :height="key.size * 2"
          class="stroke-none"
          :class="key.black ? 'fill-primary-foreground' : 'fill-primary'"
          data-testid="piano-bass"
        />
        <circle
          v-else
          :cx="key.cx"
          :cy="key.cy"
          :r="key.size"
          class="stroke-none"
          :class="key.black ? 'fill-primary-foreground' : 'fill-primary'"
          data-testid="piano-tone"
        />
      </template>
    </svg>
    <p v-if="ok === null" class="text-sm text-muted-foreground" data-testid="diagram-unavailable">
      {{ t('diagram.unavailable') }}
    </p>
  </figure>
</template>
