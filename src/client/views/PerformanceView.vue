<script setup lang="ts">
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ListMusic,
  ListTree,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  X,
} from '@lucide/vue'
import { useEventListener, useTitle } from '@vueuse/core'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LiveRegion from '@/components/LiveRegion.vue'
import ChartSheetPager from '@/components/music/ChartSheetPager.vue'
import ChartView from '@/components/music/ChartView.vue'
import ChordDiagramPopover from '@/components/music/ChordDiagramPopover.vue'
import SongMapRibbon from '@/components/music/SongMapRibbon.vue'
import PerformancePedalDialog from '@/components/performance/PerformancePedalDialog.vue'
import PerformanceSectionDrawer from '@/components/performance/PerformanceSectionDrawer.vue'
import PerformanceSettingsPopover from '@/components/performance/PerformanceSettingsPopover.vue'
import PerformanceSongJumpDialog from '@/components/performance/PerformanceSongJumpDialog.vue'
import SaveTransposedDialog from '@/components/performance/SaveTransposedDialog.vue'
import StagePulseStrip from '@/components/performance/StagePulseStrip.vue'
import TunerDialog from '@/components/performance/TunerDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { documentTitle, documentTitleFor, format, t } from '@/copy'
import { addArrangementFrom } from '@/db/library/operations'
import {
  setSongStageOverride,
  type PerfFontSize,
  type SongStageOverridePatch,
} from '@/db/library/preferences'
import { localRevOf } from '@/db/library/records'
import { updateSetlistEntry } from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { buildSongMap } from '@/library/section-map'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import type { ChartLayout, DisplayChord, ParsedChart } from '@/music'
import {
  clampBpm,
  formatDuration,
  instrumentSupportsCapo,
  parseDurationSeconds,
  parseLightKey,
  readHeader,
  resolveChartTiming,
  type TimeSignature,
} from '@/music/light'
import {
  AutoScroller,
  MIN_DURATION_SCROLL_SECONDS,
  nearestSpeedStep,
} from '@/performance/auto-scroll'
import {
  buildChordDiagramSelection,
  type ChordDiagramSelection,
} from '@/performance/chord-selection'
import type { ResolvedPerformanceDisplay } from '@/performance/key-state'
import { StageMetronome, type MetronomeSnapshot } from '@/performance/metronome'
import { buildNextUpInfo } from '@/performance/next-up'
import { computePageTurnTarget, createPedalGate, measureLineBounds } from '@/performance/page-turn'
import { actionForPedalKey, normalizePedalKey, type PedalBindings } from '@/performance/pedals'
import { PerformingLock } from '@/performance/performing-lock'
import { TRANSPOSE_REFUSAL_COPY } from '@/performance/refusal-copy'
import {
  resolveSheetForSectionAnchor,
  type SheetPaginationResult,
} from '@/performance/sheet-paginate'
import { createSwipeHandler } from '@/performance/swipe'
import { WakeLockController, type WakeLockState } from '@/performance/wake-lock'
import { missingArrangementName, useSetlistDetail } from '@/setlists/use-setlists'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import { fitUtf16, LIMITS } from '../../shared/limits'

type MusicBundle = {
  readonly music: typeof import('@/music')
  readonly keyState: typeof import('@/performance/key-state')
}

const route = useRoute()
const router = useRouter()
const account = useAccountStore()
const readiness = useReadinessStore()
const owner = useOwnerSession()

const isSetlistMode = computed(() => route.name === 'perform-setlist')
const setlistId = computed(() => (isSetlistMode.value ? String(route.params.setlistId ?? '') : ''))
const songIdParam = computed(() => (!isSetlistMode.value ? String(route.params.songId ?? '') : ''))

const setlistDetail = useSetlistDetail(setlistId)
const songDetail = useSongDetail(songIdParam)

// A direct link and a live refresh can both bypass the start button's preflight.
const incomplete = computed(() => isSetlistMode.value && setlistDetail.value?.incomplete === true)
const setlistEntries = computed(() =>
  incomplete.value ? [] : (setlistDetail.value?.entries ?? []),
)

const currentEntryIndex = computed(() => {
  if (!isSetlistMode.value || setlistEntries.value.length === 0) return -1
  const wanted = typeof route.query.entry === 'string' ? route.query.entry : null
  if (wanted !== null) {
    const idx = setlistEntries.value.findIndex((item) => item.entry.id === wanted)
    if (idx >= 0) return idx
  }
  return 0
})

const currentSetlistEntry = computed(() =>
  currentEntryIndex.value >= 0 ? (setlistEntries.value[currentEntryIndex.value] ?? null) : null,
)

const currentSong = computed(() =>
  isSetlistMode.value
    ? (currentSetlistEntry.value?.song ?? null)
    : (songDetail.value?.song ?? null),
)

// Session Arrangement override in setlist mode (resets when switching entries)
const sessionArrangementId = ref<string | null>(null)

const availableArrangements = computed(() => {
  if (isSetlistMode.value) {
    const entry = currentSetlistEntry.value
    if (entry === null || entry.status === 'missing') return []
    return entry.siblings.map((arr) => ({ id: arr.id, name: arr.name }))
  }
  return (songDetail.value?.arrangements ?? []).map((arr) => ({ id: arr.id, name: arr.name }))
})

const currentArrangement = computed(() => {
  if (isSetlistMode.value) {
    const entry = currentSetlistEntry.value
    if (entry === null || entry.status === 'missing') return null
    if (sessionArrangementId.value !== null) {
      return (
        entry.siblings.find((arr) => arr.id === sessionArrangementId.value) ?? entry.arrangement
      )
    }
    return entry.arrangement
  }
  const arrs = songDetail.value?.arrangements ?? []
  const wanted = typeof route.query.arrangement === 'string' ? route.query.arrangement : null
  return arrs.find((entry) => entry.id === wanted) ?? arrs[0] ?? null
})

const activeSessionKey = computed(() =>
  isSetlistMode.value
    ? (currentSetlistEntry.value?.entry.id ?? null)
    : (currentArrangement.value?.id ?? null),
)

const backLocation = computed(() => {
  if (isSetlistMode.value && setlistId.value !== '') {
    return { name: 'setlist', params: { setlistId: setlistId.value } }
  }
  if (!isSetlistMode.value && songIdParam.value !== '') {
    return {
      name: 'song',
      params: { songId: songIdParam.value },
      query: currentArrangement.value ? { arrangement: currentArrangement.value.id } : {},
    }
  }
  return { name: 'library' }
})

const chartTitle = computed(() => {
  if (currentSong.value !== null) return currentSong.value.title
  if (currentSetlistEntry.value !== null) {
    return (
      currentSetlistEntry.value.entry.songTitle ??
      missingArrangementName(currentSetlistEntry.value, t('setlist.unnamedArrangement'))
    )
  }
  return t('perform.title')
})

const headingEl = useTemplateRef<HTMLElement>('headingEl')
useRouteHeading(headingEl)
useTitle(
  computed(() =>
    currentSong.value !== null
      ? documentTitleFor(currentSong.value.title)
      : documentTitle('perform.title'),
  ),
)

// Preferences (PERF-03, MUS-07, PERF-10, E1) ---------------------------------------------------
const sectionIdPrefix = useId()
const instrument = usePreference('instrument')
const notation = usePreference('notation')
const fontSize = usePreference('perf.fontSize', { debounceMs: 250 })
const lineSpacing = usePreference('perf.lineSpacing')
const chordColor = usePreference('perf.chordColor')
const contrast = usePreference('perf.contrast')
const theme = usePreference('perf.theme')
const displayMode = usePreference('perf.display')
const perfLayout = usePreference('perf.layout')
const scrollSpeed = usePreference('perf.scrollSpeed', { debounceMs: 250 })
const swipeNav = usePreference('perf.swipeNav')
const pedalBindings = usePreference('perf.pedalBindings')
const songOverrides = usePreference('perf.songOverrides', { debounceMs: 250 })
const tunerPreset = usePreference('perf.tunerPreset')

const isSheetsLayout = computed(() => perfLayout.value.value === 'sheets')
const isPrinting = ref(false)
const activeSheetIndex = ref(0)
const pendingSheetStart = ref<{ readonly entryId: string; readonly edge: 'last' } | null>(null)
const anchorSectionBlockIndex = ref<number | null>(null)
const sheetPagination = shallowRef<SheetPaginationResult | null>(null)
const sheetCount = computed(() => Math.max(1, sheetPagination.value?.sheets.length ?? 1))

const activeSongId = computed(() => currentSong.value?.id ?? null)
const currentSongOverride = computed(() =>
  activeSongId.value === null ? null : (songOverrides.value.value[activeSongId.value] ?? null),
)
const activeFontSize = computed<PerfFontSize>(
  () => currentSongOverride.value?.fontSize ?? fontSize.value.value,
)
const hasSongFontOverride = computed(() => currentSongOverride.value?.fontSize !== undefined)
const hasSongOverrides = computed(() => currentSongOverride.value !== null)
const activeScrollSpeed = computed(
  () => currentSongOverride.value?.scrollSpeed ?? scrollSpeed.value.value,
)

