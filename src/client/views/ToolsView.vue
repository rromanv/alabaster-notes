<script setup lang="ts">
import { AudioLines, Play, RotateCcw, Square, Timer, Volume2, VolumeX, X } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'

import TunerPanel from '@/components/performance/TunerPanel.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, formatNumber, t } from '@/copy'
import { usePreference } from '@/library/use-preference'
import {
  DEFAULT_BPM,
  DEFAULT_TIME_SIGNATURE,
  MAX_BPM,
  MIN_BPM,
  STAGE_TIME_SIGNATURES,
  clampBpm,
  stepAccentOf,
  type StepAccent,
} from '@/music/light'
import {
  StageMetronome,
  type MetronomeSnapshot,
  type StageMetronomeOptions,
} from '@/performance/metronome'
import type { TunerControllerOptions } from '@/performance/tuner-controller'
import type { TunerPresetId } from '@/performance/tuner-presets'

const props = defineProps<{
  metronomeOptions?: StageMetronomeOptions
  tunerControllerOptions?: TunerControllerOptions
}>()

type ActiveTool = 'metronome' | 'tuner'

const BPM_DELTAS = [-5, -1, 1, 5] as const

const meterLabelId = useId()

const activeTool = ref<ActiveTool>('metronome')
const tunerPresetPref = usePreference('perf.tunerPreset')

const metronome = new StageMetronome(props.metronomeOptions)
const metronomeState = ref<MetronomeSnapshot>(metronome.snapshot)
const unsubscribeMetronome = metronome.subscribe((next) => {
  metronomeState.value = next
})

const fallbackDismissed = ref(false)

watch(
  () => metronomeState.value.audioStatus,
  (next) => {
    if (next === 'silent-fallback' || next === 'unavailable') {
      fallbackDismissed.value = false
    } else {
      fallbackDismissed.value = true
    }
  },
)

watch(activeTool, (next, prev) => {
  if (next === 'tuner') {
    metronome.stop()
    metronome.resetAudioContext()
  } else if (prev === 'tuner') {
    // Clear iOS play-and-record routing after microphone use before click audio resumes.
    metronome.resetAudioContext()
  }
})

onBeforeUnmount(() => {
  unsubscribeMetronome()
  metronome.dispose()
})

const isDefaultTiming = computed(
  () =>
    metronomeState.value.bpm === DEFAULT_BPM &&
    metronomeState.value.timeSignature.label === DEFAULT_TIME_SIGNATURE.label,
)

const steps = computed(() => {
  const sig = metronomeState.value.timeSignature
  const activeStep = metronomeState.value.running
    ? (metronomeState.value.currentBeat?.stepIndex ?? -1)
    : -1
  return Array.from({ length: sig.stepsPerBar }, (_, index) => ({
    index,
    accent: stepAccentOf(sig, index),
    active: index === activeStep,
  }))
})

const countInLabel = computed(() => {
  const beat = metronomeState.value.currentBeat
  if (!metronomeState.value.running || beat === null || !beat.isCountIn) return null
  return format('perform.timing.countInProgress', {
    beat: beat.countInStep ?? 1,
    total: beat.stepsPerBar,
  })
})

const showFallbackNotice = computed(
  () =>
    !fallbackDismissed.value &&
    (metronomeState.value.audioStatus === 'silent-fallback' ||
      metronomeState.value.audioStatus === 'unavailable'),
)

const fallbackMessage = computed(() =>
  metronomeState.value.audioStatus === 'unavailable'
    ? t('perform.timing.audioUnavailable')
    : t('perform.timing.audioFallback'),
)

function pipClass(accent: StepAccent, active: boolean): string {
  if (!active) {
    return 'h-2 border border-muted-foreground bg-background'
  }
  if (accent === 'downbeat') return 'h-full bg-primary'
  if (accent === 'secondary') return 'h-3/4 bg-bridge-text'
  return 'h-[55%] bg-chord'
}

function deltaLabel(delta: number): string {
  return delta < 0 ? `−${Math.abs(delta)}` : `+${delta}`
}

function onToolChange(val: unknown): void {
  if (val === 'metronome' || val === 'tuner') {
    activeTool.value = val
  }
}

function onAdjustBpm(delta: number): void {
  metronome.setBpm(clampBpm(metronomeState.value.bpm + delta))
}

function onMeterChange(val: unknown): void {
  if (typeof val !== 'string') return
  const match = STAGE_TIME_SIGNATURES.find((sig) => sig.label === val)
  if (match !== undefined) {
    metronome.setTimeSignature(match)
  }
}

