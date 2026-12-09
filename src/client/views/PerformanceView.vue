<script setup lang="ts">
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ListMusic,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from '@lucide/vue'
import { useEventListener, useTitle } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LiveRegion from '@/components/LiveRegion.vue'
import ChartView from '@/components/music/ChartView.vue'
import PerformanceDisplayDialog from '@/components/performance/PerformanceDisplayDialog.vue'
import PerformanceKeyDialog from '@/components/performance/PerformanceKeyDialog.vue'
import PerformanceSongJumpDialog from '@/components/performance/PerformanceSongJumpDialog.vue'
import SaveTransposedDialog from '@/components/performance/SaveTransposedDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { documentTitle, documentTitleFor, format, t } from '@/copy/en'
import { addArrangementFrom } from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import { updateSetlistEntry } from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import type { ChartLayout, ParsedChart } from '@/music'
import { AutoScroller } from '@/performance/auto-scroll'
import type { ResolvedPerformanceDisplay } from '@/performance/key-state'
import { PerformingLock } from '@/performance/performing-lock'
import { TRANSPOSE_REFUSAL_COPY } from '@/performance/refusal-copy'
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

const setlistEntries = computed(() => setlistDetail.value?.entries ?? [])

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

const currentArrangement = computed(() => {
  if (isSetlistMode.value) {
    const entry = currentSetlistEntry.value
    if (entry === null || entry.status === 'missing') return null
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

// Preferences (PERF-03, MUS-07) ----------------------------------------------------------------
const instrument = usePreference('instrument')
const fontSize = usePreference('perf.fontSize', { debounceMs: 250 })
const lineSpacing = usePreference('perf.lineSpacing')
const chordColor = usePreference('perf.chordColor')
const contrast = usePreference('perf.contrast')
const theme = usePreference('perf.theme')
const displayMode = usePreference('perf.display')
const scrollSpeed = usePreference('perf.scrollSpeed', { debounceMs: 250 })
const swipeNav = usePreference('perf.swipeNav')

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
const scrollAreaRef = useTemplateRef<HTMLElement>('scrollAreaRef')

const unsubWake = wakeLock.subscribe((next) => {
  wakeLockState.value = next
})
const unsubScroll = autoScroller.subscribe((next) => {
  scrolling.value = next
})

watch(
  () => scrollSpeed.value.value,
  (speed) => {
    autoScroller.setSpeed(speed)
  },
  { immediate: true },
)

watch(scrollAreaRef, (el) => {
  autoScroller.attach(el)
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

onMounted(() => {
  void loadEngine()
  acquireLock()
})

onBeforeUnmount(() => {
  unmounted = true
  unsubWake()
  unsubScroll()
  autoScroller.dispose()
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
  readonly hadKey: boolean
  readonly hadCapo: boolean
} | null>(null)
const controlsLocked = computed(
  () => applying.value || pendingRebase.value !== null || readiness.resuming,
)
const applyMessage = ref<string | null>(null)
const statusAnnouncement = ref<string | null>(null)

watch(activeSessionKey, () => {
  sessionKey.value = undefined
  sessionSemitones.value = 0
  sessionCapo.value = null
  pendingRebase.value = null
  applyMessage.value = null
  autoScroller.reset()
  if (scrollAreaRef.value !== null) scrollAreaRef.value.scrollTop = 0
})

watch(currentSetlistEntry, (item) => {
  const pending = pendingRebase.value
  if (pending === null) return
  if (item === null || item.entry.id !== pending.entryId) {
    pendingRebase.value = null
    return
  }
  if (localRevOf(item.entry) >= pending.expectedRev) {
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
  return bundle.music.layoutChart(parsed, resolved.options)
})

const soundingKeyLabel = computed(() => {
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout?.soundingKey == null) return null
  return bundle.music.formatKey(currentLayout.soundingKey)
})

const shapeKeyLabel = computed(() => {
  const bundle = engine.value
  const currentLayout = layout.value
  if (bundle === null || currentLayout?.shapeKey == null) return null
  return bundle.music.formatKey(currentLayout.shapeKey)
})

const availableKeys = computed<readonly string[]>(() => {
  const bundle = engine.value
  if (bundle === null) return []
  return bundle.keyState.keysForMode(resolvedDisplay.value?.openingKey?.mode ?? null)
})

const capoApplicable = computed(() => resolvedDisplay.value?.capoApplicable ?? false)
const effectiveCapo = computed(() => resolvedDisplay.value?.effectiveCapo ?? 0)
const hasSessionChanges = computed(
  () =>
    sessionKey.value !== undefined || sessionSemitones.value !== 0 || sessionCapo.value !== null,
)
const displayedSelectKey = computed(() => {
  const opening = resolvedDisplay.value?.openingKeyLabel ?? null
  const sounding = soundingKeyLabel.value
  if (sounding === null || sounding === opening) return null
  return sounding
})

const keySummaryBadge = computed(() => {
  const parts: string[] = []
  if (soundingKeyLabel.value !== null) parts.push(soundingKeyLabel.value)
  if (capoApplicable.value && effectiveCapo.value > 0) {
    parts.push(format('setlist.entry.capoFret', { fret: effectiveCapo.value }))
  }
  return parts.join(' · ')
})

// Dialogs --------------------------------------------------------------------------------------
const displayOpen = ref(false)
const keyOpen = ref(false)
const jumpOpen = ref(false)
const saveOpen = ref(false)
const savingArrangement = ref(false)
const saveError = ref<string | null>(null)

const anyDialogOpen = computed(
  () => displayOpen.value || keyOpen.value || jumpOpen.value || saveOpen.value,
)

const suggestedNewArrangementName = computed(() => {
  const baseName = currentArrangement.value?.name ?? t('name.original')
  const suffix =
    soundingKeyLabel.value !== null
      ? `(${soundingKeyLabel.value})`
      : `(${resolvedDisplay.value?.soundingSemitones ?? 0})`
  return fitUtf16(`${baseName} ${suffix}`, LIMITS.arrangementName)
})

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
  sessionKey.value = undefined
  sessionSemitones.value = 0
  sessionCapo.value = null
  applyMessage.value = null
}

async function onApplyToSetlist(): Promise<void> {
  if (controlsLocked.value) return
  const item = currentSetlistEntry.value
  const openingKeyLabel = resolvedDisplay.value?.openingKeyLabel ?? null
  if (item === null || setlistId.value === '' || openingKeyLabel === null) return
  const deps = owner.deps()
  if (deps === null) {
    applyMessage.value = t(failureKey('stale'))
    return
  }
  const patch: { keyOverride?: string | null; capoOverride?: number | null } = {}
  if (soundingKeyLabel.value !== null) {
    patch.keyOverride = soundingKeyLabel.value === openingKeyLabel ? null : soundingKeyLabel.value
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
      const hadKey = 'keyOverride' in patch
      const hadCapo = 'capoOverride' in patch
      if (localRevOf(currentSetlistEntry.value.entry) >= expectedRev) {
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
        pendingRebase.value = { entryId: item.entry.id, expectedRev, hadKey, hadCapo }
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
  keyOpen.value = false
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

// Navigation & Page Scrolling (PERF-04, PERF-05) -----------------------------------------------
const canGoPrevious = computed(() => isSetlistMode.value && currentEntryIndex.value > 0)
const canGoNext = computed(
  () =>
    isSetlistMode.value &&
    currentEntryIndex.value >= 0 &&
    currentEntryIndex.value < setlistEntries.value.length - 1,
)

function goToEntry(entryId: string): void {
  if (!isSetlistMode.value || setlistId.value === '') return
  autoScroller.pause()
  void router.replace({
    name: 'perform-setlist',
    params: { setlistId: setlistId.value },
    query: { entry: entryId },
  })
}

function goPrevious(): void {
  if (!canGoPrevious.value) return
  const prev = setlistEntries.value[currentEntryIndex.value - 1]
  if (prev !== undefined) goToEntry(prev.entry.id)
}

function goNext(): void {
  if (!canGoNext.value) return
  const next = setlistEntries.value[currentEntryIndex.value + 1]
  if (next !== undefined) goToEntry(next.entry.id)
}

function pageScroll(direction: -1 | 1): void {
  autoScroller.pause()
  const el = scrollAreaRef.value
  if (el === null) return
  const reduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const step = Math.max(120, Math.round(el.clientHeight * 0.8))
  el.scrollBy({ top: direction * step, behavior: reduced ? 'auto' : 'smooth' })
}

function stepSpeed(delta: -1 | 1): void {
  if (readiness.resuming) return
  const next = Math.min(10, Math.max(1, scrollSpeed.value.value + delta))
  void scrollSpeed.set(next)
}

const swipe = createSwipeHandler({
  enabled: () =>
    isSetlistMode.value && swipeNav.value.value && !anyDialogOpen.value && !readiness.resuming,
  onPrevious: goPrevious,
  onNext: goNext,
})

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.closest('[role="slider"], [role="dialog"]') !== null
}

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (event.defaultPrevented || anyDialogOpen.value || readiness.resuming) return
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (isEditableTarget(event.target)) return
  if (event.key === 'ArrowLeft' && canGoPrevious.value) {
    event.preventDefault()
    goPrevious()
  } else if (event.key === 'ArrowRight' && canGoNext.value) {
    event.preventDefault()
    goNext()
  } else if (event.key === 'PageUp') {
    event.preventDefault()
    pageScroll(-1)
  } else if (event.key === 'PageDown') {
    event.preventDefault()
    pageScroll(1)
  }
})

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
    :data-perf-font="String(fontSize.value.value)"
    :data-perf-spacing="lineSpacing.value.value"
    :data-perf-chord-color="chordColor.value.value"
  >
    <!-- Top Performance Header -->
    <header
      class="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 pt-[calc(0.75rem+env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-2 pl-[max(0.75rem,env(safe-area-inset-left))]"
      data-testid="perf-header"
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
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
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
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
            <span
              v-if="keySummaryBadge"
              class="font-medium text-foreground"
              data-testid="perf-key-summary"
            >
              {{ keySummaryBadge }}
            </span>
          </div>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1" :inert="readiness.resuming">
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
        <Button
          v-if="layout !== null"
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="readiness.resuming"
          :aria-label="t('perform.keyAndCapo')"
          data-testid="perf-open-key"
          @click="keyOpen = true"
        >
          <Music2 aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="readiness.resuming"
          :aria-label="t('perform.display')"
          data-testid="perf-open-display"
          @click="displayOpen = true"
        >
          <SlidersHorizontal aria-hidden="true" />
        </Button>
      </div>
    </header>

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

    <!-- Scrollable Chart Reading Surface -->
    <div
      ref="scrollAreaRef"
      role="region"
      :aria-label="chartTitle"
      tabindex="0"
      class="min-h-0 flex-1 overflow-y-auto pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] py-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      data-testid="perf-scroll-area"
      @touchstart.passive="swipe.onTouchStart"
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
          <!-- Setlist empty or missing setlist -->
          <div
            v-if="isSetlistMode && setlistDetail !== null && setlistDetail.setlist === null"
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

            <ChartView :layout="layout" performance />
          </template>
        </template>
      </div>
    </div>

    <!-- Bottom Touch Navigation & Auto-Scroll Bar (PERF-04, PERF-05) -->
    <footer
      :inert="readiness.resuming"
      class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background/95 pt-2 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
      data-testid="perf-footer"
    >
      <!-- Song Prev / Next -->
      <div v-if="isSetlistMode" class="flex items-center gap-1">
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

      <!-- Auto-Scroll Controls -->
      <div class="flex items-center gap-1" role="group" :aria-label="t('perform.autoScroll')">
        <Button
          type="button"
          :variant="scrolling ? 'default' : 'outline'"
          class="min-h-11 px-3"
          :aria-pressed="scrolling ? 'true' : 'false'"
          :aria-label="scrolling ? t('perform.autoScroll.pause') : t('perform.autoScroll.start')"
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
          :disabled="scrollSpeed.value.value <= 1"
          :aria-label="t('perform.autoScroll.slower')"
          data-testid="perf-speed-down"
          @click="stepSpeed(-1)"
        >
          <Minus aria-hidden="true" />
        </Button>
        <span
          class="min-w-8 text-center text-sm font-medium tabular-nums"
          :aria-label="format('perform.autoScroll.speedValue', { speed: scrollSpeed.value.value })"
          data-testid="perf-speed-value"
        >
          {{ scrollSpeed.value.value }}
        </span>
        <Button
          type="button"
          variant="outline"
          size="icon"
          class="size-11"
          :disabled="scrollSpeed.value.value >= 10"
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
          @click="autoScroller.reset()"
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
    </footer>

    <!-- Dialogs -->
    <PerformanceDisplayDialog
      v-model:open="displayOpen"
      :font-size="fontSize.value.value"
      :line-spacing="lineSpacing.value.value"
      :chord-color="chordColor.value.value"
      :contrast="contrast.value.value"
      :theme="theme.value.value"
      :display="displayMode.value.value"
      :swipe-nav="swipeNav.value.value"
      :has-setlist="isSetlistMode"
      @update:font-size="(v) => void fontSize.set(v)"
      @update:line-spacing="(v) => void lineSpacing.set(v)"
      @update:chord-color="(v) => void chordColor.set(v)"
      @update:contrast="(v) => void contrast.set(v)"
      @update:theme="(v) => void theme.set(v)"
      @update:display="(v) => void displayMode.set(v)"
      @update:swipe-nav="(v) => void swipeNav.set(v)"
    />

    <PerformanceKeyDialog
      v-model:open="keyOpen"
      :instrument="instrument.value.value"
      :capo-applicable="capoApplicable"
      :opening-key-label="resolvedDisplay?.openingKeyLabel ?? null"
      :sounding-key-label="soundingKeyLabel"
      :shape-key-label="shapeKeyLabel"
      :available-keys="availableKeys"
      :selected-key="displayedSelectKey"
      :sounding-semitones="resolvedDisplay?.soundingSemitones ?? 0"
      :effective-capo="effectiveCapo"
      :in-setlist="isSetlistMode && currentSetlistEntry !== null"
      :has-session-changes="hasSessionChanges"
      :applying="controlsLocked"
      :apply-message="applyMessage"
      @update:instrument="(v) => void instrument.set(v)"
      @select-key="onSelectKey"
      @step-semitone="onStepSemitone"
      @select-capo="onSelectCapo"
      @reset="onResetKeyCapo"
      @apply-to-setlist="onApplyToSetlist"
      @open-save-as-new="openSaveAsNew"
    />

    <PerformanceSongJumpDialog
      v-if="isSetlistMode"
      v-model:open="jumpOpen"
      :entries="setlistEntries"
      :current-entry-id="currentSetlistEntry?.entry.id ?? null"
      :show-capo="capoApplicable"
      @select="goToEntry"
    />

    <SaveTransposedDialog
      v-model:open="saveOpen"
      :suggested-name="suggestedNewArrangementName"
      :saving="savingArrangement"
      :error="saveError"
      @confirm="onConfirmSaveTransposed"
    />
  </div>
</template>
