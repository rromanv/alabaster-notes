<script setup lang="ts">
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Share2,
  SlidersHorizontal,
} from '@lucide/vue'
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
import { documentTitle, format, t } from '@/copy'
import { INSTRUMENT_LABELS, INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { NOTATION_OPTIONS, notationShortName } from '@/library/notation-options'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { observe, readOutput } from '@/db/library/live'
import { forgetMissingResult } from '@/router'
import { useLibraryStore } from '@/stores/library'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import type { ChartNotice } from '@/music'
import {
  isInstrumentId,
  isNotationSystem,
  type InstrumentId,
  type NotationSystem,
} from '@/music/light'
import {
  buildFloorSheetPages,
  buildSetlistPrintQuery,
  buildSetlistPrintTitle,
  buildSinglePrintQuery,
  buildSinglePrintTitle,
  formatPrintKeySummary,
  formatSetlistRuntimeSummary,
  isIosStandalonePwa,
  parseSetlistPrintMode,
  parseSetlistPrintQuery,
  parseSinglePrintQuery,
  toIosSafariHref,
  type PrintColumns,
  type PrintDisplay,
  type PrintTextSize,
  type SetlistPrintMode,
} from '@/print/layout'
import type { ChartParseCache } from '@/print/prepare'
import { returnFromMissingSong } from '@/router'
import { summarizeSetlistDuration } from '@/setlists/duration'
import { useReadinessStore } from '@/stores/readiness'

type PrepareModule = typeof import('@/print/prepare')

const route = useRoute()
const router = useRouter()
const readiness = useReadinessStore()

const isSetlistRoute = computed(() => route.name === 'setlist-print')
const songId = computed(() => (isSetlistRoute.value ? '' : String(route.params.songId ?? '')))
const setlistId = computed(() => (isSetlistRoute.value ? String(route.params.setlistId ?? '') : ''))

const library = useLibraryStore()
const output = shallowRef<Awaited<ReturnType<typeof readOutput>>>()
const songDetail = computed(() => output.value?.song)
const setlistDetail = computed(() => output.value?.setlist ?? null)
watch(
  [
    songId,
    setlistId,
    () => library.session,
    () => readiness.resuming,
    () => readiness.libraryStorage,
  ],
  (_, __, cleanup) => {
    output.value = undefined
    const deps = library.writeDeps()
    if (!deps || readiness.resuming || readiness.libraryStorage !== null) return
    const { access, session } = deps
    const selection = isSetlistRoute.value
      ? { setlistId: setlistId.value }
      : { songId: songId.value }
    const subscription = observe(
      () => access.library(),
      async (db) => {
        if (access.library()?.db !== db) return null
        return readOutput(access, session, selection)
      },
      (next) => {
        if (next?.song?.song === null && selection.songId !== undefined)
          forgetMissingResult(selection.songId)
        output.value = next
      },
      () => {
        output.value = null
      },
    )
    cleanup(() => {
      subscription.stop()
    })
  },
  { immediate: true, flush: 'sync' },
)

const headingEl = useTemplateRef<HTMLElement>('headingEl')
useRouteHeading(headingEl)

const initialSingleQuery = parseSinglePrintQuery(route.query)
const initialSetlistQuery = parseSetlistPrintQuery(route.query)
const initialQueryInstrument = isSetlistRoute.value
  ? initialSetlistQuery.instrument
  : initialSingleQuery.instrument
const initialQueryNotation = isSetlistRoute.value
  ? initialSetlistQuery.notation
  : initialSingleQuery.notation

const instrumentPref = usePreference('instrument')
const printInstrument = ref<InstrumentId>(initialQueryInstrument ?? 'guitar')
const instrumentTouched = ref(initialQueryInstrument !== null)

watch(
  () => instrumentPref.value.value,
  (saved) => {
    if (!instrumentTouched.value) printInstrument.value = saved
  },
  { immediate: true },
)

const notationPref = usePreference('notation')
const printNotation = ref<NotationSystem>(initialQueryNotation ?? 'english')
const notationTouched = ref(initialQueryNotation !== null)

watch(
  () => notationPref.value.value,
  (saved) => {
    if (!notationTouched.value) printNotation.value = saved
  },
  { immediate: true },
)

const prepareMod = shallowRef<PrepareModule | null>(null)
const parseCache = shallowRef<ChartParseCache | null>(null)
const loadingEngine = ref(true)
const engineLoadFailed = ref(false)
const printError = ref<string | null>(null)
const optionsOpen = ref(false)
const iosStandalonePwa = isIosStandalonePwa()
const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
const copiedLink = ref(false)
let copyResetTimer: ReturnType<typeof setTimeout> | null = null

let unmounted = false
onUnmounted(() => {
  unmounted = true
  if (copyResetTimer !== null) clearTimeout(copyResetTimer)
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

// --- Single Chart & shared print state ---
const selectedArrangementId = ref<string | null>(initialSingleQuery.arrangementId)
const sessionKey = ref<string | null | undefined>(
  initialSingleQuery.key === null ? undefined : initialSingleQuery.key,
)
const sessionSemitones = ref(initialSingleQuery.shift)
const sessionCapo = ref<number | null>(initialSingleQuery.capo)
const displayMode = ref<PrintDisplay>(
  isSetlistRoute.value ? initialSetlistQuery.display : initialSingleQuery.display,
)
const columns = ref<PrintColumns>(
  isSetlistRoute.value ? initialSetlistQuery.columns : initialSingleQuery.columns,
)
const textSize = ref<PrintTextSize>(
  isSetlistRoute.value ? initialSetlistQuery.size : initialSingleQuery.size,
)

// --- Setlist print state ---
const setlistMode = ref<SetlistPrintMode>(initialSetlistQuery.mode)
const includeToc = ref(initialSetlistQuery.includeToc)
const showTiming = ref(initialSetlistQuery.showTiming)
const showCues = ref(initialSetlistQuery.showCues)
const showSetlistNotes = ref(initialSetlistQuery.showNotes)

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
    return matched ?? null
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
    notation: printNotation.value,
    sessionKey: sessionKey.value,
    sessionSemitones: sessionSemitones.value,
    sessionCapo: sessionCapo.value,
    display: displayMode.value,
    ...(parseCache.value === null ? {} : { cache: parseCache.value }),
  })
})

