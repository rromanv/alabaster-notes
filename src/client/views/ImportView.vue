<script setup lang="ts">
import {
  computed,
  nextTick,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ImportCard from '@/components/library/ImportCard.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel, FieldSet } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { format, t, type CopyKey } from '@/copy/en'
import { importBatch, type ImportItem } from '@/db/library/operations'
import {
  decodeText,
  fitsLimits,
  isEmptyChart,
  MAX_IMPORT_FILES,
  MAX_IMPORT_ZIPS,
  MAX_REJECTION_ITEMS,
  readFiles,
  type RejectedResult,
  type RejectReason,
} from '@/import/read-files'
import {
  candidateFrom,
  defaultChoice,
  describe,
  duplicateIndex,
  findDuplicates,
  importItem,
  type Candidate,
  type DuplicateIndex,
} from '@/import/review'
import { useOwnerSession } from '@/library/use-owner'
import { LibraryReadError, useLibraryStore } from '@/stores/library'

/**
 * Import Charts (B2 PLAN.md §7, IMP-01–04). Files are read on this device; nothing is saved until
 * the musician chooses Import, and then everything chosen is saved together, or nothing is.
 */
const library = useLibraryStore()
const owner = useOwnerSession()

const REJECT_KEYS: Record<RejectReason, CopyKey> = {
  type: 'import.reject.type',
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
const pasted = ref('')
const drafts = ref(false)
const index = shallowRef<DuplicateIndex | null>(null)
let counter = 0
/** True while reading loose files or extracting a `.zip` archive (distinct from `let reading`). */
const readingFiles = ref(false)
const readingStatus = ref<string | null>(null)
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
let viewMounted = true
let sessionGeneration = 0

function isSessionCurrent(gen: number): boolean {
  return viewMounted && gen === sessionGeneration
}

onUnmounted(() => {
  viewMounted = false
  sessionGeneration += 1
})

watch(
  () =>
    library.session === null ? null : `${library.session.userId}:${library.session.libraryId}`,
  () => {
    sessionGeneration += 1
    readingStatus.value = null
  },
)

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
/** The songbook couldn't be read to review new charts; a storage error says so when it was one. */
const readFailed = ref(false)

/**
 * Duplicate checks (IMP-03). The index is read straight from storage, one read at a time. Any
 * songbook change the lists see (from this window or another), every write here and every press of
 * Import mark it stale, and a read made stale while it ran publishes nothing and reads again.
 */
let invalidations = 0
/** The invalidation count the published index was read at; behind `invalidations` means stale. */
let readAt = -1
let reading: Promise<void> | null = null
let indexRev = 0
/** The index and the chart text each card was last checked against. */
const checkedAt = new Map<string, { readonly rev: number; readonly source: string }>()
/** Cards whose choice the musician set; a fresh check never changes those. */
const chosen = new Set<string>()

async function readIndex(): Promise<void> {
  const at = invalidations
  const songs = await library.songsNow()
  const arrangements = await library.arrangementsOf(songs.map((song) => song.id))
  // Made stale while it ran: publish nothing; the caller reads again.
  if (at !== invalidations) return
  index.value = duplicateIndex(
    songs.map((song) => ({
      id: song.id,
      title: song.title,
      alternateTitle: song.alternateTitle ?? null,
    })),
    arrangements,
  )
  readAt = at
  indexRev++
}

/** The duplicate index for the songbook as stored now; `fresh` reads again whatever is cached. */
async function ensureIndex(fresh = false): Promise<DuplicateIndex> {
  if (fresh) invalidations++
  for (;;) {
    if (readAt === invalidations && reading === null && index.value !== null) return index.value
    reading ??= readIndex().finally(() => {
      reading = null
    })
    await reading
  }
}

/**
 * Gives every card not yet checked against the current index its default choice (B2 PLAN.md §13
 * D2): an identical chart is skipped. A choice the musician set stays.
 */
function applyDefaults(): void {
  candidates.forEach((candidate, position) => {
    const dup = duplicates.value[position]
    const source = described.value[position]?.source
    const last = checkedAt.get(candidate.key)
    if (dup === undefined || source === undefined) return
    if (last?.rev === indexRev && last.source === source) return
    checkedAt.set(candidate.key, { rev: indexRev, source })
    if (!chosen.has(candidate.key)) candidate.choice = defaultChoice(dup)
  })
}

/** What a card showed: its choice, and whether it said the chart is already in the songbook. */
interface Shown {
  readonly choice: Candidate['choice']
  readonly matched: boolean
}
function shownNow(): Map<string, Shown> {
  return new Map(
    candidates.map((candidate, position) => [
      candidate.key,
      {
        choice: candidate.choice,
        matched: (duplicates.value[position]?.sameChart.length ?? 0) > 0,
      },
    ]),
  )
}

/**
 * True when a card Import was pressed for no longer shows what the musician saw: its choice moved
 * (whoever moved it), or it now matches a stored chart they never saw and would still be imported.
 */
function differsFrom(shown: ReadonlyMap<string, Shown>): boolean {
  const now = shownNow()
  return [...shown].some(([key, before]) => {
    const after = now.get(key)
    if (after === undefined) return false
    return (
      after.choice !== before.choice ||
      (after.matched && !before.matched && after.choice !== 'skip')
    )
  })
}

/** Brings the cards up to date with the songbook; a failed read waits for Import, which reads. */
async function refresh(): Promise<void> {
  try {
    await ensureIndex(true)
    applyDefaults()
  } catch {
    // Import reads again before it writes, and writes nothing if it still can't.
  }
}

// The songbook changed (here, after a sync, or in another window): check the cards again.
watch(
  () => library.lists,
  () => {
    invalidations++
    if (candidates.length > 0 && !importing.value) void refresh()
  },
)

// Cards edit the reactive candidates directly, so these recompute on every change.
const described = computed(() =>
  candidates.map((candidate) => describe(candidate, t('name.untitled'))),
)
const duplicates = computed(() => {
  const current = index.value
  if (current === null) return []
  const others = candidates.map((candidate, position) => ({
    key: candidate.key,
    title: described.value[position]?.title ?? '',
  }))
  return candidates.map((candidate, position) => {
    const entry = described.value[position]
    return entry === undefined
      ? { sameChart: [], sameTitle: [], sameTitleInImport: [] }
      : findDuplicates(entry, current, others, candidate.key)
  })
})

// An edit to a card (its key, title, text or format) changes the chart it would import: its default
// follows at once, so the musician sees it before Import, and Import never mistakes it for a change
// in the songbook.
watch(
  () => described.value.map((entry) => entry.source),
  () => {
    applyDefaults()
  },
  { flush: 'sync' },
)

/**
 * Reads the library for duplicate checks. A storage failure has already marked the songbook
 * unavailable, which LibraryGate shows with Try Again; anything else shows the import line.
 */
async function indexed(): Promise<boolean> {
  try {
    await ensureIndex()
    readFailed.value = false
    return true
  } catch (error) {
    readFailed.value = !(error instanceof LibraryReadError)
    return false
  }
}

/** Adds review cards up to the cumulative queue cap; returns number added, or -1 if library read failed. */
async function addTexts(
  entries: {
    name: string | null
    sourceName?: string
    extension: Candidate['extension']
    text: string
  }[],
  gen: number,
): Promise<{
  readonly added: number
  readonly overflow: RejectedResult[]
}> {
  if (entries.length === 0) return { added: 0, overflow: [] }
  if (!(await indexed())) return { added: -1, overflow: [] }
  if (!isSessionCurrent(gen)) return { added: 0, overflow: [] }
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
    const candidate = candidateFrom(
      `c${++counter}`,
      entry.name,
      entry.extension,
      entry.text,
      entry.sourceName,
    )
    candidates.push(candidate)
    added += 1
  }
  applyDefaults()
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

async function onFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (files.length === 0 || readingFiles.value || importing.value) return
  const gen = sessionGeneration
  const remaining = Math.max(0, MAX_IMPORT_FILES - candidates.length)
  readingFiles.value = true
  readingStatus.value = t('import.reading')
  try {
    const results = await readFiles(files, { maxItems: remaining })
    if (!isSessionCurrent(gen)) return
    const nextRejected = results.filter((result) => result.kind === 'rejected')
    const texts = results.flatMap((result) =>
      result.kind === 'text'
        ? [
            {
              name: result.name,
              ...(result.sourceName === undefined ? {} : { sourceName: result.sourceName }),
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
    if (viewMounted) readingFiles.value = false
  }
}

async function onPaste(): Promise<void> {
  if (readingFiles.value || importing.value) return
  const text = decodeText(new TextEncoder().encode(pasted.value))
  if (text === null || isEmptyChart(text)) return
  if (candidates.length >= MAX_IMPORT_FILES) {
    rejected.value = [{ kind: 'rejected', name: t('import.pastedName'), reason: 'tooMany' }]
    return
  }
  if (!fitsLimits(text)) {
    rejected.value = [{ kind: 'rejected', name: t('import.pastedName'), reason: 'tooLarge' }]
    return
  }
  const gen = sessionGeneration
  const { added, overflow } = await addTexts([{ name: null, extension: null, text }], gen)
  if (!isSessionCurrent(gen)) return
  if (overflow.length > 0) {
    rejected.value = overflow
    return
  }
  // The pasted text stays in the box unless its card was added.
  if (added > 0) pasted.value = ''
}

async function clearSkipped(): Promise<void> {
  if (importing.value || readingFiles.value) return
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i]
    if (candidate?.choice === 'skip') {
      candidates.splice(i, 1)
      checkedAt.delete(candidate.key)
      chosen.delete(candidate.key)
      cards.delete(candidate.key)
    }
  }
  readingStatus.value = null
  await nextTick()
  if (candidates.length === 0) fileInput.value?.focus()
  else importButton.value?.$el.focus()
}

async function clearAll(): Promise<void> {
  if (importing.value || readingFiles.value) return
  candidates.splice(0)
  checkedAt.clear()
  chosen.clear()
  cards.clear()
  rejected.value = []
  readingStatus.value = null
  readFailed.value = false
  outcome.value = { kind: 'idle' }
  await nextTick()
  fileInput.value?.focus()
}

/** What Import writes for these cards (all of them by default), in order, skipping Skip. */
function itemsOf(shown?: ReadonlyMap<string, Shown>): ImportItem[] {
  return candidates
    .map((candidate, position): ImportItem | null => {
      const seen = shown?.get(candidate.key)
      if (shown !== undefined && seen === undefined) return null
      const entry = described.value[position]
      const item =
        entry === undefined
          ? null
          : importItem(candidate, entry, {
              original: t('name.original'),
              imported: t('name.imported'),
            })
      // No match was showing: the write refuses this chart if a stored copy has appeared since.
      return item === null || seen === undefined ? item : { ...item, unmatched: !seen.matched }
    })
    .filter((item) => item !== null)
}
const items = computed(() => itemsOf())

/** Songs a card can add an arrangement to, by title. */
const songChoices = computed(() =>
  [...(library.lists?.songs ?? [])]
    .map((song) => ({ id: song.id, title: song.title }))
    .sort((a, b) => a.title.localeCompare(b.title)),
)
function targetGone(candidate: Candidate): boolean {
  return (
    candidate.choice === 'arrangement' &&
    candidate.target !== null &&
    !library.songsById.has(candidate.target)
  )
}
/** A card with a refused edit or a deleted target holds the import until it's fixed. */
const blocked = computed(() =>
  candidates.some(
    (candidate, position) =>
      candidate.choice !== 'skip' &&
      (described.value[position]?.invalidEdit === true || targetGone(candidate)),
  ),
)

// Cards hold typed chart text until a pause; Import takes it first.
const cards = new Map<string, { flush: () => void }>()
function cardRef(key: string, card: unknown): void {
  if (card === null) cards.delete(key)
  else cards.set(key, card as { flush: () => void })
}

/** Applies a card's change to its candidate, found by key (MR F29). */
function applyUpdate(key: string, patch: Partial<Candidate>): void {
  const candidate = candidates.find((entry) => entry.key === key)
  if (candidate === undefined) return
  // The musician chose: a later duplicate check leaves this card's choice alone.
  if ('choice' in patch) chosen.add(key)
  Object.assign(candidate, patch)
}

const importButton = useTemplateRef<{ $el: HTMLElement }>('importButton')
const doneSummary = useTemplateRef<HTMLElement>('doneSummary')

/** Import stays focusable while it runs (MR F11), so a second activation does nothing (A5). */
async function commit(): Promise<void> {
  if (importing.value) return
  importing.value = true
  try {
    await runImport()
  } finally {
    importing.value = false
  }
}

async function runImport(): Promise<void> {
  for (const card of cards.values()) card.flush()
  await nextTick()
  // The cards as they were when Import was pressed, and what each showed; one that arrives
  // meanwhile waits for review.
  const shown = shownNow()
  const reviewed = new Set(shown.keys())
  if (blocked.value || items.value.length === 0) return
  // A line from an earlier review or import no longer describes anything once Import is pressed.
  readFailed.value = false
  // Every card is checked against the songbook as stored now, read fresh, before anything is
  // written (IMP-03). If that read fails, nothing is written; if a card no longer shows what the
  // musician saw, nothing is written and the line says to check the choices.
  try {
    await ensureIndex(true)
  } catch {
    outcome.value = { kind: 'failed', reason: 'other' }
    return
  }
  applyDefaults()
  if (differsFrom(shown)) {
    outcome.value = { kind: 'failed', reason: 'rechecked' }
    return
  }
  const batch = itemsOf(shown)
  if (batch.length === 0) return
  const deps = owner.deps()
  if (deps === null) {
    outcome.value = { kind: 'failed', reason: 'other' }
    return
  }
  outcome.value = { kind: 'idle' }
  const result = await importBatch(deps, batch, drafts.value)
  if (result.kind === 'ok') {
    // The Import button goes with the cards; if it had focus, the summary of what was added
    // takes it, so focus never drops to the page (A5).
    const hadFocus = document.activeElement === importButton.value?.$el
    outcome.value = { kind: 'done', ids: result.value }
    // Only the cards this import took; anything else stays for review.
    const kept = candidates.filter((candidate) => !reviewed.has(candidate.key))
    candidates.splice(0, candidates.length, ...kept)
    if (hadFocus) {
      await nextTick()
      doneSummary.value?.focus()
    }
    // A card read while this import ran was checked against the songbook before it: check again,
    // still frozen, so a chart identical to one just imported is marked and skipped.
    await refresh()
  } else {
    outcome.value = {
      kind: 'failed',
      reason: result.kind === 'changed' || result.kind === 'storage-full' ? result.kind : 'other',
    }
    // Something changed elsewhere: read the library again so the cards show what's there now.
    // If that read fails, the cards and the changed line stay; Import reads again. A stored copy
    // of a chart that showed no match is the songbook changing under the cards, not a target.
    if (result.kind === 'changed') {
      await refresh()
      if (differsFrom(shown)) outcome.value = { kind: 'failed', reason: 'rechecked' }
    }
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
      <div class="flex flex-col gap-8" data-testid="import-view">
        <p>{{ t('import.intro') }}</p>
        <!-- Frozen while an import runs, so nothing added or edited meanwhile is lost (F11). -->
        <FieldSet :disabled="importing" class="min-w-0 gap-8">
          <Field>
            <FieldLabel for="import-files">{{ t('import.filesLabel') }}</FieldLabel>
            <!-- Native on purpose: a file input can't take a v-model value (MR F18). -->
            <input
              id="import-files"
              ref="fileInput"
              type="file"
              multiple
              :disabled="readingFiles || importing"
              :aria-busy="readingFiles ? 'true' : undefined"
              data-testid="import-files"
              accept=".chordpro,.cho,.chopro,.crd,.txt,.onsong,.zip,text/plain,application/zip,application/x-zip-compressed"
              class="min-h-11 w-full rounded-md border border-input bg-background text-base disabled:opacity-50 file:mr-3 file:min-h-11 file:border-0 file:border-r file:border-input file:bg-secondary file:px-4 file:font-medium file:text-secondary-foreground"
              @change="onFiles"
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
            <Textarea
              id="import-paste"
              v-model="pasted"
              rows="6"
              data-testid="import-paste"
              class="font-mono text-sm"
            />
            <div>
              <Button
                variant="outline"
                :disabled="readingFiles || pasted.trim() === ''"
                @click="onPaste"
              >
                {{ t('action.reviewPaste') }}
              </Button>
            </div>
          </Field>
        </FieldSet>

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

        <FieldSet v-if="candidates.length > 0" :disabled="importing" class="min-w-0 gap-8">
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
            :target-gone="targetGone(candidate)"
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
            :aria-disabled="importing || items.length === 0 || blocked ? 'true' : undefined"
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
            :disabled="importing || readingFiles"
            @click="clearSkipped"
          >
            {{ t('action.clearSkipped') }}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="import-clear-all"
            :disabled="importing || readingFiles"
            @click="clearAll"
          >
            {{ t('action.clearList') }}
          </Button>
        </div>
      </div>
    </LibraryGate>
  </section>
</template>