// Document-root theme & contrast so portaled dialogs and safe areas match (AM6, Neon Major #3).
watch(
  [() => theme.value.value, () => contrast.value.value],
  ([nextTheme, nextContrast]) => {
    if (typeof document === 'undefined') return
    document.documentElement.dataset.perfTheme = nextTheme
    document.documentElement.dataset.perfContrast = nextContrast
  },
  { immediate: true },
)

// Shared Web Lock (`alabaster-performing`) + Wake Lock + Auto-Scroll ---------------------------
const performingLock = new PerformingLock()
const lockState = ref<'pending' | 'granted' | 'failed'>('pending')
const wakeLock = new WakeLockController()
const wakeLockState = ref<WakeLockState>('idle')
const wakeLockDismissed = ref(false)
const autoScroller = new AutoScroller()
const scrolling = ref(false)
const metronome = new StageMetronome()
const metronomeState = ref<MetronomeSnapshot>(metronome.snapshot)
const scrollAreaRef = useTemplateRef<HTMLElement>('scrollAreaRef')
const pedalGate = createPedalGate()
let pendingPageTarget: { readonly top: number; readonly expiresAt: number } | null = null
let pendingSectionIndex: { readonly index: number; readonly expiresAt: number } | null = null

function clearPendingScrollTargets(): void {
  pendingPageTarget = null
  pendingSectionIndex = null
}

const unsubWake = wakeLock.subscribe((next) => {
  wakeLockState.value = next
})
const unsubScroll = autoScroller.subscribe((next) => {
  scrolling.value = next
})
const unsubMetronome = metronome.subscribe((next) => {
  metronomeState.value = next
})

watch(scrollAreaRef, (el) => {
  autoScroller.attach(el)
})

watch(isSheetsLayout, (sheets) => {
  if (sheets) {
    autoScroller.pause()
    clearPendingScrollTargets()
  }
})

// Lazy Music Engine ----------------------------------------------------------------------------
const engine = shallowRef<MusicBundle | null>(null)
const engineLoadFailed = ref(false)

let unmounted = false

async function loadEngine(): Promise<void> {
  try {
    const [music, keyState] = await Promise.all([
      import('@/music'),
      import('@/performance/key-state'),
    ])
    if (unmounted) return
    engine.value = { music, keyState }
  } catch (error: unknown) {
    if (unmounted) return
    engineLoadFailed.value = true
    if (isChunkLoadError(error)) readiness.reportChunkFailure()
  }
}

let lockAttempt = 0

function acquireLock(): void {
  const attempt = ++lockAttempt
  lockState.value = 'pending'
  void performingLock.acquire().then((granted) => {
    if (unmounted || attempt !== lockAttempt) return
    if (granted && performingLock.held) {
      lockState.value = 'granted'
      void wakeLock.start()
      return
    }
    if (performingLock.active) {
      lockState.value = 'failed'
    }
  })
}

function retryLock(): void {
  void performingLock.release().then(() => {
    if (!unmounted) acquireLock()
  })
}

let printMediaQuery: MediaQueryList | null = null
const onPrintMediaChange = (e: MediaQueryListEvent): void => {
  isPrinting.value = e.matches
}

onMounted(() => {
  void loadEngine()
  acquireLock()
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    printMediaQuery = window.matchMedia('print')
    isPrinting.value = printMediaQuery.matches
    printMediaQuery.addEventListener('change', onPrintMediaChange)
  }
})

useEventListener(window, 'beforeprint', () => {
  isPrinting.value = true
})
useEventListener(window, 'afterprint', () => {
  isPrinting.value = false
})

let scrollSectionSyncRaf: number | null = null

function onScrollAreaScroll(): void {
  if (isSheetsLayout.value || scrollSectionSyncRaf !== null) return
  if (typeof requestAnimationFrame !== 'function') {
    activeSectionBlockIndex.value = detectCurrentSectionBlockIndex()
    return
  }
  scrollSectionSyncRaf = requestAnimationFrame(() => {
    scrollSectionSyncRaf = null
    if (!unmounted && !isSheetsLayout.value) {
      activeSectionBlockIndex.value = detectCurrentSectionBlockIndex()
    }
  })
}

onBeforeUnmount(() => {
  unmounted = true
  printMediaQuery?.removeEventListener('change', onPrintMediaChange)
  printMediaQuery = null
  if (scrollSectionSyncRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(scrollSectionSyncRaf)
    scrollSectionSyncRaf = null
  }
  unsubWake()
  unsubScroll()
  unsubMetronome()
  pedalGate.reset()
  clearPendingScrollTargets()
  autoScroller.dispose()
  metronome.dispose()
  void wakeLock.stop()
  // AM15a: Broadcast `performance-ended` strictly AFTER the shared Web Lock settles and releases.
  void performingLock.release().then(() => {
    account.broadcastPerformanceEnded()
  })
  if (typeof document !== 'undefined') {
    delete document.documentElement.dataset.perfTheme
    delete document.documentElement.dataset.perfContrast
  }
})

// Session Key / Capo State (PERF-07, resets per entryId / arrangementId) -----------------------
// `undefined` inherits `entryKeyOverride`; `null` explicitly resets to the chart's original key.
const sessionKey = ref<string | null | undefined>(undefined)
const sessionSemitones = ref(0)
const sessionCapo = ref<number | null>(null)
const applying = ref(false)
const pendingRebase = ref<{
  readonly entryId: string
  readonly expectedRev: number
  readonly hadArrangement: boolean
  readonly hadKey: boolean
  readonly hadCapo: boolean
} | null>(null)
const controlsLocked = computed(
  () => applying.value || pendingRebase.value !== null || readiness.resuming,
)
const applyMessage = ref<string | null>(null)
const statusAnnouncement = ref<string | null>(null)

function resetChartViewState(): void {
  sessionKey.value = undefined
  sessionSemitones.value = 0
  sessionCapo.value = null
  sessionBpm.value = null
  sessionTimeSignature.value = null
  applyMessage.value = null
  activeChord.value = null
  timingOpen.value = false
  sectionsOpen.value = false
  clearPendingScrollTargets()
  pedalGate.reset()
  autoScroller.reset()
  metronome.stop()
  activeSheetIndex.value = 0
  activeSectionBlockIndex.value = -1
  anchorSectionBlockIndex.value = null
  sheetPagination.value = null
  lastPaginationSignature = null
  if (scrollAreaRef.value !== null) scrollAreaRef.value.scrollTop = 0
}

watch(activeSessionKey, () => {
  sessionArrangementId.value = null
  pendingRebase.value = null
  resetChartViewState()
})

watch(currentSetlistEntry, (item) => {
  const pending = pendingRebase.value
  if (pending === null) return
  if (item === null || item.entry.id !== pending.entryId) {
    pendingRebase.value = null
    return
  }
  if (localRevOf(item.entry) >= pending.expectedRev) {
    if (pending.hadArrangement) {
      sessionArrangementId.value = null
    }
    if (pending.hadKey) {
      sessionKey.value = undefined
      sessionSemitones.value = 0
    }
    if (pending.hadCapo) {
      sessionCapo.value = null
    }
    pendingRebase.value = null
  }
})

const parsedChart = computed<ParsedChart | null>(() => {
  const bundle = engine.value
  const arr = currentArrangement.value
  if (bundle === null || arr === null) return null
  return bundle.music.parseChart(arr.source)
})

const resolvedDisplay = computed<ResolvedPerformanceDisplay | null>(() => {
  const bundle = engine.value
  const parsed = parsedChart.value
  if (bundle === null || parsed === null) return null
  return bundle.keyState.resolvePerformanceDisplay({
    parsed,
    instrument: instrument.value.value,
    entryKeyOverride: currentSetlistEntry.value?.entry.keyOverride ?? null,
    entryCapoOverride: currentSetlistEntry.value?.entry.capoOverride ?? null,
    sessionKey: sessionKey.value,
    sessionSemitones: sessionSemitones.value,
    sessionCapo: sessionCapo.value,
    display: displayMode.value.value,
  })
})

const layout = computed<ChartLayout | null>(() => {
  const bundle = engine.value
  const parsed = parsedChart.value
  const resolved = resolvedDisplay.value
  if (bundle === null || parsed === null || resolved === null) return null
  return bundle.music.layoutChart(parsed, {
    ...resolved.options,
    notation: notation.value.value,
  })
})

const customChords = computed(() => {
  const bundle = engine.value
  const parsed = parsedChart.value
  if (bundle === null || parsed === null) return []
  return bundle.music.extractChordDefinitions(parsed).definitions
})

/** Canonical English sounding key (used for key select, setlist keyOverride, and save-as-new). */
const soundingKeyLabel = computed(() => {
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout?.soundingKey == null) return null
  return bundle.music.formatKey(currentLayout.soundingKey)
})

/** Display-formatted sounding key in the active notation (for header badge). */
const soundingKeyDisplay = computed(() => {
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout?.soundingKey == null) return null
  return bundle.music.formatKeyInNotation(currentLayout.soundingKey, notation.value.value)
})

const shapeKeyDisplay = computed(() => {
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout?.shapeKey == null) return null
  return bundle.music.formatKeyInNotation(currentLayout.shapeKey, notation.value.value)
})