const setlist = computed(() => setlistDetail.value?.setlist ?? null)
const incomplete = computed(
  () => output.value === null || (isSetlistRoute.value && setlistDetail.value?.incomplete === true),
)
const setlistEntries = computed(() =>
  incomplete.value ? [] : (setlistDetail.value?.entries ?? []),
)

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
    printNotation.value,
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
    notation: printNotation.value,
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
    case 'notationNeedsKey':
      return format('chart.notationNeedsKey', {
        notation: notationShortName(printNotation.value),
      })
    case 'notationUnsupportedQuality':
      return t('chart.notationUnsupportedQuality')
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
  if (songDetail.value?.song === null) return { name: 'library' }
  const arrId =
    songDetail.value === undefined ? selectedArrangementId.value : activeArrangement.value?.id
  return {
    name: 'song',
    params: { songId: songId.value },
    query: arrId ? { arrangement: arrId } : {},
  }
})

const backLabel = computed(() => {
  if (isSetlistRoute.value) return t('print.backToSetlist')
  return backLocation.value.name === 'library' ? t('song.backToLibrary') : t('print.backToSong')
})

// Intercept only an ordinary activation before RouterLink performs a fresh Library visit.
function onPrintBack(event: MouseEvent): void {
  if (event.defaultPrevented || backLocation.value.name !== 'library') return
  event.preventDefault()
  returnFromMissingSong(router)
}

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
  if (isInstrumentId(value)) {
    instrumentTouched.value = true
    printInstrument.value = value
  }
}

