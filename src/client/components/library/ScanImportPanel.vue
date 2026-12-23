<script setup lang="ts">
import { Check, Download, FileImage, FileText, Trash2, X } from '@lucide/vue'
import { useEventListener } from '@vueuse/core'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'

import { browserHttp } from '@/api/http'
import LiveRegion from '@/components/LiveRegion.vue'
import ScanReviewDialog from '@/components/library/ScanReviewDialog.vue'
import SegmentRecovery from '@/components/library/SegmentRecovery.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { currentLocale, format, formatNumber, t, type CopyKey } from '@/copy'
import type { Flag } from '@/import/convert'
import { ocrFlagsFromTokens } from '@/import/ocr/align'
import { bounded, checkAbort } from '@/import/ocr/guard'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'
import {
  MAX_PDF_PAGES,
  MAX_SCAN_BATCH_FILES,
  type ScanErrorReason,
  type ScanMode,
  type ScanQueueItem,
} from '@/import/ocr/types'
import { splitPicks, stemOf } from '@/import/read-files'
import {
  discardSegment,
  editSegment,
  queueSegments,
  startReview,
  type ReviewEntry,
} from '@/import/segments'
import {
  checkOcrPermission,
  downloadOcrPacks,
  emptyState,
  getOcrAssetsStatus,
  isLanguageAvailableOffline,
  isLanguageUpdateNeeded,
  missingBytesForLanguage,
  packsNeededForLanguage,
  removeOcrPacks,
  workerContainer,
  type OcrAssetsState,
  type OcrDownloadProgress,
  type ScanLanguageChoice,
} from '@/pwa/ocr-assets'

export interface AcceptedScanEntry extends ReviewEntry {
  readonly ocrFlags?: readonly Flag[]
}

interface FileSelection {
  readonly controller: AbortController
  readonly added: string[]
}

const props = defineProps<{
  disabled: boolean
  sessionKey: string | null
  /** Number added to review (not saved), or -1 if the library could not be checked. */
  acceptScans: (entries: readonly AcceptedScanEntry[], signal: AbortSignal) => Promise<number>
}>()

const emit = defineEmits<{ picked: [charts: File[], scans: 'none' | 'started' | 'busy'] }>()
const filesInput = useTemplateRef<HTMLInputElement>('filesInput')
const pickerOpen = ref(false)
const pickerRevision = ref(0)

const registry = new TempAssetRegistry()
const activeTempUrls = ref(0)
const queue = reactive<ScanQueueItem[]>([])
const intakeErrors = ref<string[]>([])
const bannerError = ref<string | null>(null)
const selectedLang = ref<ScanLanguageChoice>(currentLocale.value === 'es' ? 'spa' : 'eng')
const selectedMode = ref<ScanMode>('local')
const combineImages = ref(false)
const batch = shallowRef<{ controller: AbortController; developmentOptIn: boolean } | null>(null)
const processing = computed(() => batch.value !== null)
const classification = shallowRef<FileSelection | null>(null)
let resumeQueued = false
const downloading = ref(false)
const downloadProgress = ref<OcrDownloadProgress | null>(null)
const scanBlock = ref<'performing' | 'startup' | null>(null)
const changingPacks = ref(false)
const acceptance = ref<AbortController | null>(null)
const accepting = computed(() => acceptance.value !== null)
const reviewLocked = computed(() => props.disabled || accepting.value)
const intakeLocked = computed(
  () =>
    reviewLocked.value ||
    classification.value !== null ||
    processing.value ||
    (changingPacks.value && !downloading.value),
)
const busy = computed(() => intakeLocked.value || downloading.value)
const lastAttempt = ref<{ added: number; remaining: number } | null>(null)
let generation = 0
const reviewId = ref<string | null>(null)

const assetsStatus = shallowRef<OcrAssetsState>(emptyState('checking'))
let statusVersion = 0

let nextScanId = 0
let downloadAbort: AbortController | null = null
let mounted = true

function syncTempCount(): void {
  activeTempUrls.value = registry.activeCount()
}

function formatSizeMb(bytes: number): string {
  const mb = Math.max(0.1, bytes / (1024 * 1024))
  return format('import.scan.pack.sizeMb', {
    mb: formatNumber(Number(mb.toFixed(1))),
  })
}

const langLabelKey = (choice: ScanLanguageChoice): CopyKey =>
  choice === 'eng'
    ? 'import.scan.lang.eng'
    : choice === 'spa'
      ? 'import.scan.lang.spa'
      : 'import.scan.lang.both'

const engAvailable = computed(() => isLanguageAvailableOffline('eng', assetsStatus.value))
const spaAvailable = computed(() => isLanguageAvailableOffline('spa', assetsStatus.value))
const engNeedsUpdate = computed(() => isLanguageUpdateNeeded('eng', assetsStatus.value))
const spaNeedsUpdate = computed(() => isLanguageUpdateNeeded('spa', assetsStatus.value))
const engMissingBytes = computed(() => missingBytesForLanguage('eng', assetsStatus.value))
const spaMissingBytes = computed(() => missingBytesForLanguage('spa', assetsStatus.value))
const selectedMissingBytes = computed(() => {
  const status = assetsStatus.value
  const total = missingBytesForLanguage(selectedLang.value, status)
  return status.kind === 'development' ? total - status.packBytes.pdf : total
})