const capoApplicable = computed(() => resolvedDisplay.value?.capoApplicable ?? false)
const effectiveCapo = computed(() => resolvedDisplay.value?.effectiveCapo ?? 0)
const hasArrangementChange = computed(() => sessionArrangementId.value !== null)
const hasSessionChanges = computed(
  () =>
    sessionArrangementId.value !== null ||
    sessionKey.value !== undefined ||
    sessionSemitones.value !== 0 ||
    (capoApplicable.value && sessionCapo.value !== null),
)

const keySummaryBadge = computed(() => {
  const parts: string[] = []
  if (soundingKeyDisplay.value !== null) parts.push(soundingKeyDisplay.value)
  if (capoApplicable.value && effectiveCapo.value > 0) {
    parts.push(
      shapeKeyDisplay.value !== null
        ? format('setlist.entry.capoFretWithShape', {
            fret: effectiveCapo.value,
            shape: shapeKeyDisplay.value,
          })
        : format('setlist.entry.capoFret', { fret: effectiveCapo.value }),
    )
  }
  return parts.join(' · ')
})

// Dialogs & Stage Overlays ---------------------------------------------------------------------
const settingsOpen = ref(false)
const settingsTab = ref<'chart' | 'display'>('chart')
const jumpOpen = ref(false)
const sectionsOpen = ref(false)
const pedalsOpen = ref(false)
const saveOpen = ref(false)
const tunerOpen = ref(false)
const timingOpen = ref(false)
const savingArrangement = ref(false)
const saveError = ref<string | null>(null)
const activeSectionBlockIndex = ref(-1)
const activeChord = shallowRef<ChordDiagramSelection | null>(null)

function onToggleKeyBadge(): void {
  if (readiness.resuming || layout.value === null) return
  if (settingsOpen.value && settingsTab.value === 'chart') {
    settingsOpen.value = false
    return
  }
  settingsTab.value = 'chart'
  settingsOpen.value = true
}

watch(incomplete, (blocked) => {
  if (!blocked) return
  jumpOpen.value = false
  settingsOpen.value = false
  sectionsOpen.value = false
  saveOpen.value = false
  activeChord.value = null
})

const anyDialogOpen = computed(
  () =>
    settingsOpen.value ||
    jumpOpen.value ||
    sectionsOpen.value ||
    pedalsOpen.value ||
    saveOpen.value ||
    tunerOpen.value,
)

watch(anyDialogOpen, (open) => {
  if (open) {
    activeChord.value = null
    timingOpen.value = false
  }
})

watch(timingOpen, (open) => {
  if (open) activeChord.value = null
})

watch(tunerOpen, (open, prev) => {
  if (!open && prev) {
    metronome.resetAudioContext()
  }
})

watch(layout, () => {
  activeChord.value = null
})

// Stage Timing ({tempo}/{time} driven pulse, click & 1-bar count-in, E2) -----------------------
const chartTiming = computed(() => {
  if (currentArrangement.value === null) {
    return resolveChartTiming({ tempo: null, time: null })
  }
  const parsedMeta = parsedChart.value?.metadata
  if (parsedMeta !== undefined) {
    return resolveChartTiming({ tempo: parsedMeta.tempo, time: parsedMeta.time })
  }
  const header = readHeader(currentArrangement.value.source)
  return resolveChartTiming({ tempo: header.tempo, time: header.time })
})
const sessionBpm = ref<number | null>(null)
const sessionTimeSignature = ref<TimeSignature | null>(null)
const activeBpm = computed(() => sessionBpm.value ?? chartTiming.value.bpm)
const activeTimeSignature = computed(
  () => sessionTimeSignature.value ?? chartTiming.value.timeSignature,
)
const isTimingOverridden = computed(
  () => sessionBpm.value !== null || sessionTimeSignature.value !== null,
)

watch(
  [activeBpm, activeTimeSignature],
  ([bpm, sig]) => {
    metronome.setBpm(bpm)
    metronome.setTimeSignature(sig)
  },
  { immediate: true },
)

function onAdjustBpm(delta: number): void {
  if (readiness.resuming) return
  sessionBpm.value = clampBpm(activeBpm.value + delta)
}

function onSelectMeter(sig: TimeSignature): void {
  if (readiness.resuming) return
  sessionTimeSignature.value = sig
}

function onResetTiming(): void {
  if (readiness.resuming) return
  sessionBpm.value = null
  sessionTimeSignature.value = null
}

function onTogglePulse(): void {
  if (readiness.resuming) return
  metronome.toggle()
}

function onStartCountIn(): void {
  if (readiness.resuming) return
  metronome.startCountIn()
}

function onToggleClick(): void {
  if (readiness.resuming) return
  metronome.setClickEnabled(!metronomeState.value.clickEnabled)
}

function onRetryAudio(): void {
  if (readiness.resuming) return
  metronome.retryAudio()
}

function onOpenTuner(): void {
  if (readiness.resuming) return
  metronome.stop()
  metronome.resetAudioContext()
  timingOpen.value = false
  activeChord.value = null
  tunerOpen.value = true
}

const songMapEntries = computed(() =>
  layout.value === null ? [] : buildSongMap(layout.value.blocks),
)

const activeVisibleSectionIndices = computed<ReadonlySet<number>>(() => {
  if (isSheetsLayout.value) {
    const onSheet = sheetPagination.value?.sheetSections[activeSheetIndex.value]
    if (onSheet !== undefined && onSheet.length > 0) return new Set(onSheet)
  } else if (activeSectionBlockIndex.value >= 0) {
    return new Set([activeSectionBlockIndex.value])
  }
  const first = songMapEntries.value[0]
  return first === undefined ? new Set() : new Set([first.blockIndex])
})

const isSheetSurfaceActive = computed(
  () =>
    isSheetsLayout.value &&
    !engineLoadFailed.value &&
    readiness.library === 'complete' &&
    lockState.value === 'granted' &&
    !incomplete.value &&
    !(isSetlistMode.value && currentSetlistEntry.value?.status === 'missing') &&
    layout.value !== null,
)

const hasSheetLeadIn = computed(
  () =>
    currentSetlistEntry.value?.status === 'archived' ||
    Boolean(currentSetlistEntry.value?.entry.notes) ||
    resolvedDisplay.value?.modeMismatchFallback === true,
)

watch(
  () => songMapEntries.value.length,
  (len) => {
    if (len < 2) sectionsOpen.value = false
  },
)

const stageCapoApplicable = computed(
  () => resolvedDisplay.value?.capoApplicable ?? instrumentSupportsCapo(instrument.value.value),
)

const chartDurationSeconds = computed(() => {
  const raw =
    parsedChart.value?.metadata.duration[0] ??
    (currentArrangement.value === null
      ? null
      : readHeader(currentArrangement.value.source).duration)
  return parseDurationSeconds(raw)
})

const scrollDurationSeconds = computed(() =>
  chartDurationSeconds.value !== null && chartDurationSeconds.value >= MIN_DURATION_SCROLL_SECONDS
    ? chartDurationSeconds.value
    : null,
)

const formattedScrollDuration = computed(() =>
  scrollDurationSeconds.value === null ? null : formatDuration(scrollDurationSeconds.value),
)

const isDurationScrollActive = computed(
  () =>
    scrollDurationSeconds.value !== null &&
    (currentSongOverride.value?.scrollMode === 'duration' ||
      (currentSongOverride.value?.scrollMode === undefined &&
        currentSongOverride.value?.scrollSpeed === undefined)),
)

watch(
  [isDurationScrollActive, scrollDurationSeconds, activeScrollSpeed],
  ([timed, durationSec, manualSpeed]) => {
    autoScroller.setDurationSeconds(timed ? durationSec : null)
    autoScroller.setSpeed(manualSpeed)
  },
  { immediate: true },
)

function patchCurrentSongOverride(patch: SongStageOverridePatch | null): void {
  if (readiness.resuming) return
  const songId = activeSongId.value
  if (songId === null) return
  const next = setSongStageOverride(songOverrides.value.value, songId, patch)
  void songOverrides.set(next)
}

function onUpdateSongFontSize(next: PerfFontSize): void {
  if (readiness.resuming) return
  if (activeSongId.value !== null) {
    patchCurrentSongOverride({ fontSize: next })
  } else {
    void fontSize.set(next)
  }
}

function onUpdateDefaultFontSize(next: PerfFontSize): void {
  if (readiness.resuming) return
  void fontSize.set(next)
}

function onUpdateDefaultScrollSpeed(next: number): void {
  if (readiness.resuming) return
  void scrollSpeed.set(next)
}

function onResetSongOverrides(): void {
  patchCurrentSongOverride(null)
}

function onOpenPedalsFromDisplay(): void {
  if (readiness.resuming) return
  settingsOpen.value = false
  pedalsOpen.value = true
}

function onUpdatePedalBindings(next: PedalBindings): void {
  if (readiness.resuming) return
  void pedalBindings.set(next)
}

function onSelectChord(payload: {
  readonly mark: DisplayChord
  readonly anchor: HTMLElement
}): void {
  timingOpen.value = false
  if (activeChord.value?.anchor === payload.anchor) {
    activeChord.value = null
    return
  }
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout === null) return
  activeChord.value = buildChordDiagramSelection(
    bundle.music,
    payload.mark,
    payload.anchor,
    currentLayout.capo,
    { notation: notation.value.value, customChords: customChords.value },
  )
}

