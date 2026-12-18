<script setup lang="ts">
import { Camera, ClipboardPaste } from '@lucide/vue'
import { useEventListener } from '@vueuse/core'
import {
  computed,
  nextTick,
  onScopeDispose,
  onUnmounted,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { onBeforeRouteLeave, RouterLink, useRouter, type RouteLocationNormalized } from 'vue-router'

import type { ReviewInput } from '@/backup/forms'
import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ImportCard, {
  type BatchTargetOption,
  type TargetStatus,
} from '@/components/library/ImportCard.vue'
import ScanImportPanel, { type AcceptedScanEntry } from '@/components/library/ScanImportPanel.vue'
import SegmentRecovery from '@/components/library/SegmentRecovery.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel, FieldSet } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { compareStrings, format, t, type CopyKey } from '@/copy'
import { importBatch, type ExpectedStoredCount, type ImportItem } from '@/db/library/operations'
import { formOrigin } from '@/editor/form-origin'
import { registerDirtyForm } from '@/editor/unsaved'
import {
  MAX_IMPORT_FILES,
  MAX_IMPORT_ZIPS,
  MAX_REJECTION_ITEMS,
  readFiles,
  splitPicks,
  stemOf,
  type RejectedResult,
  type RejectReason,
} from '@/import/read-files'
import { discardSegment, editSegment, queueSegments, startReview } from '@/import/segments'
import {
  arrangementBodyFits,
  candidateFrom,
  defaultArrangementNameOf,
  defaultChoice,
  describe,
  duplicateIndex,
  effectiveArrangementNameOf,
  findDuplicates,
  importItem,
  resolveGroupDefaults,
  serializeTarget,
  titleKey,
  type Candidate,
  type CandidateHints,
  type DuplicateIndex,
  type PlanNames,
  type RemovedGroupEvidence,
} from '@/import/review'
import { useOwnerSession } from '@/library/use-owner'
import { LibraryReadError, useLibraryStore } from '@/stores/library'

/**
 * Import Charts (B2 PLAN.md §7, IMP-01–04; v0.5.0 multi-arrangement round-trip).
 * Files are read on this device; nothing is saved until the musician chooses Import, and then
 * everything chosen is saved together, or nothing is.
 */
const library = useLibraryStore()
const owner = useOwnerSession()

const REJECT_KEYS: Record<RejectReason, CopyKey> = {
  type: 'import.reject.type',
  setlistHelper: 'import.reject.setlistHelper',
  unreadable: 'import.reject.unreadable',
  tooLarge: 'import.reject.tooLarge',
  empty: 'import.reject.empty',
  tooMany: 'import.reject.tooMany',
  tooManyZips: 'import.reject.tooManyZips',
  nestedZip: 'import.reject.nestedZip',
  zipEmpty: 'import.reject.zipEmpty',
  zipTooLarge: 'import.reject.zipTooLarge',
  zipTooManyEntries: 'import.reject.zipTooManyEntries',
  zipEncrypted: 'import.reject.zipEncrypted',
  zipUnsafe: 'import.reject.zipUnsafe',
  zipCorrupted: 'import.reject.zipCorrupted',
  zipLoadFailed: 'import.reject.zipLoadFailed',
  backupManifest: 'import.reject.backupManifest',
  setlistManifest: 'import.reject.setlistManifest',
  chartsManifest: 'import.reject.chartsManifest',
  chartsManifestVersion: 'import.reject.chartsManifestVersion',
}

const ARCHIVE_MORE_KEYS: Partial<Record<RejectReason, CopyKey>> = {
  type: 'import.rejectMore.type',
  tooLarge: 'import.rejectMore.tooLarge',
  tooMany: 'import.rejectMore.tooMany',
  nestedZip: 'import.rejectMore.nestedZip',
  unreadable: 'import.rejectMore.unreadable',
  empty: 'import.rejectMore.empty',
}

const candidates = reactive<Candidate[]>([])
const rejected = ref<RejectedResult[]>([])
const paste = ref(startReview())
const pasteComplete = ref<number | null>(null)
const pasted = computed(() => paste.value.remaining[paste.value.current]?.text ?? '')
const reviewingPaste = ref(false)
const scanPanel = useTemplateRef<InstanceType<typeof ScanImportPanel>>('scanPanel')
const drafts = ref(false)
const index = shallowRef<DuplicateIndex | null>(null)
let counter = 0
/** True while reading loose files or extracting a `.zip` archive (distinct from `let reading`). */
const readingFiles = ref(false)
const readingStatus = ref<string | null>(null)
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const cameraInput = useTemplateRef<HTMLInputElement>('cameraInput')
const pickerRevision = ref(0)
const SCAN_NOTICE_KEYS = {
  scans: 'import.route.scans',
  mixed: 'import.route.mixed',
  busy: 'import.route.busy',
} as const satisfies Record<string, CopyKey>
type RouteNotice = 'charts' | keyof typeof SCAN_NOTICE_KEYS
const notice = ref<RouteNotice | 'camera' | null>(null)
const scanNotice = computed(() => {
  const key = notice.value
  return key && key !== 'charts' && key !== 'camera' ? t(SCAN_NOTICE_KEYS[key]) : null
})
let viewMounted = true
let sessionGeneration = 0

function isSessionCurrent(gen: number): boolean {
  return viewMounted && gen === sessionGeneration
}

onUnmounted(() => {
  viewMounted = false
  sessionGeneration += 1
})

const sessionKey = computed(() =>
  library.session === null ? null : `${library.session.userId}:${library.session.libraryId}`,
)

watch(sessionKey, () => {
  sessionGeneration += 1
  pickerRevision.value++
  finishLeave(false)
  paste.value = startReview()
  reviewingPaste.value = false
  readingFiles.value = false
  resetList()
  invalidations++
  readAt = -1
  index.value = null
  reading = null
  backgroundRefresh = null
  readingStatus.value = null
})

type Outcome =
  | { kind: 'idle' }
  | { kind: 'done'; ids: string[] }
  | { kind: 'failed'; reason: 'changed' | 'rechecked' | 'storage-full' | 'other' }
const outcome = ref<Outcome>({ kind: 'idle' })
/**
 * True while a write runs, apart from what the screen says: a file read that finishes meanwhile
 * adds its card and resets the outcome, but never unlocks the cards being imported (MR F11).
 */
const importing = ref(false)
const router = useRouter()
const heldFor = shallowRef<RouteLocationNormalized | null>(null)
const leaving = computed(() => heldFor.value !== null)
const admissionBusy = computed(
  () => leaving.value || reviewingPaste.value || scanPanel.value?.accepting === true,
)
const listLocked = computed(() => importing.value || readingFiles.value || admissionBusy.value)
const cameraLocked = computed(() => listLocked.value || scanPanel.value?.intakeLocked !== false)
/** True when reading the songbook to check new charts failed (other than storage closing). */
const readFailed = ref(false)

const dirty = computed(
  () =>
    paste.value.added !== null ||
    pasted.value.trim() !== '' ||
    candidates.length > 0 ||
    scanPanel.value?.hasPending === true,
)
const leaveOpen = ref(false)
let resolveLeave: ((allowed: boolean) => void) | null = null

function finishLeave(allowed: boolean): void {
  resolveLeave?.(allowed)
  resolveLeave = null
  leaveOpen.value = false
}

// AlertDialogAction can close before its click handler emits confirm in the same tick.
watch(leaveOpen, (open) => {
  if (!open) finishLeave(false)
})

onBeforeRouteLeave(async (to) => {
  resolveLeave?.(false)
  if (dirty.value) {
    const allowed = await new Promise<boolean>((resolve) => {
      resolveLeave = resolve
      leaveOpen.value = true
    })
    if (!allowed) return false
  }
  // Even a clean departure can wait on a lazy route. Don't take new edits after approval.
  heldFor.value = to
  return true
})
onScopeDispose(
  router.afterEach((to, _from, failure) => {
    if (failure && heldFor.value === to) heldFor.value = null
  }),
)
onScopeDispose(
  router.onError((_error, to) => {
    if (heldFor.value === to) heldFor.value = null
  }),
)
onScopeDispose(() => {
  finishLeave(false)
})
useEventListener(window, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (dirty.value) event.preventDefault()
})