const readyItems = computed(() => queue.filter((item) => item.status === 'ready'))
const hasPending = computed(
  () => classification.value !== null || queue.some((item) => item.status !== 'failed'),
)
const waitingItems = computed(() => queue.filter((item) => item.status === 'waiting-assets'))
const statusMessage = computed(() => {
  switch (assetsStatus.value.kind) {
    case 'checking':
      return t('import.scan.pack.checking')
    case 'unsupported':
      return typeof Worker === 'function'
        ? t('import.scan.pack.unsupported')
        : t('import.scan.pack.noWorker')
    case 'detached':
      return t('import.scan.pack.detached')
    case 'outdated':
      return t('import.scan.pack.outdated')
    case 'unavailable':
      return t('import.scan.pack.unavailable')
    case 'timeout':
      return t('import.scan.pack.timeout')
    case 'development':
      return t('import.scan.packsDevNote')
    case 'confirmed':
      return null
  }
})
const canRetry = computed(() => {
  const kind = assetsStatus.value.kind
  return (
    kind === 'timeout' ||
    kind === 'unavailable' ||
    (waitingItems.value.length > 0 &&
      (scanBlock.value !== null ||
        isLanguageAvailableOffline(selectedLang.value, assetsStatus.value)))
  )
})
const promptDownload = computed(
  () =>
    waitingItems.value.length > 0 &&
    !canRetry.value &&
    (assetsStatus.value.kind === 'confirmed' || assetsStatus.value.kind === 'development') &&
    selectedMissingBytes.value > 0,
)
const waitingMessage = computed(() => {
  if (downloading.value) return t('import.scan.status.waitingAssets')
  if (scanBlock.value === 'performing') return t('import.scan.error.performing')
  if (scanBlock.value === 'startup') return t('import.scan.error.startup')
  if (statusMessage.value) return statusMessage.value
  return canRetry.value ? t('import.scan.status.retry') : t('import.scan.status.waitingAssets')
})
const retryMessage = computed(() =>
  canRetry.value &&
  !busy.value &&
  waitingItems.value.length &&
  (scanBlock.value || !statusMessage.value)
    ? waitingMessage.value
    : null,
)
const hasUncertainReady = computed(() =>
  readyItems.value.some((item) => item.uncertainTokens.length > 0),
)

const reviewIndex = computed(() =>
  reviewId.value === null ? -1 : readyItems.value.findIndex((item) => item.id === reviewId.value),
)
const reviewItem = computed(() =>
  reviewIndex.value >= 0 ? (readyItems.value[reviewIndex.value] ?? null) : null,
)
const reviewOpen = computed({
  get: () => reviewItem.value !== null,
  set: (value: boolean) => {
    if (!value) reviewId.value = null
  },
})

const failureAnnouncement = ref<string | null>(null)
let failureTimer: ReturnType<typeof setTimeout> | undefined
let pendingFailures: string[] = []
function clearFeedback(): void {
  clearTimeout(failureTimer)
  failureAnnouncement.value = null
  pendingFailures = []
}
function announceFailures(messages: string[]): void {
  clearTimeout(failureTimer)
  failureAnnouncement.value = null
  pendingFailures.push(...messages)
  if (!pendingFailures.length || reviewOpen.value) return
  // Identical rejections need a separate accessibility-tree update on WebKit.
  const started = generation
  failureTimer = setTimeout(() => {
    if (!mounted || started !== generation || reviewOpen.value) return
    failureAnnouncement.value = pendingFailures.join(' ')
    pendingFailures = []
  }, 120)
}
watch(reviewOpen, (open) => {
  if (!open && pendingFailures.length) announceFailures([])
})

const liveAnnouncement = computed(() => {
  if (bannerError.value !== null) return bannerError.value
  if (downloading.value && downloadProgress.value !== null) {
    return format('import.scan.pack.downloading', {
      completed: downloadProgress.value.completed,
      total: Math.max(1, downloadProgress.value.total),
    })
  }
  return lastAttempt.value === null ? null : format('import.review.summary', lastAttempt.value)
})

function errorCopyForReason(reason: ScanErrorReason, pages: number | null): string {
  if (reason === 'dimensions') return t('import.scan.error.dimensions')
  if (reason === 'header') return t('import.scan.error.header')
  if (reason === 'previewFull') return t('import.scan.error.previewFull')
  if (reason === 'pdfLoad') return t('import.scan.error.pdfLoad')
  if (reason === 'pdfSupport')
    return typeof Worker === 'function'
      ? t('import.scan.error.pdfSupport')
      : t('import.scan.pack.noWorker')
  if (reason === 'pdfDimensions') return t('import.scan.error.pdfDimensions')
  if (reason === 'pdfEmpty') return t('import.scan.error.pdfEmpty')
  if (reason === 'timeout') return t('import.scan.error.timeout')
  if (reason === 'previousImage') return t('import.scan.error.previousImage')
  if (reason === 'fileAccess') return t('import.scan.error.fileAccess')
  if (reason === 'tooManyPages') {
    return format('import.scan.error.tooManyPages', {
      pages: pages ?? MAX_PDF_PAGES + 1,
      max: MAX_PDF_PAGES,
    })
  }
  if (reason === 'empty') return t('import.scan.error.empty')
  if (reason === 'offline') return t('import.scan.error.offline')
  if (reason === 'auth') return t('import.scan.error.auth')
  if (reason === 'storage-full') return t('import.scan.error.storageFull')
  if (reason === 'performing') return t('import.scan.error.performing')
  if (reason === 'smart-offline') return t('import.scan.error.smartOffline')
  if (reason === 'smart-retry') return t('import.scan.error.smartRetry')
  if (reason === 'smart-auth') return t('import.scan.error.smartAuth')
  if (reason === 'smart-failed') return t('import.scan.error.smartFailed')
  return t('import.scan.error.unreadable')
}

async function refreshAssetsStatus(): Promise<OcrAssetsState | null> {
  const version = ++statusVersion
  assetsStatus.value = emptyState('checking')
  const status = await getOcrAssetsStatus()
  if (!mounted || version !== statusVersion) return null
  assetsStatus.value = status
  return status
}

onMounted(() => {
  void refreshAssetsStatus()
})

useEventListener(workerContainer() ?? null, 'controllerchange', () => {
  scanBlock.value = null
  void refreshAssetsStatus()
})

function releaseItem(id: string): void {
  lastAttempt.value = null
  const idx = queue.findIndex((item) => item.id === id)
  if (idx !== -1) {
    const item = queue[idx]
    if (item !== undefined) {
      item.file = null
      item.files = []
      item.previewPages = []
    }
    queue.splice(idx, 1)
  }
  registry.revokeItem(id)
  syncTempCount()
  if (reviewId.value === id) {
    reviewId.value = readyItems.value[0]?.id ?? null
  }
  if (waitingItems.value.length === 0) scanBlock.value = null
}