const suggestedNewArrangementName = computed(() => {
  const baseName = currentArrangement.value?.name ?? t('name.original')
  const suffix =
    soundingKeyLabel.value !== null
      ? `(${soundingKeyLabel.value})`
      : `(${resolvedDisplay.value?.soundingSemitones ?? 0})`
  return fitUtf16(`${baseName} ${suffix}`, LIMITS.arrangementName)
})

function onSelectArrangement(arrangementId: string): void {
  if (controlsLocked.value) return
  if (isSetlistMode.value) {
    const entryArrId = currentSetlistEntry.value?.entry.arrangementId ?? null
    sessionArrangementId.value = arrangementId === entryArrId ? null : arrangementId
    resetChartViewState()
    return
  }
  void router.replace({ query: { ...route.query, arrangement: arrangementId } })
}

function onSelectKey(next: string | null): void {
  if (controlsLocked.value) return
  const entryKey = currentSetlistEntry.value?.entry.keyOverride ?? null
  sessionKey.value = next === null && entryKey === null ? undefined : next
  sessionSemitones.value = 0
  applyMessage.value = null
}

function onStepSemitone(delta: -1 | 1): void {
  if (controlsLocked.value) return
  sessionSemitones.value += delta
  applyMessage.value = null
}

function onSelectCapo(fret: number): void {
  if (controlsLocked.value) return
  sessionCapo.value = fret
  applyMessage.value = null
}

function onResetKeyCapo(): void {
  if (controlsLocked.value) return
  sessionArrangementId.value = null
  sessionKey.value = undefined
  sessionSemitones.value = 0
  sessionCapo.value = null
  applyMessage.value = null
}

async function onApplyToSetlist(): Promise<void> {
  if (controlsLocked.value) return
  const item = currentSetlistEntry.value
  const openingKeyLabel = resolvedDisplay.value?.openingKeyLabel ?? null
  const soundingSemitones = resolvedDisplay.value?.soundingSemitones ?? 0
  if (item === null || setlistId.value === '') return
  if (openingKeyLabel === null && soundingSemitones !== 0) return
  if (openingKeyLabel === null && sessionArrangementId.value === null) return
  const deps = owner.deps()
  if (deps === null) {
    applyMessage.value = t(failureKey('stale'))
    return
  }
  const patch: {
    arrangementId?: string
    keyOverride?: string | null
    capoOverride?: number | null
  } = {}
  if (sessionArrangementId.value !== null) {
    patch.arrangementId = sessionArrangementId.value
  }
  if (openingKeyLabel !== null && soundingKeyLabel.value !== null) {
    const orig = parseLightKey(openingKeyLabel)
    const sounding = parseLightKey(soundingKeyLabel.value)
    const isSamePitchAndMode =
      orig !== null &&
      sounding !== null &&
      orig.chroma === sounding.chroma &&
      orig.mode === sounding.mode
    patch.keyOverride = isSamePitchAndMode ? null : soundingKeyLabel.value
  }
  if (capoApplicable.value) {
    patch.capoOverride = effectiveCapo.value === 0 ? null : effectiveCapo.value
  }
  if (Object.keys(patch).length === 0) return
  const submittedRev = localRevOf(item.entry)
  const expectedRev = submittedRev + 1
  applying.value = true
  try {
    const result = await updateSetlistEntry(deps, {
      setlistId: setlistId.value,
      entryId: item.entry.id,
      rev: submittedRev,
      patch,
    })
    if (currentSetlistEntry.value?.entry.id !== item.entry.id) return
    if (result.kind === 'ok') {
      // Pin session and keep controls guarded until liveQuery reaches the saved revision (or newer).
      const hadArrangement = 'arrangementId' in patch
      const hadKey = 'keyOverride' in patch
      const hadCapo = 'capoOverride' in patch
      if (localRevOf(currentSetlistEntry.value.entry) >= expectedRev) {
        if (hadArrangement) sessionArrangementId.value = null
        if (hadKey) {
          sessionKey.value = undefined
          sessionSemitones.value = 0
        }
        if (hadCapo) sessionCapo.value = null
        pendingRebase.value = null
      } else {
        if (hadKey) {
          sessionSemitones.value = 0
          sessionKey.value = patch.keyOverride
        }
        if (hadCapo) {
          sessionCapo.value = patch.capoOverride ?? 0
        }
        pendingRebase.value = {
          entryId: item.entry.id,
          expectedRev,
          hadArrangement,
          hadKey,
          hadCapo,
        }
      }
    }
    applyMessage.value =
      result.kind === 'ok' ? t('perform.appliedToSetlist') : t(failureKey(result.kind))
  } finally {
    applying.value = false
  }
}

function openSaveAsNew(): void {
  if (readiness.resuming) return
  saveError.value = null
  settingsOpen.value = false
  saveOpen.value = true
}

async function onConfirmSaveTransposed(name: string): Promise<void> {
  if (readiness.resuming) return
  const bundle = engine.value
  const parsed = parsedChart.value
  const resolved = resolvedDisplay.value
  const song = currentSong.value
  if (bundle === null || parsed === null || resolved === null || song === null) return
  if (resolved.transposeRequest === null) {
    saveError.value = t('perform.saveAsArrangementNoTranspose')
    return
  }
  const deps = owner.deps()
  if (deps === null) {
    saveError.value = t(failureKey('stale'))
    return
  }
  const transposed = bundle.music.transposeSource(parsed, resolved.transposeRequest)
  if (!transposed.ok) {
    saveError.value = t(TRANSPOSE_REFUSAL_COPY[transposed.reason])
    return
  }
  savingArrangement.value = true
  saveError.value = null
  try {
    const result = await addArrangementFrom(deps, {
      songId: song.id,
      sourceId: currentArrangement.value?.id ?? null,
      name,
      source: transposed.text,
    })
    if (result.kind === 'ok') {
      saveOpen.value = false
      statusAnnouncement.value = format('perform.savedArrangement', { name })
      return
    }
    saveError.value = t(failureKey(result.kind))
  } finally {
    savingArrangement.value = false
  }
}

// Navigation, Section Jump, Page Turning & HID Pedals (PERF-04, PERF-05, PERF-09, PERF-10) -----
const canGoPrevious = computed(() => isSetlistMode.value && currentEntryIndex.value > 0)
const canGoNext = computed(
  () =>
    isSetlistMode.value &&
    currentEntryIndex.value >= 0 &&
    currentEntryIndex.value < setlistEntries.value.length - 1,
)

const nextSetlistEntry = computed(() =>
  canGoNext.value ? (setlistEntries.value[currentEntryIndex.value + 1] ?? null) : null,
)

const nextUpInfo = computed(() =>
  buildNextUpInfo(nextSetlistEntry.value, {
    capoApplicable: stageCapoApplicable.value,
    fallbackArrangementName: t('setlist.unnamedArrangement'),
    notation: notation.value.value,
  }),
)

const nextUpKeyBadge = computed(() => {
  const info = nextUpInfo.value
  if (info === null) return null
  const parts: string[] = []
  if (info.effectiveKey !== null) parts.push(info.effectiveKey)
  if (info.effectiveCapo > 0) {
    parts.push(format('setlist.entry.capoFret', { fret: info.effectiveCapo }))
  }
  return parts.length > 0 ? parts.join(' · ') : null
})

const nextUpTempoBadge = computed(() => {
  const info = nextUpInfo.value
  if (info?.tempo == null) return null
  return info.tempoIsBpm ? format('perform.tempoBpm', { bpm: info.tempo }) : info.tempo
})

function goToEntry(entryId: string, options?: { readonly startAt?: 'first' | 'last' }): void {
  if (!isSetlistMode.value || incomplete.value || setlistId.value === '') return
  activeChord.value = null
  clearPendingScrollTargets()
  autoScroller.pause()
  pendingSheetStart.value = options?.startAt === 'last' ? { entryId, edge: 'last' } : null
  void router.replace({
    name: 'perform-setlist',
    params: { setlistId: setlistId.value },
    query: { entry: entryId },
  })
}

function goPrevious(): void {
  if (!canGoPrevious.value) return
  const prev = setlistEntries.value[currentEntryIndex.value - 1]
  if (prev !== undefined) goToEntry(prev.entry.id, { startAt: 'first' })
}

function goNext(): void {
  if (!canGoNext.value) return
  const next = setlistEntries.value[currentEntryIndex.value + 1]
  if (next !== undefined) goToEntry(next.entry.id, { startAt: 'first' })
}

function setSheetIndex(index: number): void {
  const maxIndex = Math.max(0, sheetCount.value - 1)
  const clamped = Math.max(0, Math.min(maxIndex, index))
  const changed = clamped !== activeSheetIndex.value
  activeChord.value = null
  timingOpen.value = false
  pendingSheetStart.value = null
  activeSheetIndex.value = clamped
  activeSectionBlockIndex.value = -1
  const pagination = sheetPagination.value
  const startingSection = pagination?.sheetSections[clamped]?.find(
    (blockIdx) => pagination.sectionToSheet.get(blockIdx) === clamped,
  )
  anchorSectionBlockIndex.value = startingSection ?? null
  if (changed) {
    statusAnnouncement.value = format('perform.sheet.indicator', {
      current: clamped + 1,
      total: sheetCount.value,
    })
  }
}