function onNotationChange(value: unknown): void {
  if (isNotationSystem(value)) {
    notationTouched.value = true
    printNotation.value = value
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

const hasOptionsPanel = computed(() =>
  isSetlistRoute.value
    ? setlist.value !== null && setlistEntries.value.length > 0
    : preparedSingle.value !== null,
)

const textSizeLabel = computed(() => {
  if (textSize.value === 'compact') return t('print.option.sizeCompact')
  if (textSize.value === 'large') return t('print.option.sizeLarge')
  return t('print.option.sizeStandard')
})

const activeOptionsSummary = computed(() => {
  const sep = ` ${t('print.meta.separator')} `
  const instLabel = t(INSTRUMENT_LABELS[printInstrument.value])
  if (!isSetlistRoute.value) {
    const single = preparedSingle.value
    if (single === null) return null
    const parts: string[] = []
    const keyText =
      formatPrintKeySummary(
        single.soundingKeyDisplay,
        single.effectiveCapo,
        single.shapeKeyDisplay,
      ) ?? singleShiftLabel.value
    if (keyText !== null) parts.push(keyText)
    parts.push(instLabel)
    if (displayMode.value === 'lyricsOnly') parts.push(t('print.option.lyricsOnly'))
    parts.push(columns.value === 2 ? t('print.option.twoColumns') : t('print.option.oneColumn'))
    parts.push(textSizeLabel.value)
    return parts.join(sep)
  }
  if (setlist.value === null || setlistEntries.value.length === 0) return null
  if (setlistMode.value === 'floor') return instLabel
  const parts = [
    instLabel,
    ...(displayMode.value === 'lyricsOnly' ? [t('print.option.lyricsOnly')] : []),
    columns.value === 2 ? t('print.option.twoColumns') : t('print.option.oneColumn'),
    textSizeLabel.value,
  ]
  return parts.join(sep)
})

const safariPrintHref = computed(() => {
  const resolved = isSetlistRoute.value
    ? router.resolve({
        name: 'setlist-print',
        params: { setlistId: setlistId.value },
        query: buildSetlistPrintQuery({
          mode: setlistMode.value,
          instrument: printInstrument.value,
          notation: printNotation.value,
          display: displayMode.value,
          columns: columns.value,
          size: textSize.value,
          includeToc: includeToc.value,
          showTiming: showTiming.value,
          showCues: showCues.value,
          showNotes: showSetlistNotes.value,
        }),
      })
    : router.resolve({
        name: 'song-print',
        params: { songId: songId.value },
        query: buildSinglePrintQuery({
          arrangementId: activeArrangement.value?.id ?? null,
          key:
            preparedSingle.value?.soundingKeyLabel &&
            preparedSingle.value.soundingKeyLabel !== preparedSingle.value.openingKeyLabel
              ? preparedSingle.value.soundingKeyLabel
              : null,
          shift: preparedSingle.value?.openingKeyLabel === null ? sessionSemitones.value : 0,
          capo: preparedSingle.value?.capoApplicable ? preparedSingle.value.effectiveCapo : null,
          instrument: printInstrument.value,
          notation: printNotation.value,
          display: displayMode.value,
          columns: columns.value,
          size: textSize.value,
        }),
      })
  if (
    typeof window !== 'undefined' &&
    window.location.origin &&
    window.location.origin !== 'null'
  ) {
    return new URL(resolved.href, window.location.origin).href
  }
  return resolved.href
})

const safariLaunchHref = computed(() => toIosSafariHref(safariPrintHref.value))

const paper = useTemplateRef<HTMLElement>('paper')
let printing = false
let verifying = false
// A native menu print cannot wait for an IDB ownership read. Only the verified
// toolbar action may expose the preview to the browser's print snapshot.
function beforePrint() {
  if (!printing && paper.value) {
    paper.value.hidden = true
    printError.value = t('print.unavailable')
  }
}
function afterPrint() {
  if (paper.value) paper.value.hidden = false
}
onMounted(() => {
  window.addEventListener('beforeprint', beforePrint)
  window.addEventListener('afterprint', afterPrint)
})
onUnmounted(() => {
  window.removeEventListener('beforeprint', beforePrint)
  window.removeEventListener('afterprint', afterPrint)
})

async function readyForOutput() {
  const preview = output.value
  if (!preview || verifying || !canPrint.value) return false
  const url = safariPrintHref.value
  const stillCurrent = () =>
    !unmounted && preview === output.value && url === safariPrintHref.value && canPrint.value
  verifying = true
  try {
    if ((await preview.verify().catch(() => false)) && stillCurrent()) return true
    if (!unmounted) printError.value = t('print.unavailable')
    return false
  } finally {
    verifying = false
  }
}

async function openSafari() {
  if (await readyForOutput()) window.location.assign(safariLaunchHref.value)
}

async function onSharePrintLink(): Promise<void> {
  if (!canWebShare || !(await readyForOutput())) return
  try {
    await navigator.share({
      title: pageTitle.value,
      url: safariPrintHref.value,
    })
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') return
  }
}

async function onCopyPrintLink(): Promise<void> {
  if (!(await readyForOutput())) return
  try {
    await navigator.clipboard.writeText(safariPrintHref.value)
    if (unmounted) return
    copiedLink.value = true
    if (copyResetTimer !== null) clearTimeout(copyResetTimer)
    copyResetTimer = setTimeout(() => {
      if (!unmounted) copiedLink.value = false
    }, 2000)
  } catch {
    // Clipboard unavailable; Open in Safari and Share remain available.
  }
}

async function onPrintNow(): Promise<void> {
  printError.value = null
  if (!(await readyForOutput())) return
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    printError.value = t('print.unavailable')
    return
  }
  try {
    printing = true
    window.print()
  } catch {
    printError.value = t('print.unavailable')
  } finally {
    printing = false
  }
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-3 sm:gap-5 print:block print:max-w-none">
    <LibraryGate>
      <!-- Compact screen-only toolbar: content leads immediately; Options expand on demand -->
      <header
        class="flex flex-col gap-2.5 rounded-xl border bg-card p-3 sm:p-4 print:hidden"
        data-testid="print-toolbar"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <RouterLink
            :to="backLocation"
            replace
            :aria-label="backLabel"
            :class="cn(buttonVariants({ variant: 'ghost' }), 'min-h-11 shrink-0 px-2 sm:px-2.5')"
            data-testid="print-back"
            @click.capture.left.exact="onPrintBack"
          >
            <ArrowLeft class="size-4" aria-hidden="true" />
            <span class="sm:hidden">{{ t('action.back') }}</span>
            <span class="hidden sm:inline">{{ backLabel }}</span>
          </RouterLink>

          <div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Button
              v-if="hasOptionsPanel"
              type="button"
              :variant="optionsOpen ? 'secondary' : 'outline'"
              class="min-h-11 shrink-0 px-2.5 sm:px-3"
              :aria-expanded="optionsOpen"
              aria-controls="print-options-panel"
              data-testid="print-options-toggle"
              @click="optionsOpen = !optionsOpen"
            >
              <SlidersHorizontal class="size-4" aria-hidden="true" />
              <span>{{ t('print.action.options') }}</span>
            </Button>

            <a
              v-if="iosStandalonePwa && canPrint"
              :href="safariLaunchHref"
              :class="cn(buttonVariants(), 'min-h-11 shrink-0 px-3 sm:px-4')"
              data-testid="print-open-safari"
              @click.prevent="openSafari"
            >
              <ExternalLink class="size-4" aria-hidden="true" />
              <span>{{ t('print.action.openInSafari') }}</span>
            </a>
            <Button
              v-else-if="iosStandalonePwa"
              type="button"
              class="min-h-11 shrink-0 px-3 sm:px-4"
              disabled
              data-testid="print-open-safari"
            >
              <ExternalLink class="size-4" aria-hidden="true" />
              <span>{{ t('print.action.openInSafari') }}</span>
            </Button>
            <Button
              v-else
              type="button"
              class="min-h-11 shrink-0 px-3 sm:px-4"
              :disabled="!canPrint"
              data-testid="print-trigger"
              @click="onPrintNow"
            >
              <Printer class="size-4" aria-hidden="true" />
              <span class="sm:hidden">{{ t('print.action.printShort') }}</span>
              <span class="hidden sm:inline">{{ t('print.action.printNow') }}</span>
            </Button>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h1
              ref="headingEl"
              tabindex="-1"
              class="text-base font-semibold tracking-tight text-foreground"
              data-testid="print-heading"
            >
              {{ t('print.title') }}
            </h1>
            <p
              v-if="activeOptionsSummary"
              class="text-xs text-muted-foreground tabular-nums"
              data-testid="print-options-summary"
            >
              {{ activeOptionsSummary }}
            </p>
          </div>

          <ToggleGroup
            v-if="isSetlistRoute && setlist !== null && setlistEntries.length > 0"
            type="single"
            variant="filter"
            :model-value="setlistMode"
            :aria-label="t('print.mode.label')"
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

        <div
          v-if="iosStandalonePwa"
          class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
        >
          <p
            class="min-w-0 text-xs text-muted-foreground sm:flex-1"
            data-testid="print-ios-standalone-hint"
          >
            {{ t('print.iosStandaloneHint') }}
          </p>
          <div v-if="canPrint" class="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              v-if="canWebShare"
              type="button"
              variant="outline"
              class="min-h-11 px-3"
              data-testid="print-share-link"
              @click="onSharePrintLink"
            >
              <Share2 class="size-4" aria-hidden="true" />
              <span>{{ t('print.action.shareLink') }}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              class="min-h-11 px-3"
              data-testid="print-copy-link"
              @click="onCopyPrintLink"
            >
              <Check v-if="copiedLink" class="size-4" aria-hidden="true" />
              <Copy v-else class="size-4" aria-hidden="true" />
              <span>{{
                copiedLink ? t('print.action.linkCopied') : t('print.action.copyLink')
              }}</span>
            </Button>
          </div>
        </div>

        <LiveRegion role="alert" :text="printError" class="text-sm text-destructive" />
        <LiveRegion
          :text="copiedLink ? t('print.action.linkCopied') : null"
          class="sr-only"
          data-testid="print-copy-status"
        />

        <!-- Collapsible print options panel -->
        <div
          v-if="optionsOpen && hasOptionsPanel"
          id="print-options-panel"
          class="flex flex-col gap-3 border-t pt-3"
          data-testid="print-options-panel"
        >
          <!-- Single Chart controls -->
          <div
            v-if="!isSetlistRoute && preparedSingle !== null"
            class="flex flex-wrap items-end gap-3"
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

            <div class="flex w-full flex-col gap-1 sm:w-auto">
              <span class="text-xs font-medium text-muted-foreground">{{
                t('print.option.key')
              }}</span>
              <div class="flex flex-nowrap items-center gap-1.5" data-testid="print-key-row">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11 shrink-0"
                  :aria-label="t('print.option.keyDown')"
                  data-testid="print-transpose-down"
                  @click="onStepSemitone(-1)"
                >
                  <Minus aria-hidden="true" />
                </Button>
                <NativeSelect
                  v-if="preparedSingle.openingKeyLabel !== null"
                  class="min-w-0 flex-1 sm:w-40 sm:flex-none"
                  :aria-label="t('print.option.key')"
                  :model-value="displayedKeySelectValue"
                  data-testid="print-key-select"
                  @update:model-value="onKeySelect"
                >
                  <option value="">
                    {{
                      format('setlist.entry.keyOriginal', { key: preparedSingle.openingKeyLabel })
                    }}
                  </option>
                  <option v-for="k in singleSelectableKeys" :key="k" :value="k">{{ k }}</option>
                </NativeSelect>
                <span
                  v-else
                  class="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-md border bg-background px-2.5 text-sm font-medium tabular-nums sm:w-28 sm:flex-none"
                  data-testid="print-keyless-shift"
                >
                  {{ singleShiftLabel ?? t('setlist.entry.keyOriginalUnset') }}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  class="size-11 shrink-0"
                  :aria-label="t('print.option.keyUp')"
                  data-testid="print-transpose-up"
                  @click="onStepSemitone(1)"
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div class="flex w-full flex-col gap-1 sm:w-auto">
              <span id="print-single-inst" class="text-xs font-medium text-muted-foreground">
                {{ t('print.option.instrument') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :spacing="1"
                :model-value="printInstrument"
                aria-labelledby="print-single-inst"
                class="grid w-full grid-cols-2 sm:inline-flex sm:w-auto"
                data-testid="print-instrument"
                @update:model-value="onInstrumentChange"
              >
                <ToggleGroupItem
                  v-for="option in INSTRUMENT_OPTIONS"
                  :key="option.value"
                  :value="option.value"
                  class="min-h-11"
                  :data-testid="`print-instrument-${option.value}`"
                >
                  {{ t(option.labelKey) }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <label
              v-if="preparedSingle.capoApplicable"
              class="flex flex-col gap-1 text-xs font-medium text-muted-foreground"
              data-testid="print-capo-field"
            >
              <span>{{ t('print.option.capo') }}</span>
              <NativeSelect
                class="w-36"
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

            <label class="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span>{{ t('settings.notation') }}</span>
              <NativeSelect
                class="min-h-11 w-48"
                :model-value="printNotation"
                :aria-label="t('settings.notation')"
                data-testid="print-notation"
                @update:model-value="onNotationChange"
              >
                <option
                  v-for="option in NOTATION_OPTIONS"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ t(option.labelKey) }}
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

          <!-- Setlist controls -->
          <div
            v-if="isSetlistRoute && setlist !== null && setlistEntries.length > 0"
            class="flex flex-wrap items-end gap-3"
            data-testid="print-setlist-controls"
          >
            <div class="flex w-full flex-col gap-1 sm:w-auto">
              <span id="print-setlist-inst" class="text-xs font-medium text-muted-foreground">
                {{ t('print.option.instrument') }}
              </span>
              <ToggleGroup
                type="single"
                variant="filter"
                :spacing="1"
                :model-value="printInstrument"
                aria-labelledby="print-setlist-inst"
                class="grid w-full grid-cols-2 sm:inline-flex sm:w-auto"
                data-testid="print-instrument"
                @update:model-value="onInstrumentChange"
              >
                <ToggleGroupItem
                  v-for="option in INSTRUMENT_OPTIONS"
                  :key="option.value"
                  :value="option.value"
                  class="min-h-11"
                  :data-testid="`print-instrument-${option.value}`"
                >
                  {{ t(option.labelKey) }}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <label class="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span>{{ t('settings.notation') }}</span>
              <NativeSelect
                class="min-h-11 w-48"
                :model-value="printNotation"
                :aria-label="t('settings.notation')"
                data-testid="print-notation"
                @update:model-value="onNotationChange"
              >
                <option
                  v-for="option in NOTATION_OPTIONS"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ t(option.labelKey) }}
                </option>
              </NativeSelect>
            </label>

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

          <p v-if="!isSetlistRoute || !iosStandalonePwa" class="text-xs text-muted-foreground">
            {{ !isSetlistRoute ? t('print.nonDestructiveNote') : t('print.pdfHint') }}
          </p>
        </div>

        <Alert
          v-for="(notice, idx) in singleNotices"
          :key="`single-notice-${idx}`"
          role="status"
          class="text-sm"
          data-testid="print-toolbar-notice"
        >
          <p>{{ notice }}</p>
        </Alert>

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
        v-if="loadingEngine || output === undefined"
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
      <Alert
        v-else-if="incomplete"
        role="alert"
        class="print:hidden"
        data-testid="print-incomplete"
      >
        {{ t(isSetlistRoute ? 'print.incomplete' : 'print.unavailable') }}
      </Alert>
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
        ref="paper"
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
          :sounding-key-label="preparedSingle.soundingKeyDisplay"
          :effective-capo="preparedSingle.effectiveCapo"
          :shape-key-label="preparedSingle.shapeKeyDisplay"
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
