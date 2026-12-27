<script setup lang="ts">
import { ChevronRight, Minus, Plus, RotateCcw, Settings } from '@lucide/vue'
import { computed, ref, watch } from 'vue'

import CapoPicker from '@/components/music/CapoPicker.vue'
import KeyPicker from '@/components/music/KeyPicker.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy'
import {
  PERF_FONT_SIZES,
  type PerfChordColor,
  type PerfContrast,
  type PerfDisplay,
  type PerfFontSize,
  type PerfLayout,
  type PerfLineSpacing,
  type PerfTheme,
} from '@/db/library/preferences'
import { INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { NOTATION_OPTIONS } from '@/library/notation-options'
import { cn } from '@/lib/utils'
import {
  formatKeyLabelInNotation,
  isInstrumentId,
  isNotationSystem,
  parseLightKey,
  type InstrumentId,
  type NotationSystem,
} from '@/music/light'
import { useReadinessStore } from '@/stores/readiness'

export interface ArrangementOption {
  readonly id: string
  readonly name: string
}

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  activeTab: 'chart' | 'display'
  hasChart: boolean
  // Chart settings
  arrangements: readonly ArrangementOption[]
  selectedArrangementId: string | null
  hasArrangementChange: boolean
  instrument: InstrumentId
  capoApplicable: boolean
  openingKeyLabel: string | null
  soundingKeyLabel: string | null
  soundingKeyDisplay: string | null
  shapeKeyDisplay: string | null
  chartBpm: number | null
  soundingSemitones: number
  effectiveCapo: number
  inSetlist: boolean
  hasSessionChanges: boolean
  applying?: boolean
  applyMessage: string | null
  // Display settings
  fontSize: PerfFontSize
  defaultFontSize: PerfFontSize
  defaultScrollSpeed: number
  hasSong: boolean
  hasSongFontOverride: boolean
  hasSongOverrides: boolean
  lineSpacing: PerfLineSpacing
  chordColor: PerfChordColor
  contrast: PerfContrast
  theme: PerfTheme
  display: PerfDisplay
  layout: PerfLayout
  notation: NotationSystem
  swipeNav: boolean
  hasSetlist: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:activeTab': [value: 'chart' | 'display']
  selectArrangement: [id: string]
  'update:instrument': [value: InstrumentId]
  selectKey: [value: string | null]
  stepSemitone: [delta: -1 | 1]
  selectCapo: [fret: number]
  resetKeyCapo: []
  applyToSetlist: []
  openSaveAsNew: []
  'update:songFontSize': [value: PerfFontSize]
  'update:defaultFontSize': [value: PerfFontSize]
  'update:defaultScrollSpeed': [value: number]
  resetSongOverrides: []
  openPedals: []
  'update:lineSpacing': [value: PerfLineSpacing]
  'update:chordColor': [value: PerfChordColor]
  'update:contrast': [value: PerfContrast]
  'update:theme': [value: PerfTheme]
  'update:display': [value: PerfDisplay]
  'update:layout': [value: PerfLayout]
  'update:notation': [value: NotationSystem]
  'update:swipeNav': [value: boolean]
}>()

const MAX_FONT_SIZE = PERF_FONT_SIZES[PERF_FONT_SIZES.length - 1] ?? 32
const fontScope = ref<'song' | 'all'>(props.hasSong ? 'song' : 'all')

watch([() => props.open, () => props.hasSong], ([isOpen, hasSong]) => {
  if (!hasSong) {
    fontScope.value = 'all'
  } else if (isOpen) {
    fontScope.value = 'song'
  }
})

const currentTab = computed<'chart' | 'display'>(() =>
  props.hasChart ? props.activeTab : 'display',
)

const canSaveTransposed = computed(() => props.soundingSemitones !== 0)
const hasUnpersistableKeylessShift = computed(
  () => props.openingKeyLabel === null && props.soundingSemitones !== 0,
)
const canApplyToSetlist = computed(
  () =>
    props.inSetlist &&
    !hasUnpersistableKeylessShift.value &&
    (props.openingKeyLabel !== null || props.hasArrangementChange),
)

const openingKeyDisplay = computed(() =>
  props.openingKeyLabel === null
    ? null
    : formatKeyLabelInNotation(props.openingKeyLabel, props.notation),
)

