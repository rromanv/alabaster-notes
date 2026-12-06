<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, useTemplateRef } from 'vue'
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
import { importBatch } from '@/db/library/operations'
import {
  MAX_IMPORT_FILES,
  readFiles,
  type ReadResult,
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
  type Choice,
  type DuplicateIndex,
} from '@/import/review'
import { decodeText, fitsLimits, isEmptyChart } from '@/import/read-files'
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
}

const candidates = reactive<Candidate[]>([])
const rejected = ref<Extract<ReadResult, { kind: 'rejected' }>[]>([])
const pasted = ref('')
const drafts = ref(false)
const index = shallowRef<DuplicateIndex | null>(null)
let counter = 0

type Outcome =
  | { kind: 'idle' }
  | { kind: 'done'; ids: string[] }
  | { kind: 'failed'; reason: 'changed' | 'storage-full' | 'other' }
const outcome = ref<Outcome>({ kind: 'idle' })
/**
 * True while a write runs, apart from what the screen says: a file read that finishes meanwhile
 * adds its card and resets the outcome, but never unlocks the cards being imported (MR F11).
 */
const importing = ref(false)
/** The songbook couldn't be read to review new charts; a storage error says so when it was one. */
const readFailed = ref(false)

/**
 * Bumped by every import write, so a duplicate check from before it is never reused, never
 * published over a newer one, and never left standing on a card (IMP-03).
 */
let songbookRev = 0
let indexRev = -1
/** Each card's default choice when last checked, and the songbook it was checked against. */
const checked = new Map<string, { readonly rev: number; readonly choice: Choice }>()

/** The duplicate index for the songbook as stored now, read fresh after any import. */
async function ensureIndex(): Promise<DuplicateIndex> {
  for (;;) {
    const rev = songbookRev
    if (index.value !== null && indexRev === rev) return index.value
    const songs = await library.songsNow()
    const arrangements = await library.arrangementsOf(songs.map((song) => song.id))
    // An import finished while this read ran, so it may predate that import: read again.
    if (rev !== songbookRev) continue
    index.value = duplicateIndex(
      songs.map((song) => ({
        id: song.id,
        title: song.title,
        alternateTitle: song.alternateTitle ?? null,
      })),
      arrangements,
    )
    indexRev = rev
    return index.value
  }
}

/**
 * Gives every card not yet checked against the current index its default choice (B2 PLAN.md §13
 * D2): an identical chart is skipped. A choice the musician made stays. True when a choice the
 * musician had already seen moved, so Import stops and shows it first.
 */
function applyDefaults(): boolean {
  let moved = false
  candidates.forEach((candidate, position) => {
    const dup = duplicates.value[position]
    const last = checked.get(candidate.key)
    if (dup === undefined || last?.rev === indexRev) return
    const next = defaultChoice(dup)
    if (last === undefined || last.choice === candidate.choice) {
      if (last !== undefined && candidate.choice !== next) moved = true
      candidate.choice = next
    }
    checked.set(candidate.key, { rev: indexRev, choice: next })
  })
  return moved
}

/** Brings the cards up to date with the songbook after a write; a failed read waits for Import. */
async function refreshAfterWrite(): Promise<void> {
  songbookRev++
  try {
    await ensureIndex()
    applyDefaults()
  } catch {
    // Import reads again before it writes, and says so if it still can't.
  }
}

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

/** Adds review cards; false when the library couldn't be read, so nothing was added. */
async function addTexts(
  entries: { name: string | null; extension: Candidate['extension']; text: string }[],
): Promise<boolean> {
  if (entries.length === 0) return true
  if (!(await indexed())) return false
  for (const entry of entries) {
    const candidate = candidateFrom(`c${++counter}`, entry.name, entry.extension, entry.text)
    candidates.push(candidate)
  }
  applyDefaults()
  // A failure line no longer applies once new cards are added; a summary of what was added stays,
  // so focus on it is never dropped to the page.
  if (outcome.value.kind === 'failed') outcome.value = { kind: 'idle' }
  return true
}

async function onFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  const results = await readFiles(files)
  rejected.value = results.filter((result) => result.kind === 'rejected')
  await addTexts(
    results.flatMap((result) =>
      result.kind === 'text'
        ? [{ name: result.name, extension: result.extension, text: result.text }]
        : [],
    ),
  )
}