function cancelAndReleaseAll(): void {
  generation += 1
  // Retire the native input too: a late chooser result belongs to the old page/session.
  pickerRevision.value++
  pickerOpen.value = false
  clearFeedback()
  classification.value?.controller.abort()
  classification.value = null
  resumeQueued = false
  acceptance.value?.abort()
  acceptance.value = null
  lastAttempt.value = null
  statusVersion++
  assetsStatus.value = emptyState('checking')
  batch.value?.controller.abort()
  batch.value = null
  downloadAbort?.abort()
  downloadAbort = null
  downloading.value = false
  downloadProgress.value = null
  changingPacks.value = false
  scanBlock.value = null
  reviewId.value = null
  for (const item of queue) {
    item.file = null
    item.files = []
    item.previewPages = []
  }
  queue.splice(0)
  intakeErrors.value = []
  bannerError.value = null
  registry.revokeAll()
  syncTempCount()
}

onBeforeUnmount(() => {
  mounted = false
  cancelAndReleaseAll()
})

useEventListener(window, 'pagehide', () => {
  cancelAndReleaseAll()
})
useEventListener(window, 'pageshow', (event) => {
  if (event.persisted) void refreshAssetsStatus()
})

watch(
  () => props.sessionKey,
  () => {
    cancelAndReleaseAll()
    void refreshAssetsStatus()
  },
)

function onModeChange(value: unknown): void {
  if (busy.value) return
  if (value === 'local' || value === 'smart') {
    selectedMode.value = value
    bannerError.value = null
  }
}

function onLanguageChange(value: unknown): void {
  if (busy.value) return
  if (value === 'eng' || value === 'spa' || value === 'eng+spa') {
    selectedLang.value = value
    bannerError.value = null
    scanBlock.value = null
    if (
      !processing.value &&
      !downloading.value &&
      waitingItems.value.length > 0 &&
      isLanguageAvailableOffline(value, assetsStatus.value)
    ) {
      void processPending(waitingItems.value.map((item) => item.id))
    }
  }
}

async function downloadLanguage(choice: ScanLanguageChoice, forWaiting = false): Promise<void> {
  const offer = assetsStatus.value
  if (busy.value || offer.kind !== 'confirmed') return
  const approved = packsNeededForLanguage(choice, offer)
  if (!approved.length || missingBytesForLanguage(choice, offer) <= 0) return
  const ids = waitingItems.value.map((item) => item.id)
  const started = generation
  bannerError.value = null
  scanBlock.value = null
  changingPacks.value = true
  try {
    const fresh = await refreshAssetsStatus()
    if (
      generation !== started ||
      fresh?.kind !== 'confirmed' ||
      fresh.worker !== offer.worker ||
      reviewLocked.value
    )
      return
    if (forWaiting && !waitingItems.value.some((item) => ids.includes(item.id))) return
    const packs = packsNeededForLanguage(choice, fresh)
    if (
      packs.some((pack) => !approved.includes(pack)) ||
      missingBytesForLanguage(choice, fresh) > missingBytesForLanguage(choice, offer)
    ) {
      bannerError.value = t('import.scan.pack.changed')
      return
    }
    if (packs.length > 0) {
      const version = statusVersion
      const controller = new AbortController()
      downloadAbort = controller
      downloading.value = true
      downloadProgress.value = { completed: 0, total: packs.length, bytesLoaded: 0, bytesTotal: 0 }
      const result = await downloadOcrPacks(fresh.worker, packs, controller.signal, (progress) => {
        if (version === statusVersion) downloadProgress.value = progress
      })
      if (version !== statusVersion || result.status === null) return
      assetsStatus.value = result.status
      if (result.status.kind !== 'confirmed') {
        bannerError.value = t('import.scan.pack.uncertain')
        return
      }
      if (!result.ok || !isLanguageAvailableOffline(choice, result.status)) {
        if (result.reason === 'performing' && waitingItems.value.length)
          scanBlock.value = 'performing'
        bannerError.value =
          !result.reason || result.reason === 'failed'
            ? t('import.scan.error.failed')
            : errorCopyForReason(result.reason, null)
        return
      }
    }
  } finally {
    if (generation === started) {
      downloadAbort = null
      changingPacks.value = false
      downloading.value = false
      downloadProgress.value = null
    }
  }
  if (
    generation === started &&
    waitingItems.value.some((item) => ids.includes(item.id)) &&
    isLanguageAvailableOffline(selectedLang.value, assetsStatus.value)
  ) {
    await processPending(ids)
  }
}

async function removeLanguage(lang: 'eng' | 'spa'): Promise<void> {
  const status = assetsStatus.value
  if (busy.value || status.kind !== 'confirmed') return
  const version = ++statusVersion
  const started = generation
  bannerError.value = null
  changingPacks.value = true
  assetsStatus.value = emptyState('checking')
  try {
    const updated = await removeOcrPacks(status.worker, [lang])
    if (version === statusVersion) assetsStatus.value = updated
  } finally {
    if (generation === started) changingPacks.value = false
  }
}

// An explicit request may finish classification or pack setup during another admission.
// Only resume queued inputs, never scans still waiting for download consent.
watch(intakeLocked, (locked) => {
  if (!locked && resumeQueued) void processPending()
})

