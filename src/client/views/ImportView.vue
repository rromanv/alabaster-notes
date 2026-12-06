<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef } from 'vue'
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import ImportCard from '@/components/library/ImportCard.vue'
import { Button } from '@/components/ui/button'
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
  | { kind: 'importing' }
  | { kind: 'done'; ids: string[] }
  | { kind: 'failed'; reason: 'changed' | 'storage-full' | 'other' }
const outcome = ref<Outcome>({ kind: 'idle' })
/** The songbook couldn't be read to review new charts; a storage error says so when it was one. */
const readFailed = ref(false)

async function ensureIndex(): Promise<DuplicateIndex> {
  if (index.value !== null) return index.value
  const songs = library.lists?.songs ?? []
  const arrangements = await library.arrangementsOf(songs.map((song) => song.id))
  index.value = duplicateIndex(
    songs.map((song) => ({
      id: song.id,
      title: song.title,
      alternateTitle: song.alternateTitle ?? null,
    })),
    arrangements,
  )
  return index.value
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
  // Defaults (B2 PLAN.md §13 D2), set once per new card.
  candidates.forEach((candidate, position) => {
    if (position < candidates.length - entries.length) return
    const dup = duplicates.value[position]
    if (dup !== undefined) candidate.choice = defaultChoice(dup)
  })
  outcome.value = { kind: 'idle' }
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

async function commit(): Promise<void> {
  for (const card of cards.values()) card.flush()
  await nextTick()
  if (blocked.value || items.value.length === 0) return
  const deps = owner.deps()
  if (deps === null) {
    outcome.value = { kind: 'failed', reason: 'other' }
    return
  }
  outcome.value = { kind: 'importing' }
  const result = await importBatch(deps, items.value, drafts.value)
  if (result.kind === 'ok') {
    outcome.value = { kind: 'done', ids: result.value }
    candidates.splice(0, candidates.length)
    index.value = null
  } else {
    outcome.value = {
      kind: 'failed',
      reason: result.kind === 'changed' || result.kind === 'storage-full' ? result.kind : 'other',
    }
    // Something changed elsewhere: read the library again so the cards show what's there now.
    // If that read fails, the cards and the changed line stay; the next review reads again.
    if (result.kind === 'changed') {
      index.value = null
      await indexed()
    }
  }
}

const titleOf = (songId: string) => library.songsById.get(songId)?.title ?? ''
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
      <div class="flex flex-col gap-6" data-testid="import-view">
        <p>{{ t('import.intro') }}</p>
        <label class="flex flex-col gap-2">
          <span class="text-sm font-medium">{{ t('import.filesLabel') }}</span>
          <input
            type="file"
            multiple
            data-testid="import-files"
            accept=".chordpro,.cho,.chopro,.crd,.txt,.onsong,text/plain"
            class="min-h-11"
            @change="onFiles"
          />
        </label>
        <div class="flex flex-col gap-2">
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('import.pasteLabel') }}</span>
            <textarea
              v-model="pasted"
              rows="6"
              data-testid="import-paste"
              class="rounded-md border bg-background p-3 font-mono text-sm"
            />
          </label>
          <Button
            variant="outline"
            class="self-start"
            :disabled="pasted.trim() === ''"
            @click="onPaste"
          >
            {{ t('action.reviewPaste') }}
          </Button>
        </div>

        <p v-if="readFailed" role="alert">{{ t('import.readFailed') }}</p>

        <section v-if="rejected.length > 0" aria-labelledby="rejected-heading">
          <h2 id="rejected-heading" class="font-semibold">{{ t('import.rejected') }}</h2>
          <ul class="list-disc pl-5" data-testid="import-rejected">
            <li v-for="(entry, position) in rejected" :key="position">
              {{
                entry.reason === 'tooMany'
                  ? format(REJECT_KEYS[entry.reason], { name: entry.name, max: MAX_IMPORT_FILES })
                  : format(REJECT_KEYS[entry.reason], { name: entry.name })
              }}
            </li>
          </ul>
        </section>

        <div
          v-if="outcome.kind === 'done'"
          role="status"
          data-testid="import-done"
          class="flex flex-col gap-2"
        >
          <p>
            {{
              outcome.ids.length === 1
                ? t('import.done.one')
                : format('import.done.other', { count: outcome.ids.length })
            }}
          </p>
          <ul class="list-disc pl-5">
            <li v-for="id in [...new Set(outcome.ids)]" :key="id">
              <RouterLink :to="{ name: 'song', params: { songId: id } }" class="underline">{{
                titleOf(id)
              }}</RouterLink>
            </li>
          </ul>
        </div>

        <template v-if="candidates.length > 0">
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
          />
          <label class="flex min-h-11 items-center gap-2">
            <input v-model="drafts" type="checkbox" class="size-5" />
            {{ t('import.drafts') }}
          </label>
          <p v-if="outcome.kind === 'failed'" role="alert">
            {{
              outcome.reason === 'changed'
                ? t('import.changed')
                : outcome.reason === 'storage-full'
                  ? t('form.storageFull')
                  : t('import.failed')
            }}
          </p>
          <p v-if="items.length === 0" role="status">{{ t('import.nothingChosen') }}</p>
          <p v-else-if="blocked" role="status" data-testid="import-blocked">
            {{ t('import.fixFirst') }}
          </p>
          <Button
            class="self-start"
            data-testid="import-commit"
            :disabled="items.length === 0 || blocked || outcome.kind === 'importing'"
            @click="commit"
          >
            {{ importLabel }}
          </Button>
        </template>
      </div>
    </LibraryGate>
  </section>
</template>
