<script setup lang="ts">
import { ChevronRight, Minus, Plus, RotateCcw } from '@lucide/vue'
import { computed, ref, watch } from 'vue'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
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
import { NOTATION_OPTIONS } from '@/library/notation-options'
import { isNotationSystem, type NotationSystem } from '@/music/light'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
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

const displayedFontSize = computed<PerfFontSize>(() =>
  fontScope.value === 'song' && props.hasSong ? props.fontSize : props.defaultFontSize,
)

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
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85dvh] overflow-y-auto" data-testid="perf-display-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('perform.display') }}</DialogTitle>
        <DialogDescription>{{ t('perform.displayDescription') }}</DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-5" :inert="readiness.resuming">
        <div class="flex flex-col gap-2">
          <span id="perf-layout-label" class="text-sm font-medium">{{ t('perform.layout') }}</span>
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
            <span class="text-sm font-medium">{{ t('perform.fontSize') }}</span>
            <div class="flex items-center gap-2">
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
                class="min-w-14 text-center text-sm font-medium tabular-nums"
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
          <span class="text-sm font-medium">{{ t('perform.defaultScrollSpeed') }}</span>
          <div class="flex items-center gap-2">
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
          <span id="perf-spacing-label" class="text-sm font-medium">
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
          <span id="perf-theme-label" class="text-sm font-medium">{{ t('perform.theme') }}</span>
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
          <span id="perf-contrast-label" class="text-sm font-medium">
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
          <span id="perf-chord-color-label" class="text-sm font-medium">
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
          <span id="perf-view-mode-label" class="text-sm font-medium">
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
          <span class="text-sm font-medium">{{ t('settings.notation') }}</span>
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

      <DialogFooter>
        <Button type="button" class="min-h-11" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
