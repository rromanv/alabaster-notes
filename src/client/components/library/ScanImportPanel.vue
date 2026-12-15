<script setup lang="ts">
import { Camera, Check, Download, FileImage, FileText, Trash2, X } from '@lucide/vue'
import { useEventListener } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import ScanReviewDialog from '@/components/library/ScanReviewDialog.vue'
import SegmentRecovery from '@/components/library/SegmentRecovery.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { currentLocale, format, formatNumber, t, type CopyKey } from '@/copy'
import type { Flag } from '@/import/convert'
import { ocrFlagsFromTokens } from '@/import/ocr/align'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'
import {
  MAX_PDF_PAGES,
  MAX_SCAN_BATCH_FILES,
  type ScanErrorReason,
  type ScanQueueItem,
} from '@/import/ocr/types'
import { stemOf } from '@/import/read-files'
import {
  discardSegment,
  editSegment,
  queueSegments,
  startReview,
  type ReviewEntry,
} from '@/import/segments'
import {
  downloadOcrPacks,
  getOcrAssetsStatus,
  isLanguageAvailableOffline,
  isLanguageUpdateNeeded,
  manifestPackBytes,
  missingBytesForLanguage,
  packsNeededForLanguage,
  removeOcrPacks,
  supportsWasmSimd,
  type OcrAssetsState,
  type OcrDownloadProgress,
  type ScanLanguageChoice,
} from '@/pwa/ocr-assets'

export interface AcceptedScanEntry extends ReviewEntry {
  readonly ocrFlags?: readonly Flag[]
}

const props = defineProps<{
  disabled: boolean
  sessionKey: string | null
  /** Number added to review (not saved), or -1 if the library could not be checked. */
  acceptScans: (entries: readonly AcceptedScanEntry[], signal: AbortSignal) => Promise<number>
}>()

const cameraInput = useTemplateRef<HTMLInputElement>('cameraInput')
const filesInput = useTemplateRef<HTMLInputElement>('filesInput')

const registry = new TempAssetRegistry()
const activeTempUrls = ref(0)
const queue = reactive<ScanQueueItem[]>([])
const intakeErrors = ref<string[]>([])
const bannerError = ref<string | null>(null)
const selectedLang = ref<ScanLanguageChoice>(currentLocale.value === 'es' ? 'spa' : 'eng')
const processing = ref(false)
const classifying = ref(false)
let resumeQueued = false
const downloading = ref(false)
const downloadProgress = ref<OcrDownloadProgress | null>(null)
const promptDownload = ref(false)
const acceptance = ref<AbortController | null>(null)
const accepting = computed(() => acceptance.value !== null)
const reviewLocked = computed(() => props.disabled || accepting.value)
const busy = computed(
  () => reviewLocked.value || classifying.value || processing.value || downloading.value,
)
const lastAttempt = ref<{ added: number; remaining: number } | null>(null)
let generation = 0
const reviewId = ref<string | null>(null)

const assetsStatus = ref<OcrAssetsState>({
  swAvailable: false,
  pdf: false,
  core: false,
  eng: false,
  spa: false,
  cachedBytes: 0,
  packBytes: manifestPackBytes(supportsWasmSimd()),
})

let nextScanId = 0
let batchAbort: AbortController | null = null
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
const selectedMissingBytes = computed(() =>
  missingBytesForLanguage(selectedLang.value, assetsStatus.value),
)

const readyItems = computed(() => queue.filter((item) => item.status === 'ready'))
const hasPending = computed(
  () => classifying.value || queue.some((item) => item.status !== 'failed'),
)
const waitingItems = computed(() => queue.filter((item) => item.status === 'waiting-assets'))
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
  return t('import.scan.error.unreadable')
}

async function refreshAssetsStatus(): Promise<void> {
  const status = await getOcrAssetsStatus()
  if (mounted) assetsStatus.value = status
}

onMounted(() => {
  void refreshAssetsStatus()
})