function advanceSheetOrSong(): void {
  activeChord.value = null
  timingOpen.value = false
  if (activeSheetIndex.value < sheetCount.value - 1) {
    setSheetIndex(activeSheetIndex.value + 1)
    return
  }
  if (canGoNext.value) {
    goNext()
  }
}

function retreatSheetOrSong(): void {
  activeChord.value = null
  timingOpen.value = false
  if (activeSheetIndex.value > 0) {
    setSheetIndex(activeSheetIndex.value - 1)
    return
  }
  if (canGoPrevious.value) {
    const prev = setlistEntries.value[currentEntryIndex.value - 1]
    if (prev !== undefined) goToEntry(prev.entry.id, { startAt: 'last' })
  }
}

const canRetreatSheet = computed(() => activeSheetIndex.value > 0 || canGoPrevious.value)
const canAdvanceSheet = computed(
  () => activeSheetIndex.value < sheetCount.value - 1 || canGoNext.value,
)

function paginationSignature(result: SheetPaginationResult, columnCount: 1 | 2): string {
  const parts: string[] = [String(columnCount), String(result.sheets.length)]
  for (const sheet of result.sheets) {
    parts.push(
      sheet.columns
        .map((col) =>
          col.map((f) => `${f.blockIndex}:${f.fragmentIndex}:${f.lines.length}`).join(','),
        )
        .join('|'),
    )
  }
  return parts.join('/')
}

let lastPaginationSignature: string | null = null

function onPaginationChange(payload: {
  readonly result: SheetPaginationResult
  readonly columnCount: 1 | 2
  readonly measured: boolean
}): void {
  const nextSig = paginationSignature(payload.result, payload.columnCount)
  const layoutChanged = lastPaginationSignature !== null && lastPaginationSignature !== nextSig
  lastPaginationSignature = nextSig
  sheetPagination.value = payload.result
  const pending = pendingSheetStart.value
  if (
    pending !== null &&
    payload.measured &&
    activeSessionKey.value === pending.entryId &&
    layout.value !== null
  ) {
    pendingSheetStart.value = null
    const targetIndex = Math.max(0, payload.result.sheets.length - 1)
    activeSheetIndex.value = targetIndex
    activeSectionBlockIndex.value = -1
    const startingSection = payload.result.sheetSections[targetIndex]?.find(
      (blockIdx) => payload.result.sectionToSheet.get(blockIdx) === targetIndex,
    )
    anchorSectionBlockIndex.value = startingSection ?? null
    return
  }
  if (layoutChanged) {
    activeChord.value = null
    activeSheetIndex.value = resolveSheetForSectionAnchor(
      anchorSectionBlockIndex.value,
      activeSheetIndex.value,
      payload.result,
    )
  } else {
    const maxIndex = Math.max(0, payload.result.sheets.length - 1)
    if (activeSheetIndex.value > maxIndex) activeSheetIndex.value = maxIndex
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function detectCurrentSectionBlockIndex(): number {
  const entries = songMapEntries.value
  if (entries.length === 0) return -1
  if (isSheetsLayout.value) {
    const onSheet = sheetPagination.value?.sheetSections[activeSheetIndex.value]
    if (
      activeSectionBlockIndex.value >= 0 &&
      onSheet !== undefined &&
      onSheet.includes(activeSectionBlockIndex.value)
    ) {
      return activeSectionBlockIndex.value
    }
    return onSheet?.[0] ?? entries[0]?.blockIndex ?? -1
  }
  const container = scrollAreaRef.value
  if (container === null) return entries[0]?.blockIndex ?? -1
  const containerTop = container.getBoundingClientRect().top + 32
  let current = entries[0]?.blockIndex ?? -1
  for (const entry of entries) {
    const el = document.getElementById(`${sectionIdPrefix}-${entry.blockIndex}`)
    if (el === null) continue
    if (el.getBoundingClientRect().top <= containerTop) {
      current = entry.blockIndex
    } else {
      break
    }
  }
  return current
}

function openSectionsDrawer(): void {
  if (readiness.resuming) return
  activeChord.value = null
  activeSectionBlockIndex.value = detectCurrentSectionBlockIndex()
  sectionsOpen.value = true
}

function jumpToSection(blockIndex: number): boolean {
  if (isSheetsLayout.value) {
    const targetSheet = sheetPagination.value?.sectionToSheet.get(blockIndex)
    if (targetSheet === undefined) return false
    autoScroller.pause()
    activeChord.value = null
    timingOpen.value = false
    pendingSheetStart.value = null
    activeSectionBlockIndex.value = blockIndex
    anchorSectionBlockIndex.value = blockIndex
    activeSheetIndex.value = targetSheet
    void nextTick(() => {
      const sectionEl = document.getElementById(`${sectionIdPrefix}-${blockIndex}`)
      const heading = sectionEl?.querySelector<HTMLElement>('h3')
      heading?.focus({ preventScroll: true })
    })
    return true
  }
  const container = scrollAreaRef.value
  const sectionEl = document.getElementById(`${sectionIdPrefix}-${blockIndex}`)
  if (container === null || sectionEl === null) return false
  autoScroller.pause()
  activeChord.value = null
  clearPendingScrollTargets()
  activeSectionBlockIndex.value = blockIndex
  const topOffset =
    sectionEl.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop -
    16
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
  const targetTop = Math.max(0, Math.min(maxTop, Math.round(topOffset)))
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: targetTop, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  } else {
    container.scrollTop = targetTop
  }
  void nextTick(() => {
    const heading = sectionEl.querySelector<HTMLElement>('h3')
    heading?.focus({ preventScroll: true })
  })
  return true
}

function jumpRelativeSection(delta: -1 | 1): void {
  const entries = songMapEntries.value
  if (entries.length < 2) return
  const now = Date.now()
  const idx =
    pendingSectionIndex !== null && now < pendingSectionIndex.expiresAt
      ? Math.min(entries.length - 1, Math.max(0, pendingSectionIndex.index))
      : entries.findIndex((entry) => entry.blockIndex === detectCurrentSectionBlockIndex())
  const nextIndex = Math.min(entries.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + delta))
  const target = entries[nextIndex]
  if (target !== undefined && jumpToSection(target.blockIndex)) {
    pendingSectionIndex = prefersReducedMotion() ? null : { index: nextIndex, expiresAt: now + 450 }
  }
}

function pageScroll(direction: -1 | 1): void {
  autoScroller.pause()
  activeChord.value = null
  pendingSectionIndex = null
  const el = scrollAreaRef.value
  if (el === null) return
  const now = Date.now()
  const baseScrollTop =
    pendingPageTarget !== null && now < pendingPageTarget.expiresAt
      ? pendingPageTarget.top
      : el.scrollTop
  const result = computePageTurnTarget({
    scrollTop: baseScrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    direction,
    lineBounds: measureLineBounds(el),
  })
  if (!result.moved) return
  const reduced = prefersReducedMotion()
  pendingPageTarget = reduced ? null : { top: result.targetTop, expiresAt: now + 450 }
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({ top: result.targetTop, behavior: reduced ? 'auto' : 'smooth' })
  } else {
    el.scrollTop = result.targetTop
  }
}

function onResetAutoScroll(): void {
  clearPendingScrollTargets()
  autoScroller.reset()
}

function stepSpeed(delta: -1 | 1): void {
  if (readiness.resuming) return
  const base = isDurationScrollActive.value
    ? autoScroller.currentPxPerSec() > 0
      ? nearestSpeedStep(autoScroller.currentPxPerSec())
      : activeScrollSpeed.value
    : activeScrollSpeed.value
  const next = Math.min(10, Math.max(1, base + delta))
  if (activeSongId.value !== null) {
    patchCurrentSongOverride({ scrollSpeed: next, scrollMode: 'manual' })
  } else {
    void scrollSpeed.set(next)
  }
}

function toggleDurationScrollMode(): void {
  if (readiness.resuming || scrollDurationSeconds.value === null) return
  if (isDurationScrollActive.value) {
    const rate = autoScroller.currentPxPerSec()
    const base = rate > 0 ? nearestSpeedStep(rate) : activeScrollSpeed.value
    patchCurrentSongOverride({ scrollSpeed: base, scrollMode: 'manual' })
  } else {
    patchCurrentSongOverride({ scrollSpeed: null, scrollMode: 'duration' })
  }
}

const swipe = createSwipeHandler({
  enabled: () =>
    (isSheetsLayout.value || isSetlistMode.value) &&
    swipeNav.value.value &&
    !anyDialogOpen.value &&
    !readiness.resuming,
  onPrevious: () => {
    if (isSheetsLayout.value) retreatSheetOrSong()
    else goPrevious()
  },
  onNext: () => {
    if (isSheetsLayout.value) advanceSheetOrSong()
    else goNext()
  },
})

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.closest('[role="slider"], [role="dialog"]:not([data-chord-popover])') !== null
}

function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('[data-chord-popover]') !== null) return false
  return target.closest('button, a[href], summary, [role="button"], [role="menuitem"]') !== null
}

