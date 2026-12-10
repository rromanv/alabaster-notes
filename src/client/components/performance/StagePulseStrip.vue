<script setup lang="ts">
import { AudioLines, Play, RotateCcw, Square, Timer, Volume2, VolumeX, X } from '@lucide/vue'
import { computed, ref, watch } from 'vue'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy/en'
import {
  DEFAULT_BPM,
  MAX_BPM,
  MIN_BPM,
  STAGE_TIME_SIGNATURES,
  stepAccentOf,
  type TimeSignature,
} from '@/music/light'
import type { MetronomeAudioStatus, MetronomeBeatEvent } from '@/performance/metronome'

const props = defineProps<{
  bpm: number
  timeSignature: TimeSignature
  hasChartTempo: boolean
  isOverridden: boolean
  running: boolean
  clickEnabled: boolean
  audioStatus: MetronomeAudioStatus
  currentBeat: MetronomeBeatEvent | null
  timingOpen: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:timingOpen': [open: boolean]
  togglePulse: []
  startCountIn: []
  toggleClick: []
  retryAudio: []
  adjustBpm: [delta: number]
  selectMeter: [sig: TimeSignature]
  resetTiming: []
  openTuner: []
}>()

const BPM_STEP_BUTTONS = [
  { delta: -5, label: '−5' },
  { delta: -1, label: '−1' },
] as const
const BPM_INC_BUTTONS = [
  { delta: 1, label: '+1' },
  { delta: 5, label: '+5' },
] as const

const fallbackDismissed = ref(false)

watch([() => props.clickEnabled, () => props.audioStatus], ([clickOn, status]) => {
  if (!clickOn || status === 'ready' || status === 'idle') {
    fallbackDismissed.value = false
  }
})

const showAudioFallback = computed(
  () =>
    props.clickEnabled &&
    (props.audioStatus === 'silent-fallback' || props.audioStatus === 'unavailable') &&
    !fallbackDismissed.value,
)

const stepIndices = computed(() =>
  Array.from({ length: props.timeSignature.stepsPerBar }, (_, i) => i),
)

const isCountInActive = computed(
  () => props.running && props.currentBeat !== null && props.currentBeat.isCountIn,
)

const sourceCaption = computed(() => {
  if (props.isOverridden) return t('perform.timing.sourceSession')
  if (props.hasChartTempo) return t('perform.timing.sourceChart')
  return format('perform.timing.sourceDefault', { bpm: DEFAULT_BPM })
})

function pipClass(stepIndex: number): string {
  const active = props.running && props.currentBeat?.stepIndex === stepIndex
  if (!active) return 'h-1.5 border border-muted-foreground bg-background'
  const accent = stepAccentOf(props.timeSignature, stepIndex)
  if (accent === 'downbeat') return 'h-full bg-primary'
  if (accent === 'secondary') return 'h-3/4 bg-bridge-text'
  return 'h-[55%] bg-chord'
}

function onMeterChange(value: unknown): void {
  if (typeof value !== 'string') return
  const found = STAGE_TIME_SIGNATURES.find((sig) => sig.label === value)
  if (found !== undefined) emit('selectMeter', found)
}
</script>