async function processPending(
  ids: readonly string[] = [],
  developmentOptIn = false,
): Promise<void> {
  for (const item of queue) {
    if (item.status === 'waiting-assets' && ids.includes(item.id)) item.status = 'queued'
  }
  resumeQueued = intakeLocked.value
  if (resumeQueued) return
  const targets = queue.filter((item) => item.file !== null && item.status === 'queued')
  if (targets.length === 0) return

  const lang = selectedLang.value
  const mode = selectedMode.value
  bannerError.value = null
  const controller = new AbortController()
  const activeBatch = { controller, developmentOptIn }
  batch.value = activeBatch

  try {
    const { runScanBatch } = await import('@/import/ocr/pipeline')
    if (!mounted || controller.signal.aborted) return
    let admission: OcrAssetsState | null = null
    const current = (): boolean =>
      batch.value === activeBatch && !controller.signal.aborted && selectedLang.value === lang
    const checkLocalReady = async (): Promise<boolean> => {
      // New scans wait for retry without superseding the transfer's status or consent.
      if (downloading.value) return false
      scanBlock.value = null
      admission = await refreshAssetsStatus()
      if (!current() || !admission) return false
      if (admission.kind === 'development') {
        if (mode === 'local' && developmentOptIn && !navigator.onLine)
          bannerError.value = t('import.scan.pack.online')
        return (
          mode === 'local' &&
          developmentOptIn &&
          navigator.onLine &&
          targets.every((item) => ids.includes(item.id))
        )
      }
      return isLanguageAvailableOffline(lang, admission)
    }
    await runScanBatch(targets, {
      lang,
      mode,
      registry,
      http: browserHttp(window),
      signal: controller.signal,
      ensureOcrReady: checkLocalReady,
      canScan: async () => {
        if (!current() || !admission || admission !== assetsStatus.value) return false
        const permission = await checkOcrPermission(admission, controller.signal)
        if (!current() || admission !== assetsStatus.value) return false
        if (permission === 'allowed') return true
        if (permission === 'performing') scanBlock.value = 'performing'
        else assetsStatus.value = emptyState(permission)
        return false
      },
      canSmartScan: async () => {
        if (!current()) return false
        const status = assetsStatus.value
        if (status.kind === 'confirmed' || status.kind === 'development') {
          const permission = await checkOcrPermission(status, controller.signal)
          if (!current()) return false
          if (permission === 'performing') {
            scanBlock.value = 'performing'
            return false
          }
          return true
        }
        return true
      },
      isLocalFallbackReady: async () => {
        if (!current() || downloading.value) return false
        const status = assetsStatus.value
        if (status.kind === 'confirmed' && isLanguageAvailableOffline(lang, status)) {
          admission = status
          return true
        }
        const refreshed = await refreshAssetsStatus()
        if (!current() || !refreshed) return false
        if (refreshed.kind === 'confirmed' && isLanguageAvailableOffline(lang, refreshed)) {
          admission = refreshed
          return true
        }
        return false
      },
      onItemStart: (id) => {
        const item = queue.find((entry) => entry.id === id)
        if (item !== undefined) {
          item.status = 'processing'
          item.errorReason = null
          item.errorPages = null
        }
      },
      onItemPage: (id, current, total) => {
        const item = queue.find((entry) => entry.id === id)
        if (item !== undefined) {
          item.currentPage = current
          item.pageCount = total
        }
      },
      onItemWaitingAssets: (id, startupFailed) => {
        const item = queue.find((entry) => entry.id === id)
        if (item === undefined) return
        item.status = 'waiting-assets'
        if (startupFailed && current()) {
          assetsStatus.value = emptyState('unavailable')
          scanBlock.value = 'startup'
        }
      },
      onItemDone: (id, outcome) => {
        const item = queue.find((entry) => entry.id === id)
        if (item === undefined) {
          registry.revokeItem(id)
          syncTempCount()
          return
        }
        // Release raw input File handle once temporary preview & text exist (IMP-07).
        item.file = null
        item.files = []
        item.status = 'ready'
        item.sourceKind = outcome.sourceKind
        item.pageCount = outcome.pageCount
        item.review = startReview(outcome.source)
        item.editedByUser = false
        item.uncertainTokens = outcome.uncertainTokens
        item.previewPages = [...outcome.previewPages]
        item.usedFallback = outcome.usedFallback === true
        syncTempCount()
      },
      onItemError: (id, reason, pages) => {
        const item = queue.find((entry) => entry.id === id)
        if (item !== undefined) {
          item.file = null
          item.files = []
          item.status = 'failed'
          item.errorReason = reason
          item.errorPages = pages ?? null
          announceFailures([
            format('import.scan.error.named', {
              name: item.name,
              reason: errorCopyForReason(reason, pages ?? null),
            }),
          ])
        }
        syncTempCount()
      },
    })
  } finally {
    if (batch.value === activeBatch) batch.value = null
    syncTempCount()
  }
}

function onFilesPicked(event: Event): void {
  const input = event.target as HTMLInputElement
  if (input === filesInput.value) pickerOpen.value = false
  if (!mounted || input !== filesInput.value || !props.sessionKey || reviewLocked.value) {
    input.value = ''
    return
  }
  // When scans cannot start, let the regular picker path report unknown overrides by name.
  const { charts, scans } = splitPicks(input.files, intakeLocked.value ? 'files' : 'scan')
  input.value = ''
  if (!scans.length && !charts.length) return

  // An approved transfer can start processing an earlier scan while the picker is open.
  // That blocks new scans, not the text/ZIP reader. Never hold scans for a later retry.
  const status = !scans.length ? 'none' : intakeLocked.value ? 'busy' : 'started'
  if (status === 'started') void receiveScans(scans)
  emit('picked', charts, status)
}

async function receiveScans(picked: File[]): Promise<void> {
  if (picked.length === 0 || intakeLocked.value) return
  const selection: FileSelection = { controller: new AbortController(), added: [] }
  classification.value = selection
  try {
    await classifyFiles(picked, selection)
  } finally {
    picked.length = 0
    if (classification.value === selection) {
      classification.value = null
      await processPending()
    }
  }
}