function releaseItem(id: string): void {
  lastAttempt.value = null
  const idx = queue.findIndex((item) => item.id === id)
  if (idx !== -1) {
    const item = queue[idx]
    if (item !== undefined) {
      item.file = null
      item.previewPages = []
    }
    queue.splice(idx, 1)
  }
  registry.revokeItem(id)
  syncTempCount()
  if (reviewId.value === id) {
    reviewId.value = readyItems.value[0]?.id ?? null
  }
  if (waitingItems.value.length === 0) promptDownload.value = false
}

function cancelAndReleaseAll(): void {
  generation += 1
  classifying.value = false
  resumeQueued = false
  acceptance.value?.abort()
  acceptance.value = null
  lastAttempt.value = null
  const hadDownload = downloadAbort !== null
  batchAbort?.abort()
  batchAbort = null
  downloadAbort?.abort()
  downloadAbort = null
  processing.value = false
  downloading.value = false
  downloadProgress.value = null
  promptDownload.value = false
  reviewId.value = null
  for (const item of queue) {
    item.file = null
    item.previewPages = []
  }
  queue.splice(0)
  intakeErrors.value = []
  bannerError.value = null
  registry.revokeAll()
  syncTempCount()
  if (hadDownload && mounted) {
    void refreshAssetsStatus()
  }
}

onBeforeUnmount(() => {
  mounted = false
  cancelAndReleaseAll()
})

useEventListener(window, 'pagehide', () => {
  cancelAndReleaseAll()
})

watch(
  () => props.sessionKey,
  () => {
    cancelAndReleaseAll()
  },
)

function onLanguageChange(value: unknown): void {
  if (value === 'eng' || value === 'spa' || value === 'eng+spa') {
    selectedLang.value = value
    if (
      !processing.value &&
      !downloading.value &&
      waitingItems.value.length > 0 &&
      isLanguageAvailableOffline(value, assetsStatus.value)
    ) {
      promptDownload.value = false
      void processPending(waitingItems.value.map((item) => item.id))
    }
  }
}

async function downloadLanguage(choice: ScanLanguageChoice): Promise<boolean> {
  if (downloading.value || processing.value || props.disabled) return false
  await refreshAssetsStatus()
  if (!assetsStatus.value.swAvailable) return true
  const packs = packsNeededForLanguage(choice, assetsStatus.value)
  if (packs.length === 0) return true

  bannerError.value = null
  downloading.value = true
  downloadProgress.value = { completed: 0, total: packs.length, bytesLoaded: 0, bytesTotal: 0 }
  const controller = new AbortController()
  downloadAbort = controller
  try {
    const result = await downloadOcrPacks(packs, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (mounted) downloadProgress.value = progress
      },
    })
    if (!mounted) return false
    if (result.status !== null) {
      assetsStatus.value = result.status
    } else {
      void refreshAssetsStatus()
    }
    if (!result.ok) {
      if (result.reason === 'offline') bannerError.value = t('import.scan.error.offline')
      else if (result.reason === 'auth') bannerError.value = t('import.scan.error.auth')
      else if (result.reason === 'storage-full')
        bannerError.value = t('import.scan.error.storageFull')
      else if (result.reason === 'performing') bannerError.value = t('import.scan.error.performing')
      else if (result.reason !== 'cancelled') bannerError.value = t('import.scan.error.failed')
      return false
    }
    return true
  } finally {
    if (downloadAbort === controller) downloadAbort = null
    if (mounted) {
      downloading.value = false
      downloadProgress.value = null
    }
  }
}

async function onDownloadPackRow(lang: 'eng' | 'spa'): Promise<void> {
  const ok = await downloadLanguage(lang)
  if (!ok || !mounted) return
  if (
    waitingItems.value.length > 0 &&
    isLanguageAvailableOffline(selectedLang.value, assetsStatus.value)
  ) {
    promptDownload.value = false
    await processPending(waitingItems.value.map((item) => item.id))
  }
}