const keyContextCaption = computed(() => {
  if (openingKeyDisplay.value === null) return null
  if (props.chartBpm !== null) {
    return format('perform.settings.keyOriginalTempo', {
      key: openingKeyDisplay.value,
      bpm: props.chartBpm,
    })
  }
  return format('keyPicker.resetOriginal', { key: openingKeyDisplay.value })
})

const shiftLabel = computed(() => {
  if (props.soundingSemitones === 0) return null
  const signed =
    props.soundingSemitones > 6 ? props.soundingSemitones - 12 : props.soundingSemitones
  const text = signed > 0 ? `+${signed}` : String(signed)
  return Math.abs(signed) === 1
    ? format('perform.halfStepShift.one', { delta: text })
    : format('perform.halfStepShift.other', { delta: text })
})

const displayedFontSize = computed<PerfFontSize>(() =>
  fontScope.value === 'song' && props.hasSong ? props.fontSize : props.defaultFontSize,
)

function onPointerDownOutside(event: CustomEvent<{ originalEvent: PointerEvent }>): void {
  const target = event.detail.originalEvent.target
  if (target instanceof Element && target.closest('[data-perf-key-trigger]') !== null) {
    event.preventDefault()
  }
}

function onOpenChange(next: boolean): void {
  if (next && !props.open && !props.hasChart) {
    emit('update:activeTab', 'display')
  }
  emit('update:open', next)
}

function selectTab(tab: 'chart' | 'display'): void {
  if (tab === 'chart' && !props.hasChart) return
  emit('update:activeTab', tab)
}

function onArrangementChange(val: unknown): void {
  if (readiness.resuming || props.applying) return
  if (typeof val === 'string' && val !== '' && val !== props.selectedArrangementId) {
    emit('selectArrangement', val)
  }
}

function onKeyPicked(next: string): void {
  if (readiness.resuming || props.applying) return
  const orig = parseLightKey(props.openingKeyLabel)
  const picked = parseLightKey(next)
  if (
    orig !== null &&
    picked !== null &&
    orig.chroma === picked.chroma &&
    orig.mode === picked.mode
  ) {
    emit('selectKey', null)
  } else {
    emit('selectKey', next)
  }
}

function onCapoPicked(fret: number): void {
  if (readiness.resuming || props.applying) return
  emit('selectCapo', fret)
}

function onInstrumentChange(val: unknown): void {
  if (readiness.resuming) return
  if (isInstrumentId(val)) emit('update:instrument', val)
}

function onFontScopeChange(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'song' && props.hasSong) fontScope.value = 'song'
  else if (val === 'all') fontScope.value = 'all'
}

function stepFont(delta: -1 | 1): void {
  if (readiness.resuming) return
  const index = PERF_FONT_SIZES.indexOf(displayedFontSize.value)
  const next = PERF_FONT_SIZES[index + delta]
  if (next === undefined) return
  if (fontScope.value === 'song' && props.hasSong) {
    emit('update:songFontSize', next)
  } else {
    emit('update:defaultFontSize', next)
  }
}

function stepDefaultSpeed(delta: -1 | 1): void {
  if (readiness.resuming) return
  const next = Math.min(10, Math.max(1, props.defaultScrollSpeed + delta))
  if (next !== props.defaultScrollSpeed) emit('update:defaultScrollSpeed', next)
}

function onLineSpacing(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'compact' || val === 'normal' || val === 'relaxed') emit('update:lineSpacing', val)
}

function onChordColor(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'default' || val === 'accent' || val === 'high-contrast') {
    emit('update:chordColor', val)
  }
}

function onContrast(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'standard' || val === 'high') emit('update:contrast', val)
}

function onTheme(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'system' || val === 'light' || val === 'dark') emit('update:theme', val)
}

function onDisplay(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'chordsAndLyrics' || val === 'lyricsOnly') emit('update:display', val)
}

function onLayout(val: unknown): void {
  if (readiness.resuming) return
  if (val === 'sheets' || val === 'scroll') emit('update:layout', val)
}

function onNotation(val: unknown): void {
  if (readiness.resuming) return
  if (isNotationSystem(val)) emit('update:notation', val)
}
</script>