async function classifyFiles(
  picked: readonly File[],
  { controller, added }: FileSelection,
): Promise<void> {
  const { signal } = controller
  clearFeedback()
  intakeErrors.value = []
  lastAttempt.value = null
  bannerError.value = null
  const errors: string[] = []
  const remaining = Math.max(0, MAX_SCAN_BATCH_FILES - queue.length)
  if (remaining === 0) {
    intakeErrors.value = [format('import.scan.error.tooMany', { max: MAX_SCAN_BATCH_FILES })]
    announceFailures(intakeErrors.value)
    return
  }

  let pipeline: typeof import('@/import/ocr/pipeline')
  try {
    pipeline = await bounded(import('@/import/ocr/pipeline'), 60_000, signal)
    checkAbort(signal)
  } catch {
    if (!signal.aborted) bannerError.value = t('import.scan.error.startup')
    return
  }

  let overflowed = false
  const shouldCombine = combineImages.value
  const combinedImages: File[] = []
  let combinedInsertAt = -1
  let totalValidImages = 0

  for (const file of picked) {
    const slotsUsed = added.length + (combinedImages.length > 0 ? 1 : 0)
    if (!shouldCombine && slotsUsed >= remaining) {
      overflowed = true
      break
    }
    const check = await pipeline.classifyScanFile(file, signal)
    if (signal.aborted) return
    if (!check.ok) {
      if (check.reason === 'cancelled') return
      errors.push(
        check.reason === 'tooLarge' || check.reason === 'type'
          ? format(
              check.reason === 'tooLarge' ? 'import.scan.error.tooLarge' : 'import.scan.error.type',
              { name: file.name },
            )
          : format('import.scan.error.named', {
              name: file.name,
              reason:
                check.reason === 'unreadable'
                  ? t('import.scan.error.fileAccess')
                  : errorCopyForReason(check.reason, null),
            }),
      )
      continue
    }
    if (shouldCombine && check.kind === 'image') {
      if (combinedImages.length === 0 && slotsUsed >= remaining) {
        overflowed = true
        continue
      }
      totalValidImages += 1
      if (combinedImages.length < MAX_PDF_PAGES) {
        if (combinedInsertAt === -1) combinedInsertAt = queue.length
        combinedImages.push(file)
      }
      continue
    }
    const currentSlots = added.length + (combinedImages.length > 0 ? 1 : 0)
    if (currentSlots >= remaining) {
      overflowed = true
      continue
    }
    const id = `scan-${++nextScanId}`
    queue.push({
      id,
      name: file.name,
      kind: check.kind,
      file,
      files: [],
      status: 'queued',
      sourceKind: null,
      pageCount: 0,
      currentPage: 0,
      review: startReview(),
      editedByUser: false,
      uncertainTokens: [],
      previewPages: [],
      errorReason: null,
      errorPages: null,
      usedFallback: false,
    })
    added.push(id)
  }

  if (combinedImages.length > 0) {
    const first = combinedImages[0]
    if (first !== undefined) {
      const id = `scan-${++nextScanId}`
      const isMulti = combinedImages.length >= 2
      const entry: ScanQueueItem = {
        id,
        name: first.name,
        kind: 'image',
        file: first,
        files: isMulti ? [...combinedImages] : [],
        status: 'queued',
        sourceKind: null,
        pageCount: isMulti ? combinedImages.length : 0,
        currentPage: 0,
        review: startReview(),
        editedByUser: false,
        uncertainTokens: [],
        previewPages: [],
        errorReason: null,
        errorPages: null,
        usedFallback: false,
      }
      const insertIdx =
        combinedInsertAt >= 0 && combinedInsertAt <= queue.length ? combinedInsertAt : queue.length
      queue.splice(insertIdx, 0, entry)
      added.push(id)
    }
  }

  if (totalValidImages > MAX_PDF_PAGES) {
    errors.push(
      format('import.scan.error.tooManyPages', {
        pages: totalValidImages,
        max: MAX_PDF_PAGES,
      }),
    )
  }
  if (overflowed) {
    errors.push(format('import.scan.error.tooMany', { max: MAX_SCAN_BATCH_FILES }))
  }
  intakeErrors.value = errors
  announceFailures(errors)
}

function retryScan(): void {
  if (busy.value) return
  bannerError.value = null
  if (waitingItems.value.length) void processPending(waitingItems.value.map((item) => item.id))
  else void refreshAssetsStatus()
}

function onConfirmDownloadAndConvert(): void {
  if (busy.value || !promptDownload.value) return
  if (assetsStatus.value.kind === 'development') {
    void processPending(
      waitingItems.value.map((item) => item.id),
      true,
    )
  } else {
    void downloadLanguage(selectedLang.value, true)
  }
}

function cancelSelection(): void {
  const selection = classification.value
  if (!selection) return
  selection.controller.abort()
  for (const id of selection.added) releaseItem(id)
  classification.value = null
}

function cancelConversion(): void {
  batch.value?.controller.abort()
  batch.value = null
  resumeQueued = false
  for (const item of [...queue]) {
    if (item.status !== 'ready' && item.status !== 'failed') releaseItem(item.id)
  }
  // Cancel preflight, but keep observing an already authorized transfer.
  if (changingPacks.value && !downloading.value) {
    generation++
    changingPacks.value = false
  }
}

function clearQueue(): void {
  clearFeedback()
  for (const item of [...queue]) releaseItem(item.id)
  intakeErrors.value = []
  bannerError.value = null
}

function onUpdateReviewText(id: string, text: string): void {
  const item = queue.find((entry) => entry.id === id)
  if (item === undefined || reviewLocked.value) return
  editSegment(item.review, text)
  item.editedByUser = true
}

function discardPart(): void {
  const item = reviewItem.value
  if (!item || accepting.value || item.review.remaining.length < 2) return
  discardSegment(item.review)
  lastAttempt.value = null
}

function onNavigateReview(delta: -1 | 1): void {
  const next = readyItems.value[reviewIndex.value + delta]
  if (next !== undefined) reviewId.value = next.id
}

async function acceptReady(id?: string): Promise<void> {
  if (reviewLocked.value || (id === undefined && busy.value)) return
  const targets = readyItems.value.filter((item) => id === undefined || item.id === id)
  const controller = new AbortController()
  acceptance.value = controller
  bannerError.value = null
  lastAttempt.value = null
  let added = 0
  let remaining = 0
  try {
    for (const item of targets) {
      const name = stemOf(item.name) || item.name
      const result = await queueSegments(item.review, { kind: 'scan', name }, (entries, split) => {
        const flags = !split && !item.editedByUser ? ocrFlagsFromTokens(item.uncertainTokens) : []
        return props.acceptScans(
          flags.length ? entries.map((entry) => ({ ...entry, ocrFlags: flags })) : entries,
          controller.signal,
        )
      })
      if (controller.signal.aborted) return
      added += result.added
      remaining += result.remaining.length
      if (result.remaining.length === 0) {
        releaseItem(item.id)
      } else {
        item.review = result
        if (item.editedByUser || result.split) item.uncertainTokens = []
      }
    }
    lastAttempt.value = { added, remaining }
  } finally {
    if (acceptance.value === controller) acceptance.value = null
  }
}