/**
 * Duplicate checks (IMP-03). The index is read straight from storage, one read at a time. Any
 * songbook change the lists see (from this window or another), every write here and every press of
 * Import mark it stale. A read made stale mid-flight publishes nothing while retries remain; after
 * `MAX_INDEX_READS` reads under continuous churn, the latest completed read is published (keeping
 * `readAt < invalidations`) so Import stays bounded while `importBatch` verifies submitted items
 * atomically and unchecked auto-skip/group defaults stop without writing.
 */
const MAX_INDEX_READS = 3

interface IndexReadResult {
  readonly index: DuplicateIndex
  readonly at: number
  readonly gen: number
}

interface EnsureIndexResult {
  readonly index: DuplicateIndex
  readonly settled: boolean
}

let invalidations = 0
/** The invalidation count the published index was read at; behind `invalidations` means stale. */
let readAt = -1
let reading: { readonly gen: number; readonly promise: Promise<IndexReadResult> } | null = null
let indexRev = 0
let backgroundRefresh: { readonly gen: number; pending: boolean } | null = null
/** The index and the chart text each card was last checked against. */
const checkedAt = new Map<string, { readonly rev: number; readonly source: string }>()
/** Cards whose choice or target the musician explicitly set; a fresh check leaves those alone. */
const chosen = reactive(new Set<string>())
/** Auto-link provenance from `charts.json` for unchosen cards (cleared when user edits choice/target). */
interface AutoLinkMeta {
  readonly kind: 'import' | 'songbook'
  readonly expectedCounts?: readonly ExpectedStoredCount[]
  readonly expectedMatchSources?: readonly string[]
  readonly expectedUnmatchedSources?: readonly string[]
  readonly expectedTitleKey?: string
}
const autoLinkMeta = reactive(new Map<string, AutoLinkMeta>())
/** Evidence-only records of auto-skipped manifest group members removed via Remove Skipped (Sol B1 / Opus B1). */
const removedGroupEvidence = new Map<string, RemovedGroupEvidence[]>()

function pruneRemovedGroupEvidence(): void {
  const activeGroups = new Set(
    candidates.flatMap((candidate) =>
      candidate.groupKey === undefined ? [] : [candidate.groupKey],
    ),
  )
  for (const groupKey of removedGroupEvidence.keys()) {
    if (!activeGroups.has(groupKey)) removedGroupEvidence.delete(groupKey)
  }
}

const planNames = computed<PlanNames>(() => ({
  original: t('name.original'),
  imported: t('name.imported'),
}))

function publishIndex(next: DuplicateIndex, at: number, gen: number): DuplicateIndex {
  if (!isSessionCurrent(gen)) return next
  if (readAt >= at && index.value !== null) return index.value
  index.value = next
  readAt = at
  indexRev++
  return next
}

interface EnsureIndexOptions {
  readonly fresh?: boolean
  readonly shouldContinue?: () => boolean
  readonly allowStalePublish?: () => boolean
}

async function readIndex(gen: number): Promise<IndexReadResult> {
  const at = invalidations
  const songs = await library.songsNow()
  if (!isSessionCurrent(gen)) return { index: duplicateIndex([], []), at, gen }
  const arrangements = await library.arrangementsOf(songs.map((song) => song.id))
  const next = duplicateIndex(
    songs.map((song) => ({
      id: song.id,
      title: song.title,
      alternateTitle: song.alternateTitle ?? null,
    })),
    arrangements.map((arrangement) => ({
      songId: arrangement.songId,
      name: arrangement.name,
      source: arrangement.source,
    })),
  )
  // Made stale while it ran: publish nothing; the caller reads again.
  if (at !== invalidations || !isSessionCurrent(gen)) return { index: next, at, gen }
  publishIndex(next, at, gen)
  return { index: next, at, gen }
}

function startRead(gen: number): {
  readonly gen: number
  readonly promise: Promise<IndexReadResult>
} {
  const current = {
    gen,
    promise: readIndex(gen).finally(() => {
      if (reading === current) reading = null
    }),
  }
  reading = current
  return current
}

/** The duplicate index for the songbook as stored now; `fresh` reads again whatever is cached. */
async function ensureIndex(options: EnsureIndexOptions = {}): Promise<EnsureIndexResult | null> {
  const gen = sessionGeneration
  if (options.fresh === true) invalidations++
  const since = invalidations
  let reads = 0
  let latest: IndexReadResult | null = null
  for (;;) {
    if (!isSessionCurrent(gen)) throw new LibraryReadError('The songbook changed.')
    if (options.shouldContinue !== undefined && !options.shouldContinue()) return null
    if (readAt === invalidations && reading === null && index.value !== null) {
      return { index: index.value, settled: true }
    }
    if (reads >= MAX_INDEX_READS && latest !== null) {
      if (options.allowStalePublish?.() === false && index.value !== null) {
        return { index: index.value, settled: false }
      }
      return { index: publishIndex(latest.index, latest.at, gen), settled: false }
    }
    const current = reading !== null && reading.gen === gen ? reading : startRead(gen)
    const result = await current.promise
    if (result.gen === gen && result.at >= since) {
      reads++
      latest = result
    }
  }
}

/**
 * Gives every card not yet checked against the current index its default choice (B2 PLAN.md §13
 * D2; v0.5.0 AM1, AM2, AM4): manifest groups evaluate as a whole when any member is stale; an
 * identical chart is skipped; a choice or target the musician set stays.
 */
function applyDefaults(): void {
  const currentIndex = index.value
  if (currentIndex === null) return

  const byGroup = new Map<string, number[]>()
  const ungrouped: number[] = []
  candidates.forEach((candidate, position) => {
    if (candidate.groupKey !== undefined) {
      const list = byGroup.get(candidate.groupKey) ?? []
      list.push(position)
      byGroup.set(candidate.groupKey, list)
    } else {
      ungrouped.push(position)
    }
  })

  // 1. Ungrouped cards: exact per-card duplicate default.
  for (const position of ungrouped) {
    const candidate = candidates[position]
    const dup = duplicates.value[position]
    const source = described.value[position]?.source
    if (candidate === undefined || dup === undefined || source === undefined) continue
    const last = checkedAt.get(candidate.key)
    if (last?.rev === indexRev && last.source === source) continue
    checkedAt.set(candidate.key, { rev: indexRev, source })
    if (!chosen.has(candidate.key)) {
      candidate.choice = defaultChoice(dup)
      candidate.target = null
      autoLinkMeta.delete(candidate.key)
    }
  }

  // 2. Manifest-grouped cards: re-evaluate the whole group whenever any member is stale (AM1/Opus B3).
  const liveSongIds = new Set(library.songsById.keys())
  for (const [groupKey, positions] of byGroup) {
    const anyStale = positions.some((position) => {
      const candidate = candidates[position]
      const source = described.value[position]?.source
      if (candidate === undefined || source === undefined) return false
      const last = checkedAt.get(candidate.key)
      return last?.rev !== indexRev || last.source !== source
    })
    if (!anyStale) continue

    const members = positions.flatMap((position) => {
      const candidate = candidates[position]
      const desc = described.value[position]
      const dup = duplicates.value[position]
      if (candidate === undefined || desc === undefined || dup === undefined) return []
      checkedAt.set(candidate.key, { rev: indexRev, source: desc.source })
      return [{ candidate, described: desc, duplicates: dup }]
    })
    if (members.length === 0) continue

    const resolved = resolveGroupDefaults(
      members,
      currentIndex,
      liveSongIds,
      removedGroupEvidence.get(groupKey) ?? [],
    )
    for (const member of members) {
      if (chosen.has(member.candidate.key)) continue
      const def = resolved.defaultsByKey.get(member.candidate.key)
      if (def === undefined) continue
      member.candidate.choice = def.choice
      member.candidate.target = def.target
      if (def.choice === 'arrangement' && def.target !== null) {
        autoLinkMeta.set(member.candidate.key, {
          kind: def.target.kind === 'candidate' ? 'import' : 'songbook',
          ...(def.expectedCounts === undefined ? {} : { expectedCounts: def.expectedCounts }),
          ...(def.expectedMatchSources === undefined
            ? {}
            : { expectedMatchSources: def.expectedMatchSources }),
          ...(def.expectedUnmatchedSources === undefined
            ? {}
            : { expectedUnmatchedSources: def.expectedUnmatchedSources }),
          ...(def.expectedTitleKey === undefined ? {} : { expectedTitleKey: def.expectedTitleKey }),
        })
      } else {
        autoLinkMeta.delete(member.candidate.key)
      }
    }
  }
}