<template>
  <Popover :open="props.open" :modal="false" @update:open="onOpenChange">
    <PopoverTrigger as-child>
      <Button
        type="button"
        :variant="props.open ? 'secondary' : 'outline'"
        size="icon"
        class="size-11"
        :disabled="readiness.resuming"
        :aria-label="t('perform.settings')"
        data-testid="perf-open-settings"
      >
        <Settings aria-hidden="true" />
      </Button>
    </PopoverTrigger>

    <PopoverContent
      align="end"
      :side-offset="8"
      :collision-padding="8"
      data-settings-popover
      data-testid="perf-settings-popover"
      class="flex w-[min(22rem,calc(100vw-1rem))] max-h-[min(82dvh,var(--reka-popover-content-available-height))] flex-col overflow-hidden p-0 shadow-xl"
      @pointer-down-outside="onPointerDownOutside"
    >
      <!-- Sticky ChartBuilder-inspired Header & Tab Bar -->
      <div class="shrink-0 border-b border-border bg-popover">
        <div class="flex items-center justify-between gap-2 px-4 pt-2.5 pb-1">
          <h2 class="text-base font-semibold tracking-tight">
            {{ t('perform.settings') }}
          </h2>
          <Button
            type="button"
            variant="ghost"
            class="-mr-2 min-h-11 px-3 text-sm font-semibold text-primary hover:text-primary"
            data-testid="perf-settings-done"
            @click="emit('update:open', false)"
          >
            {{ t('action.done') }}
          </Button>
        </div>

        <div
          v-if="props.hasChart"
          role="tablist"
          :aria-label="t('perform.settings')"
          class="grid grid-cols-2 px-2"
        >
          <button
            id="perf-tab-chart"
            type="button"
            role="tab"
            :aria-selected="currentTab === 'chart' ? 'true' : 'false'"
            aria-controls="perf-panel-chart"
            data-testid="perf-tab-chart"
            :class="
              cn(
                'min-h-11 border-b-2 px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                currentTab === 'chart'
                  ? 'border-primary font-semibold text-foreground'
                  : 'border-transparent font-medium text-muted-foreground hover:text-foreground',
              )
            "
            @click="selectTab('chart')"
          >
            {{ t('perform.settings.chartTab') }}
          </button>
          <button
            id="perf-tab-display"
            type="button"
            role="tab"
            :aria-selected="currentTab === 'display' ? 'true' : 'false'"
            aria-controls="perf-panel-display"
            data-testid="perf-tab-display"
            :class="
              cn(
                'min-h-11 border-b-2 px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                currentTab === 'display'
                  ? 'border-primary font-semibold text-foreground'
                  : 'border-transparent font-medium text-muted-foreground hover:text-foreground',
              )
            "
            @click="selectTab('display')"
          >
            {{ t('perform.display') }}
          </button>
        </div>
      </div>

      <!-- Scrollable Tab Body -->
      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4" :inert="readiness.resuming">
        <!-- TAB 1: CHART SETTINGS -->
        <div
          v-if="currentTab === 'chart' && props.hasChart"
          id="perf-panel-chart"
          role="tabpanel"
          aria-labelledby="perf-tab-chart"
          class="flex flex-col gap-5"
          data-testid="perf-panel-chart"
        >
          <!-- Arrangement switcher (shown when multiple arrangements exist) -->
          <label v-if="props.arrangements.length > 1" class="flex flex-col gap-1.5">
            <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              {{ t('perform.settings.arrangement') }}
            </span>
            <NativeSelect
              id="perf-arrangement-select"
              class="min-h-11 w-full"
              :model-value="props.selectedArrangementId ?? undefined"
              :disabled="props.applying || readiness.resuming"
              :aria-label="t('perform.settings.arrangement')"
              data-testid="perf-arrangement-select"
              @update:model-value="onArrangementChange"
            >
              <option v-for="arr in props.arrangements" :key="arr.id" :value="arr.id">
                {{ arr.name }}
              </option>
            </NativeSelect>
          </label>

          <!-- Key section -->
          <div class="flex flex-col gap-2">
            <div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
              <div class="flex items-baseline gap-2">
                <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  {{ t('perform.settings.keyHeader') }}
                </span>
                <span
                  v-if="keyContextCaption"
                  class="text-xs text-muted-foreground tabular-nums"
                  data-testid="perf-key-context"
                >
                  {{ keyContextCaption }}
                </span>
              </div>
              <span
                v-if="props.soundingKeyDisplay"
                class="rounded bg-key-pill px-1.5 py-0.5 font-mono text-xs font-semibold text-key-pill-fg"
                data-testid="perf-sounding-key"
              >
                {{ props.soundingKeyDisplay }}
              </span>
            </div>

            <KeyPicker
              v-if="props.openingKeyLabel !== null"
              :model-value="props.soundingKeyLabel"
              :original-key="props.openingKeyLabel"
              :notation="props.notation"
              :disabled="props.applying || readiness.resuming"
              test-id-prefix="perf-key"
              @update:model-value="onKeyPicked"
            />

            <!-- Keyless fallback: half-step transpose stepper -->
            <template v-else>
              <div class="flex items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11"
                  :disabled="props.applying || readiness.resuming"
                  :aria-label="t('perform.transposeDown')"
                  data-testid="perf-transpose-down"
                  @click="emit('stepSemitone', -1)"
                >
                  <Minus aria-hidden="true" />
                </Button>
                <span
                  class="min-w-24 text-center text-sm font-semibold tabular-nums"
                  data-testid="perf-sounding-key"
                >
                  {{ shiftLabel ?? t('setlist.entry.keyOriginalUnset') }}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11"
                  :disabled="props.applying || readiness.resuming"
                  :aria-label="t('perform.transposeUp')"
                  data-testid="perf-transpose-up"
                  @click="emit('stepSemitone', 1)"
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>
              <p class="text-xs text-muted-foreground">
                {{ t('perform.keylessNotice') }}
              </p>
            </template>
          </div>

          <!-- Capo section (smart CAGED / instrument-friendly frets with figure keys underneath) -->
          <div
            v-if="props.capoApplicable"
            class="flex flex-col gap-2"
            data-testid="perf-capo-field"
          >
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {{ t('setlist.entry.capo') }}
              </span>
              <span
                v-if="props.shapeKeyDisplay && props.effectiveCapo > 0"
                class="text-xs font-medium text-muted-foreground"
                data-testid="perf-shape-key"
              >
                {{ format('perform.shapeKey', { key: props.shapeKeyDisplay }) }}
              </span>
            </div>
            <CapoPicker
              :model-value="props.effectiveCapo"
              :sounding-key="props.soundingKeyLabel"
              :instrument="props.instrument"
              :notation="props.notation"
              :disabled="props.applying || readiness.resuming"
              test-id-prefix="perf-capo"
              @update:model-value="onCapoPicked"
            />
          </div>

          <!-- Instrument selector -->
          <div class="flex flex-col gap-2">
            <span
              id="perf-instrument-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('palette.instrument') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :spacing="1"
              :disabled="readiness.resuming"
              :model-value="props.instrument"
              aria-labelledby="perf-instrument-label"
              class="grid w-full grid-cols-2 sm:grid-cols-4"
              data-testid="perf-instrument"
              @update:model-value="onInstrumentChange"
            >
              <ToggleGroupItem
                v-for="option in INSTRUMENT_OPTIONS"
                :key="option.value"
                :value="option.value"
                class="min-h-11 px-1.5 text-xs"
                :data-testid="`perf-instrument-${option.value}`"
              >
                {{ t(option.labelKey) }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <!-- Chart Session Actions -->
          <div class="flex flex-col gap-2 border-t border-border pt-4">
            <Button
              v-if="props.hasSessionChanges"
              type="button"
              variant="outline"
              class="min-h-11"
              :disabled="props.applying || readiness.resuming"
              data-testid="perf-reset-key"
              @click="emit('resetKeyCapo')"
            >
              <RotateCcw aria-hidden="true" />
              {{ t('perform.resetKeyCapo') }}
            </Button>

            <Button
              v-if="canApplyToSetlist"
              type="button"
              variant="outline"
              class="min-h-11"
              :disabled="props.applying || readiness.resuming"
              data-testid="perf-apply-setlist"
              @click="emit('applyToSetlist')"
            >
              {{ t('perform.applyToSetlist') }}
            </Button>
            <p v-if="props.applyMessage" class="text-xs text-muted-foreground" role="status">
              {{ props.applyMessage }}
            </p>

            <Button
              type="button"
              class="min-h-11"
              :disabled="!canSaveTransposed || readiness.resuming"
              data-testid="perf-save-as-new"
              @click="emit('openSaveAsNew')"
            >
              {{ t('perform.saveAsArrangement') }}
            </Button>
            <p v-if="!canSaveTransposed" class="text-xs text-muted-foreground">
              {{ t('perform.saveAsArrangementNoTranspose') }}
            </p>
          </div>
        </div>

        <!-- TAB 2: DISPLAY / GLOBAL STAGE SETTINGS -->
        <div
          v-else
          id="perf-panel-display"
          role="tabpanel"
          :aria-labelledby="props.hasChart ? 'perf-tab-display' : undefined"
          class="flex flex-col gap-4"
          data-testid="perf-panel-display"
        >
          <p class="text-xs text-muted-foreground">
            {{ t('perform.displayDescription') }}
          </p>

          <div class="flex flex-col gap-2">
            <span
              id="perf-layout-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.layout') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.layout"
              aria-labelledby="perf-layout-label"
              class="grid w-full grid-cols-2"
              data-testid="perf-layout-group"
              @update:model-value="onLayout"
            >
              <ToggleGroupItem value="sheets" data-testid="perf-layout-sheets">
                {{ t('perform.layout.sheets') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="scroll" data-testid="perf-layout-scroll">
                {{ t('perform.layout.scroll') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-3">
              <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {{ t('perform.fontSize') }}
              </span>
              <div class="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11"
                  :disabled="readiness.resuming || displayedFontSize <= PERF_FONT_SIZES[0]"
                  :aria-label="t('perform.decreaseFont')"
                  data-testid="perf-font-decrease"
                  @click="stepFont(-1)"
                >
                  <Minus aria-hidden="true" />
                </Button>
                <span
                  class="min-w-12 text-center text-sm font-medium tabular-nums"
                  data-testid="perf-font-value"
                >
                  {{ format('perform.fontSizeValue', { size: displayedFontSize }) }}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11"
                  :disabled="readiness.resuming || displayedFontSize >= MAX_FONT_SIZE"
                  :aria-label="t('perform.increaseFont')"
                  data-testid="perf-font-increase"
                  @click="stepFont(1)"
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>
            </div>

            <ToggleGroup
              v-if="props.hasSong"
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="fontScope"
              :aria-label="t('perform.fontScope')"
              class="grid w-full grid-cols-2"
              data-testid="perf-font-scope"
              @update:model-value="onFontScopeChange"
            >
              <ToggleGroupItem value="song" data-testid="perf-font-scope-song">
                {{ t('perform.fontScope.song') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="all" data-testid="perf-font-scope-all">
                {{ t('perform.fontScope.all') }}
              </ToggleGroupItem>
            </ToggleGroup>

            <p
              v-if="fontScope === 'all' && props.hasSongFontOverride"
              class="text-xs text-muted-foreground"
              data-testid="perf-font-override-hint"
            >
              {{ format('perform.fontScope.songOverrideHint', { size: props.fontSize }) }}
            </p>
          </div>

          <div v-if="props.layout === 'scroll'" class="flex items-center justify-between gap-3">
            <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              {{ t('perform.defaultScrollSpeed') }}
            </span>
            <div class="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :disabled="readiness.resuming || props.defaultScrollSpeed <= 1"
                :aria-label="t('perform.autoScroll.slower')"
                data-testid="perf-default-speed-down"
                @click="stepDefaultSpeed(-1)"
              >
                <Minus aria-hidden="true" />
              </Button>
              <span
                class="min-w-8 text-center text-sm font-medium tabular-nums"
                data-testid="perf-default-speed-value"
              >
                {{ props.defaultScrollSpeed }}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :disabled="readiness.resuming || props.defaultScrollSpeed >= 10"
                :aria-label="t('perform.autoScroll.faster')"
                data-testid="perf-default-speed-up"
                @click="stepDefaultSpeed(1)"
              >
                <Plus aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div v-if="props.hasSong && props.hasSongOverrides">
            <Button
              type="button"
              variant="outline"
              class="min-h-11 w-full justify-center gap-2"
              :disabled="readiness.resuming"
              data-testid="perf-reset-song-overrides"
              @click="emit('resetSongOverrides')"
            >
              <RotateCcw class="size-4" aria-hidden="true" />
              <span>{{ t('perform.resetSongOverrides') }}</span>
            </Button>
          </div>

          <div class="flex flex-col gap-2">
            <span
              id="perf-spacing-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.lineSpacing') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.lineSpacing"
              aria-labelledby="perf-spacing-label"
              class="grid w-full grid-cols-3"
              @update:model-value="onLineSpacing"
            >
              <ToggleGroupItem value="compact" data-testid="perf-spacing-compact">
                {{ t('perform.spacing.compact') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="normal" data-testid="perf-spacing-normal">
                {{ t('perform.spacing.normal') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="relaxed" data-testid="perf-spacing-relaxed">
                {{ t('perform.spacing.relaxed') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-2">
            <span
              id="perf-theme-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.theme') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.theme"
              aria-labelledby="perf-theme-label"
              class="grid w-full grid-cols-3"
              @update:model-value="onTheme"
            >
              <ToggleGroupItem value="system" data-testid="perf-theme-system">
                {{ t('perform.theme.system') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="light" data-testid="perf-theme-light">
                {{ t('perform.theme.light') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="dark" data-testid="perf-theme-dark">
                {{ t('perform.theme.dark') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-2">
            <span
              id="perf-contrast-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.contrast') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.contrast"
              aria-labelledby="perf-contrast-label"
              class="grid w-full grid-cols-2"
              @update:model-value="onContrast"
            >
              <ToggleGroupItem value="standard" data-testid="perf-contrast-standard">
                {{ t('perform.contrast.standard') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="high" data-testid="perf-contrast-high">
                {{ t('perform.contrast.high') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-2">
            <span
              id="perf-chord-color-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.chordColor') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.chordColor"
              aria-labelledby="perf-chord-color-label"
              class="grid w-full grid-cols-3"
              @update:model-value="onChordColor"
            >
              <ToggleGroupItem value="default" data-testid="perf-chord-default">
                {{ t('perform.chordColor.default') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="accent" data-testid="perf-chord-accent">
                {{ t('perform.chordColor.accent') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="high-contrast" data-testid="perf-chord-contrast">
                {{ t('perform.chordColor.highContrast') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-2">
            <span
              id="perf-view-mode-label"
              class="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
            >
              {{ t('perform.viewMode') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :disabled="readiness.resuming"
              :model-value="props.display"
              aria-labelledby="perf-view-mode-label"
              class="grid w-full grid-cols-2"
              @update:model-value="onDisplay"
            >
              <ToggleGroupItem value="chordsAndLyrics" data-testid="perf-mode-chords">
                {{ t('perform.viewMode.chords') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="lyricsOnly" data-testid="perf-mode-lyrics">
                {{ t('perform.viewMode.lyrics') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <label class="flex flex-col gap-2">
            <span class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              {{ t('settings.notation') }}
            </span>
            <NativeSelect
              class="min-h-11 w-full"
              :disabled="readiness.resuming"
              :model-value="props.notation"
              :aria-label="t('settings.notation')"
              data-testid="perf-notation"
              @update:model-value="onNotation"
            >
              <option v-for="option in NOTATION_OPTIONS" :key="option.value" :value="option.value">
                {{ t(option.labelKey) }}
              </option>
            </NativeSelect>
          </label>

          <div
            v-if="props.hasSetlist || props.layout === 'sheets'"
            class="flex min-h-11 items-center gap-3 pt-1"
          >
            <Checkbox
              id="perf-swipe-nav"
              :disabled="readiness.resuming"
              :model-value="props.swipeNav"
              data-testid="perf-swipe-toggle"
              @update:model-value="
                (val) => {
                  if (!readiness.resuming) emit('update:swipeNav', val === true)
                }
              "
            />
            <Label for="perf-swipe-nav" class="flex min-h-11 items-center">
              {{ props.layout === 'sheets' ? t('perform.swipeNavSheets') : t('perform.swipeNav') }}
            </Label>
          </div>

          <Button
            type="button"
            variant="outline"
            class="min-h-11 w-full justify-between"
            :disabled="readiness.resuming"
            data-testid="perf-open-pedals"
            @click="emit('openPedals')"
          >
            <span>{{ t('perform.pedals') }}</span>
            <ChevronRight class="size-4 text-muted-foreground" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>
