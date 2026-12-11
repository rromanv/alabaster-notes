<script setup lang="ts">
import { ArrowLeft, Minus, Plus, Printer, RotateCcw } from '@lucide/vue'
import { useTitle } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import PrintChartSheet from '@/components/print/PrintChartSheet.vue'
import SetlistBookletSheet from '@/components/print/SetlistBookletSheet.vue'
import StageFloorSheet from '@/components/print/StageFloorSheet.vue'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { NativeSelect } from '@/components/ui/native-select'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { documentTitle, format, t } from '@/copy/en'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import type { ChartNotice } from '@/music'
import type { InstrumentId } from '@/performance/key-state'
import {
  buildFloorSheetPages,
  buildSetlistPrintTitle,
  buildSinglePrintTitle,
  formatSetlistRuntimeSummary,
  parseSetlistPrintMode,
  parseSinglePrintQuery,
  type PrintColumns,
  type PrintDisplay,
  type PrintTextSize,
  type SetlistPrintMode,
} from '@/print/layout'
import type { ChartParseCache } from '@/print/prepare'
import { summarizeSetlistDuration } from '@/setlists/duration'
import { useSetlistDetail } from '@/setlists/use-setlists'
import { useReadinessStore } from '@/stores/readiness'

type PrepareModule = typeof import('@/print/prepare')

const route = useRoute()
const router = useRouter()
const readiness = useReadinessStore()

const isSetlistRoute = computed(() => route.name === 'setlist-print')
const songId = computed(() => (isSetlistRoute.value ? '' : String(route.params.songId ?? '')))
const setlistId = computed(() => (isSetlistRoute.value ? String(route.params.setlistId ?? '') : ''))

const songDetail = useSongDetail(songId)
const setlistDetail = useSetlistDetail(setlistId)

const headingEl = useTemplateRef<HTMLElement>('headingEl')
useRouteHeading(headingEl)

const instrumentPref = usePreference('instrument')
const printInstrument = ref<InstrumentId>('guitar')
const instrumentTouched = ref(false)

watch(
  () => instrumentPref.value.value,
  (saved) => {
    if (!instrumentTouched.value) printInstrument.value = saved
  },
  { immediate: true },
)

const prepareMod = shallowRef<PrepareModule | null>(null)
const parseCache = shallowRef<ChartParseCache | null>(null)
const loadingEngine = ref(true)
const engineLoadFailed = ref(false)
const printError = ref<string | null>(null)

let unmounted = false
onUnmounted(() => {
  unmounted = true
})

async function loadPrepareModule(): Promise<void> {
  loadingEngine.value = true
  engineLoadFailed.value = false
  try {
    const mod = await import('@/print/prepare')
    if (unmounted) return
    prepareMod.value = mod
    parseCache.value = mod.createChartParseCache()
  } catch (error: unknown) {
    if (unmounted) return
    engineLoadFailed.value = true
    if (isChunkLoadError(error)) readiness.reportChunkFailure()
  } finally {
    if (!unmounted) loadingEngine.value = false
  }
}

onMounted(() => {
  void loadPrepareModule()
})

// --- Single Chart print state ---
const initialSingleQuery = parseSinglePrintQuery(route.query)
const selectedArrangementId = ref<string | null>(initialSingleQuery.arrangementId)
const sessionKey = ref<string | null | undefined>(
  initialSingleQuery.key === null ? undefined : initialSingleQuery.key,
)
const sessionSemitones = ref(0)
const sessionCapo = ref<number | null>(initialSingleQuery.capo)
const displayMode = ref<PrintDisplay>(initialSingleQuery.display)
const columns = ref<PrintColumns>(1)
const textSize = ref<PrintTextSize>('standard')

// --- Setlist print state ---
const setlistMode = ref<SetlistPrintMode>(parseSetlistPrintMode(route.query))
const includeToc = ref(true)
const showTiming = ref(true)
const showCues = ref(true)
const showSetlistNotes = ref(true)

watch(
  () => route.query,
  (query) => {
    if (isSetlistRoute.value) {
      setlistMode.value = parseSetlistPrintMode(query)
      return
    }
    const parsed = parseSinglePrintQuery(query)
    if (parsed.arrangementId !== null) selectedArrangementId.value = parsed.arrangementId
  },
)