/** What a card showed: its choice, destination, effective arrangement name, and chart-match badge. */
interface Shown {
  readonly choice: Candidate['choice']
  readonly targetKey: string
  readonly arrangementName: string
  readonly matched: boolean
}
function shownNow(): Map<string, Shown> {
  return new Map(
    candidates.map((candidate, position) => {
      const desc = described.value[position]
      const arrName =
        desc === undefined
          ? ''
          : effectiveArrangementNameOf(candidate, desc, planNames.value, targetTitleOf(candidate))
      return [
        candidate.key,
        {
          choice: candidate.choice,
          targetKey: serializeTarget(candidate.target),
          arrangementName: arrName,
          matched: (duplicates.value[position]?.sameChart.length ?? 0) > 0,
        },
      ]
    }),
  )
}

/**
 * True if a fresh read changed what the musician saw on any card they were importing: a choice
 * changed (Skip ↔ New/Arrangement), a destination or arrangement name changed, or a chart that
 * showed no match now matches a stored one.
 */
function differsFrom(shown: ReadonlyMap<string, Shown>): boolean {
  return candidates.some((candidate, position) => {
    const before = shown.get(candidate.key)
    if (before === undefined) return false
    const desc = described.value[position]
    const arrName =
      desc === undefined
        ? ''
        : effectiveArrangementNameOf(candidate, desc, planNames.value, targetTitleOf(candidate))
    const matched = (duplicates.value[position]?.sameChart.length ?? 0) > 0
    return (
      candidate.choice !== before.choice ||
      serializeTarget(candidate.target) !== before.targetKey ||
      arrName !== before.arrangementName ||
      (!before.matched && matched && candidate.choice !== 'skip')
    )
  })
}

async function refreshNow(): Promise<boolean> {
  if (candidates.length === 0) return true
  const gen = sessionGeneration
  try {
    await ensureIndex({ fresh: true })
    if (!isSessionCurrent(gen)) return false
    applyDefaults()
    return true
  } catch {
    // Kept until Import tries again; the current cards stay editable.
    return false
  }
}

function canBackgroundRefresh(gen: number): boolean {
  return isSessionCurrent(gen) && !importing.value && candidates.length > 0
}

async function refreshInBackground(): Promise<void> {
  const gen = sessionGeneration
  if (!canBackgroundRefresh(gen)) return
  if (backgroundRefresh !== null && backgroundRefresh.gen === gen) {
    backgroundRefresh.pending = true
    return
  }
  const run = { gen, pending: false }
  backgroundRefresh = run
  let failed = false
  try {
    const result = await ensureIndex({ shouldContinue: () => canBackgroundRefresh(gen) })
    if (result === null || !canBackgroundRefresh(gen)) return
    applyDefaults()
  } catch {
    failed = true
    // Kept until Import tries again; the current cards stay editable.
  } finally {
    if (backgroundRefresh === run) {
      backgroundRefresh = null
      if (!failed && run.pending && readAt < invalidations && canBackgroundRefresh(gen)) {
        void refreshInBackground()
      }
    }
  }
}

// Re-check whenever the songbook changes (this window or another), or a card's chart text does.
watch(
  () => library.lists,
  () => {
    invalidations++
    if (candidates.length > 0 && !importing.value) void refreshInBackground()
  },
)

const untitled = computed(() => t('name.untitled'))
// First pass: base descriptions without target-resolved arrangement name.
const baseDescribed = computed(() =>
  candidates.map((candidate) => describe(candidate, untitled.value)),
)

const baseTitleByKey = computed(
  () =>
    new Map(candidates.map((candidate, i) => [candidate.key, baseDescribed.value[i]?.title ?? ''])),
)

function targetTitleOf(candidate: Candidate): string | null {
  if (candidate.choice !== 'arrangement' || candidate.target === null) return null
  if (candidate.target.kind === 'song')
    return library.songsById.get(candidate.target.songId)?.title ?? null
  return baseTitleByKey.value.get(candidate.target.candidateKey) ?? null
}

// Second pass: update only `tooLarge` against the effective arrangement name without re-running convert() (Opus NB2).
const described = computed(() =>
  candidates.map((candidate, position) => {
    const base = baseDescribed.value[position]
    if (base === undefined) return describe(candidate, untitled.value)
    const effectiveName = effectiveArrangementNameOf(
      candidate,
      base,
      planNames.value,
      targetTitleOf(candidate),
    )
    const tooLarge = !arrangementBodyFits(effectiveName, base.source)
    return tooLarge === base.tooLarge ? base : { ...base, tooLarge }
  }),
)

const duplicates = computed(() => {
  const current = index.value
  const others = candidates.map((candidate, position) => ({
    key: candidate.key,
    title: described.value[position]?.title ?? '',
  }))
  return candidates.map((candidate, position) => {
    const entry = described.value[position]
    if (current === null || entry === undefined) {
      return { sameChart: [], sameTitle: [], sameTitleInImport: [] }
    }
    return findDuplicates(entry, current, others, candidate.key)
  })
})

watch(
  () => described.value.map((entry) => entry.source),
  () => {
    // An edit to a card (its key, title, text or format) updates defaults synchronously before
    // Import snapshots `shown`, so Import never mistakes a card edit for a songbook change.
    applyDefaults()
  },
  { flush: 'sync' },
)

/** Reads the songbook before adding cards; reports failure if it can't be read. */
async function indexed(gen: number, signal?: AbortSignal): Promise<boolean> {
  try {
    await ensureIndex({ allowStalePublish: () => !importing.value })
    if (!isSessionCurrent(gen) || signal?.aborted) return false
    readFailed.value = false
    return true
  } catch (error) {
    if (!isSessionCurrent(gen) || signal?.aborted) return false
    // A scan has its own per-part reason; a failed scan may have successful siblings.
    readFailed.value = signal === undefined && !(error instanceof LibraryReadError)
    return false
  }
}

interface PendingTextEntry {
  readonly name: string | null
  readonly sourceName?: string
  readonly groupKey?: string
  readonly suggestedArrangementName?: string
  readonly songTitleHint?: string
  readonly ocrFlags?: Candidate['ocrFlags']
  readonly extension: Candidate['extension']
  readonly text: string
}

/** Adds review cards up to the cumulative queue cap; returns number added, or -1 if library read failed. */
async function addTexts(
  entries: readonly PendingTextEntry[],
  gen: number,
  signal?: AbortSignal,
): Promise<{
  readonly added: number
  readonly overflow: RejectedResult[]
}> {
  if (entries.length === 0) return { added: 0, overflow: [] }
  if (!(await indexed(gen, signal))) return { added: -1, overflow: [] }
  if (!isSessionCurrent(gen) || signal?.aborted) return { added: 0, overflow: [] }

  // If the remaining cap splits any incoming manifest group, strip its `groupKey` so partial groups
  // never auto-link silently (AM7 / Opus NB4).
  const remainingSlots = Math.max(0, MAX_IMPORT_FILES - candidates.length)
  const splitGroupKeys = new Set<string>()
  if (entries.length > remainingSlots) {
    for (let i = remainingSlots; i < entries.length; i++) {
      const gk = entries[i]?.groupKey
      if (gk !== undefined) splitGroupKeys.add(gk)
    }
  }

  const overflow: RejectedResult[] = []
  let added = 0
  for (const entry of entries) {
    if (candidates.length >= MAX_IMPORT_FILES) {
      overflow.push({
        kind: 'rejected',
        name: entry.name ?? t('import.pastedName'),
        reason: 'tooMany',
      })
      continue
    }
    const groupKey =
      entry.groupKey !== undefined && !splitGroupKeys.has(entry.groupKey)
        ? entry.groupKey
        : undefined
    const hints: CandidateHints = {
      ...(entry.sourceName === undefined ? {} : { sourceName: entry.sourceName }),
      ...(groupKey === undefined ? {} : { groupKey }),
      ...(entry.suggestedArrangementName === undefined
        ? {}
        : { suggestedArrangementName: entry.suggestedArrangementName }),
      ...(entry.songTitleHint === undefined ? {} : { songTitleHint: entry.songTitleHint }),
      ...(entry.ocrFlags === undefined || entry.ocrFlags.length === 0
        ? {}
        : { ocrFlags: entry.ocrFlags }),
    }
    const candidate = candidateFrom(`c${++counter}`, entry.name, entry.extension, entry.text, hints)
    candidates.push(candidate)
    added += 1
  }
  applyDefaults()
  // If churn left the index unsettled while the queue was empty, catch up once cards are on screen.
  if (added > 0 && readAt < invalidations && canBackgroundRefresh(gen)) void refreshInBackground()
  // What the last Import said (imported, or nothing imported) stays true when cards are added, so it
  // stays; Import clears it when pressed again.
  return { added, overflow }
}

