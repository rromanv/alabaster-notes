<script setup lang="ts">
import { Ban } from '@lucide/vue'
import { computed } from 'vue'

import { format, t } from '@/copy'
import { cn } from '@/lib/utils'
import {
  smartCapoOptions,
  type InstrumentId,
  type NotationSystem,
  type SmartCapoOption,
} from '@/music/light'

const props = withDefaults(
  defineProps<{
    modelValue: number
    soundingKey: string | null
    instrument?: InstrumentId
    notation?: NotationSystem
    disabled?: boolean
    ariaLabel?: string
    testIdPrefix?: string
  }>(),
  {
    instrument: 'guitar',
    notation: 'english',
    disabled: false,
    ariaLabel: undefined,
    testIdPrefix: 'capo-picker',
  },
)

const emit = defineEmits<{
  'update:modelValue': [fret: number]
}>()

const options = computed(() =>
  smartCapoOptions({
    soundingKey: props.soundingKey,
    instrument: props.instrument,
    activeCapo: props.modelValue,
    notation: props.notation,
  }),
)

const hasShapeLabels = computed(() => options.value.some((item) => item.shapeKeyDisplay !== null))

function ariaLabelFor(option: SmartCapoOption): string {
  if (option.fret === 0) return t('setlist.entry.capoNone')
  if (option.shapeKeyDisplay !== null) {
    return format('capoPicker.fretWithShape', {
      fret: option.fret,
      shape: option.shapeKeyDisplay,
    })
  }
  return format('setlist.entry.capoFret', { fret: option.fret })
}

function selectFret(fret: number): void {
  if (props.disabled) return
  emit('update:modelValue', fret)
}
</script>

<template>
  <div
    role="group"
    :aria-label="props.ariaLabel ?? t('capoPicker.group')"
    class="flex w-full items-start"
    :data-testid="props.testIdPrefix"
  >
    <button
      v-for="(option, idx) in options"
      :key="option.fret"
      type="button"
      :disabled="props.disabled"
      :aria-pressed="props.modelValue === option.fret ? 'true' : 'false'"
      :aria-label="ariaLabelFor(option)"
      :data-capo-fret="option.fret"
      :data-capo-shape="option.shapeKey ?? ''"
      :data-testid="`${props.testIdPrefix}-fret-${option.fret}`"
      class="group flex min-h-11 min-w-0 flex-1 flex-col items-stretch focus-visible:z-10 focus-visible:outline-none disabled:opacity-45"
      @click="selectFret(option.fret)"
    >
      <span
        :class="
          cn(
            'flex h-10 items-center justify-center border-y border-r border-border text-sm font-semibold tabular-nums transition-colors group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring',
            idx === 0 && 'rounded-l-lg border-l',
            idx === options.length - 1 && 'rounded-r-lg',
            props.modelValue === option.fret
              ? 'border-primary bg-primary text-primary-foreground'
              : 'bg-raised text-foreground group-hover:bg-accent',
          )
        "
      >
        <Ban v-if="option.fret === 0" class="size-4" aria-hidden="true" />
        <span v-else>{{ option.fret }}</span>
      </span>

      <span
        v-if="hasShapeLabels"
        :data-testid="`${props.testIdPrefix}-shape-${option.fret}`"
        :class="
          cn(
            'mt-1 text-center text-xs leading-tight tabular-nums',
            option.shapeKeyDisplay === null
              ? 'invisible'
              : props.modelValue === option.fret
                ? 'font-semibold text-foreground'
                : 'font-medium text-muted-foreground',
          )
        "
        aria-hidden="true"
      >
        {{ option.shapeKeyDisplay !== null ? `(${option.shapeKeyDisplay})` : '(—)' }}
      </span>
    </button>
  </div>
</template>