const song = computed(() => songDetail.value?.song ?? null)
const arrangements = computed(() => songDetail.value?.arrangements ?? [])
const activeArrangement = computed(() => {
  const list = arrangements.value
  if (list.length === 0) return null
  if (selectedArrangementId.value !== null) {
    const matched = list.find((a) => a.id === selectedArrangementId.value)
    if (matched !== undefined) return matched
  }
  return list[0] ?? null
})

watch(
  () => activeArrangement.value?.id,
  (nextId, prevId) => {
    if (nextId !== undefined && prevId !== undefined && nextId !== prevId) {
      sessionKey.value = undefined
      sessionSemitones.value = 0
      sessionCapo.value = null
    }
  },
)

const preparedSingle = computed(() => {
  if (isSetlistRoute.value) return null
  const mod = prepareMod.value
  const s = song.value
  const arr = activeArrangement.value
  if (mod === null || s === null || arr === null) return null
  return mod.prepareSingleChartPrint({
    song: s,
    arrangement: arr,
    showArrangementName: arrangements.value.length > 1,
    instrument: printInstrument.value,
    sessionKey: sessionKey.value,
    sessionSemitones: sessionSemitones.value,
    sessionCapo: sessionCapo.value,
    display: displayMode.value,
    ...(parseCache.value === null ? {} : { cache: parseCache.value }),
  })
})

const setlist = computed(() => setlistDetail.value?.setlist ?? null)
const setlistEntries = computed(() => setlistDetail.value?.entries ?? [])

const setlistRuntimeLabel = computed(() =>
  formatSetlistRuntimeSummary(summarizeSetlistDuration(setlistEntries.value)),
)

const floorRows = computed(() => {
  if (!isSetlistRoute.value || setlistMode.value !== 'floor') return []
  const mod = prepareMod.value
  if (mod === null || setlistEntries.value.length === 0) return []
  return mod.prepareSetlistFloorRows(
    setlistEntries.value,
    printInstrument.value,
    t('setlist.unnamedArrangement'),
    parseCache.value ?? undefined,
  )
})

const floorPages = computed(() => {
  if (!isSetlistRoute.value || setlistMode.value !== 'floor' || setlist.value === null) return []
  return buildFloorSheetPages(
    [
      {
        name: setlist.value.name,
        notes: setlist.value.notes ?? null,
        rows: floorRows.value,
      },
    ],
    {
      includeCues: showCues.value,
      includeNotes: showSetlistNotes.value,
    },
  )
})

const preparedBooklet = computed(() => {
  if (!isSetlistRoute.value || setlistMode.value !== 'booklet') return null
  const mod = prepareMod.value
  if (mod === null || setlist.value === null || setlistEntries.value.length === 0) return null
  return mod.prepareSetlistBooklet(setlistEntries.value, {
    instrument: printInstrument.value,
    display: displayMode.value,
    fallbackArrangementName: t('setlist.unnamedArrangement'),
    ...(parseCache.value === null ? {} : { cache: parseCache.value }),
  })
})

const hasSingleChanges = computed(() => {
  const single = preparedSingle.value
  if (single === null) return false
  return single.soundingSemitones !== 0 || single.effectiveCapo > 0
})

const singleSelectableKeys = computed(() => {
  const single = preparedSingle.value
  if (single === null || single.openingKeyLabel === null) return []
  return single.availableKeys.filter((k) => k !== single.openingKeyLabel)
})

const displayedKeySelectValue = computed(() => {
  const single = preparedSingle.value
  if (single === null || single.openingKeyLabel === null) return ''
  if (single.soundingKeyLabel === null || single.soundingKeyLabel === single.openingKeyLabel) {
    return ''
  }
  return single.soundingKeyLabel
})

const singleShiftLabel = computed(() => {
  const single = preparedSingle.value
  if (single === null || single.soundingSemitones === 0) return null
  const signed =
    single.soundingSemitones > 6 ? single.soundingSemitones - 12 : single.soundingSemitones
  const text = signed > 0 ? `+${signed}` : String(signed)
  return Math.abs(signed) === 1
    ? format('perform.halfStepShift.one', { delta: text })
    : format('perform.halfStepShift.other', { delta: text })
})