function mergeRejections(
  base: readonly RejectedResult[],
  overflow: readonly RejectedResult[],
): RejectedResult[] {
  if (overflow.length === 0) return [...base]
  const individualCount = base.filter((entry) => entry.count === undefined).length
  const budget = Math.max(0, MAX_REJECTION_ITEMS - individualCount)
  if (overflow.length <= budget) return [...base, ...overflow]
  const head = overflow.slice(0, budget)
  const omitted = overflow.length - head.length
  if (omitted === 1) return [...base, ...overflow]
  return [...base, ...head, { kind: 'rejected', name: '', reason: 'tooMany', count: omitted }]
}

// Native capture may return no event at all on denial. The regular picker stays visible.
function takePhoto(): void {
  if (cameraLocked.value) return
  try {
    cameraInput.value?.click()
  } catch {
    cameraFallback()
  }
}

function cameraFallback(event?: Event): void {
  if (event && event.target !== cameraInput.value) return
  if (listLocked.value || leaveOpen.value) return
  notice.value = 'camera'
  fileInput.value?.focus()
}

function focusPaste(): void {
  document.getElementById('import-paste')?.focus()
}

useEventListener(window, 'pagehide', () => {
  pickerRevision.value++
  notice.value = null
})

function showRoute(key: RouteNotice): void {
  const gen = sessionGeneration
  const previous = document.activeElement
  notice.value = key
  void nextTick(() => {
    if (!isSessionCurrent(gen) || notice.value !== key || leaving.value || leaveOpen.value) return
    if (document.activeElement !== previous && document.activeElement !== document.body) return
    document.getElementById(key === 'charts' ? 'chart-notice' : 'scan-notice')?.focus()
  })
}

function onFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const camera = input === cameraInput.value
  if ((!camera && input !== fileInput.value) || listLocked.value || leaveOpen.value) {
    input.value = ''
    return
  }
  const { charts, scans } = splitPicks(input.files, camera ? 'scan' : 'files')
  input.value = ''
  if (!charts.length && !scans.length) {
    if (camera) cameraFallback()
    return
  }

  // Hand scans to their cancellable owner before any asynchronous text/ZIP read locks review.
  notice.value = null
  if (scans.length) {
    if (scanPanel.value && !scanPanel.value.intakeLocked) {
      void scanPanel.value.receiveScans(scans)
      showRoute(charts.length ? 'mixed' : 'scans')
    } else {
      showRoute('busy')
    }
  }
  if (charts.length) {
    if (camera && !scans.length) showRoute('charts')
    void readCharts(charts)
  }
}

function onScanPicks(charts: File[], scans: 'none' | 'started' | 'busy'): void {
  if (listLocked.value || leaveOpen.value) return
  notice.value = null
  if (scans === 'busy') showRoute('busy')
  else if (charts.length) showRoute(scans === 'started' ? 'mixed' : 'charts')
  if (charts.length) void readCharts(charts)
}

async function readCharts(files: File[]): Promise<void> {
  const gen = sessionGeneration
  const remaining = Math.max(0, MAX_IMPORT_FILES - candidates.length)
  readingFiles.value = true
  readingStatus.value = t('import.reading')
  try {
    const results = await readFiles(files, { maxItems: remaining })
    if (!isSessionCurrent(gen)) return
    const nextRejected = results.filter((result) => result.kind === 'rejected')
    const texts: PendingTextEntry[] = results.flatMap((result) =>
      result.kind === 'text'
        ? [
            {
              name: result.name,
              ...(result.sourceName === undefined ? {} : { sourceName: result.sourceName }),
              ...(result.groupKey === undefined ? {} : { groupKey: result.groupKey }),
              ...(result.suggestedArrangementName === undefined
                ? {}
                : { suggestedArrangementName: result.suggestedArrangementName }),
              ...(result.songTitleHint === undefined
                ? {}
                : { songTitleHint: result.songTitleHint }),
              extension: result.extension,
              text: result.text,
            },
          ]
        : [],
    )
    const { added, overflow } = await addTexts(texts, gen)
    if (!isSessionCurrent(gen)) return
    rejected.value = mergeRejections(nextRejected, overflow)
    if (added > 0) {
      readingStatus.value =
        added === 1
          ? t('import.readyCount.one')
          : format('import.readyCount.other', { count: added })
    } else {
      readingStatus.value = null
    }
  } catch {
    if (!isSessionCurrent(gen)) return
    readingStatus.value = null
    readFailed.value = true
  } finally {
    if (isSessionCurrent(gen)) readingFiles.value = false
  }
}

function updatePaste(text: string): void {
  if (admissionBusy.value || importing.value) return
  pasteComplete.value = null
  editSegment(paste.value, text)
}

async function onPaste(): Promise<void> {
  if (listLocked.value) return
  const gen = sessionGeneration
  pasteComplete.value = null
  reviewingPaste.value = true
  try {
    const result = await queueSegments(
      paste.value,
      { kind: 'paste', name: t('import.pastedName') },
      async (entries) => {
        const pending = entries.map((entry) => ({ ...entry, extension: null }))
        return (await addTexts(pending, gen)).added
      },
    )
    if (!isSessionCurrent(gen)) return
    paste.value = result.remaining.length > 0 ? result : startReview()
    if (result.remaining.length === 0) pasteComplete.value = result.added
  } finally {
    if (isSessionCurrent(gen)) reviewingPaste.value = false
  }
}

function discardPastePart(): void {
  discardSegment(paste.value)
  if (paste.value.remaining.length === 0) paste.value = startReview()
}

async function onAcceptScans(
  entries: readonly AcceptedScanEntry[],
  signal: AbortSignal,
): Promise<number> {
  if (importing.value || readingFiles.value || reviewingPaste.value || signal.aborted) return -1
  const pending = entries.map((entry) => ({ ...entry, extension: null }))
  return (await addTexts(pending, sessionGeneration, signal)).added
}

function isConfirmedAutoSkip(candidate: Candidate): boolean {
  return (
    index.value !== null &&
    readAt === invalidations &&
    reading === null &&
    checkedAt.get(candidate.key)?.rev === indexRev
  )
}

async function clearSkipped(): Promise<void> {
  if (listLocked.value) return
  const affectedGroups = new Set<string>()
  let removed = 0
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i]
    if (
      candidate?.choice === 'skip' &&
      (chosen.has(candidate.key) || isConfirmedAutoSkip(candidate))
    ) {
      const desc = described.value[i]
      if (candidate.groupKey !== undefined) {
        affectedGroups.add(candidate.groupKey)
        // Preserve match and unmatched source evidence when removing a skipped card so songbook-matched
        // siblings stay attached and every reviewed group source is rechecked on commit (Sol B1/B2, Opus B1).
        if (desc !== undefined) {
          const list = removedGroupEvidence.get(candidate.groupKey) ?? []
          list.push({
            source: desc.source,
            ...(candidate.suggestedArrangementName === undefined
              ? {}
              : { suggestedArrangementName: candidate.suggestedArrangementName }),
            ...(candidate.songTitleHint === undefined
              ? {}
              : { songTitleHint: candidate.songTitleHint }),
          })
          removedGroupEvidence.set(candidate.groupKey, list)
        }
      }
      candidates.splice(i, 1)
      checkedAt.delete(candidate.key)
      chosen.delete(candidate.key)
      autoLinkMeta.delete(candidate.key)
      cards.delete(candidate.key)
      removed += 1
    }
  }
  if (removed === 0) return
  pasteComplete.value = null
  pruneRemovedGroupEvidence()
  // Re-evaluate unchosen group-mates: promotes survivors of a removed skipped in-batch parent (AM4)
  // while keeping songbook-matched siblings attached via preserved match evidence (Sol B1 / Opus B1).
  if (affectedGroups.size > 0 && index.value !== null) {
    for (const candidate of candidates) {
      if (candidate.groupKey !== undefined && affectedGroups.has(candidate.groupKey)) {
        checkedAt.delete(candidate.key)
      }
    }
    applyDefaults()
  }
  readingStatus.value = null
  await nextTick()
  if (candidates.length === 0) fileInput.value?.focus()
  else importButton.value?.$el.focus()
}