async function removeLanguage(lang: 'eng' | 'spa'): Promise<void> {
  if (downloading.value || processing.value || props.disabled) return
  bannerError.value = null
  const updated = await removeOcrPacks([lang])
  if (mounted) assetsStatus.value = updated
}

// An explicit request may finish classification or pack setup during another admission.
// Only resume queued inputs, never scans still waiting for download consent.
watch(busy, (locked) => {
  if (!locked && resumeQueued) void processPending()
})

async function processPending(ids: readonly string[] = []): Promise<void> {
  for (const item of queue) {
    if (item.status === 'waiting-assets' && ids.includes(item.id)) item.status = 'queued'
  }
  resumeQueued = busy.value
  if (resumeQueued) return
  const targets = queue.filter((item) => item.file !== null && item.status === 'queued')
  if (targets.length === 0) return

  processing.value = true
  bannerError.value = null
  const controller = new AbortController()
  batchAbort = controller

  try {
    const { runScanBatch } = await import('@/import/ocr/pipeline')
    if (!mounted || controller.signal.aborted) return

    await runScanBatch(
      targets.flatMap((item) =>
        item.file === null ? [] : [{ id: item.id, kind: item.kind, file: item.file }],
      ),
      {
        lang: selectedLang.value,
        registry,
        signal: controller.signal,
        ensureOcrReady: async () => {
          await refreshAssetsStatus()
          if (!assetsStatus.value.swAvailable) return true
          return isLanguageAvailableOffline(selectedLang.value, assetsStatus.value)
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
        onItemWaitingAssets: (id) => {
          const item = queue.find((entry) => entry.id === id)
          if (item === undefined) return
          item.status = 'waiting-assets'
          promptDownload.value = true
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
          item.status = 'ready'
          item.sourceKind = outcome.sourceKind
          item.pageCount = outcome.pageCount
          item.review = startReview(outcome.source)
          item.editedByUser = false
          item.uncertainTokens = outcome.uncertainTokens
          item.previewPages = [...outcome.previewPages]
          syncTempCount()
        },
        onItemError: (id, reason, pages) => {
          const item = queue.find((entry) => entry.id === id)
          if (item !== undefined) {
            item.file = null
            item.status = 'failed'
            item.errorReason = reason
            item.errorPages = pages ?? null
          }
          syncTempCount()
        },
      },
    )
    await refreshAssetsStatus()
  } finally {
    if (batchAbort === controller) {
      batchAbort = null
      processing.value = false
    }
    syncTempCount()
  }
}

async function onFilesPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = [...(input.files ?? [])]
  input.value = ''
  if (picked.length === 0 || busy.value) return

  const started = generation
  classifying.value = true
  try {
    await classifyFiles(picked, started)
  } finally {
    if (started === generation) {
      classifying.value = false
      await processPending()
    }
  }
}

async function classifyFiles(picked: File[], started: number): Promise<void> {
  lastAttempt.value = null
  bannerError.value = null
  const errors: string[] = []
  const remaining = Math.max(0, MAX_SCAN_BATCH_FILES - queue.length)
  if (remaining === 0) {
    intakeErrors.value = [format('import.scan.error.tooMany', { max: MAX_SCAN_BATCH_FILES })]
    return
  }

  const { classifyScanFile } = await import('@/import/ocr/pipeline')
  if (started !== generation) return

  let added = 0
  let overflowed = false

  for (const file of picked) {
    if (added >= remaining) {
      overflowed = true
      continue
    }
    const check = await classifyScanFile(file)
    if (started !== generation) return
    if (!check.ok) {
      errors.push(
        format(
          check.reason === 'tooLarge' ? 'import.scan.error.tooLarge' : 'import.scan.error.type',
          { name: file.name },
        ),
      )
      continue
    }
    const id = `scan-${++nextScanId}`
    queue.push({
      id,
      name: file.name,
      kind: check.kind,
      file,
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
    })
    added++
  }

  if (overflowed) {
    errors.push(format('import.scan.error.tooMany', { max: MAX_SCAN_BATCH_FILES }))
  }
  intakeErrors.value = errors
}

