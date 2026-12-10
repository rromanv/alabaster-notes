<script setup lang="ts">
import { Mic, MicOff } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t, type CopyKey } from '@/copy/en'
import { DEFAULT_REFERENCE_A4_HZ } from '@/performance/pitch-detector'
import {
  TunerController,
  type TunerControllerOptions,
  type TunerSnapshot,
} from '@/performance/tuner-controller'
import {
  TUNER_PRESET_IDS,
  evaluateTunerReading,
  tunerPresetOf,
  type TunerEvaluation,
  type TunerPresetId,
} from '@/performance/tuner-presets'

const props = defineProps<{
  open: boolean
  preset: TunerPresetId
  returnFocus?: () => HTMLElement | null
  controllerOptions?: TunerControllerOptions
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:preset': [preset: TunerPresetId]
}>()

const PRESET_LABEL_KEYS: Readonly<Record<TunerPresetId, CopyKey>> = {
  chromatic: 'tuner.preset.chromatic',
  guitar: 'tuner.preset.guitar',
  bass: 'tuner.preset.bass',
  ukulele: 'tuner.preset.ukulele',
  violin: 'tuner.preset.violin',
}

const GAUGE_TICKS = [
  { cents: -50, label: '−50', x: 16 },
  { cents: -25, label: '−25', x: 83 },
  { cents: 0, label: '0', x: 150 },
  { cents: 25, label: '+25', x: 217 },
  { cents: 50, label: '+50', x: 284 },
] as const

const PLACEHOLDER_NOTE = '—'

const controller = new TunerController(props.controllerOptions)
const snapshot = ref<TunerSnapshot>(controller.snapshot)
const lockedStringId = ref<string | null>(null)

controller.setBounds(tunerPresetOf(props.preset).bounds)
const unsubscribe = controller.subscribe((next) => {
  snapshot.value = next
})

watch(
  () => props.preset,
  (nextPreset) => {
    lockedStringId.value = null
    controller.setBounds(tunerPresetOf(nextPreset).bounds)
  },
)

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      controller.stop()
      lockedStringId.value = null
    }
  },
)

onBeforeUnmount(() => {
  unsubscribe()
  controller.dispose()
})

const activePreset = computed(() => tunerPresetOf(props.preset))

const evaluation = computed<TunerEvaluation | null>(() => {
  if (snapshot.value.status !== 'listening' || snapshot.value.frequencyHz === null) {
    return null
  }
  return evaluateTunerReading(
    snapshot.value.frequencyHz,
    props.preset,
    lockedStringId.value,
    DEFAULT_REFERENCE_A4_HZ,
  )
})

const isListening = computed(() => snapshot.value.status === 'listening')
const isRequesting = computed(() => snapshot.value.status === 'requesting')

const needleOffsetX = computed(() => {
  const gaugeCents = evaluation.value?.gaugeCents ?? 0
  return (gaugeCents / 50) * 134
})

const directionText = computed(() => {
  const ev = evaluation.value
  if (ev === null) return null
  if (ev.direction === 'in-tune') return t('tuner.inTune')
  return ev.direction === 'flat' ? t('tuner.tuneUp') : t('tuner.tuneDown')
})

const centsText = computed(() => {
  const ev = evaluation.value
  if (ev === null) return null
  if (ev.cents === 0) return t('tuner.centsZero')
  if (ev.cents > 0) return format('tuner.centsPositive', { cents: ev.cents })
  return format('tuner.centsNegative', { cents: Math.abs(ev.cents) })
})

const metricsText = computed(() => {
  const ev = evaluation.value
  if (ev === null) {
    return isListening.value ? t('tuner.listeningHint') : t('tuner.idleHint')
  }
  const hzText = format('tuner.frequencyHz', { hz: ev.frequencyHz.toFixed(1) })
  return centsText.value === null ? hzText : `${hzText} · ${centsText.value}`
})

const errorCopyKey = computed<CopyKey | null>(() => {
  switch (snapshot.value.status) {
    case 'denied':
      return 'tuner.error.denied'
    case 'no-device':
      return 'tuner.error.noDevice'
    case 'unavailable':
      return 'tuner.error.unavailable'
    case 'error':
      return 'tuner.error.generic'
    default:
      return null
  }
})