function itemStatusLine(item: ScanQueueItem): string {
  if (item.status === 'queued') return t('import.scan.status.queued')
  if (item.status === 'waiting-assets') return waitingMessage.value
  if (item.status === 'processing') {
    if (item.pageCount > 1 && item.currentPage > 0) {
      return format('import.scan.status.reading', {
        current: item.currentPage,
        total: item.pageCount,
      })
    }
    return t('import.scan.status.converting')
  }
  if (item.status === 'ready') {
    if (item.review.added !== null) {
      return format('import.review.summary', {
        added: item.review.added,
        remaining: item.review.remaining.length,
      })
    }
    const count = item.uncertainTokens.length
    if (item.pageCount > 1) {
      if (count === 0) return format('import.scan.status.readyPages', { count: item.pageCount })
      return count === 1
        ? format('import.scan.status.readyPagesCheck.one', { pages: item.pageCount })
        : format('import.scan.status.readyPagesCheck.other', { pages: item.pageCount, count })
    }
    if (count === 0) return t('import.scan.status.ready')
    return count === 1
      ? t('import.scan.status.readyCheck.one')
      : format('import.scan.status.readyCheck.other', { count })
  }
  return errorCopyForReason(item.errorReason ?? 'unreadable', item.errorPages)
}

function itemSourceBadgeKey(item: ScanQueueItem): CopyKey | null {
  if (item.sourceKind === 'pdf-text') return 'import.scan.source.pdfText'
  if (item.sourceKind === 'ocr') return 'import.scan.source.image'
  if (item.sourceKind === 'mixed') return 'import.scan.source.mixed'
  if (item.sourceKind === 'ai') return 'import.scan.source.ai'
  return null
}

defineExpose({
  accepting,
  intakeLocked,
  receiveScans,
  hasPending,
  cancelAndReleaseAll,
  activeTempUrlCount: () => activeTempUrls.value,
})
</script>