<template>
  <section
    :aria-label="t('perform.timing.region')"
    :inert="props.disabled"
    class="shrink-0 border-b bg-card/70 pt-1 pr-[max(0.5rem,env(safe-area-inset-right))] pb-1.5 pl-[max(0.5rem,env(safe-area-inset-left))] sm:py-1 sm:pr-[max(0.75rem,env(safe-area-inset-right))] sm:pl-[max(0.75rem,env(safe-area-inset-left))] [@media(max-height:480px)]:py-0.5"
    data-testid="perf-timing-strip"
  >
    <div
      class="flex flex-wrap items-center justify-between gap-x-1 gap-y-1.5 sm:flex-nowrap sm:gap-1.5"
    >
      <!-- Left controls: Start/Stop pulse + Tempo/Meter popover trigger -->
      <div class="order-1 flex shrink-0 items-center gap-1">
        <Button
          type="button"
          :variant="props.running ? 'default' : 'outline'"
          size="icon"
          class="size-11"
          :disabled="props.disabled"
          :aria-pressed="props.running ? 'true' : 'false'"
          :aria-label="
            props.running ? t('perform.timing.stopPulse') : t('perform.timing.startPulse')
          "
          data-testid="perf-pulse-toggle"
          @click="emit('togglePulse')"
        >
          <Square v-if="props.running" class="size-4" aria-hidden="true" />
          <Play v-else class="size-4" aria-hidden="true" />
        </Button>

        <Popover
          :open="props.timingOpen"
          :modal="false"
          @update:open="(val) => emit('update:timingOpen', val)"
        >
          <PopoverTrigger as-child>
            <Button
              type="button"
              variant="outline"
              class="min-h-11 min-w-11 px-2.5 text-xs font-semibold tabular-nums"
              :disabled="props.disabled"
              :aria-label="
                format('perform.timing.openTempo', {
                  bpm: props.bpm,
                  meter: props.timeSignature.label,
                })
              "
              data-testid="perf-timing-trigger"
            >
              {{
                format('perform.timing.tempoMeter', {
                  bpm: props.bpm,
                  meter: props.timeSignature.label,
                })
              }}
            </Button>
          </PopoverTrigger>

          <PopoverContent
            align="start"
            data-timing-popover
            data-testid="perf-timing-popover"
            class="flex flex-col gap-4"
          >
            <div class="flex items-center justify-between gap-2">
              <p class="text-sm font-semibold tracking-tight">
                {{ t('perform.timing.tempoTitle') }}
              </p>
              <Button
                v-if="props.isOverridden"
                type="button"
                variant="ghost"
                class="min-h-11 gap-1.5 px-2.5 text-xs"
                :disabled="props.disabled"
                data-testid="perf-timing-reset"
                @click="emit('resetTiming')"
              >
                <RotateCcw class="size-3.5" aria-hidden="true" />
                <span>{{ t('perform.timing.resetToChart') }}</span>
              </Button>
            </div>

            <div class="flex flex-col gap-2">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('perform.timing.tempoLabel') }}
              </span>
              <div class="flex items-center justify-between gap-1">
                <Button
                  v-for="item in BPM_STEP_BUTTONS"
                  :key="item.delta"
                  type="button"
                  variant="outline"
                  class="size-11 px-0 text-xs font-medium tabular-nums"
                  :disabled="props.disabled || props.bpm <= MIN_BPM"
                  :aria-label="
                    format('perform.timing.decreaseBpmBy', { step: Math.abs(item.delta) })
                  "
                  :data-testid="`perf-bpm-${item.delta}`"
                  @click="emit('adjustBpm', item.delta)"
                >
                  {{ item.label }}
                </Button>
                <span
                  class="min-w-16 text-center text-sm font-semibold tabular-nums"
                  data-testid="perf-timing-bpm-value"
                >
                  {{ format('perform.tempoBpm', { bpm: props.bpm }) }}
                </span>
                <Button
                  v-for="item in BPM_INC_BUTTONS"
                  :key="item.delta"
                  type="button"
                  variant="outline"
                  class="size-11 px-0 text-xs font-medium tabular-nums"
                  :disabled="props.disabled || props.bpm >= MAX_BPM"
                  :aria-label="format('perform.timing.increaseBpmBy', { step: item.delta })"
                  :data-testid="`perf-bpm-+${item.delta}`"
                  @click="emit('adjustBpm', item.delta)"
                >
                  {{ item.label }}
                </Button>
              </div>
            </div>

            <div class="flex flex-col gap-2">
              <span id="perf-meter-label" class="text-xs font-medium text-muted-foreground">
                {{ t('perform.timing.meterLabel') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :spacing="1"
                :disabled="props.disabled"
                :model-value="props.timeSignature.label"
                aria-labelledby="perf-meter-label"
                class="flex w-full flex-wrap"
                data-testid="perf-meter-group"
                @update:model-value="onMeterChange"
              >
                <ToggleGroupItem
                  v-for="sig in STAGE_TIME_SIGNATURES"
                  :key="sig.label"
                  :value="sig.label"
                  class="min-h-11 min-w-12 flex-1 tabular-nums"
                  :data-testid="`perf-meter-${sig.label.replace('/', '-')}`"
                >
                  {{ sig.label }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div class="flex flex-col gap-1 text-xs text-muted-foreground">
              <p data-testid="perf-timing-source">{{ sourceCaption }}</p>
              <p v-if="props.clickEnabled" data-testid="perf-timing-silent-hint">
                {{ t('perform.timing.silentSwitchHint') }}
              </p>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <!-- Visual BPM pulse track (full-width second row on < sm, inline flex-1 on sm:+) -->
      <div
        class="relative order-3 flex h-6 w-full items-end rounded-md bg-raised py-1 sm:order-2 sm:min-w-16 sm:flex-1"
        :class="props.timeSignature.stepsPerBar > 6 ? 'gap-0.5 px-1' : 'gap-1.5 px-1.5'"
        aria-hidden="true"
        data-testid="perf-pulse-track"
      >
        <span
          v-for="idx in stepIndices"
          :key="idx"
          :class="[
            'flex-1 rounded-sm transition-colors duration-75 motion-reduce:transition-none',
            pipClass(idx),
          ]"
          :data-active="props.running && props.currentBeat?.stepIndex === idx ? 'true' : 'false'"
          :data-accent="stepAccentOf(props.timeSignature, idx)"
          :data-count-in="isCountInActive ? 'true' : 'false'"
          data-testid="perf-beat-pip"
        />

        <div
          v-if="isCountInActive && props.currentBeat !== null"
          class="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span
            class="rounded border border-border bg-background px-2 py-0.5 text-xs leading-none font-semibold text-foreground tabular-nums"
            data-testid="perf-count-in-badge"
          >
            {{
              format('perform.timing.countInProgress', {
                beat: props.currentBeat.countInStep ?? 1,
                total: props.currentBeat.stepsPerBar,
              })
            }}
          </span>
        </div>
      </div>

      <!-- Right controls: 1-bar count-in, audible click toggle, offline tuner -->
      <div class="order-2 flex shrink-0 items-center gap-1 sm:order-3">
        <Button
          type="button"
          :variant="isCountInActive ? 'secondary' : 'outline'"
          size="icon"
          class="size-11"
          :disabled="props.disabled"
          :aria-label="t('perform.timing.countIn')"
          data-testid="perf-count-in"
          @click="emit('startCountIn')"
        >
          <Timer class="size-4" aria-hidden="true" />
        </Button>

        <Button
          type="button"
          :variant="props.clickEnabled ? 'secondary' : 'outline'"
          size="icon"
          class="size-11"
          :disabled="props.disabled"
          :aria-pressed="props.clickEnabled ? 'true' : 'false'"
          :aria-label="
            props.clickEnabled ? t('perform.timing.clickOn') : t('perform.timing.clickOff')
          "
          data-testid="perf-click-toggle"
          @click="emit('toggleClick')"
        >
          <Volume2 v-if="props.clickEnabled" class="size-4" aria-hidden="true" />
          <VolumeX v-else class="size-4" aria-hidden="true" />
        </Button>

        <Button
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="props.disabled"
          :aria-label="t('perform.timing.openTuner')"
          data-testid="perf-open-tuner"
          @click="emit('openTuner')"
        >
          <AudioLines class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>

    <!-- Calm non-blocking silent fallback status -->
    <div
      v-if="showAudioFallback"
      role="status"
      class="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1 text-xs text-foreground"
      data-testid="perf-audio-fallback"
    >
      <p class="min-w-0 flex-1">
        {{
          props.audioStatus === 'unavailable'
            ? t('perform.timing.audioUnavailable')
            : t('perform.timing.audioFallback')
        }}
      </p>
      <div class="flex shrink-0 items-center gap-1">
        <Button
          v-if="props.audioStatus === 'silent-fallback'"
          type="button"
          variant="outline"
          class="min-h-11 px-3 text-xs"
          :disabled="props.disabled"
          data-testid="perf-audio-retry"
          @click="emit('retryAudio')"
        >
          {{ t('perform.timing.retrySound') }}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11"
          :aria-label="t('perform.dismissNotice')"
          data-testid="perf-audio-dismiss"
          @click="fallbackDismissed = true"
        >
          <X class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  </section>
</template>