function noticeCopy(notice: ChartNotice, capoHint: number | null): string {
  switch (notice) {
    case 'keptAsWritten':
      return t('chart.keptAsWritten')
    case 'linesAsWritten':
      return t('chart.linesAsWritten')
    case 'transposeInstruction':
      return t('chart.transposeInstruction')
    case 'capoHint':
      return format('chart.capoHint', { fret: capoHint ?? 0 })
    case 'gridNotChanged':
      return t('chart.gridNotChanged')
  }
}

const singleNotices = computed(() => {
  const single = preparedSingle.value
  if (single === null) return []
  return single.notices.map((n) => noticeCopy(n, single.capoHint))
})

const bookletNothingToPrint = computed(
  () =>
    isSetlistRoute.value &&
    setlistMode.value === 'booklet' &&
    preparedBooklet.value !== null &&
    !includeToc.value &&
    preparedBooklet.value.chartPages.length === 0,
)

const hasPrintableContent = computed(() => {
  if (loadingEngine.value) return false
  if (!isSetlistRoute.value) return preparedSingle.value !== null
  if (setlist.value === null || setlistEntries.value.length === 0) return false
  if (setlistMode.value === 'floor') return floorPages.value.length > 0
  if (preparedBooklet.value === null) return false
  return includeToc.value || preparedBooklet.value.chartPages.length > 0
})

const canPrint = computed(() => !readiness.resuming && hasPrintableContent.value)

const backLocation = computed(() => {
  if (isSetlistRoute.value) {
    return setlist.value !== null
      ? { name: 'setlist', params: { setlistId: setlist.value.id } }
      : { name: 'setlists' }
  }
  if (song.value === null) return { name: 'library' }
  const arrId = activeArrangement.value?.id
  return {
    name: 'song',
    params: { songId: song.value.id },
    query: arrId ? { arrangement: arrId } : {},
  }
})

const backLabel = computed(() =>
  isSetlistRoute.value ? t('print.backToSetlist') : t('print.backToSong'),
)

const pageTitle = computed(() => {
  if (!isSetlistRoute.value) {
    const single = preparedSingle.value
    if (single !== null) {
      return buildSinglePrintTitle(single.title, single.soundingKeyLabel, single.effectiveCapo)
    }
    return song.value !== null
      ? buildSinglePrintTitle(song.value.title, null, 0)
      : documentTitle('print.title')
  }
  return setlist.value !== null
    ? buildSetlistPrintTitle(setlist.value.name, setlistMode.value)
    : documentTitle('print.title')
})

useTitle(pageTitle)

const capoOptions = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

function onInstrumentChange(value: unknown): void {
  if (value === 'guitar' || value === 'piano') {
    instrumentTouched.value = true
    printInstrument.value = value
  }
}

function onModeChange(value: unknown): void {
  if (value !== 'floor' && value !== 'booklet') return
  setlistMode.value = value
  if (isSetlistRoute.value && setlist.value !== null) {
    void router.replace({
      name: 'setlist-print',
      params: { setlistId: setlist.value.id },
      query: { mode: value },
    })
  }
}

function onArrangementChange(value: unknown): void {
  if (typeof value === 'string' && value.length > 0) {
    selectedArrangementId.value = value
  }
}

function onKeySelect(value: unknown): void {
  if (typeof value !== 'string') return
  sessionSemitones.value = 0
  sessionKey.value = value === '' ? null : value
}

function onStepSemitone(delta: -1 | 1): void {
  sessionSemitones.value = (((sessionSemitones.value + delta) % 12) + 12) % 12
}

function onCapoSelect(value: unknown): void {
  if (typeof value !== 'string') return
  const parsed = Number(value)
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 11) {
    sessionCapo.value = parsed
  }
}

function onResetSingle(): void {
  sessionKey.value = undefined
  sessionSemitones.value = 0
  sessionCapo.value = null
}

function onDisplayChange(value: unknown): void {
  if (value === 'chordsAndLyrics' || value === 'lyricsOnly') {
    displayMode.value = value
  }
}

function onColumnsChange(value: unknown): void {
  if (value === '1') columns.value = 1
  else if (value === '2') columns.value = 2
}

function onTextSizeChange(value: unknown): void {
  if (value === 'compact' || value === 'standard' || value === 'large') {
    textSize.value = value
  }
}