function onResetTiming(): void {
  metronome.setBpm(DEFAULT_BPM)
  metronome.setTimeSignature(DEFAULT_TIME_SIGNATURE)
}

function onTogglePulse(): void {
  metronome.toggle()
}

function onStartCountIn(): void {
  metronome.startCountIn()
}

function onToggleClick(): void {
  metronome.setClickEnabled(!metronomeState.value.clickEnabled)
}

function onRetryAudio(): void {
  fallbackDismissed.value = false
  metronome.retryAudio()
}

function onTunerPresetChange(preset: TunerPresetId): void {
  void tunerPresetPref.set(preset)
}
</script>

<template>
  <section
    aria-labelledby="tools-heading"
    class="mx-auto flex max-w-xl flex-col gap-4"
    data-testid="tools-view"
  >
    <div class="flex flex-col gap-1">
      <h1 id="tools-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
        {{ t('nav.tools') }}
      </h1>
      <p class="text-sm text-muted-foreground">
        {{ t('tools.subtitle') }}
      </p>
    </div>

    <!-- Segmented tool switcher -->
    <ToggleGroup
      type="single"
      variant="filter"
      :spacing="1"
      :model-value="activeTool"
      :aria-label="t('tools.modeLabel')"
      class="flex w-full"
      data-testid="tools-switcher"
      @update:model-value="onToolChange"
    >
      <ToggleGroupItem
        value="metronome"
        class="min-h-11 flex-1 gap-2"
        data-testid="tools-tab-metronome"
      >
        <Timer class="size-4 shrink-0" aria-hidden="true" />
        <span>{{ t('tools.tab.metronome') }}</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="tuner" class="min-h-11 flex-1 gap-2" data-testid="tools-tab-tuner">
        <AudioLines class="size-4 shrink-0" aria-hidden="true" />
        <span>{{ t('tools.tab.tuner') }}</span>
      </ToggleGroupItem>
    </ToggleGroup>

    <!-- Standalone Metronome -->
    <div
      v-show="activeTool === 'metronome'"
      class="flex flex-col gap-4 rounded-xl border bg-card p-4"
      data-testid="tools-metronome-panel"
    >
      <p class="text-sm text-muted-foreground">
        {{ t('tools.metronome.description') }}
      </p>

      <!-- Hero tempo & meter readout -->
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-baseline gap-2.5">
          <span
            class="text-4xl leading-none font-bold tracking-tight tabular-nums"
            data-testid="tools-metro-bpm"
          >
            {{ formatNumber(metronomeState.bpm) }}
          </span>
          <span class="text-sm font-medium text-muted-foreground tabular-nums">
            {{ format('tools.metronome.tempoUnit', { meter: metronomeState.timeSignature.label }) }}
          </span>
        </div>

        <Button
          v-if="!isDefaultTiming"
          type="button"
          variant="outline"
          class="min-h-11 gap-1.5 px-3 text-xs"
          data-testid="tools-metro-reset"
          @click="onResetTiming"
        >
          <RotateCcw class="size-3.5" aria-hidden="true" />
          <span>{{ t('tools.metronome.resetDefault') }}</span>
        </Button>
      </div>

      <!-- Visual beat pulse track -->
      <div
        class="relative flex h-12 items-end gap-1.5 rounded-lg border border-border/70 bg-raised px-3 py-2"
        aria-hidden="true"
        data-testid="tools-pulse-track"
      >
        <span
          v-for="step in steps"
          :key="step.index"
          class="min-w-0 flex-1 rounded-sm transition-[height,background-color] duration-75 motion-reduce:transition-none"
          :class="pipClass(step.accent, step.active)"
          :data-active="step.active ? 'true' : 'false'"
          :data-accent="step.accent"
          data-testid="tools-beat-pip"
        />
        <span
          v-if="countInLabel !== null"
          class="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-background px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm tabular-nums"
          data-testid="tools-count-in-badge"
        >
          {{ countInLabel }}
        </span>
      </div>

      <!-- BPM steppers -->
      <div class="flex items-center gap-1.5">
        <Button
          v-for="delta in BPM_DELTAS"
          :key="delta"
          type="button"
          variant="outline"
          class="min-h-11 min-w-11 flex-1 px-2 tabular-nums"
          :disabled="
            (delta < 0 && metronomeState.bpm <= MIN_BPM) ||
            (delta > 0 && metronomeState.bpm >= MAX_BPM)
          "
          :aria-label="format('perform.timing.stepBpm', { delta: deltaLabel(delta) })"
          :data-testid="`tools-bpm-${delta < 0 ? `minus-${Math.abs(delta)}` : `plus-${delta}`}`"
          @click="onAdjustBpm(delta)"
        >
          {{ deltaLabel(delta) }}
        </Button>
      </div>

      <!-- Time signature selector -->
      <div class="flex flex-col gap-1.5">
        <span :id="meterLabelId" class="text-xs font-medium text-muted-foreground">
          {{ t('perform.timing.meterLabel') }}
        </span>
        <ToggleGroup
          type="single"
          variant="filter"
          :spacing="1"
          :model-value="metronomeState.timeSignature.label"
          :aria-labelledby="meterLabelId"
          class="flex w-full flex-wrap"
          data-testid="tools-meter-group"
          @update:model-value="onMeterChange"
        >
          <ToggleGroupItem
            v-for="sig in STAGE_TIME_SIGNATURES"
            :key="sig.label"
            :value="sig.label"
            class="min-h-11 min-w-11 flex-1 px-2 text-xs tabular-nums"
            :data-testid="`tools-meter-${sig.label.replace('/', '-')}`"
          >
            {{ sig.label }}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <!-- Transport & click sound controls -->
      <div class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          :variant="metronomeState.running ? 'outline' : 'default'"
          class="min-h-11 flex-1 gap-2"
          :aria-pressed="metronomeState.running ? 'true' : 'false'"
          data-testid="tools-metro-toggle"
          @click="onTogglePulse"
        >
          <Square v-if="metronomeState.running" class="size-4" aria-hidden="true" />
          <Play v-else class="size-4" aria-hidden="true" />
          <span>
            {{ metronomeState.running ? t('tools.metronome.stop') : t('tools.metronome.start') }}
          </span>
        </Button>

        <Button
          type="button"
          variant="outline"
          class="min-h-11 flex-1 gap-2"
          data-testid="tools-metro-count-in"
          @click="onStartCountIn"
        >
          <Timer class="size-4" aria-hidden="true" />
          <span>{{ t('tools.metronome.countIn') }}</span>
        </Button>

        <Button
          type="button"
          :variant="metronomeState.clickEnabled ? 'secondary' : 'outline'"
          class="min-h-11 gap-2 px-3"
          :aria-pressed="metronomeState.clickEnabled ? 'true' : 'false'"
          data-testid="tools-metro-click"
          @click="onToggleClick"
        >
          <Volume2 v-if="metronomeState.clickEnabled" class="size-4" aria-hidden="true" />
          <VolumeX v-else class="size-4" aria-hidden="true" />
          <span>
            {{
              metronomeState.clickEnabled
                ? t('tools.metronome.clickOn')
                : t('tools.metronome.clickOff')
            }}
          </span>
        </Button>
      </div>

      <p class="text-xs text-muted-foreground">
        {{ t('perform.timing.silentSwitchHint') }}
      </p>

      <!-- Graceful silent fallback banner -->
      <Alert
        v-if="showFallbackNotice"
        role="status"
        class="flex flex-wrap items-center justify-between gap-2"
        data-testid="tools-audio-fallback"
      >
        <p class="min-w-0 flex-1 text-sm">{{ fallbackMessage }}</p>
        <div class="flex shrink-0 items-center gap-1">
          <Button
            v-if="metronomeState.audioStatus === 'silent-fallback'"
            type="button"
            variant="outline"
            class="min-h-11 px-3 text-xs"
            data-testid="tools-audio-retry"
            @click="onRetryAudio"
          >
            {{ t('perform.timing.retrySound') }}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            class="min-h-11 min-w-11"
            :aria-label="t('perform.dismissNotice')"
            data-testid="tools-audio-dismiss"
            @click="fallbackDismissed = true"
          >
            <X class="size-4" aria-hidden="true" />
          </Button>
        </div>
      </Alert>
    </div>

    <!-- Standalone Offline Tuner -->
    <div
      v-show="activeTool === 'tuner'"
      class="flex flex-col gap-3 rounded-xl border bg-card p-4"
      data-testid="tools-tuner-panel"
    >
      <p class="text-sm text-muted-foreground">
        {{ t('tuner.description') }}
      </p>
      <TunerPanel
        :active="activeTool === 'tuner'"
        :preset="tunerPresetPref.value.value"
        :controller-options="props.tunerControllerOptions"
        @update:preset="onTunerPresetChange"
      />
    </div>
  </section>
</template>