function resetList(): void {
  notice.value = null
  pasteComplete.value = null
  candidates.splice(0)
  checkedAt.clear()
  chosen.clear()
  autoLinkMeta.clear()
  removedGroupEvidence.clear()
  cards.clear()
  rejected.value = []
  readingStatus.value = null
  readFailed.value = false
  outcome.value = { kind: 'idle' }
}

async function clearAll(): Promise<void> {
  if (listLocked.value) return
  resetList()
  await nextTick()
  fileInput.value?.focus()
}

/** Songs a card can add an arrangement to, by title. */
const songChoices = computed(() =>
  [...(library.lists?.songs ?? [])]
    .map((song) => ({ id: song.id, title: song.title }))
    .sort((a, b) => compareStrings(a.title, b.title)),
)

/** Disambiguated options for all cards currently set to "Import as a new song" (Neon B3). */
const allNewBatchTargets = computed<readonly BatchTargetOption[]>(() => {
  const newEntries = candidates.flatMap((candidate, position) => {
    if (candidate.choice !== 'new') return []
    const desc = described.value[position]
    if (desc === undefined) return []
    const arrName = effectiveArrangementNameOf(candidate, desc, planNames.value)
    const stemSource = candidate.sourceName ?? candidate.name
    const stem = stemSource === null ? '' : stemOf(stemSource)
    return [
      { key: candidate.key, title: desc.title, titleKey: titleKey(desc.title), arrName, stem },
    ]
  })

  const titleCounts = new Map<string, number>()
  for (const entry of newEntries) {
    titleCounts.set(entry.titleKey, (titleCounts.get(entry.titleKey) ?? 0) + 1)
  }

  const seenDetailCounts = new Map<string, number>()
  const perTitleOrdinal = new Map<string, number>()
  for (const entry of newEntries) {
    if ((titleCounts.get(entry.titleKey) ?? 0) > 1) {
      const detail = entry.arrName !== planNames.value.original ? entry.arrName : entry.stem
      if (detail !== '') {
        const k = `${entry.titleKey}\0${detail.toLowerCase()}`
        seenDetailCounts.set(k, (seenDetailCounts.get(k) ?? 0) + 1)
      }
    }
  }

  return newEntries.map((entry) => {
    const isDupTitle = (titleCounts.get(entry.titleKey) ?? 0) > 1
    if (!isDupTitle) {
      return {
        key: entry.key,
        title: entry.title,
        label: format('import.targetOption.inImport', { title: entry.title }),
      }
    }
    const ord = (perTitleOrdinal.get(entry.titleKey) ?? 0) + 1
    perTitleOrdinal.set(entry.titleKey, ord)
    const rawDetail = entry.arrName !== planNames.value.original ? entry.arrName : entry.stem
    const detailKey = `${entry.titleKey}\0${rawDetail.toLowerCase()}`
    const detail =
      rawDetail !== '' && (seenDetailCounts.get(detailKey) ?? 0) === 1 ? rawDetail : `#${ord}`
    return {
      key: entry.key,
      title: entry.title,
      label: format('import.targetOption.inImportDetail', { title: entry.title, detail }),
    }
  })
})

function batchSongsFor(selfKey: string): readonly BatchTargetOption[] {
  return allNewBatchTargets.value.filter((entry) => entry.key !== selfKey)
}

function targetStatusOf(candidate: Candidate): TargetStatus {
  if (candidate.choice !== 'arrangement') return 'ok'
  const hasAny =
    library.songsById.size > 0 ||
    candidates.some((other) => other.key !== candidate.key && other.choice === 'new')
  if (!hasAny) return 'none-left'
  if (candidate.target === null) return 'batch-gone'
  if (candidate.target.kind === 'song') {
    return library.songsById.has(candidate.target.songId) ? 'ok' : 'deleted'
  }
  const targetKey = candidate.target.candidateKey
  const parent = candidates.find((other) => other.key === targetKey)
  return parent !== undefined && parent.choice === 'new' && parent.key !== candidate.key
    ? 'ok'
    : 'batch-gone'
}

const linkedChildrenCountByKey = computed(() => {
  const counts = new Map<string, number>()
  for (const candidate of candidates) {
    if (candidate.choice === 'arrangement' && candidate.target?.kind === 'candidate') {
      const parentKey = candidate.target.candidateKey
      counts.set(parentKey, (counts.get(parentKey) ?? 0) + 1)
    }
  }
  return counts
})

function defaultArrangementNameFor(candidate: Candidate, position: number): string {
  const desc = described.value[position]
  if (desc === undefined) return planNames.value.original
  return defaultArrangementNameOf(candidate, desc, planNames.value, targetTitleOf(candidate))
}

function showNewArrangementNameFor(candidate: Candidate): boolean {
  if (candidate.choice !== 'new') return false
  if (candidate.arrangementName !== null) return true
  if ((linkedChildrenCountByKey.value.get(candidate.key) ?? 0) > 0) return true
  return (
    candidate.suggestedArrangementName !== undefined &&
    candidate.suggestedArrangementName.trim() !== '' &&
    candidate.suggestedArrangementName.trim() !== planNames.value.original
  )
}

function autoLinkNoteFor(candidate: Candidate): string | null {
  if (chosen.has(candidate.key) || candidate.choice !== 'arrangement') return null
  if (targetStatusOf(candidate) !== 'ok') return null
  const meta = autoLinkMeta.get(candidate.key)
  if (meta === undefined || candidate.target === null) return null
  const targetTitle = targetTitleOf(candidate)
  if (targetTitle === null || targetTitle === '') return null
  return meta.kind === 'import'
    ? format('import.matchedInImport', { title: targetTitle })
    : format('import.matchedInSongbook', { title: targetTitle })
}

function shouldSuppressSameTitleInImport(candidate: Candidate, position: number): boolean {
  if (candidate.choice === 'skip') return true
  if (autoLinkNoteFor(candidate) !== null) return true
  if (targetStatusOf(candidate) !== 'ok') return true
  const others = duplicates.value[position]?.sameTitleInImport ?? []
  if (others.length === 0) return false
  const byKey = new Map(candidates.map((entry) => [entry.key, entry]))
  const ownParentKey =
    candidate.choice === 'arrangement' && candidate.target?.kind === 'candidate'
      ? candidate.target.candidateKey
      : null
  const ownSongTarget =
    candidate.choice === 'arrangement' && candidate.target?.kind === 'song'
      ? candidate.target.songId
      : null

  // Suppress if every same-title card in this import is skipped or already linked to the same song.
  return others.every((otherKey) => {
    const other = byKey.get(otherKey)
    if (other === undefined || other.choice === 'skip') return true
    if (
      candidate.choice === 'new' &&
      other.choice === 'arrangement' &&
      other.target?.kind === 'candidate' &&
      other.target.candidateKey === candidate.key
    ) {
      return true
    }
    if (ownParentKey !== null) {
      if (other.key === ownParentKey) return true
      if (
        other.choice === 'arrangement' &&
        other.target?.kind === 'candidate' &&
        other.target.candidateKey === ownParentKey
      ) {
        return true
      }
    }
    if (
      ownSongTarget !== null &&
      other.choice === 'arrangement' &&
      other.target?.kind === 'song' &&
      other.target.songId === ownSongTarget
    ) {
      return true
    }
    return false
  })
}