<template>
  <section
    aria-labelledby="scan-import-heading"
    class="flex flex-col gap-5 rounded-xl border border-border bg-card p-5"
    :data-temp-url-count="activeTempUrls"
    data-testid="scan-import-panel"
  >
    <div class="flex flex-col gap-1">
      <h2 id="scan-import-heading" class="text-base font-semibold tracking-tight">
        {{ t('import.scan.heading') }}
      </h2>
      <p class="text-sm text-muted-foreground">{{ t('import.scan.intro') }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-3">
      <input
        :key="pickerRevision"
        ref="filesInput"
        type="file"
        multiple
        accept="image/*,.pdf"
        tabindex="-1"
        :aria-label="t('import.scan.chooseFiles')"
        class="sr-only"
        :disabled="reviewLocked || (!pickerOpen && intakeLocked)"
        data-testid="import-scan-files"
        @click="pickerOpen = true"
        @cancel="pickerOpen = false"
        @change="onFilesPicked"
      />
      <Button
        type="button"
        variant="outline"
        class="min-h-11 max-w-full whitespace-normal"
        :disabled="intakeLocked"
        data-testid="import-scan-files-btn"
        @click="filesInput?.click()"
      >
        <FileImage class="size-4" aria-hidden="true" />
        <span>{{ t('import.scan.chooseFiles') }}</span>
      </Button>
      <Button
        v-if="classification"
        type="button"
        variant="outline"
        class="min-h-11"
        data-testid="scan-cancel-btn"
        @click="cancelSelection"
      >
        <X class="size-4" aria-hidden="true" />
        <span>{{ t('import.scan.action.cancelSelection') }}</span>
      </Button>
    </div>

    <!-- Opt-in Scan mode selector (defaults to private on-device scanning) -->
    <div class="flex flex-col gap-2 border-t border-border pt-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span id="scan-mode-label" class="text-sm font-medium">
          {{ t('import.scan.modeLabel') }}
        </span>
        <ToggleGroup
          type="single"
          variant="filter"
          :spacing="1"
          :disabled="busy"
          :model-value="selectedMode"
          aria-labelledby="scan-mode-label"
          class="flex-wrap"
          data-testid="scan-mode-toggle"
          @update:model-value="onModeChange"
        >
          <ToggleGroupItem value="local" class="min-h-11" data-testid="scan-mode-local">
            {{ t('import.scan.mode.local') }}
          </ToggleGroupItem>
          <ToggleGroupItem value="smart" class="min-h-11" data-testid="scan-mode-smart">
            {{ t('import.scan.mode.smart') }}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p class="text-xs text-muted-foreground" data-testid="scan-mode-hint">
        {{
          selectedMode === 'smart'
            ? t('import.scan.mode.smartHint')
            : t('import.scan.mode.localHint')
        }}
      </p>
      <div class="flex flex-col gap-1 pt-1">
        <label class="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2.5 text-sm">
          <Checkbox
            v-model="combineImages"
            :disabled="busy"
            aria-describedby="scan-combine-images-hint"
            data-testid="scan-combine-images"
          />
          <span>{{ t('import.scan.combineImages.label') }}</span>
        </label>
        <p
          id="scan-combine-images-hint"
          class="text-xs text-muted-foreground"
          data-testid="scan-combine-images-hint"
        >
          {{ t('import.scan.combineImages.hint') }}
        </p>
      </div>
    </div>

    <!-- Scan language selector & truthful offline language pack status -->
    <div class="flex flex-col gap-3 border-t border-border pt-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span id="scan-language-label" class="text-sm font-medium">
          {{ t('import.scan.languageLabel') }}
        </span>
        <ToggleGroup
          type="single"
          variant="filter"
          :spacing="1"
          :disabled="busy"
          :model-value="selectedLang"
          aria-labelledby="scan-language-label"
          class="flex-wrap"
          data-testid="scan-language-toggle"
          @update:model-value="onLanguageChange"
        >
          <ToggleGroupItem value="eng" class="min-h-11" data-testid="scan-lang-eng">
            {{ t('import.scan.lang.eng') }}
          </ToggleGroupItem>
          <ToggleGroupItem value="spa" class="min-h-11" data-testid="scan-lang-spa">
            {{ t('import.scan.lang.spa') }}
          </ToggleGroupItem>
          <ToggleGroupItem value="eng+spa" class="min-h-11" data-testid="scan-lang-both">
            {{ t('import.scan.lang.both') }}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div class="flex flex-col gap-2" data-testid="scan-language-packs">
        <span class="text-xs font-medium text-muted-foreground">
          {{ t('import.scan.packsHeading') }}
        </span>
        <p
          v-if="statusMessage"
          role="status"
          class="text-sm text-muted-foreground"
          :data-testid="`scan-pack-${assetsStatus.kind}`"
        >
          {{ statusMessage }}
        </p>
        <div v-else class="divide-y divide-border rounded-lg border border-border bg-background">
          <!-- English pack row -->
          <div
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            data-testid="scan-pack-eng"
          >
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="text-sm font-medium">{{ t('import.scan.lang.eng') }}</span>
              <Badge v-if="engAvailable" variant="secondary" data-testid="scan-pack-eng-ready">
                <Check class="size-3.5" aria-hidden="true" />
                <span>{{ t('import.scan.pack.available') }}</span>
              </Badge>
              <span v-else-if="engNeedsUpdate" class="text-xs text-muted-foreground">
                {{
                  format('import.scan.pack.updateNeeded', { size: formatSizeMb(engMissingBytes) })
                }}
              </span>
              <span v-else class="text-xs text-muted-foreground">
                {{
                  format('import.scan.pack.notDownloaded', { size: formatSizeMb(engMissingBytes) })
                }}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <Button
                v-if="!engAvailable"
                type="button"
                variant="outline"
                class="min-h-11"
                :disabled="busy"
                data-testid="scan-pack-eng-download"
                @click="downloadLanguage('eng')"
              >
                <Download class="size-4" aria-hidden="true" />
                <span>{{
                  engNeedsUpdate ? t('import.scan.pack.update') : t('import.scan.pack.download')
                }}</span>
              </Button>
              <Button
                v-if="assetsStatus.eng"
                type="button"
                variant="ghost"
                class="min-h-11 text-muted-foreground"
                :disabled="busy"
                data-testid="scan-pack-eng-remove"
                @click="removeLanguage('eng')"
              >
                {{ t('import.scan.pack.remove') }}
              </Button>
            </div>
          </div>

          <!-- Spanish pack row -->
          <div
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            data-testid="scan-pack-spa"
          >
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="text-sm font-medium">{{ t('import.scan.lang.spa') }}</span>
              <Badge v-if="spaAvailable" variant="secondary" data-testid="scan-pack-spa-ready">
                <Check class="size-3.5" aria-hidden="true" />
                <span>{{ t('import.scan.pack.available') }}</span>
              </Badge>
              <span v-else-if="spaNeedsUpdate" class="text-xs text-muted-foreground">
                {{
                  format('import.scan.pack.updateNeeded', { size: formatSizeMb(spaMissingBytes) })
                }}
              </span>
              <span v-else class="text-xs text-muted-foreground">
                {{
                  format('import.scan.pack.notDownloaded', { size: formatSizeMb(spaMissingBytes) })
                }}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <Button
                v-if="!spaAvailable"
                type="button"
                variant="outline"
                class="min-h-11"
                :disabled="busy"
                data-testid="scan-pack-spa-download"
                @click="downloadLanguage('spa')"
              >
                <Download class="size-4" aria-hidden="true" />
                <span>{{
                  spaNeedsUpdate ? t('import.scan.pack.update') : t('import.scan.pack.download')
                }}</span>
              </Button>
              <Button
                v-if="assetsStatus.spa"
                type="button"
                variant="ghost"
                class="min-h-11 text-muted-foreground"
                :disabled="busy"
                data-testid="scan-pack-spa-remove"
                @click="removeLanguage('spa')"
              >
                {{ t('import.scan.pack.remove') }}
              </Button>
            </div>
          </div>
        </div>
        <p
          v-if="
            assetsStatus.kind === 'confirmed' && (!engAvailable || !spaAvailable) && !downloading
          "
          class="text-xs text-muted-foreground"
        >
          {{ t('import.scan.pack.continues') }}
        </p>
      </div>
    </div>

    <Alert v-if="canRetry && !busy" data-testid="scan-retry-prompt">
      <div class="col-start-2 flex flex-wrap items-center gap-2">
        <p v-if="retryMessage" class="w-full text-sm">
          {{ retryMessage }}
        </p>
        <Button type="button" class="min-h-11" data-testid="scan-retry" @click="retryScan">{{
          t('action.tryAgain')
        }}</Button>
        <Button
          v-if="waitingItems.length"
          type="button"
          class="min-h-11"
          variant="outline"
          data-testid="scan-retry-cancel"
          @click="cancelConversion"
          >{{ t('import.scan.prompt.cancel') }}</Button
        >
      </div>
    </Alert>

    <!-- Explicit opt-in confirmation banner before first image/scanned-PDF download (IMP-08) -->
    <Alert
      v-if="
        promptDownload &&
        waitingItems.length > 0 &&
        !downloading &&
        !processing &&
        selectedMissingBytes > 0
      "
      data-testid="scan-download-prompt"
    >
      <div class="col-start-2 flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <p class="font-medium text-foreground">
            {{
              format('import.scan.prompt.title', {
                language: t(langLabelKey(selectedLang)),
                size: formatSizeMb(selectedMissingBytes),
              })
            }}
          </p>
          <p class="text-sm text-muted-foreground">
            {{
              assetsStatus.kind === 'development'
                ? t('import.scan.pack.online')
                : t('import.scan.prompt.body')
            }}
          </p>
          <p v-if="assetsStatus.kind === 'development'" class="text-sm text-muted-foreground">
            {{ t('import.scan.pack.continues') }}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            class="min-h-11"
            :disabled="busy"
            data-testid="scan-download-confirm"
            @click="onConfirmDownloadAndConvert"
          >
            <Download class="size-4" aria-hidden="true" />
            <span>{{ t('import.scan.prompt.confirm') }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="busy"
            data-testid="scan-download-cancel"
            @click="cancelConversion"
          >
            {{ t('import.scan.prompt.cancel') }}
          </Button>
        </div>
      </div>
    </Alert>

    <p v-if="batch?.developmentOptIn" class="text-sm text-muted-foreground">
      {{ t('import.scan.pack.continues') }}
    </p>

    <!-- Download progress indicator (announced via LiveRegion below) -->
    <div
      v-if="downloading && downloadProgress !== null"
      class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
      data-testid="scan-download-progress"
    >
      <Spinner class="size-4 shrink-0" aria-hidden="true" />
      <span>{{
        format('import.scan.pack.downloading', {
          completed: downloadProgress.completed,
          total: Math.max(1, downloadProgress.total),
        })
      }}</span>
      <span class="w-full">{{ t('import.scan.pack.continues') }}</span>
    </div>

    <LiveRegion
      role="status"
      :class="{ 'sr-only': bannerError !== null || (downloading && downloadProgress !== null) }"
      :text="liveAnnouncement"
    />
    <LiveRegion
      role="status"
      class="sr-only"
      data-testid="scan-failure-status"
      :text="failureAnnouncement"
    />

    <Alert
      v-if="bannerError !== null && bannerError !== retryMessage"
      variant="destructive"
      data-testid="scan-banner-error"
    >
      <p class="col-start-2">{{ bannerError }}</p>
    </Alert>

    <ul
      v-if="intakeErrors.length > 0"
      class="list-disc space-y-1 pl-5 text-sm text-destructive"
      data-testid="scan-intake-errors"
    >
      <li v-for="(line, idx) in intakeErrors" :key="idx" class="break-words">{{ line }}</li>
    </ul>

    <!-- Temporary scan & PDF batch queue -->
    <div v-if="queue.length > 0" class="flex flex-col gap-3 border-t border-border pt-4">
      <p
        v-if="readyItems.some((item) => item.kind === 'pdf')"
        class="text-sm text-muted-foreground"
      >
        {{ t('import.scan.pdfWarning') }}
      </p>
      <p v-if="hasUncertainReady" class="text-sm text-muted-foreground">
        {{ t('import.scan.reviewWarning') }}
      </p>
      <ul
        class="divide-y divide-border rounded-lg border border-border bg-background"
        data-testid="scan-queue"
      >
        <li
          v-for="item in queue"
          :key="item.id"
          class="flex flex-col gap-3 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
          :data-testid="`scan-item-${item.status}`"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <FileText class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 truncate text-sm font-medium">{{ item.name }}</span>
              <Badge
                v-if="itemSourceBadgeKey(item) !== null"
                variant="secondary"
                class="shrink-0 whitespace-nowrap"
              >
                {{ t(itemSourceBadgeKey(item)!) }}
              </Badge>
            </div>
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner
                v-if="item.status === 'processing'"
                class="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span :class="item.status === 'failed' ? 'text-destructive' : ''">
                {{ itemStatusLine(item) }}
              </span>
            </div>
            <p
              v-if="item.usedFallback"
              class="text-xs text-muted-foreground"
              data-testid="scan-item-fallback-notice"
            >
              {{ t('import.scan.status.fallbackNotice') }}
            </p>
            <SegmentRecovery
              v-if="item.review.added !== null"
              :review="item.review"
              compact
              disabled
            />
          </div>

          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              v-if="item.status === 'ready'"
              type="button"
              variant="outline"
              class="min-h-11"
              :disabled="disabled || accepting"
              data-testid="scan-item-review-btn"
              @click="reviewId = item.id"
            >
              {{ t('import.scan.action.review') }}
            </Button>
            <Button
              v-if="item.status === 'ready'"
              type="button"
              class="min-h-11"
              :disabled="reviewLocked"
              data-testid="scan-item-accept-btn"
              @click="acceptReady(item.id)"
            >
              {{ t('import.scan.action.accept') }}
            </Button>
            <!-- A mixed selection can finish classification before the text read unlocks review.
                 Allow discarding just that queued file, without clearing older waiting scans. -->
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="min-h-11 text-muted-foreground hover:text-destructive"
              :disabled="
                (disabled && (item.status !== 'queued' || classification !== null)) ||
                accepting ||
                (processing && item.status !== 'ready' && item.status !== 'failed')
              "
              :aria-label="t('import.scan.action.discard')"
              data-testid="scan-item-discard-btn"
              @click="releaseItem(item.id)"
            >
              <Trash2 class="size-4" aria-hidden="true" />
            </Button>
          </div>
        </li>
      </ul>

      <div class="flex flex-wrap items-center gap-2">
        <Button
          v-if="readyItems.length > 1"
          type="button"
          class="min-h-11"
          :disabled="busy"
          data-testid="scan-accept-all-btn"
          @click="acceptReady()"
        >
          {{ t('import.scan.action.acceptAll') }}
        </Button>
        <Button
          v-if="
            !classification &&
            (processing || ((changingPacks || downloading) && waitingItems.length))
          "
          type="button"
          variant="outline"
          class="min-h-11"
          data-testid="scan-cancel-btn"
          @click="cancelConversion"
        >
          <X class="size-4" aria-hidden="true" />
          <span>{{ t('import.scan.action.cancel') }}</span>
        </Button>
        <Button
          v-else
          type="button"
          variant="outline"
          class="min-h-11"
          :disabled="busy"
          data-testid="scan-clear-all-btn"
          @click="clearQueue"
        >
          {{ t('import.scan.action.clearAll') }}
        </Button>
      </div>
    </div>

    <ScanReviewDialog
      v-model:open="reviewOpen"
      :item="reviewItem"
      :batch-index="reviewIndex"
      :batch-total="readyItems.length"
      :busy="reviewLocked"
      :accepting="accepting"
      @update-text="onUpdateReviewText"
      @accept="acceptReady"
      @select-part="reviewItem && (reviewItem.review.current = $event)"
      @discard-part="discardPart"
      @discard="releaseItem"
      @navigate="onNavigateReview"
    />
  </section>
</template>