async function onPaste(): Promise<void> {
  const text = decodeText(new TextEncoder().encode(pasted.value))
  if (text === null || isEmptyChart(text)) return
  if (!fitsLimits(text)) {
    rejected.value = [{ kind: 'rejected', name: t('import.pastedName'), reason: 'tooLarge' }]
    return
  }
  // The pasted text stays in the box unless its card was added.
  if (await addTexts([{ name: null, extension: null, text }])) pasted.value = ''
}

const items = computed(() =>
  candidates
    .map((candidate, position) => {
      const entry = described.value[position]
      return entry === undefined
        ? null
        : importItem(candidate, entry, {
            original: t('name.original'),
            imported: t('name.imported'),
          })
    })
    .filter((item) => item !== null),
)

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
  if (candidate !== undefined) Object.assign(candidate, patch)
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
  if (blocked.value || items.value.length === 0) return
  // Every card is checked against the songbook as it is now before anything is written; if that
  // moves a choice, the musician sees it first (IMP-03).
  if (!(await indexed()) || applyDefaults()) return
  if (items.value.length === 0) return
  const deps = owner.deps()
  if (deps === null) {
    outcome.value = { kind: 'failed', reason: 'other' }
    return
  }
  // A failed check or import from before this one no longer describes anything on screen.
  outcome.value = { kind: 'idle' }
  readFailed.value = false
  const submitted = new Set(candidates.map((candidate) => candidate.key))
  const result = await importBatch(deps, items.value, drafts.value)
  if (result.kind === 'ok') {
    // The Import button goes with the cards; if it had focus, the summary of what was added
    // takes it, so focus never drops to the page (A5).
    const hadFocus = document.activeElement === importButton.value?.$el
    outcome.value = { kind: 'done', ids: result.value }
    // Only the cards this import took; anything else stays for review.
    const kept = candidates.filter((candidate) => !submitted.has(candidate.key))
    candidates.splice(0, candidates.length, ...kept)
    if (hadFocus) {
      await nextTick()
      doneSummary.value?.focus()
    }
    // A card read while this import ran was checked against the songbook before it: check again,
    // still frozen, so a chart identical to one just imported is marked and skipped.
    await refreshAfterWrite()
  } else {
    outcome.value = {
      kind: 'failed',
      reason: result.kind === 'changed' || result.kind === 'storage-full' ? result.kind : 'other',
    }
    // Something changed elsewhere: read the library again so the cards show what's there now.
    // If that read fails, the cards and the changed line stay; Import reads again.
    if (result.kind === 'changed') await refreshAfterWrite()
  }
}

const titleOf = (songId: string) => library.songsById.get(songId)?.title ?? ''

const rejectedLines = computed(() =>
  rejected.value.map((entry) =>
    entry.reason === 'tooMany'
      ? format(REJECT_KEYS[entry.reason], { name: entry.name, max: MAX_IMPORT_FILES })
      : format(REJECT_KEYS[entry.reason], { name: entry.name }),
  ),
)
const doneLine = computed(() =>
  outcome.value.kind !== 'done'
    ? null
    : outcome.value.ids.length === 1
      ? t('import.done.one')
      : format('import.done.other', { count: outcome.value.ids.length }),
)
const failureLine = computed(() => {
  if (readFailed.value) return t('import.readFailed')
  if (outcome.value.kind !== 'failed') return null
  return outcome.value.reason === 'changed'
    ? t('import.changed')
    : outcome.value.reason === 'storage-full'
      ? t('import.storageFull')
      : t('import.failed')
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
              type="file"
              multiple
              data-testid="import-files"
              accept=".chordpro,.cho,.chopro,.crd,.txt,.onsong,text/plain"
              class="min-h-11 w-full rounded-md border border-input bg-background text-base file:mr-3 file:min-h-11 file:border-0 file:border-r file:border-input file:bg-secondary file:px-4 file:font-medium file:text-secondary-foreground"
              @change="onFiles"
            />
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
              <Button variant="outline" :disabled="pasted.trim() === ''" @click="onPaste">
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
                <li v-for="(line, position) in rejectedLines" :key="position">{{ line }}</li>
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
        <Button
          v-if="candidates.length > 0"
          ref="importButton"
          class="self-start"
          data-testid="import-commit"
          :disabled="items.length === 0 || blocked"
          :aria-disabled="importing ? 'true' : undefined"
          :aria-busy="importing ? 'true' : undefined"
          @click="commit"
        >
          <Spinner v-if="importing" />
          {{ importLabel }}
        </Button>
      </div>
    </LibraryGate>
  </section>
</template>