function onPrintNow(): void {
  printError.value = null
  if (!canPrint.value) return
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    printError.value = t('print.unavailable')
    return
  }
  try {
    window.print()
  } catch {
    printError.value = t('print.unavailable')
  }
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 print:block print:max-w-none">
    <LibraryGate>
      <!-- Screen-only toolbar -->
      <header
        class="flex flex-col gap-4 rounded-xl border bg-card p-4 print:hidden"
        data-testid="print-toolbar"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <RouterLink
            :to="backLocation"
            replace
            :class="cn(buttonVariants({ variant: 'ghost' }), 'min-h-11 px-2.5')"
            data-testid="print-back"
          >
            <ArrowLeft class="size-4" aria-hidden="true" />
            <span>{{ backLabel }}</span>
          </RouterLink>

          <Button
            type="button"
            class="min-h-11 px-4"
            :disabled="!canPrint"
            data-testid="print-trigger"
            @click="onPrintNow"
          >
            <Printer aria-hidden="true" />
            <span>{{ t('print.action.printNow') }}</span>
          </Button>
        </div>

        <div class="flex flex-col gap-1">
          <h1
            ref="headingEl"
            tabindex="-1"
            class="text-xl font-semibold tracking-tight text-foreground"
            data-testid="print-heading"
          >
            {{ t('print.title') }}
          </h1>
          <p class="text-sm text-muted-foreground">{{ t('print.pdfHint') }}</p>
          <p
            v-if="!isSetlistRoute && preparedSingle !== null"
            class="text-xs text-muted-foreground"
          >
            {{ t('print.nonDestructiveNote') }}
          </p>
        </div>

        <LiveRegion role="alert" :text="printError" class="text-sm text-destructive" />

        <!-- Single Chart controls -->
        <div
          v-if="!isSetlistRoute && preparedSingle !== null"
          class="flex flex-wrap items-end gap-3 border-t pt-3"
          data-testid="print-single-controls"
        >
          <label
            v-if="arrangements.length > 1 && activeArrangement !== null"
            class="flex min-w-40 flex-col gap-1 text-xs font-medium text-muted-foreground"
          >
            <span>{{ t('print.option.arrangement') }}</span>
            <NativeSelect
              :model-value="activeArrangement.id"
              data-testid="print-arrangement-select"
              @update:model-value="onArrangementChange"
            >
              <option v-for="arr in arrangements" :key="arr.id" :value="arr.id">
                {{ arr.name }}
              </option>
            </NativeSelect>
          </label>

          <div class="flex flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">{{
              t('print.option.key')
            }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :aria-label="t('print.option.keyDown')"
                data-testid="print-transpose-down"
                @click="onStepSemitone(-1)"
              >
                <Minus aria-hidden="true" />
              </Button>
              <NativeSelect
                v-if="preparedSingle.openingKeyLabel !== null"
                class="min-w-32"
                :aria-label="t('print.option.key')"
                :model-value="displayedKeySelectValue"
                data-testid="print-key-select"
                @update:model-value="onKeySelect"
              >
                <option value="">
                  {{ format('setlist.entry.keyOriginal', { key: preparedSingle.openingKeyLabel }) }}
                </option>
                <option v-for="k in singleSelectableKeys" :key="k" :value="k">{{ k }}</option>
              </NativeSelect>
              <span
                v-else
                class="inline-flex min-h-11 min-w-20 items-center justify-center rounded-md border bg-background px-2.5 text-sm font-medium tabular-nums"
                data-testid="print-keyless-shift"
              >
                {{ singleShiftLabel ?? t('setlist.entry.keyOriginalUnset') }}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :aria-label="t('print.option.keyUp')"
                data-testid="print-transpose-up"
                @click="onStepSemitone(1)"
              >
                <Plus aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div class="flex flex-col gap-1">
            <span id="print-single-inst" class="text-xs font-medium text-muted-foreground">
              {{ t('print.option.instrument') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="printInstrument"
              aria-labelledby="print-single-inst"
              data-testid="print-instrument"
              @update:model-value="onInstrumentChange"
            >
              <ToggleGroupItem value="guitar" data-testid="print-instrument-guitar">
                {{ t('instrument.guitar') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="piano" data-testid="print-instrument-piano">
                {{ t('instrument.piano') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <label
            v-if="preparedSingle.capoApplicable"
            class="flex min-w-28 flex-col gap-1 text-xs font-medium text-muted-foreground"
            data-testid="print-capo-field"
          >
            <span>{{ t('print.option.capo') }}</span>
            <NativeSelect
              :model-value="String(preparedSingle.effectiveCapo)"
              data-testid="print-capo-select"
              @update:model-value="onCapoSelect"
            >
              <option v-for="fret in capoOptions" :key="fret" :value="String(fret)">
                {{
                  fret === 0
                    ? t('print.option.capoNone')
                    : format('setlist.entry.capoFret', { fret })
                }}
              </option>
            </NativeSelect>
          </label>

          <div class="flex flex-col gap-1">
            <span id="print-single-show" class="text-xs font-medium text-muted-foreground">
              {{ t('print.option.display') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="displayMode"
              aria-labelledby="print-single-show"
              data-testid="print-display"
              @update:model-value="onDisplayChange"
            >
              <ToggleGroupItem value="chordsAndLyrics" data-testid="print-display-chords">
                {{ t('print.option.chordsAndLyrics') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="lyricsOnly" data-testid="print-display-lyrics">
                {{ t('print.option.lyricsOnly') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-1">
            <span id="print-single-cols" class="text-xs font-medium text-muted-foreground">
              {{ t('print.option.columns') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="String(columns)"
              aria-labelledby="print-single-cols"
              data-testid="print-columns"
              @update:model-value="onColumnsChange"
            >
              <ToggleGroupItem value="1" data-testid="print-columns-1">
                {{ t('print.option.oneColumn') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="2" data-testid="print-columns-2">
                {{ t('print.option.twoColumns') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-1">
            <span id="print-single-size" class="text-xs font-medium text-muted-foreground">
              {{ t('print.option.textSize') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="textSize"
              aria-labelledby="print-single-size"
              data-testid="print-text-size"
              @update:model-value="onTextSizeChange"
            >
              <ToggleGroupItem value="compact" data-testid="print-size-compact">
                {{ t('print.option.sizeCompact') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="standard" data-testid="print-size-standard">
                {{ t('print.option.sizeStandard') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="large" data-testid="print-size-large">
                {{ t('print.option.sizeLarge') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <Button
            v-if="hasSingleChanges"
            type="button"
            variant="outline"
            class="min-h-11"
            data-testid="print-reset-single"
            @click="onResetSingle"
          >
            <RotateCcw aria-hidden="true" />
            <span>{{ t('print.option.reset') }}</span>
          </Button>
        </div>

        <p
          v-if="!isSetlistRoute && columns === 2"
          class="text-xs text-muted-foreground md:hidden"
          data-testid="print-two-col-hint"
        >
          {{ t('print.option.twoColumnsMobileHint') }}
        </p>

        <Alert
          v-for="(notice, idx) in singleNotices"
          :key="`single-notice-${idx}`"
          role="status"
          class="text-sm"
          data-testid="print-toolbar-notice"
        >
          <p>{{ notice }}</p>
        </Alert>

        <!-- Setlist controls -->
        <div
          v-if="isSetlistRoute && setlist !== null && setlistEntries.length > 0"
          class="flex flex-wrap items-end gap-3 border-t pt-3"
          data-testid="print-setlist-controls"
        >
          <div class="flex flex-col gap-1">
            <span id="print-mode-label" class="text-xs font-medium text-muted-foreground">
              {{ t('print.mode.label') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="setlistMode"
              aria-labelledby="print-mode-label"
              data-testid="print-setlist-mode"
              @update:model-value="onModeChange"
            >
              <ToggleGroupItem value="floor" data-testid="print-mode-floor">
                {{ t('print.mode.floor') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="booklet" data-testid="print-mode-booklet">
                {{ t('print.mode.booklet') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div class="flex flex-col gap-1">
            <span id="print-setlist-inst" class="text-xs font-medium text-muted-foreground">
              {{ t('print.option.instrument') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="printInstrument"
              aria-labelledby="print-setlist-inst"
              data-testid="print-instrument"
              @update:model-value="onInstrumentChange"
            >
              <ToggleGroupItem value="guitar" data-testid="print-instrument-guitar">
                {{ t('instrument.guitar') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="piano" data-testid="print-instrument-piano">
                {{ t('instrument.piano') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <template v-if="setlistMode === 'floor'">
            <label class="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                :model-value="showTiming"
                data-testid="print-floor-timing-toggle"
                @update:model-value="(v) => (showTiming = v === true)"
              />
              <span>{{ t('print.option.showTiming') }}</span>
            </label>
            <label class="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                :model-value="showCues"
                data-testid="print-floor-cues-toggle"
                @update:model-value="(v) => (showCues = v === true)"
              />
              <span>{{ t('print.option.showCues') }}</span>
            </label>
            <label
              v-if="setlist.notes"
              class="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm"
            >
              <Checkbox
                :model-value="showSetlistNotes"
                data-testid="print-floor-notes-toggle"
                @update:model-value="(v) => (showSetlistNotes = v === true)"
              />
              <span>{{ t('print.option.showNotes') }}</span>
            </label>
          </template>

          <template v-else>
            <div class="flex flex-col gap-1">
              <span id="print-booklet-show" class="text-xs font-medium text-muted-foreground">
                {{ t('print.option.display') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :model-value="displayMode"
                aria-labelledby="print-booklet-show"
                data-testid="print-display"
                @update:model-value="onDisplayChange"
              >
                <ToggleGroupItem value="chordsAndLyrics" data-testid="print-display-chords">
                  {{ t('print.option.chordsAndLyrics') }}
                </ToggleGroupItem>
                <ToggleGroupItem value="lyricsOnly" data-testid="print-display-lyrics">
                  {{ t('print.option.lyricsOnly') }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div class="flex flex-col gap-1">
              <span id="print-booklet-cols" class="text-xs font-medium text-muted-foreground">
                {{ t('print.option.columns') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :model-value="String(columns)"
                aria-labelledby="print-booklet-cols"
                data-testid="print-columns"
                @update:model-value="onColumnsChange"
              >
                <ToggleGroupItem value="1" data-testid="print-columns-1">
                  {{ t('print.option.oneColumn') }}
                </ToggleGroupItem>
                <ToggleGroupItem value="2" data-testid="print-columns-2">
                  {{ t('print.option.twoColumns') }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div class="flex flex-col gap-1">
              <span id="print-booklet-size" class="text-xs font-medium text-muted-foreground">
                {{ t('print.option.textSize') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :model-value="textSize"
                aria-labelledby="print-booklet-size"
                data-testid="print-text-size"
                @update:model-value="onTextSizeChange"
              >
                <ToggleGroupItem value="compact" data-testid="print-size-compact">
                  {{ t('print.option.sizeCompact') }}
                </ToggleGroupItem>
                <ToggleGroupItem value="standard" data-testid="print-size-standard">
                  {{ t('print.option.sizeStandard') }}
                </ToggleGroupItem>
                <ToggleGroupItem value="large" data-testid="print-size-large">
                  {{ t('print.option.sizeLarge') }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <label class="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                :model-value="includeToc"
                data-testid="print-booklet-toc-toggle"
                @update:model-value="(v) => (includeToc = v === true)"
              />
              <span>{{ t('print.option.includeToc') }}</span>
            </label>
          </template>
        </div>

        <p
          v-if="isSetlistRoute && setlistMode === 'booklet' && columns === 2"
          class="text-xs text-muted-foreground md:hidden"
        >
          {{ t('print.option.twoColumnsMobileHint') }}
        </p>

        <p
          v-if="isSetlistRoute && setlistMode === 'floor' && floorPages.length > 1"
          class="text-xs text-muted-foreground"
          data-testid="print-floor-multipage-note"
        >
          {{ t('print.floorMultiPageNote') }}
        </p>

        <Alert
          v-if="
            isSetlistRoute &&
            setlistMode === 'booklet' &&
            preparedBooklet !== null &&
            preparedBooklet.missingCount > 0
          "
          role="status"
          class="text-sm"
          data-testid="print-missing-entries-notice"
        >
          <p>
            {{
              preparedBooklet.missingCount === 1
                ? t('print.missingEntriesNotice.one')
                : format('print.missingEntriesNotice.other', {
                    count: preparedBooklet.missingCount,
                  })
            }}
          </p>
        </Alert>

        <Alert
          v-if="bookletNothingToPrint"
          role="status"
          class="text-sm"
          data-testid="print-booklet-nothing"
        >
          <p>{{ t('print.bookletNothingToPrint') }}</p>
        </Alert>
      </header>

      <!-- Loading state -->
      <div
        v-if="
          loadingEngine ||
          (!isSetlistRoute && songDetail === undefined) ||
          (isSetlistRoute && setlistDetail === null)
        "
        class="flex items-center justify-center gap-2 rounded-xl border bg-card p-8 text-sm text-muted-foreground print:hidden"
        data-testid="print-loading"
      >
        <Spinner />
        <span>{{ t('print.loading') }}</span>
      </div>

      <!-- Engine load error fallback -->
      <Alert
        v-else-if="engineLoadFailed && readiness.shell === 'outdated'"
        role="status"
        class="flex flex-wrap items-center justify-between gap-3 print:hidden"
        data-testid="print-engine-error"
      >
        <p>{{ t('readiness.appOutdated') }}</p>
        <Button type="button" class="min-h-11" @click="readiness.reload()">
          {{ t('action.reload') }}
        </Button>
      </Alert>

      <Alert
        v-else-if="engineLoadFailed"
        role="alert"
        class="flex flex-wrap items-center justify-between gap-3 print:hidden"
        data-testid="print-engine-error"
      >
        <p>{{ t('recovery.chunkFailed') }}</p>
        <Button type="button" class="min-h-11" @click="readiness.reload()">
          {{ t('action.reload') }}
        </Button>
      </Alert>

      <!-- Not found / Empty states -->
      <div
        v-else-if="!isSetlistRoute && song === null"
        class="flex flex-col gap-3 rounded-xl border bg-card p-6 print:hidden"
        data-testid="print-not-found"
      >
        <p class="text-base font-medium">{{ t('song.notFound') }}</p>
      </div>

      <div
        v-else-if="!isSetlistRoute && arrangements.length === 0"
        class="flex flex-col gap-3 rounded-xl border bg-card p-6 print:hidden"
        data-testid="print-empty"
      >
        <p class="text-sm text-muted-foreground">{{ t('print.emptySong') }}</p>
      </div>

      <div
        v-else-if="isSetlistRoute && setlist === null"
        class="flex flex-col gap-3 rounded-xl border bg-card p-6 print:hidden"
        data-testid="print-not-found"
      >
        <p class="text-base font-medium">{{ t('setlists.notFound') }}</p>
      </div>

      <div
        v-else-if="isSetlistRoute && setlistEntries.length === 0"
        class="flex flex-col gap-3 rounded-xl border bg-card p-6 print:hidden"
        data-testid="print-empty"
      >
        <p class="text-sm text-muted-foreground">{{ t('print.emptySetlist') }}</p>
      </div>

      <!-- WYSIWYG Printable Paper Container -->
      <div
        v-else-if="hasPrintableContent"
        class="mx-auto w-full max-w-[8.5in] rounded-xl border border-border p-4 sm:p-8"
        data-print-paper=""
        data-testid="print-paper"
      >
        <PrintChartSheet
          v-if="!isSetlistRoute && preparedSingle !== null"
          :title="preparedSingle.title"
          :alternate-title="preparedSingle.alternateTitle"
          :credits="preparedSingle.credits"
          :arrangement-name="preparedSingle.arrangementName"
          :sounding-key-label="preparedSingle.soundingKeyLabel"
          :effective-capo="preparedSingle.effectiveCapo"
          :shape-key-label="preparedSingle.shapeKeyLabel"
          :tempo="preparedSingle.tempo"
          :tempo-is-bpm="preparedSingle.tempoIsBpm"
          :time="preparedSingle.time"
          :duration-label="preparedSingle.durationLabel"
          :copyright="preparedSingle.copyright"
          :archived="song?.isArchived === 1"
          :layout="preparedSingle.layout"
          :columns="columns"
          :text-size="textSize"
          data-testid="print-sheet-single"
        />

        <StageFloorSheet
          v-else-if="isSetlistRoute && setlist !== null && setlistMode === 'floor'"
          :pages="floorPages"
          :date="setlist.date ?? null"
          :runtime-label="setlistRuntimeLabel"
          :show-timing="showTiming"
          :show-cues="showCues"
        />

        <SetlistBookletSheet
          v-else-if="
            isSetlistRoute &&
            setlist !== null &&
            setlistMode === 'booklet' &&
            preparedBooklet !== null
          "
          :setlist-name="setlist.name"
          :date="setlist.date ?? null"
          :notes="setlist.notes ?? null"
          :runtime-label="setlistRuntimeLabel"
          :toc-rows="preparedBooklet.tocRows"
          :chart-pages="preparedBooklet.chartPages"
          :include-toc="includeToc"
          :columns="columns"
          :text-size="textSize"
        />
      </div>
    </LibraryGate>
  </div>
</template>