async function onConfirmDownloadAndConvert(): Promise<void> {
  if (processing.value || downloading.value || props.disabled) return
  const ok = await downloadLanguage(selectedLang.value)
  if (!ok || !mounted) return
  promptDownload.value = false
  const waitingIds = waitingItems.value.map((item) => item.id)
  if (waitingIds.length > 0) {
    await processPending(waitingIds)
  }
}

function onCancelPrompt(): void {
  promptDownload.value = false
  for (const item of [...waitingItems.value]) {
    releaseItem(item.id)
  }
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
  if (item.status === 'waiting-assets') return t('import.scan.status.waitingAssets')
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
  return null
}

defineExpose({
  accepting,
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
        ref="cameraInput"
        type="file"
        accept="image/*"
        capture="environment"
        tabindex="-1"
        :aria-label="t('import.scan.takePhoto')"
        class="sr-only"
        :disabled="busy"
        data-testid="import-scan-camera"
        @change="onFilesPicked"
      />
      <input
        ref="filesInput"
        type="file"
        multiple
        accept="image/*,.pdf"
        tabindex="-1"
        :aria-label="t('import.scan.chooseFiles')"
        class="sr-only"
        :disabled="busy"
        data-testid="import-scan-files"
        @change="onFilesPicked"
      />
      <Button
        type="button"
        class="min-h-11"
        :disabled="busy"
        data-testid="import-scan-camera-btn"
        @click="cameraInput?.click()"
      >
        <Camera class="size-4" aria-hidden="true" />
        <span>{{ t('import.scan.takePhoto') }}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        class="min-h-11"
        :disabled="busy"
        data-testid="import-scan-files-btn"
        @click="filesInput?.click()"
      >
        <FileImage class="size-4" aria-hidden="true" />
        <span>{{ t('import.scan.chooseFiles') }}</span>
      </Button>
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
        <p v-if="!assetsStatus.swAvailable" class="text-xs text-muted-foreground">
          {{ t('import.scan.packsDevNote') }}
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
                @click="onDownloadPackRow('eng')"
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
                @click="onDownloadPackRow('spa')"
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
      </div>
    </div>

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
          <p class="text-sm text-muted-foreground">{{ t('import.scan.prompt.body') }}</p>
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
            :disabled="processing || downloading"
            data-testid="scan-download-cancel"
            @click="onCancelPrompt"
          >
            {{ t('import.scan.prompt.cancel') }}
          </Button>
        </div>
      </div>
    </Alert>

    <!-- Download progress indicator (announced via LiveRegion below) -->
    <div
      v-if="downloading && downloadProgress !== null"
      class="flex items-center gap-2 text-sm text-muted-foreground"
      data-testid="scan-download-progress"
    >
      <Spinner class="size-4 shrink-0" aria-hidden="true" />
      <span>{{
        format('import.scan.pack.downloading', {
          completed: downloadProgress.completed,
          total: Math.max(1, downloadProgress.total),
        })
      }}</span>
    </div>

    <LiveRegion role="status" :text="liveAnnouncement" />

    <Alert v-if="bannerError !== null" variant="destructive" data-testid="scan-banner-error">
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
      <p v-if="hasUncertainReady" class="text-xs text-muted-foreground">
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
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="min-h-11 text-muted-foreground hover:text-destructive"
              :disabled="disabled || accepting"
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
          v-if="processing || downloading"
          type="button"
          variant="outline"
          class="min-h-11"
          data-testid="scan-cancel-btn"
          @click="cancelAndReleaseAll"
        >
          <X class="size-4" aria-hidden="true" />
          <span>{{ t('import.scan.action.cancel') }}</span>
        </Button>
        <Button
          v-else
          type="button"
          variant="outline"
          class="min-h-11"
          :disabled="disabled || accepting"
          data-testid="scan-clear-all-btn"
          @click="cancelAndReleaseAll"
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
