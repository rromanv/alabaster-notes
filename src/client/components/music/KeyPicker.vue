<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { t } from '@/copy'
import { cn } from '@/lib/utils'
import {
  canApplyAccidental,
  canonicalKeyForChroma,
  formatKeyLabelInNotation,
  formatNaturalLetterInNotation,
  NATURAL_LETTERS,
  parseLightKey,
  resolveKeyFromLetterAndAccidental,
  type LightKeyMode,
  type NaturalLetter,
  type NotationSystem,
} from '@/music/light'

const props = withDefaults(
  defineProps<{
    /** Active sounding key (e.g. `A`, `Bb`, `F#m`), or `null` when unset. */
    modelValue: string | null
    /** Optional saved chart key to mark subtly when transposed away. */
    originalKey?: string | null
    /** Explicit mode lock; defaults to the parsed mode of `modelValue` or `originalKey`. */
    mode?: LightKeyMode | null
    /** Allow switching between Major and Minor (useful for keyless setlist entries). */
    allowModeSwitch?: boolean
    notation?: NotationSystem
    disabled?: boolean
    ariaLabel?: string
    testIdPrefix?: string
  }>(),
  {
    originalKey: null,
    mode: null,
    allowModeSwitch: false,
    notation: 'english',
    disabled: false,
    ariaLabel: undefined,
    testIdPrefix: 'key-picker',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const parsedCurrent = computed(() => parseLightKey(props.modelValue))
const parsedOriginal = computed(() => parseLightKey(props.originalKey))

const localMode = ref<LightKeyMode>(
  props.mode ?? parsedCurrent.value?.mode ?? parsedOriginal.value?.mode ?? 'major',
)

watch(
  () => [props.mode, parsedCurrent.value?.mode, parsedOriginal.value?.mode] as const,
  ([explicit, current, original]) => {
    if (explicit !== null) {
      localMode.value = explicit
    } else if (current !== undefined) {
      localMode.value = current
    } else if (original !== undefined) {
      localMode.value = original
    }
  },
)

const effectiveMode = computed<LightKeyMode>(() =>
  props.allowModeSwitch ? localMode.value : (props.mode ?? localMode.value),
)

const activeLetter = computed<NaturalLetter | null>(() => parsedCurrent.value?.letter ?? null)
const activeAccidental = computed(() => parsedCurrent.value?.accidental ?? '')

const canFlat = computed(
  () =>
    !props.disabled && activeLetter.value !== null && canApplyAccidental(activeLetter.value, 'b'),
)

const canSharp = computed(
  () =>
    !props.disabled && activeLetter.value !== null && canApplyAccidental(activeLetter.value, '#'),
)

const flatPreviewLabel = computed(() => {
  if (activeLetter.value === null || !canApplyAccidental(activeLetter.value, 'b')) {
    return t('keyPicker.flat')
  }
  const target = resolveKeyFromLetterAndAccidental(
    activeLetter.value,
    activeAccidental.value === 'b' ? '' : 'b',
    effectiveMode.value,
  )
  return target === null
    ? t('keyPicker.flat')
    : `${t('keyPicker.flat')} (${formatKeyLabelInNotation(target, props.notation)})`
})

const sharpPreviewLabel = computed(() => {
  if (activeLetter.value === null || !canApplyAccidental(activeLetter.value, '#')) {
    return t('keyPicker.sharp')
  }
  const target = resolveKeyFromLetterAndAccidental(
    activeLetter.value,
    activeAccidental.value === '#' ? '' : '#',
    effectiveMode.value,
  )
  return target === null
    ? t('keyPicker.sharp')
    : `${t('keyPicker.sharp')} (${formatKeyLabelInNotation(target, props.notation)})`
})

function isOriginalNatural(letter: NaturalLetter): boolean {
  const orig = parsedOriginal.value
  if (orig === null || orig.accidental !== '' || orig.mode !== effectiveMode.value) return false
  return orig.letter === letter
}

function selectLetter(letter: NaturalLetter): void {
  if (props.disabled) return
  const next = resolveKeyFromLetterAndAccidental(letter, '', effectiveMode.value)
  if (next !== null) emit('update:modelValue', next)
}

function toggleAccidental(acc: 'b' | '#'): void {
  if (props.disabled || activeLetter.value === null) return
  if (!canApplyAccidental(activeLetter.value, acc)) return
  const nextAcc = activeAccidental.value === acc ? '' : acc
  const next = resolveKeyFromLetterAndAccidental(activeLetter.value, nextAcc, effectiveMode.value)
  if (next !== null) emit('update:modelValue', next)
}

function selectMode(nextMode: LightKeyMode): void {
  if (props.disabled || !props.allowModeSwitch) return
  localMode.value = nextMode
  if (parsedCurrent.value !== null) {
    emit('update:modelValue', canonicalKeyForChroma(parsedCurrent.value.chroma, nextMode))
  }
}

function letterButtonLabel(letter: NaturalLetter): string {
  return formatNaturalLetterInNotation(letter, effectiveMode.value, props.notation)
}
</script>

<template>
  <div
    role="group"
    :aria-label="props.ariaLabel ?? t('keyPicker.group')"
    class="flex flex-col gap-1.5"
    :data-testid="props.testIdPrefix"
  >
    <!-- Optional Major / Minor switch for keyless setlist entries -->
    <div
      v-if="props.allowModeSwitch"
      role="group"
      :aria-label="t('keyPicker.mode')"
      class="grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-raised"
    >
      <button
        type="button"
        :disabled="props.disabled"
        :aria-pressed="effectiveMode === 'major' ? 'true' : 'false'"
        :data-testid="`${props.testIdPrefix}-mode-major`"
        :class="
          cn(
            'min-h-10 border-r border-border px-2 text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45',
            effectiveMode === 'major'
              ? 'bg-primary text-primary-foreground'
              : 'text-foreground hover:bg-accent',
          )
        "
        @click="selectMode('major')"
      >
        {{ t('keyPicker.major') }}
      </button>
      <button
        type="button"
        :disabled="props.disabled"
        :aria-pressed="effectiveMode === 'minor' ? 'true' : 'false'"
        :data-testid="`${props.testIdPrefix}-mode-minor`"
        :class="
          cn(
            'min-h-10 px-2 text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45',
            effectiveMode === 'minor'
              ? 'bg-primary text-primary-foreground'
              : 'text-foreground hover:bg-accent',
          )
        "
        @click="selectMode('minor')"
      >
        {{ t('keyPicker.minor') }}
      </button>
    </div>

    <!-- Row 1: 7 natural pitch letters (C D E F G A B) -->
    <div
      class="grid grid-cols-7 overflow-hidden rounded-lg border border-border bg-raised divide-x divide-border"
    >
      <button
        v-for="letter in NATURAL_LETTERS"
        :key="letter"
        type="button"
        :disabled="props.disabled"
        :aria-pressed="activeLetter === letter ? 'true' : 'false'"
        :aria-label="letterButtonLabel(letter)"
        :data-testid="`${props.testIdPrefix}-letter-${letter}`"
        :class="
          cn(
            'relative flex min-h-11 min-w-0 flex-col items-center justify-center px-0.5 text-sm font-semibold transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45',
            props.notation === 'solfege' && 'text-xs',
            activeLetter === letter
              ? 'bg-primary text-primary-foreground'
              : 'text-foreground hover:bg-accent',
          )
        "
        @click="selectLetter(letter)"
      >
        <span class="truncate">{{ letterButtonLabel(letter) }}</span>
        <span
          v-if="isOriginalNatural(letter) && activeLetter !== letter"
          class="absolute bottom-1 size-1 rounded-full bg-primary"
          aria-hidden="true"
        />
      </button>
    </div>

    <!-- Row 2: Flat / Sharp accidental toggles -->
    <div class="grid grid-cols-2 gap-1.5">
      <button
        type="button"
        :disabled="!canFlat"
        :aria-pressed="activeAccidental === 'b' ? 'true' : 'false'"
        :aria-label="flatPreviewLabel"
        :data-testid="`${props.testIdPrefix}-flat`"
        :class="
          cn(
            'flex min-h-11 items-center justify-center rounded-lg border text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40',
            activeAccidental === 'b'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-raised text-foreground hover:bg-accent',
          )
        "
        @click="toggleAccidental('b')"
      >
        <span aria-hidden="true">{{ '♭' }}</span>
      </button>
      <button
        type="button"
        :disabled="!canSharp"
        :aria-pressed="activeAccidental === '#' ? 'true' : 'false'"
        :aria-label="sharpPreviewLabel"
        :data-testid="`${props.testIdPrefix}-sharp`"
        :class="
          cn(
            'flex min-h-11 items-center justify-center rounded-lg border text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40',
            activeAccidental === '#'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-raised text-foreground hover:bg-accent',
          )
        "
        @click="toggleAccidental('#')"
      >
        <span aria-hidden="true">{{ '#' }}</span>
      </button>
    </div>
  </div>
</template>