const stringHintText = computed(() => {
  if (lockedStringId.value !== null) {
    return format('tuner.stringLockedHint', { note: lockedStringId.value })
  }
  return t('tuner.stringAutoHint')
})

function onPresetChange(val: unknown): void {
  if (
    val === 'chromatic' ||
    val === 'guitar' ||
    val === 'bass' ||
    val === 'ukulele' ||
    val === 'violin'
  ) {
    emit('update:preset', val)
  }
}

function toggleLockString(stringId: string): void {
  lockedStringId.value = lockedStringId.value === stringId ? null : stringId
}

function onToggleTuner(): void {
  if (isListening.value || isRequesting.value) {
    controller.stop()
  } else {
    void controller.start()
  }
}

function onCloseAutoFocus(event: Event): void {
  const target = props.returnFocus?.() ?? null
  if (target === null) return
  event.preventDefault()
  target.focus()
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogContent
      class="max-h-[85dvh] overflow-y-auto sm:max-w-md"
      data-testid="tuner-dialog"
      @close-auto-focus="onCloseAutoFocus"
    >
      <DialogHeader>
        <DialogTitle>{{ t('tuner.title') }}</DialogTitle>
        <DialogDescription>{{ t('tuner.description') }}</DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-4">
        <!-- Instrument preset selector -->
        <div class="flex flex-col gap-1.5">
          <span id="tuner-preset-label" class="text-xs font-medium text-muted-foreground">
            {{ t('tuner.presetLabel') }}
          </span>
          <ToggleGroup
            type="single"
            variant="filter"
            :spacing="1"
            :model-value="props.preset"
            aria-labelledby="tuner-preset-label"
            class="flex w-full flex-wrap"
            data-testid="tuner-presets"
            @update:model-value="onPresetChange"
          >
            <ToggleGroupItem
              v-for="id in TUNER_PRESET_IDS"
              :key="id"
              :value="id"
              class="min-h-11 flex-1 basis-[calc(33%-0.25rem)] text-xs sm:basis-auto"
              :data-testid="`tuner-preset-${id}`"
            >
              {{ t(PRESET_LABEL_KEYS[id]) }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <!-- Primary pitch readout & precision SVG cents gauge -->
        <div
          class="flex flex-col items-center gap-3 rounded-xl border bg-card px-4 py-4"
          data-testid="tuner-readout"
        >
          <div
            class="text-5xl leading-none font-bold tracking-tight tabular-nums"
            :class="evaluation?.direction === 'in-tune' ? 'text-primary' : 'text-foreground'"
            data-testid="tuner-note"
          >
            {{ evaluation?.noteLabel ?? PLACEHOLDER_NOTE }}
          </div>

          <div class="flex min-h-6 items-center justify-center">
            <span
              v-if="directionText !== null"
              class="rounded-md px-2.5 py-0.5 text-xs font-semibold"
              :class="
                evaluation?.direction === 'in-tune'
                  ? 'bg-primary text-primary-foreground'
                  : 'border border-border bg-raised text-foreground'
              "
              data-testid="tuner-direction"
            >
              {{ directionText }}
            </span>
          </div>

          <p
            class="text-center text-sm text-muted-foreground tabular-nums"
            data-testid="tuner-metrics"
          >
            {{ metricsText }}
          </p>

          <svg
            viewBox="0 0 300 56"
            class="h-14 w-full text-foreground"
            role="img"
            :aria-label="t('tuner.gaugeLabel')"
            data-testid="tuner-gauge"
          >
            <!-- Scale track -->
            <rect
              x="16"
              y="20"
              width="268"
              height="10"
              rx="5"
              fill="var(--raised)"
              stroke="var(--border)"
              stroke-width="1"
            />
            <!-- Center ±5 cent sweet-spot band -->
            <rect
              x="136.6"
              y="18"
              width="26.8"
              height="14"
              rx="3"
              fill="var(--key-pill)"
              stroke="var(--border)"
              stroke-width="1"
            />
            <line
              x1="150"
              y1="14"
              x2="150"
              y2="34"
              stroke="var(--primary)"
              stroke-width="2"
              stroke-linecap="round"
            />

            <!-- Scale ticks & bound labels -->
            <g v-for="tick in GAUGE_TICKS" :key="tick.cents">
              <line
                :x1="tick.x"
                y1="33"
                :x2="tick.x"
                y2="38"
                stroke="var(--muted-foreground)"
                stroke-width="1.25"
              />
              <text
                :x="tick.x"
                y="51"
                text-anchor="middle"
                fill="var(--muted-foreground)"
                font-size="10"
                class="tabular-nums"
              >
                {{ tick.label }}
              </text>
            </g>

            <!-- Live needle indicator -->
            <g
              v-if="evaluation !== null"
              :transform="`translate(${needleOffsetX}, 0)`"
              class="transition-transform duration-75 motion-reduce:transition-none"
              data-testid="tuner-needle"
            >
              <line
                x1="150"
                y1="10"
                x2="150"
                y2="36"
                :stroke="
                  evaluation.direction === 'in-tune' ? 'var(--primary)' : 'var(--foreground)'
                "
                stroke-width="3"
                stroke-linecap="round"
              />
              <circle
                cx="150"
                cy="25"
                r="5"
                :fill="evaluation.direction === 'in-tune' ? 'var(--primary)' : 'var(--foreground)'"
              />
            </g>
          </svg>
        </div>

        <!-- Instrument string targets (hidden in Chromatic mode) -->
        <div v-if="activePreset.strings.length > 0" class="flex flex-col gap-1.5">
          <span id="tuner-strings-label" class="text-xs font-medium text-muted-foreground">
            {{ t('tuner.stringsLabel') }}
          </span>
          <div
            role="group"
            aria-labelledby="tuner-strings-label"
            class="flex flex-wrap gap-1.5"
            data-testid="tuner-strings"
          >
            <Button
              v-for="str in activePreset.strings"
              :key="str.id"
              type="button"
              :variant="lockedStringId === str.id ? 'default' : 'outline'"
              class="min-h-11 min-w-11 flex-1 px-2 text-xs font-semibold tabular-nums"
              :class="
                lockedStringId !== str.id && evaluation?.targetString?.id === str.id
                  ? 'border-primary bg-raised ring-2 ring-ring/40'
                  : ''
              "
              :aria-pressed="lockedStringId === str.id ? 'true' : 'false'"
              :data-string-id="str.id"
              :data-detected="evaluation?.targetString?.id === str.id ? 'true' : 'false'"
              data-testid="tuner-string-btn"
              @click="toggleLockString(str.id)"
            >
              {{ str.label }}
            </Button>
          </div>
          <p class="text-xs text-muted-foreground" data-testid="tuner-string-hint">
            {{ stringHintText }}
          </p>
        </div>

        <!-- Calm status / permission alerts -->
        <Alert v-if="errorCopyKey !== null" role="status" data-testid="tuner-status-alert">
          <p class="text-sm">{{ t(errorCopyKey) }}</p>
        </Alert>

        <!-- Primary Start / Stop button -->
        <Button
          type="button"
          :variant="isListening ? 'outline' : 'default'"
          class="min-h-11 w-full gap-2"
          :disabled="isRequesting"
          data-testid="tuner-toggle"
          @click="onToggleTuner"
        >
          <MicOff v-if="isListening" class="size-4" aria-hidden="true" />
          <Mic v-else class="size-4" aria-hidden="true" />
          <span>
            {{
              isRequesting ? t('tuner.starting') : isListening ? t('tuner.stop') : t('tuner.start')
            }}
          </span>
        </Button>

        <p class="text-center text-xs text-muted-foreground tabular-nums">
          {{ format('tuner.referencePitch', { hz: DEFAULT_REFERENCE_A4_HZ }) }}
        </p>
      </div>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          data-testid="tuner-close"
          @click="emit('update:open', false)"
        >
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