/** What Import writes for these cards (all of them by default), in order, skipping Skip. */
function itemsOf(shown?: ReadonlyMap<string, Shown>): ImportItem[] {
  return candidates
    .map((candidate, position): ImportItem | null => {
      const seen = shown?.get(candidate.key)
      if (shown !== undefined && seen === undefined) return null
      const entry = described.value[position]
      if (entry === undefined) return null
      const meta = !chosen.has(candidate.key) ? autoLinkMeta.get(candidate.key) : undefined
      const item = importItem(candidate, entry, planNames.value, {
        targetTitle: targetTitleOf(candidate),
        ...(meta?.expectedCounts === undefined ? {} : { expectedCounts: meta.expectedCounts }),
        ...(meta?.expectedMatchSources === undefined
          ? {}
          : { expectedMatchSources: meta.expectedMatchSources }),
        ...(meta?.expectedUnmatchedSources === undefined
          ? {}
          : { expectedUnmatchedSources: meta.expectedUnmatchedSources }),
        ...(meta?.expectedTitleKey === undefined
          ? {}
          : { expectedTitleKey: meta.expectedTitleKey }),
      })
      if (item === null) return null
      return seen?.matched === false ? { ...item, unmatched: true } : item
    })
    .filter((item): item is ImportItem => item !== null)
}
const items = computed(() => itemsOf())

/** A card with a refused edit, oversized body, or invalid target holds the import until fixed. */
const blocked = computed(() =>
  candidates.some((candidate, position) => {
    if (candidate.choice === 'skip') return false
    const desc = described.value[position]
    return (
      desc?.invalidEdit === true || desc?.tooLarge === true || targetStatusOf(candidate) !== 'ok'
    )
  }),
)

/** Validates the exact reviewed `shown` set before committing (Sol B2). */
function reviewedSetValid(shown: ReadonlyMap<string, Shown>): boolean {
  const byKey = new Map(
    candidates.map((candidate, position) => [candidate.key, { candidate, position }]),
  )
  for (const [key, seen] of shown) {
    const entry = byKey.get(key)
    if (entry === undefined) return false
    const { candidate, position } = entry
    if (candidate.choice === 'skip') continue
    const desc = described.value[position]
    if (desc === undefined || desc.invalidEdit || desc.tooLarge) return false
    if (candidate.choice === 'arrangement') {
      if (candidate.target === null) return false
      if (candidate.target.kind === 'song') {
        if (!library.songsById.has(candidate.target.songId)) return false
      } else {
        const parentSeen = shown.get(candidate.target.candidateKey)
        const parent = byKey.get(candidate.target.candidateKey)?.candidate
        if (
          parentSeen === undefined ||
          parent === undefined ||
          parent.choice !== 'new' ||
          parent.key === candidate.key
        ) {
          return false
        }
      }
    }
    if (seen.choice !== candidate.choice) return false
  }
  return true
}

// Cards hold typed chart text until a pause; Import takes it first.
type ReviewCard = { flush: () => void; pendingText: () => string | null }
const cards = shallowReactive(new Map<string, ReviewCard>())
function cardRef(key: string, card: unknown): void {
  if (card === null) cards.delete(key)
  else cards.set(key, card as ReviewCard)
}

// Preserve only text already admitted to review. Neither raw scans, file handles,
// duplicate indexes nor preconditions for an import belong in a backup.
function reviewInput(): ReviewInput | null {
  if (listLocked.value || scanPanel.value?.hasPending !== false || !viewMounted) return null
  const positions = new Map(candidates.map((candidate, index) => [candidate.key, index]))
  const groupKeys = [
    ...new Set(
      candidates.flatMap((candidate) =>
        candidate.groupKey === undefined ? [] : [candidate.groupKey],
      ),
    ),
  ]
  const entries: ReviewInput['cards'] = []
  for (const [position, candidate] of candidates.entries()) {
    const card = cards.get(candidate.key)
    const display = described.value[position]
    const matches = duplicates.value[position]
    if (
      !card ||
      !display ||
      !matches ||
      candidate.ocrFlags?.some((flag) => flag.code !== 'ocrUncertain')
    )
      return null
    const { target, groupKey, suggestedArrangementName, songTitleHint, sourceName } = candidate
    entries.push({
      name: candidate.name,
      extension: candidate.extension,
      ...(sourceName === undefined ? {} : { sourceName }),
      ...(suggestedArrangementName === undefined ? {} : { suggestedArrangementName }),
      ...(songTitleHint === undefined ? {} : { songTitleHint }),
      original: candidate.original,
      edited: candidate.edited,
      pending: card.pendingText(),
      detected: candidate.detected,
      format: candidate.format,
      accepted: [...candidate.accepted],
      uncertainLines: candidate.ocrFlags?.map((flag) => flag.line) ?? [],
      title: candidate.title,
      chartKey: candidate.chartKey,
      arrangementName: candidate.arrangementName,
      displayed: {
        title: candidate.title ?? display.title,
        key: candidate.chartKey ?? display.key ?? '',
        arrangementName:
          candidate.arrangementName ?? defaultArrangementNameFor(candidate, position),
        source: display.source,
      },
      choice: candidate.choice,
      explicit: chosen.has(candidate.key),
      target: !target
        ? null
        : target.kind === 'song'
          ? { kind: 'song', id: target.songId }
          : { kind: 'card', index: positions.get(target.candidateKey) ?? -1 },
      group: groupKey === undefined ? null : groupKeys.indexOf(groupKey),
      sameChart: [...matches.sameChart],
      sameTitle: [...matches.sameTitle],
      sameTitleInImport: matches.sameTitleInImport.map((key) => positions.get(key) ?? -1),
    })
  }
  const { current, added, remaining } = paste.value
  return {
    kind: 'import',
    cards: entries,
    drafts: drafts.value,
    paste: {
      current,
      added,
      remaining: remaining.map(({ text, position, problem }) => ({ text, position, problem })),
    },
    groups: groupKeys.map((key) => ({ removed: [...(removedGroupEvidence.get(key) ?? [])] })),
  }
}
const reviewOrigin = formOrigin(owner.deps())
onScopeDispose(
  registerDirtyForm(
    () => dirty.value || readingFiles.value || reviewingPaste.value,
    () => [
      paste.value,
      candidates,
      drafts.value,
      scanPanel.value?.hasPending,
      listLocked.value,
      chosen,
      duplicates.value,
      planNames.value,
      [...cards.values()].map((card) => card.pendingText()),
    ],
    () => (reviewOrigin ? { owns: reviewOrigin, read: reviewInput } : null),
  ),
)

/** Applies a card's change to its candidate, found by key (MR F29). */
function applyUpdate(key: string, patch: Partial<Candidate>): void {
  const candidate = candidates.find((entry) => entry.key === key)
  if (candidate === undefined) return
  // Choice or target edits count as the musician's decision (Opus B2) and clear auto-link provenance.
  if ('choice' in patch || 'target' in patch) {
    chosen.add(key)
    autoLinkMeta.delete(key)
  }
  Object.assign(candidate, patch)
}

const importButton = useTemplateRef<{ $el: HTMLElement }>('importButton')
const doneSummary = useTemplateRef<HTMLElement>('doneSummary')

/** Import stays focusable while it runs (MR F11), so a second activation does nothing (A5). */
async function commit(): Promise<void> {
  if (importing.value || admissionBusy.value) return
  importing.value = true
  let refreshAfter = false
  try {
    refreshAfter = await runImport()
  } finally {
    importing.value = false
  }
  if (refreshAfter) void refreshInBackground()
}