// Single source of truth for stage keyboard & Bluetooth HID pedal input (replaces C1 listener).
useEventListener(
  window,
  'keydown',
  (event: KeyboardEvent) => {
    if (event.defaultPrevented || anyDialogOpen.value || readiness.resuming) return
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (isEditableTarget(event.target)) return
    const normalized = normalizePedalKey(event)
    if (normalized === null) return
    const action = actionForPedalKey(pedalBindings.value.value, normalized)
    if (action === null) return
    if (
      (normalized === 'Space' || normalized === 'Enter') &&
      isInteractiveControlTarget(event.target)
    ) {
      return
    }

    // Always claim bound keys (including suppressed repeats/bounces) to block native scroll/double-toggle.
    event.preventDefault()
    event.stopPropagation()
    const decision = pedalGate.allow(event.repeat)
    if (!decision.allowed) return

    activeChord.value = null
    timingOpen.value = false
    switch (action) {
      case 'pageDown':
        if (isSheetsLayout.value) advanceSheetOrSong()
        else pageScroll(1)
        break
      case 'pageUp':
        if (isSheetsLayout.value) retreatSheetOrSong()
        else pageScroll(-1)
        break
      case 'nextSong':
        goNext()
        break
      case 'prevSong':
        goPrevious()
        break
      case 'toggleAutoScroll':
        if (!isSheetsLayout.value) autoScroller.toggle()
        break
      case 'nextSection':
        jumpRelativeSection(1)
        break
      case 'prevSection':
        jumpRelativeSection(-1)
        break
    }
  },
  { capture: true },
)

const missingEntryName = computed(() =>
  currentSetlistEntry.value === null
    ? t('setlist.unnamedArrangement')
    : missingArrangementName(currentSetlistEntry.value, t('setlist.unnamedArrangement')),
)
</script>

<template>
  <div
    class="flex h-dvh flex-col overflow-hidden bg-background text-foreground"
    data-testid="performance-view"
    :data-perf-layout="perfLayout.value.value"
    :data-perf-font="String(activeFontSize)"
    :data-perf-spacing="lineSpacing.value.value"
    :data-perf-chord-color="chordColor.value.value"
  >
    <!-- Top Performance Header -->
    <header
      class="flex shrink-0 items-center justify-between gap-1 border-b bg-background/95 pt-[calc(0.75rem+env(safe-area-inset-top))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-2 pl-[max(0.5rem,env(safe-area-inset-left))] sm:gap-2 sm:pr-[max(0.75rem,env(safe-area-inset-right))] sm:pl-[max(0.75rem,env(safe-area-inset-left))]"
      data-testid="perf-header"
    >
      <div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <RouterLink
          :to="backLocation"
          replace
          :class="cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-11 shrink-0')"
          :aria-label="t('perform.exit')"
          data-testid="perf-exit"
        >
          <ArrowLeft aria-hidden="true" />
        </RouterLink>
        <div class="flex min-w-0 flex-1 flex-col">
          <h1
            ref="headingEl"
            tabindex="-1"
            class="truncate text-base font-semibold tracking-tight sm:text-lg"
            data-testid="perf-title"
          >
            {{ chartTitle }}
          </h1>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span
              v-if="isSetlistMode && setlistEntries.length > 0"
              class="tabular-nums"
              data-testid="perf-position"
            >
              {{
                format('perform.position', {
                  current: currentEntryIndex + 1,
                  total: setlistEntries.length,
                })
              }}
            </span>
            <button
              v-if="keySummaryBadge"
              type="button"
              data-perf-key-trigger
              :disabled="readiness.resuming"
              :aria-label="format('perform.settings.openChart', { summary: keySummaryBadge })"
              class="inline-flex min-h-7 items-center rounded-md bg-key-pill px-2 py-0.5 font-mono text-xs font-semibold text-key-pill-fg transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="perf-key-summary"
              @click="onToggleKeyBadge"
            >
              {{ keySummaryBadge }}
            </button>
          </div>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1" :inert="readiness.resuming">
        <Button
          v-if="songMapEntries.length >= 2"
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="readiness.resuming"
          :aria-label="t('perform.sections')"
          data-testid="perf-open-sections"
          @click="openSectionsDrawer"
        >
          <ListTree aria-hidden="true" />
        </Button>
        <Button
          v-if="isSetlistMode && setlistEntries.length > 0"
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="readiness.resuming"
          :aria-label="t('perform.songJump')"
          data-testid="perf-open-jump"
          @click="jumpOpen = true"
        >
          <ListMusic aria-hidden="true" />
        </Button>
        <PerformanceSettingsPopover
          v-model:open="settingsOpen"
          v-model:active-tab="settingsTab"
          :has-chart="layout !== null"
          :arrangements="availableArrangements"
          :selected-arrangement-id="currentArrangement?.id ?? null"
          :has-arrangement-change="hasArrangementChange"
          :instrument="instrument.value.value"
          :capo-applicable="capoApplicable"
          :opening-key-label="resolvedDisplay?.openingKeyLabel ?? null"
          :sounding-key-label="soundingKeyLabel"
          :sounding-key-display="soundingKeyDisplay"
          :shape-key-display="shapeKeyDisplay"
          :chart-bpm="chartTiming.hasChartTempo ? chartTiming.bpm : null"
          :sounding-semitones="resolvedDisplay?.soundingSemitones ?? 0"
          :effective-capo="effectiveCapo"
          :in-setlist="isSetlistMode && currentSetlistEntry !== null"
          :has-session-changes="hasSessionChanges"
          :applying="controlsLocked"
          :apply-message="applyMessage"
          :font-size="activeFontSize"
          :default-font-size="fontSize.value.value"
          :default-scroll-speed="scrollSpeed.value.value"
          :has-song="activeSongId !== null"
          :has-song-font-override="hasSongFontOverride"
          :has-song-overrides="hasSongOverrides"
          :line-spacing="lineSpacing.value.value"
          :chord-color="chordColor.value.value"
          :contrast="contrast.value.value"
          :theme="theme.value.value"
          :display="displayMode.value.value"
          :layout="perfLayout.value.value"
          :notation="notation.value.value"
          :swipe-nav="swipeNav.value.value"
          :has-setlist="isSetlistMode"
          @select-arrangement="onSelectArrangement"
          @update:instrument="(v) => void instrument.set(v)"
          @select-key="onSelectKey"
          @step-semitone="onStepSemitone"
          @select-capo="onSelectCapo"
          @reset-key-capo="onResetKeyCapo"
          @apply-to-setlist="onApplyToSetlist"
          @open-save-as-new="openSaveAsNew"
          @update:song-font-size="onUpdateSongFontSize"
          @update:default-font-size="onUpdateDefaultFontSize"
          @update:default-scroll-speed="onUpdateDefaultScrollSpeed"
          @reset-song-overrides="onResetSongOverrides"
          @open-pedals="onOpenPedalsFromDisplay"
          @update:line-spacing="(v) => void lineSpacing.set(v)"
          @update:chord-color="(v) => void chordColor.set(v)"
          @update:contrast="(v) => void contrast.set(v)"
          @update:theme="(v) => void theme.set(v)"
          @update:display="(v) => void displayMode.set(v)"
          @update:layout="(v) => void perfLayout.set(v)"
          @update:notation="(v) => void notation.set(v)"
          @update:swipe-nav="(v) => void swipeNav.set(v)"
        />
      </div>
    </header>

    <!-- Stage Timing BPM Pulse Strip & Offline Tuner Bar (Slice E2) -->
    <StagePulseStrip
      v-if="lockState === 'granted' && layout !== null"
      :bpm="activeBpm"
      :time-signature="activeTimeSignature"
      :has-chart-tempo="chartTiming.hasChartTempo"
      :is-overridden="isTimingOverridden"
      :running="metronomeState.running"
      :click-enabled="metronomeState.clickEnabled"
      :audio-status="metronomeState.audioStatus"
      :current-beat="metronomeState.currentBeat"
      :timing-open="timingOpen"
      :disabled="readiness.resuming"
      @update:timing-open="(val) => (timingOpen = val)"
      @toggle-pulse="onTogglePulse"
      @start-count-in="onStartCountIn"
      @toggle-click="onToggleClick"
      @retry-audio="onRetryAudio"
      @adjust-bpm="onAdjustBpm"
      @select-meter="onSelectMeter"
      @reset-timing="onResetTiming"
      @open-tuner="onOpenTuner"
    />

    <!-- Compact Inline Song Map Strip (jumps directly to section's sheet or scroll position) -->
    <div
      v-if="lockState === 'granted' && layout !== null && songMapEntries.length >= 2"
      class="shrink-0 border-b bg-background/95 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))] [@media(max-height:480px)]:hidden"
      data-testid="perf-song-map"
    >
      <div class="mx-auto max-w-6xl">
        <SongMapRibbon
          :entries="songMapEntries"
          :section-id-prefix="sectionIdPrefix"
          :active-block-indices="activeVisibleSectionIndices"
          compact
          @select="jumpToSection"
        />
      </div>
    </div>

    <!-- Non-disruptive Wake Lock Unavailable Banner (PERF-06, COPY.md) -->
    <div
      v-if="wakeLockState === 'unavailable' && !wakeLockDismissed"
      class="shrink-0 border-b pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] py-2"
    >
      <Alert
        role="status"
        class="mx-auto flex max-w-3xl items-center justify-between gap-2 py-2"
        data-testid="wake-lock-banner"
      >
        <p class="text-sm">{{ t('perform.wakeLockUnavailable') }}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11 shrink-0"
          :aria-label="t('perform.dismissNotice')"
          data-testid="wake-lock-dismiss"
          @click="wakeLockDismissed = true"
        >
          <X aria-hidden="true" />
        </Button>
      </Alert>
    </div>

    <LiveRegion :text="statusAnnouncement" class="sr-only" />

    <!-- Paginated Two-Column Sheets Reading Surface (Default) -->
    <template v-if="isSheetSurfaceActive && layout !== null">
      <div
        role="region"
        :aria-label="chartTitle"
        tabindex="0"
        class="flex min-h-0 flex-1 flex-col overflow-hidden pt-3 pr-[max(1rem,env(safe-area-inset-right))] pb-1 pl-[max(1rem,env(safe-area-inset-left))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring print:hidden"
        data-testid="perf-sheet-surface"
        @touchstart.passive="swipe.onTouchStart"
        @touchmove.passive="swipe.onTouchMove"
        @touchend="swipe.onTouchEnd"
        @touchcancel="swipe.onTouchCancel"
      >
        <ChartSheetPager
          :key="`${activeSessionKey ?? 'none'}:${currentArrangement?.id ?? 'none'}`"
          :layout="layout"
          :sheet-index="activeSheetIndex"
          :font-size="activeFontSize"
          :line-spacing="lineSpacing.value.value"
          :section-id-prefix="sectionIdPrefix"
          :song-lang="currentSong?.language ?? null"
          :has-lead-in="hasSheetLeadIn"
          interactive-chords
          @select-chord="onSelectChord"
          @update:sheet-index="setSheetIndex"
          @pagination-change="onPaginationChange"
        >
          <template #lead-in>
            <div
              v-if="currentSetlistEntry?.status === 'archived'"
              class="flex items-center gap-2"
              data-testid="perf-archived-badge"
            >
              <Badge variant="outline">{{ t('setlist.archivedBadge') }}</Badge>
              <span class="text-sm text-muted-foreground">{{ t('perform.archivedNotice') }}</span>
            </div>

            <p
              v-if="currentSetlistEntry?.entry.notes"
              class="rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground whitespace-pre-wrap"
              data-testid="perf-entry-notes"
            >
              {{ currentSetlistEntry.entry.notes }}
            </p>

            <Alert
              v-if="resolvedDisplay?.modeMismatchFallback"
              role="status"
              data-testid="perf-mode-mismatch"
            >
              <p>{{ t('perform.modeMismatchNotice') }}</p>
            </Alert>
          </template>
        </ChartSheetPager>
      </div>

      <!-- Full-song print fallback mounted only while printing from Sheets mode -->
      <div v-if="isPrinting" class="hidden print:block" data-testid="perf-print-fallback">
        <ChartView :layout="layout" performance :song-lang="currentSong?.language ?? null" />
      </div>
    </template>

    <!-- Scrollable Chart Reading Surface (Scroll Mode & Status Fallbacks) -->
    <div
      v-else
      ref="scrollAreaRef"
      role="region"
      :aria-label="chartTitle"
      tabindex="0"
      class="min-h-0 flex-1 overflow-y-auto pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] py-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      data-testid="perf-scroll-area"
      @scroll.passive="onScrollAreaScroll"
      @wheel.passive="clearPendingScrollTargets()"
      @touchstart.passive="
        (e) => {
          clearPendingScrollTargets()
          swipe.onTouchStart(e)
        }
      "
      @touchmove.passive="swipe.onTouchMove"
      @touchend="swipe.onTouchEnd"
      @touchcancel="swipe.onTouchCancel"
    >
      <div class="mx-auto flex max-w-3xl flex-col gap-4">
        <!-- AM7: Outdated window fallback only if lazy chunk actually failed -->
        <Alert
          v-if="engineLoadFailed && readiness.shell === 'outdated'"
          role="status"
          class="flex flex-wrap items-center justify-between gap-3"
          data-testid="perf-outdated-fallback"
        >
          <p>{{ t('readiness.appOutdated') }}</p>
          <Button type="button" @click="readiness.reload()">
            {{ t('action.reload') }}
          </Button>
        </Alert>

        <Alert
          v-else-if="engineLoadFailed"
          role="alert"
          class="flex flex-wrap items-center justify-between gap-3"
        >
          <p>{{ t('recovery.chunkFailed') }}</p>
          <Button type="button" @click="readiness.reload()">
            {{ t('action.reload') }}
          </Button>
        </Alert>

        <div
          v-else-if="readiness.library !== 'complete'"
          class="flex flex-col gap-3 rounded-lg border bg-card p-6"
          data-testid="perf-not-ready"
        >
          <p class="text-muted-foreground">{{ t('perform.notReady') }}</p>
          <div>
            <RouterLink
              :to="{ name: 'library' }"
              replace
              :class="buttonVariants({ variant: 'outline' })"
            >
              {{ t('perform.backToLibrary') }}
            </RouterLink>
          </div>
        </div>

        <div
          v-else-if="lockState === 'failed'"
          class="flex flex-col gap-3 rounded-lg border bg-card p-6"
          data-testid="perf-lock-failed"
        >
          <p class="text-muted-foreground">{{ t('perform.notReady') }}</p>
          <div class="flex flex-wrap gap-2">
            <Button type="button" @click="retryLock">{{ t('action.tryAgain') }}</Button>
            <RouterLink :to="backLocation" replace :class="buttonVariants({ variant: 'outline' })">
              {{ isSetlistMode ? t('perform.backToSetlist') : t('perform.backToLibrary') }}
            </RouterLink>
          </div>
        </div>

        <template v-else-if="lockState === 'granted'">
          <div
            v-if="incomplete"
            role="alert"
            class="flex flex-col gap-3 rounded-lg border bg-card p-6"
          >
            <p>{{ t('setlist.check.unavailable') }}</p>
            <RouterLink :to="backLocation" replace :class="buttonVariants({ variant: 'outline' })">
              {{ t('perform.backToSetlist') }}
            </RouterLink>
          </div>
          <!-- Setlist empty or missing setlist -->
          <div
            v-else-if="isSetlistMode && setlistDetail !== null && setlistDetail.setlist === null"
            class="flex flex-col gap-3 rounded-lg border bg-card p-6"
            data-testid="perf-not-found"
          >
            <p class="text-muted-foreground">{{ t('setlists.notFound') }}</p>
            <div>
              <RouterLink
                :to="{ name: 'setlists' }"
                replace
                :class="buttonVariants({ variant: 'outline' })"
              >
                {{ t('setlists.backToList') }}
              </RouterLink>
            </div>
          </div>

          <div
            v-else-if="isSetlistMode && setlistDetail !== null && setlistEntries.length === 0"
            class="flex flex-col gap-3 rounded-lg border bg-card p-6"
            data-testid="perf-empty-setlist"
          >
            <p class="text-muted-foreground">{{ t('perform.emptySetlist') }}</p>
            <div>
              <RouterLink
                :to="backLocation"
                replace
                :class="buttonVariants({ variant: 'outline' })"
              >
                {{ t('perform.backToSetlist') }}
              </RouterLink>
            </div>
          </div>

          <!-- SET-04: Missing entry inside setlist -->
          <Alert
            v-else-if="isSetlistMode && currentSetlistEntry?.status === 'missing'"
            role="status"
            class="flex flex-col gap-3"
            data-testid="perf-missing-entry"
          >
            <p>{{ format('setlist.missingArrangement', { name: missingEntryName }) }}</p>
            <div>
              <RouterLink
                :to="backLocation"
                replace
                :class="buttonVariants({ variant: 'outline' })"
              >
                {{ t('perform.backToSetlist') }}
              </RouterLink>
            </div>
          </Alert>

          <!-- Single-song missing or chartless -->
          <div
            v-else-if="!isSetlistMode && songDetail !== null && currentArrangement === null"
            class="flex flex-col gap-3 rounded-lg border bg-card p-6"
            data-testid="perf-not-found"
          >
            <p class="text-muted-foreground">{{ t('perform.notFound') }}</p>
            <div>
              <RouterLink
                :to="backLocation"
                replace
                :class="buttonVariants({ variant: 'outline' })"
              >
                {{ t('perform.backToLibrary') }}
              </RouterLink>
            </div>
          </div>

          <!-- Active Chart -->
          <template v-else-if="layout !== null">
            <div
              v-if="currentSetlistEntry?.status === 'archived'"
              class="flex items-center gap-2"
              data-testid="perf-archived-badge"
            >
              <Badge variant="outline">{{ t('setlist.archivedBadge') }}</Badge>
              <span class="text-sm text-muted-foreground">{{ t('perform.archivedNotice') }}</span>
            </div>

            <p
              v-if="currentSetlistEntry?.entry.notes"
              class="rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground whitespace-pre-wrap"
              data-testid="perf-entry-notes"
            >
              {{ currentSetlistEntry.entry.notes }}
            </p>

            <Alert
              v-if="resolvedDisplay?.modeMismatchFallback"
              role="status"
              data-testid="perf-mode-mismatch"
            >
              <p>{{ t('perform.modeMismatchNotice') }}</p>
            </Alert>

            <ChartView
              :layout="layout"
              performance
              :section-id-prefix="sectionIdPrefix"
              :song-lang="currentSong?.language ?? null"
              interactive-chords
              @select-chord="onSelectChord"
            />
          </template>
        </template>
      </div>
    </div>

    <ChordDiagramPopover
      :selection="activeChord"
      :default-instrument="instrument.value.value"
      @close="activeChord = null"
    />

    <!-- Bottom Stage Footer: Next Up + Touch Navigation & Auto-Scroll Bar (PERF-04, PERF-05, E1) -->
    <footer
      :inert="readiness.resuming"
      class="flex shrink-0 flex-col gap-1.5 border-t bg-background/95 pt-1.5 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
      data-testid="perf-footer"
    >
      <!-- Next Up Stage Cue (setlist mode only, non-interactive glance bar) -->
      <div
        v-if="isSetlistMode && setlistEntries.length > 0"
        class="border-b border-border/70 pb-1.5 text-xs"
      >
        <div v-if="nextUpInfo !== null" class="flex flex-col gap-0.5" data-testid="perf-next-up">
          <div class="flex min-w-0 items-center justify-between gap-2">
            <div class="flex min-w-0 flex-1 items-center gap-1.5">
              <span class="shrink-0 font-medium text-muted-foreground">
                {{ t('perform.nextUp.label') }}
              </span>
              <span
                class="min-w-0 truncate font-medium text-foreground"
                data-testid="perf-next-up-title"
              >
                {{ nextUpInfo.title }}
              </span>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <span
                v-if="nextUpInfo.status === 'missing'"
                class="rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
                data-testid="perf-next-up-missing"
              >
                {{ t('perform.nextUp.missing') }}
              </span>
              <span
                v-if="nextUpKeyBadge !== null"
                class="rounded bg-key-pill px-1.5 py-0.5 font-mono text-[11px] font-semibold text-key-pill-fg"
                data-testid="perf-next-up-key"
              >
                {{ nextUpKeyBadge }}
              </span>
              <span
                v-if="nextUpTempoBadge !== null"
                class="max-w-28 truncate rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-foreground tabular-nums"
                data-testid="perf-next-up-tempo"
              >
                {{ nextUpTempoBadge }}
              </span>
            </div>
          </div>
          <p
            v-if="nextUpInfo.cue !== null"
            class="truncate text-xs text-muted-foreground"
            data-testid="perf-next-up-cue"
          >
            {{ nextUpInfo.cue }}
          </p>
        </div>
        <p v-else class="text-xs text-muted-foreground" data-testid="perf-end-of-setlist">
          {{ t('perform.nextUp.endOfSetlist') }}
        </p>
      </div>

      <!-- Transport Controls Row -->
      <div class="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
        <!-- Song Prev / Next -->
        <div v-if="isSetlistMode && !incomplete" class="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            class="min-h-11 min-w-11 px-3"
            :disabled="!canGoPrevious"
            :aria-label="t('perform.previous')"
            data-testid="perf-prev-song"
            @click="goPrevious"
          >
            <ChevronLeft aria-hidden="true" />
            <span class="hidden sm:inline">{{ t('perform.previous') }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            class="min-h-11 min-w-11 px-3"
            :disabled="!canGoNext"
            :aria-label="t('perform.next')"
            data-testid="perf-next-song"
            @click="goNext"
          >
            <span class="hidden sm:inline">{{ t('perform.next') }}</span>
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>

        <!-- Sheet Navigation Controls (Sheets Mode) -->
        <div
          v-if="isSheetsLayout"
          class="ml-auto flex items-center gap-1.5"
          role="group"
          :aria-label="t('perform.sheet.pagination')"
        >
          <Button
            type="button"
            variant="outline"
            size="icon"
            class="size-11"
            :disabled="!canRetreatSheet"
            :aria-label="
              activeSheetIndex === 0 && canGoPrevious
                ? t('perform.previous')
                : t('perform.sheet.previous')
            "
            data-testid="perf-prev-sheet"
            @click="retreatSheetOrSong"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span
            class="min-w-20 text-center text-xs font-medium text-muted-foreground tabular-nums"
            data-testid="perf-sheet-indicator"
          >
            {{
              format('perform.sheet.indicator', {
                current: activeSheetIndex + 1,
                total: sheetCount,
              })
            }}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            class="size-11"
            :disabled="!canAdvanceSheet"
            :aria-label="
              activeSheetIndex >= sheetCount - 1 && canGoNext
                ? t('perform.next')
                : t('perform.sheet.next')
            "
            data-testid="perf-next-sheet"
            @click="advanceSheetOrSong"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>

        <!-- Auto-Scroll & Overlap Page Controls (Scroll Mode) -->
        <template v-else>
          <div class="flex items-center gap-1" role="group" :aria-label="t('perform.autoScroll')">
            <Button
              type="button"
              :variant="scrolling ? 'default' : 'outline'"
              class="min-h-11 px-3"
              :aria-pressed="scrolling ? 'true' : 'false'"
              :aria-label="
                scrolling ? t('perform.autoScroll.pause') : t('perform.autoScroll.start')
              "
              data-testid="perf-autoscroll-toggle"
              @click="autoScroller.toggle()"
            >
              <Pause v-if="scrolling" aria-hidden="true" />
              <Play v-else aria-hidden="true" />
              <span class="hidden md:inline">
                {{ scrolling ? t('perform.autoScroll.pause') : t('perform.autoScroll.start') }}
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="size-11"
              :disabled="!isDurationScrollActive && activeScrollSpeed <= 1"
              :aria-label="t('perform.autoScroll.slower')"
              data-testid="perf-speed-down"
              @click="stepSpeed(-1)"
            >
              <Minus aria-hidden="true" />
            </Button>
            <Button
              v-if="formattedScrollDuration !== null"
              type="button"
              :variant="isDurationScrollActive ? 'secondary' : 'outline'"
              class="min-h-11 min-w-11 px-2 text-xs font-medium tabular-nums"
              :aria-pressed="isDurationScrollActive ? 'true' : 'false'"
              :aria-label="
                isDurationScrollActive
                  ? format('perform.autoScroll.switchToManual', {
                      duration: formattedScrollDuration,
                    })
                  : format('perform.autoScroll.switchToTimed', {
                      speed: activeScrollSpeed,
                      duration: formattedScrollDuration,
                    })
              "
              data-testid="perf-scroll-mode"
              @click="toggleDurationScrollMode"
            >
              <span v-if="isDurationScrollActive">
                {{ format('perform.autoScroll.timed', { duration: formattedScrollDuration }) }}
              </span>
              <span v-else data-testid="perf-speed-value">{{ activeScrollSpeed }}</span>
            </Button>
            <span
              v-else
              class="min-w-8 text-center text-sm font-medium tabular-nums"
              :aria-label="format('perform.autoScroll.speedValue', { speed: activeScrollSpeed })"
              data-testid="perf-speed-value"
            >
              {{ activeScrollSpeed }}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="size-11"
              :disabled="!isDurationScrollActive && activeScrollSpeed >= 10"
              :aria-label="t('perform.autoScroll.faster')"
              data-testid="perf-speed-up"
              @click="stepSpeed(1)"
            >
              <Plus aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="size-11"
              :aria-label="t('perform.autoScroll.reset')"
              data-testid="perf-autoscroll-reset"
              @click="onResetAutoScroll"
            >
              <RotateCcw aria-hidden="true" />
            </Button>
          </div>

          <!-- On-screen Page Up / Page Down -->
          <div class="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="size-11"
              :aria-label="t('perform.pageUp')"
              data-testid="perf-page-up"
              @click="pageScroll(-1)"
            >
              <ChevronUp aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              class="size-11"
              :aria-label="t('perform.pageDown')"
              data-testid="perf-page-down"
              @click="pageScroll(1)"
            >
              <ChevronDown aria-hidden="true" />
            </Button>
          </div>
        </template>
      </div>
    </footer>

    <!-- Dialogs & Drawers -->
    <PerformancePedalDialog
      v-model:open="pedalsOpen"
      :bindings="pedalBindings.value.value"
      @update:bindings="onUpdatePedalBindings"
    />

    <PerformanceSectionDrawer
      v-if="songMapEntries.length >= 2"
      v-model:open="sectionsOpen"
      :entries="songMapEntries"
      :active-block-index="activeSectionBlockIndex"
      @select="jumpToSection"
    />

    <PerformanceSongJumpDialog
      v-if="isSetlistMode && !incomplete"
      v-model:open="jumpOpen"
      :entries="setlistEntries"
      :current-entry-id="currentSetlistEntry?.entry.id ?? null"
      :show-capo="stageCapoApplicable"
      @select="goToEntry"
    />

    <SaveTransposedDialog
      v-model:open="saveOpen"
      :suggested-name="suggestedNewArrangementName"
      :saving="savingArrangement"
      :error="saveError"
      @confirm="onConfirmSaveTransposed"
    />

    <TunerDialog
      v-model:open="tunerOpen"
      :preset="tunerPreset.value.value"
      @update:preset="(p) => void tunerPreset.set(p)"
    />
  </div>
</template>