/** True when any reviewed card relies on an automatic default `importBatch` cannot recheck. */
function hasUncheckedStaleAssumptions(shown: ReadonlyMap<string, Shown>): boolean {
  const checkedGroups = new Map<string, boolean>()
  const groupFullyVerifiedByUnmatched = (groupKey: string): boolean => {
    const cached = checkedGroups.get(groupKey)
    if (cached !== undefined) return cached
    const ok =
      (removedGroupEvidence.get(groupKey)?.length ?? 0) === 0 &&
      candidates.every(
        (member) =>
          member.groupKey !== groupKey ||
          (member.choice !== 'skip' && shown.get(member.key)?.matched === false),
      )
    checkedGroups.set(groupKey, ok)
    return ok
  }

  for (const candidate of candidates) {
    if (!shown.has(candidate.key) || chosen.has(candidate.key)) continue
    if (candidate.choice === 'skip') return true
    if (
      candidate.groupKey !== undefined &&
      autoLinkMeta.get(candidate.key)?.kind !== 'songbook' &&
      !groupFullyVerifiedByUnmatched(candidate.groupKey)
    ) {
      return true
    }
  }
  return false
}

async function runImport(): Promise<boolean> {
  const gen = sessionGeneration
  const needsBackgroundRefresh = () =>
    isSessionCurrent(gen) && candidates.length > 0 && readAt < invalidations
  // Prevent an already in-flight background read from publishing during flush/nextTick before `shownNow()`.
  if (reading !== null) invalidations++
  for (const card of cards.values()) card.flush()
  await nextTick()
  if (!isSessionCurrent(gen)) return false
  // The cards as they were when Import was pressed, and what each showed; one that arrives
  // meanwhile waits for review.
  const shown = shownNow()
  const reviewed = new Set(shown.keys())
  if (blocked.value || items.value.length === 0 || !reviewedSetValid(shown)) {
    return needsBackgroundRefresh()
  }
  // A line from an earlier review or import no longer describes anything once Import is pressed.
  readFailed.value = false
  // Every card is checked against the songbook as stored now, read fresh, before anything is
  // written (IMP-03). If that read fails, nothing is written; if a card no longer shows what the
  // musician saw, nothing is written and the line says to check the choices.
  let checked: EnsureIndexResult | null
  try {
    checked = await ensureIndex({ fresh: true })
  } catch {
    if (isSessionCurrent(gen)) outcome.value = { kind: 'failed', reason: 'other' }
    return false
  }
  if (!isSessionCurrent(gen) || checked === null) return false
  applyDefaults()
  if (
    differsFrom(shown) ||
    !reviewedSetValid(shown) ||
    (!checked.settled && hasUncheckedStaleAssumptions(shown))
  ) {
    outcome.value = { kind: 'failed', reason: 'rechecked' }
    return needsBackgroundRefresh()
  }
  const toImport = itemsOf(shown)
  if (toImport.length === 0) return needsBackgroundRefresh()
  const deps = owner.deps()
  if (deps === null) {
    outcome.value = { kind: 'failed', reason: 'other' }
    return false
  }
  outcome.value = { kind: 'idle' }
  const result = await importBatch(deps, toImport, drafts.value)
  if (result.kind === 'ok') {
    const hadFocus = isSessionCurrent(gen) && document.activeElement === importButton.value?.$el
    // Any card still waiting for review stays; only the ones just reviewed are cleared.
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = candidates[i]
      if (candidate !== undefined && reviewed.has(candidate.key)) {
        candidates.splice(i, 1)
        checkedAt.delete(candidate.key)
        chosen.delete(candidate.key)
        autoLinkMeta.delete(candidate.key)
        cards.delete(candidate.key)
      }
    }
    pruneRemovedGroupEvidence()
    if (!isSessionCurrent(gen)) return false
    invalidations++
    pasteComplete.value = null
    outcome.value = { kind: 'done', ids: result.value }
    if (hadFocus) {
      await nextTick()
      if (!isSessionCurrent(gen)) return false
      doneSummary.value?.focus()
    }
    return needsBackgroundRefresh()
  } else {
    if (!isSessionCurrent(gen)) return false
    outcome.value = {
      kind: 'failed',
      reason: result.kind === 'changed' || result.kind === 'storage-full' ? result.kind : 'other',
    }
    // Something changed elsewhere: read the library again so the cards show what's there now.
    // If that read fails, the cards and the changed line stay; Import reads again. A stored copy
    // of a chart that showed no match is the songbook changing under the cards, not a target.
    if (result.kind === 'changed') {
      const refreshed = await refreshNow()
      if (isSessionCurrent(gen) && differsFrom(shown)) {
        outcome.value = { kind: 'failed', reason: 'rechecked' }
      }
      return refreshed && needsBackgroundRefresh()
    }
    return needsBackgroundRefresh()
  }
}

const titleOf = (songId: string) => library.songsById.get(songId)?.title ?? ''

const skippedCount = computed(
  () => candidates.filter((candidate) => candidate.choice === 'skip').length,
)

const rejectedLines = computed(() => {
  const lines: string[] = []
  let looseOtherCount = 0
  let looseTooManyCount = 0

  for (const entry of rejected.value) {
    if (entry.count !== undefined) {
      if (entry.name === '') {
        if (entry.reason === 'tooMany') {
          looseTooManyCount += entry.count
          continue
        }
        if (entry.reason === 'tooManyZips') {
          lines.push(
            format('import.rejectMore.looseTooManyZips', {
              count: entry.count,
              max: MAX_IMPORT_ZIPS,
            }),
          )
          continue
        }
        if (entry.reason === 'zipLoadFailed') {
          lines.push(format('import.rejectMore.looseZipLoadFailed', { count: entry.count }))
          continue
        }
        if (entry.reason === 'setlistHelper') {
          lines.push(format('import.rejectMore.setlistHelper', { count: entry.count }))
          continue
        }
        looseOtherCount += entry.count
        continue
      }
      const key = ARCHIVE_MORE_KEYS[entry.reason] ?? 'import.rejectMore.other'
      lines.push(
        key === 'import.rejectMore.tooMany'
          ? format(key, { name: entry.name, count: entry.count, max: MAX_IMPORT_FILES })
          : format(key, { name: entry.name, count: entry.count }),
      )
      continue
    }
    if (entry.reason === 'tooMany') {
      lines.push(format(REJECT_KEYS[entry.reason], { name: entry.name, max: MAX_IMPORT_FILES }))
    } else if (entry.reason === 'tooManyZips') {
      lines.push(format(REJECT_KEYS[entry.reason], { name: entry.name, max: MAX_IMPORT_ZIPS }))
    } else {
      lines.push(format(REJECT_KEYS[entry.reason], { name: entry.name }))
    }
  }

  if (looseTooManyCount > 0) {
    lines.push(
      format('import.rejectMore.looseTooMany', {
        count: looseTooManyCount,
        max: MAX_IMPORT_FILES,
      }),
    )
  }
  if (looseOtherCount > 0) {
    lines.push(format('import.rejectMore.loose', { count: looseOtherCount }))
  }
  return lines
})
const doneLine = computed(() =>
  outcome.value.kind !== 'done'
    ? null
    : outcome.value.ids.length === 1
      ? t('import.done.one')
      : format('import.done.other', { count: outcome.value.ids.length }),
)
const FAILURE_KEYS = {
  changed: 'import.changed',
  rechecked: 'import.rechecked',
  'storage-full': 'import.storageFull',
  other: 'import.failed',
} as const satisfies Record<string, CopyKey>
const failureLine = computed(() => {
  if (readFailed.value) return t('import.readFailed')
  if (outcome.value.kind !== 'failed') return null
  return t(FAILURE_KEYS[outcome.value.reason])
})
const reviewLine = computed(() =>
  candidates.length === 0
    ? null
    : items.value.length === 0
      ? t('import.nothingChosen')
      : blocked.value
        ? t('import.fixFirst')
        : null,
)
const importLabel = computed(() =>
  items.value.length === 1
    ? t('action.importOne')
    : format('action.import', { count: items.value.length }),
)
</script>

<template>
  <section aria-labelledby="import-heading" class="mx-auto max-w-3xl">
    <h1 id="import-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('import.title') }}
    </h1>
    <LibraryGate class="mt-6">
      <div class="flex flex-col gap-8" data-testid="import-view" :inert="leaving">
        <p>{{ t('import.intro') }}</p>
        <!-- Frozen while an import runs, so nothing added or edited meanwhile is lost (F11). -->
        <FieldSet :disabled="importing || admissionBusy" class="min-w-0 gap-8">
          <Field :key="pickerRevision">
            <FieldLabel for="import-files">{{ t('import.filesLabel') }}</FieldLabel>
            <!-- Native on purpose: a file input can't take a v-model value (MR F18). -->
            <!-- Omit accept so WebKit/Android keep .onsong selectable. -->
            <input
              id="import-files"
              ref="fileInput"
              type="file"
              multiple
              :disabled="readingFiles || importing"
              :aria-describedby="notice === 'camera' ? 'file-hint camera-fallback' : 'file-hint'"
              :aria-busy="readingFiles ? 'true' : undefined"
              data-testid="import-files"
              class="min-h-11 w-full rounded-md border border-input bg-background text-base disabled:opacity-50 file:mr-3 file:min-h-11 file:border-0 file:border-r file:border-input file:bg-secondary file:px-4 file:font-medium file:text-secondary-foreground"
              @change="onFiles"
            />
            <p id="file-hint" class="text-sm text-muted-foreground">{{ t('import.fileHint') }}</p>
            <input
              ref="cameraInput"
              type="file"
              accept="image/*"
              capture="environment"
              tabindex="-1"
              :aria-label="t('import.scan.takePhoto')"
              class="sr-only"
              :disabled="cameraLocked"
              data-testid="import-scan-camera"
              @change="onFiles"
              @cancel="cameraFallback"
            />
            <div class="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                class="max-w-full whitespace-normal"
                :disabled="cameraLocked"
                data-testid="import-scan-camera-btn"
                @click="takePhoto"
              >
                <Camera aria-hidden="true" />{{ t('import.scan.takePhoto') }}
              </Button>
              <Button
                type="button"
                variant="outline"
                class="max-w-full whitespace-normal"
                data-testid="import-paste-btn"
                @click="focusPaste"
              >
                <ClipboardPaste aria-hidden="true" />{{ t('import.pasteAction') }}
              </Button>
            </div>
            <LiveRegion
              id="camera-fallback"
              :text="notice === 'camera' ? t('import.cameraFallback') : null"
              class="text-sm"
            />
            <div
              role="status"
              aria-atomic="true"
              data-testid="import-reading-status"
              :class="
                readingFiles ? 'flex items-center gap-2 text-sm text-muted-foreground' : 'sr-only'
              "
            >
              <Spinner v-if="readingFiles" class="size-4 shrink-0" aria-hidden="true" />
              <span v-if="readingStatus !== null">{{ readingStatus }}</span>
            </div>
          </Field>
          <Field>
            <FieldLabel for="import-paste">{{ t('import.pasteLabel') }}</FieldLabel>
            <LiveRegion
              data-testid="paste-complete"
              :text="
                pasteComplete === null
                  ? null
                  : format('import.review.summary', { added: pasteComplete, remaining: 0 })
              "
            />
            <SegmentRecovery
              :review="paste"
              :retrying="reviewingPaste"
              :disabled="listLocked"
              :name="t('import.pastedName')"
              data-testid="paste-recovery"
              @select="paste.current = $event"
              @discard="discardPastePart"
            />
            <Textarea
              id="import-paste"
              :model-value="pasted"
              rows="6"
              data-testid="import-paste"
              class="max-h-72 font-mono text-sm"
              @update:model-value="updatePaste"
            />
            <div>
              <Button
                variant="outline"
                :disabled="readingFiles || (paste.remaining.length === 1 && pasted.trim() === '')"
                data-testid="review-paste"
                @click="onPaste"
              >
                {{
                  paste.remaining.length > 1 ? t('import.review.retry') : t('action.reviewPaste')
                }}
              </Button>
            </div>
          </Field>
        </FieldSet>

        <LiveRegion
          id="scan-notice"
          :text="scanNotice"
          tabindex="-1"
          data-testid="import-scan-notice"
          class="font-medium"
        />
        <ScanImportPanel
          ref="scanPanel"
          :disabled="leaveOpen || leaving || importing || readingFiles || reviewingPaste"
          :session-key="sessionKey"
          :accept-scans="onAcceptScans"
          @picked="onScanPicks"
        />

        <LiveRegion
          id="chart-notice"
          :text="notice === 'charts' ? t('import.route.charts') : null"
          tabindex="-1"
          data-testid="import-chart-notice"
          class="font-medium"
        />
        <LiveRegion role="alert" :text="failureLine" data-testid="import-failure" />

        <section
          :aria-labelledby="rejected.length > 0 ? 'rejected-heading' : undefined"
          :class="rejected.length === 0 ? 'sr-only' : ''"
        >
          <div role="status" aria-atomic="true" data-testid="import-rejected-region">
            <template v-if="rejected.length > 0">
              <h2 id="rejected-heading" class="font-semibold">{{ t('import.rejected') }}</h2>
              <ul class="list-disc pl-5" data-testid="import-rejected">
                <li v-for="(line, position) in rejectedLines" :key="position" class="break-words">
                  {{ line }}
                </li>
              </ul>
            </template>
          </div>
        </section>

        <div
          role="status"
          aria-atomic="true"
          data-testid="import-done-region"
          :class="outcome.kind === 'done' ? '' : 'sr-only'"
        >
          <div
            v-if="outcome.kind === 'done'"
            ref="doneSummary"
            tabindex="-1"
            data-programmatic-focus
            data-testid="import-done"
            class="flex flex-col gap-2"
          >
            <p>{{ doneLine }}</p>
            <ul class="list-disc pl-5">
              <li v-for="id in [...new Set(outcome.ids)]" :key="id">
                <RouterLink
                  :to="{ name: 'song', params: { songId: id } }"
                  class="inline-flex min-h-11 items-center underline"
                  >{{ titleOf(id) }}</RouterLink
                >
              </li>
            </ul>
          </div>
        </div>

        <FieldSet
          v-if="candidates.length > 0"
          :disabled="leaving || importing"
          class="min-w-0 gap-8"
        >
          <ImportCard
            v-for="(candidate, position) in candidates"
            :key="candidate.key"
            :ref="(card) => cardRef(candidate.key, card)"
            :candidate="candidate"
            :described="described[position]!"
            :duplicates="
              duplicates[position] ?? { sameChart: [], sameTitle: [], sameTitleInImport: [] }
            "
            :title-of="titleOf"
            :songs="songChoices"
            :batch-songs="batchSongsFor(candidate.key)"
            :target-status="targetStatusOf(candidate)"
            :default-arrangement-name="defaultArrangementNameFor(candidate, position)"
            :show-new-arrangement-name="showNewArrangementNameFor(candidate)"
            :linked-children-count="linkedChildrenCountByKey.get(candidate.key) ?? 0"
            :auto-link-note="autoLinkNoteFor(candidate)"
            :suppress-same-title-in-import="shouldSuppressSameTitleInImport(candidate, position)"
            @update="applyUpdate"
          />
          <label class="flex min-h-11 items-center gap-3">
            <Checkbox v-model="drafts" />
            <span>{{ t('import.drafts') }}</span>
          </label>
        </FieldSet>
        <LiveRegion :text="reviewLine" :data-testid="blocked ? 'import-blocked' : undefined" />
        <div v-if="candidates.length > 0" class="flex flex-wrap items-center gap-3">
          <Button
            ref="importButton"
            data-testid="import-commit"
            :aria-disabled="
              importing || admissionBusy || items.length === 0 || blocked ? 'true' : undefined
            "
            :aria-busy="importing ? 'true' : undefined"
            @click="commit"
          >
            <Spinner v-if="importing" />
            {{ importLabel }}
          </Button>
          <Button
            v-if="skippedCount > 0 && items.length > 0"
            type="button"
            variant="outline"
            data-testid="import-clear-skipped"
            :disabled="listLocked"
            @click="clearSkipped"
          >
            {{ t('action.clearSkipped') }}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="import-clear-all"
            :disabled="listLocked"
            @click="clearAll"
          >
            {{ t('action.clearList') }}
          </Button>
        </div>
      </div>
    </LibraryGate>
    <ConfirmDialog
      v-model:open="leaveOpen"
      :title="t('confirm.leave.title')"
      :body="t('import.review.leave')"
      :confirm="t('action.leave')"
      :cancel="t('action.keepEditing')"
      destructive
      @confirm="finishLeave(true)"
    />
  </section>
</template>
