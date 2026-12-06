<script setup lang="ts">
import { X } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, reactive, ref, toRaw, watch } from 'vue'
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { format, t, type CopyKey } from '@/copy/en'
import { createSong, updateSong } from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import type { WriteFailure } from '@/db/library/writes'
import { failureKey } from '@/library/messages'
import { useSongDetail } from '@/library/use-song'
import { isWritableValue, readHeader, updateDirectives, type DirectiveChange } from '@/music/light'
import { useOwnerSession } from '@/library/use-owner'
import { useReadinessStore } from '@/stores/readiness'

/**
 * New song and Edit details (B2 PLAN.md §6.3, §17 AM6, AM10). Only fields the musician changed
 * are checked and saved: a chart's own `{tempo: 72 bpm}` stays as it is unless edited. Chart
 * details belong to the chosen arrangement and are written into its ChordPro (§3.2).
 */
const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const readiness = useReadinessStore()

const isNew = computed(() => route.name === 'song-new')
const songId = computed(() => String(route.params.songId ?? ''))
const detail = useSongDetail(songId)

const KEYS = [
  'C',
  'Db',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
  'Cm',
  'C#m',
  'Dm',
  'Ebm',
  'Em',
  'Fm',
  'F#m',
  'Gm',
  'G#m',
  'Am',
  'Bbm',
  'Bm',
]
const MAX_NOTES = 5_000
const MAX_CREDIT = 300
const MAX_COPYRIGHT = 500

interface FormState {
  title: string
  alternateTitle: string
  language: string
  notes: string
  sourceReference: string
  draft: boolean
  tags: string[]
  newTags: string
  artists: string[]
  composers: string[]
  key: string
  tempo: string
  time: string
  copyright: string
}

type SongField = Exclude<keyof FormState, 'newTags'>

function empty(): FormState {
  return {
    title: '',
    alternateTitle: '',
    language: '',
    notes: '',
    sourceReference: '',
    draft: route.query.draft === '1',
    tags: [],
    newTags: '',
    artists: [],
    composers: [],
    key: '',
    tempo: '',
    time: '',
    copyright: '',
  }
}

const form = reactive<FormState>(empty())
/** What the form started from; changes are measured against it. */
const initial = ref<FormState>(empty())
const tokens = ref<{ song: number; arrangement: number | null; arrangementId: string | null }>({
  song: 0,
  arrangement: null,
  arrangementId: null,
})
const loaded = ref(false)
/** The chart as it was when the form loaded, so Export a Copy works even after a deletion. */
const loadedChart = ref('')

// Once loaded, the form belongs to the chart it loaded: if that chart goes, the form never moves
// its edits onto another one (LIB-05, §17 AM10).
const arrangement = computed(() => {
  const list = detail.value?.arrangements ?? []
  const bound = tokens.value.arrangementId
  if (loaded.value && bound !== null) return list.find((entry) => entry.id === bound) ?? null
  return list.find((entry) => entry.id === route.query.arrangement) ?? list[0] ?? null
})

function fromLibrary(): FormState {
  const song = detail.value?.song
  if (song === null || song === undefined) return empty()
  const header = arrangement.value === null ? null : readHeader(arrangement.value.source)
  return {
    title: song.title,
    alternateTitle: song.alternateTitle ?? '',
    language: song.language ?? '',
    notes: song.notes ?? '',
    sourceReference: song.sourceReference ?? '',
    draft: song.isDraft === 1,
    tags: (detail.value?.tags ?? []).map((tag) => tag.label),
    newTags: '',
    artists: [...(header?.artists ?? [])],
    composers: [...(header?.composers ?? [])],
    key: header?.key ?? '',
    tempo: header?.tempo ?? '',
    time: header?.time ?? '',
    copyright: header?.copyright ?? '',
  }
}

/** A plain copy: the form is a reactive proxy, which structuredClone can't copy. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(toRaw(value))) as T
}

function adopt(state: FormState): void {
  Object.assign(form, plain(state))
  initial.value = plain(state)
}

function takeTokens(): void {
  const song = detail.value?.song
  tokens.value = {
    song: song === null || song === undefined ? 0 : localRevOf(song),
    arrangement: arrangement.value === null ? null : localRevOf(arrangement.value),
    arrangementId: arrangement.value?.id ?? null,
  }
}

// Load once; later live updates never overwrite what the musician is typing.
watch(
  [isNew, detail],
  () => {
    if (loaded.value) return
    if (isNew.value) {
      adopt(empty())
      loaded.value = true
    } else if (detail.value !== undefined && detail.value.song !== null) {
      adopt(fromLibrary())
      takeTokens()
      loadedChart.value = arrangement.value?.source ?? ''
      loaded.value = true
    }
  },
  { immediate: true },
)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const FIELDS: SongField[] = [
  'title',
  'alternateTitle',
  'language',
  'notes',
  'sourceReference',
  'draft',
  'tags',
  'artists',
  'composers',
  'key',
  'tempo',
  'time',
  'copyright',
]
const changed = computed(() => FIELDS.filter((field) => !same(form[field], initial.value[field])))
const dirty = computed(() => changed.value.length > 0 || form.newTags.trim() !== '')

const languageOptions = computed(() => {
  const options = [
    { value: '', label: t('form.languageNone') },
    { value: 'en', label: t('form.languageEnglish') },
    { value: 'es', label: t('form.languageSpanish') },
  ]
  const current = initial.value.language
  if (current !== '' && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: current })
  }
  return options
})
const keyOptions = computed(() => {
  const current = initial.value.key
  return current !== '' && !KEYS.includes(current) ? [current, ...KEYS] : KEYS
})

// Validation ---------------------------------------------------------------------------------

const errors = computed<Partial<Record<SongField, CopyKey>>>(() => {
  const out: Partial<Record<SongField, CopyKey>> = {}
  const touched = new Set(changed.value)
  if (form.title.trim() === '') out.title = 'form.error.title'
  else if (form.title.trim().length > 300) out.title = 'form.error.tooLong'
  else if (touched.has('title') && !isWritableValue(form.title)) out.title = 'form.error.braces'
  if (form.alternateTitle.trim().length > 300) out.alternateTitle = 'form.error.tooLong'
  if (touched.has('notes') && form.notes.length > MAX_NOTES) out.notes = 'form.error.tooLong'
  if (form.sourceReference.trim().length > 500) out.sourceReference = 'form.error.tooLong'
  if (form.newTags.split(',').some((label) => label.trim().length > 60))
    out.tags = 'form.error.tooLong'
  // Credit limits apply to what the musician changed, so an imported chart with a long credit
  // still saves after an unrelated edit (MR F2, OD5).
  for (const field of ['artists', 'composers'] as const) {
    if (touched.has(field) && form[field].some((value) => value.trim().length > MAX_CREDIT)) {
      out[field] = 'form.error.tooLong'
    } else if (touched.has(field) && form[field].some((value) => !isWritableValue(value))) {
      out[field] = 'form.error.braces'
    }
  }
  if (touched.has('copyright') && form.copyright.trim().length > MAX_COPYRIGHT) {
    out.copyright = 'form.error.tooLong'
  }
  for (const field of ['time', 'copyright', 'tempo'] as const) {
    if (touched.has(field) && out[field] === undefined && !isWritableValue(form[field])) {
      out[field] = 'form.error.braces'
    }
  }
  if (touched.has('tempo') && form.tempo.trim() !== '') {
    const bpm = Number(form.tempo.trim())
    if (!/^\d{1,3}$/.test(form.tempo.trim()) || bpm < 1 || bpm > 400) out.tempo = 'form.error.tempo'
  }
  if (
    touched.has('time') &&
    form.time.trim() !== '' &&
    !/^\d{1,2}\/\d{1,2}$/.test(form.time.trim())
  ) {
    out.time = 'form.error.time'
  }
  return out
})

// Saving -----------------------------------------------------------------------------------------

type Status =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'failed'; reason: WriteFailure }

const status = ref<Status>({ kind: 'idle' })
const bothChanged = ref<string[]>([])
let leaving = false

const text = (value: string) => (value.trim() === '' ? null : value.trim())

function listChanges(
  field: 'artist' | 'composer',
  before: string[],
  after: string[],
): DirectiveChange[] {
  const changes: DirectiveChange[] = []
  const cleaned = after.map((value) => value.trim()).filter((value) => value !== '')
  const common = Math.min(before.length, cleaned.length)
  for (let index = 0; index < common; index += 1) {
    if (before[index] !== cleaned[index]) {
      changes.push({ field, op: { setAt: index, value: cleaned[index] ?? '' } })
    }
  }
  for (const value of cleaned.slice(common)) changes.push({ field, op: { add: value } })
  for (let index = before.length - 1; index >= common; index -= 1) {
    changes.push({ field, op: { removeAt: index } })
  }
  return changes
}

/** The directive edits for the chart details the musician changed. */
function chartChanges(): DirectiveChange[] {
  const touched = new Set(changed.value)
  const changes: DirectiveChange[] = []
  if (touched.has('title')) changes.push({ field: 'title', op: { set: form.title.trim() } })
  if (touched.has('language')) changes.push({ field: 'language', op: { set: text(form.language) } })
  if (touched.has('artists'))
    changes.push(...listChanges('artist', initial.value.artists, form.artists))
  if (touched.has('composers'))
    changes.push(...listChanges('composer', initial.value.composers, form.composers))
  for (const field of ['key', 'tempo', 'time', 'copyright'] as const) {
    if (touched.has(field)) changes.push({ field, op: { set: text(form[field]) } })
  }
  return changes
}

function newTagLabels(): string[] {
  return form.newTags
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label !== '' && label.length <= 60)
}

async function save(): Promise<void> {
  // Enter submits the form even when Save is disabled.
  if (deleted.value) return
  if (Object.keys(errors.value).length > 0) {
    document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    return
  }
  const deps = owner.deps()
  if (deps === null) {
    status.value = { kind: 'failed', reason: 'stale' }
    return
  }
  status.value = { kind: 'saving' }
  const touched = new Set(changed.value)
  const fields = {
    title: form.title.trim(),
    alternateTitle: text(form.alternateTitle),
    language: text(form.language),
    notes: form.notes.trim() === '' ? null : form.notes,
    sourceReference: text(form.sourceReference),
  }
  let result
  if (isNew.value) {
    const built = updateDirectives('', chartChanges())
    if (!built.ok) {
      status.value = { kind: 'failed', reason: 'invalid' }
      return
    }
    result = await createSong(deps, {
      fields,
      draft: form.draft,
      tags: [...form.tags, ...newTagLabels()],
      arrangementName: t('name.original'),
      source: built.source,
    })
  } else {
    const patch: Record<string, unknown> = {}
    for (const key of [
      'title',
      'alternateTitle',
      'language',
      'notes',
      'sourceReference',
    ] as const) {
      if (touched.has(key)) patch[key] = fields[key]
    }
    if (touched.has('draft')) patch.isDraft = form.draft
    const changes = chartChanges()
    // A song with no chart gets one only when a chart detail changed, not for a title or language
    // edit alone (B2 PLAN.md §3.2).
    const chartFieldChanged = (
      ['artists', 'composers', 'key', 'tempo', 'time', 'copyright'] as const
    ).some((field) => touched.has(field))
    let chart:
      | { kind: 'first'; name: string; source: string }
      | { kind: 'arrangement'; id: string; rev: number; changes: DirectiveChange[] }
      | undefined
    if (changes.length > 0 && tokens.value.arrangementId !== null) {
      chart = {
        kind: 'arrangement',
        id: tokens.value.arrangementId,
        rev: tokens.value.arrangement ?? 0,
        changes,
      }
    } else if (changes.length > 0 && chartFieldChanged) {
      // The song's first chart. If it can't be written, nothing is saved and nothing is called
      // saved: the musician's chart details would otherwise be dropped (MR F1, SYN-01).
      const built = updateDirectives('', changes)
      if (!built.ok) {
        status.value = { kind: 'failed', reason: 'invalid' }
        return
      }
      chart = { kind: 'first', name: t('name.original'), source: built.source }
    }
    const removed = initial.value.tags.filter((label) => !form.tags.includes(label))
    const removeTagIds = (detail.value?.tags ?? [])
      .filter((tag) => removed.includes(tag.label))
      .map((tag) => tag.id)
    const added = [
      ...form.tags.filter((label) => !initial.value.tags.includes(label)),
      ...newTagLabels(),
    ]
    result = await updateSong(deps, {
      songId: songId.value,
      songRev: tokens.value.song,
      patch,
      ...(chart === undefined ? {} : { chart }),
      ...(added.length > 0 ? { addTags: added } : {}),
      ...(removeTagIds.length > 0 ? { removeTagIds } : {}),
    })
  }
  if (result.kind !== 'ok') {
    status.value = { kind: 'failed', reason: result.kind }
    return
  }
  status.value = { kind: 'saved' }
  leaving = true
  const target = isNew.value && typeof result.value === 'string' ? result.value : songId.value
  void router.push({ name: 'song', params: { songId: target } })
}

/** Load Latest: keep what the musician changed, refresh the rest, flag fields changed in both. */
function loadLatest(): void {
  if (deleted.value) return
  const latest = fromLibrary()
  const mine = new Set(changed.value)
  const conflicts: string[] = []
  const next = plain(latest)
  const current = plain(form)
  for (const field of FIELDS) {
    if (!mine.has(field)) continue
    ;(next as unknown as Record<string, unknown>)[field] = current[field]
    if (!same(latest[field], initial.value[field])) conflicts.push(labelOf(field))
  }
  next.newTags = form.newTags
  initial.value = plain(latest)
  Object.assign(form, next)
  takeTokens()
  // Export a Copy keeps using the chart this form now edits, even if it's deleted later.
  loadedChart.value = arrangement.value?.source ?? loadedChart.value
  bothChanged.value = conflicts
  status.value = { kind: 'idle' }
}

function labelOf(field: SongField): string {
  const keys: Record<SongField, CopyKey> = {
    title: 'form.title',
    alternateTitle: 'form.alternateTitle',
    language: 'form.language',
    notes: 'form.notes',
    sourceReference: 'form.sourceReference',
    draft: 'form.draft',
    tags: 'form.tags',
    artists: 'form.artist',
    composers: 'form.composer',
    key: 'form.key',
    tempo: 'form.tempo',
    time: 'form.time',
    copyright: 'form.copyright',
  }
  return t(keys[field])
}

async function exportCopy(): Promise<void> {
  const [{ unsavedCopy }, { textFile, saveFile }, { sanitizeFilename }] = await Promise.all([
    import('@/export/unsaved'),
    import('@/export/download'),
    import('@/export/filename'),
  ])
  const fields = FIELDS.filter(
    (field) => !['artists', 'composers', 'tags', 'draft'].includes(field),
  ).map((field) => ({ label: labelOf(field), value: String(form[field]) }))
  fields.push({ label: labelOf('artists'), value: form.artists.join(', ') })
  fields.push({ label: labelOf('composers'), value: form.composers.join(', ') })
  fields.push({ label: labelOf('tags'), value: [...form.tags, ...newTagLabels()].join(', ') })
  if (form.draft) fields.push({ label: labelOf('draft'), value: t('song.draft') })
  // The chart with the form's chart changes applied, or as it was if that can't be done (AM6).
  const base = arrangement.value?.source ?? loadedChart.value
  const applied = updateDirectives(base, chartChanges())
  const chart = applied.ok ? applied.source : base
  const name = sanitizeFilename(
    form.title.trim() === '' ? t('name.untitled') : form.title,
    t('name.untitled'),
  )
  saveFile(
    textFile(
      `${name}.txt`,
      unsavedCopy(fields, chart === '' ? null : { heading: t('form.unsavedHeading'), text: chart }),
    ),
  )
}

// Leaving ------------------------------------------------------------------------------------------

const leaveOpen = ref(false)
let pendingLeave: (() => void) | null = null
onBeforeRouteLeave((to) => {
  if (leaving || !dirty.value) return true
  pendingLeave = () => {
    leaving = true
    void router.push(to)
  }
  leaveOpen.value = true
  return false
})
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!leaving && dirty.value) event.preventDefault()
}
onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
})

function removeTag(label: string): void {
  form.tags = form.tags.filter((tag) => tag !== label)
}
function removeEntry(field: 'artists' | 'composers', index: number): void {
  form[field] = form[field].filter((_value, position) => position !== index)
}

const heading = computed(() =>
  isNew.value ? (form.draft ? t('form.newDraftTitle') : t('form.newTitle')) : t('form.editTitle'),
)
const chartHeading = computed(() =>
  arrangement.value === null
    ? t('form.chartGroupNew')
    : format('form.chartGroup', { name: arrangement.value.name }),
)
/** Never loaded: there is no such song (a stale or mistyped link). */
const notFound = computed(
  () => !isNew.value && !loaded.value && detail.value !== undefined && detail.value.song === null,
)
/** Deleted in another window while open: the form and its edits stay, with Export a Copy. */
const songDeleted = computed(
  () => !isNew.value && loaded.value && detail.value !== undefined && detail.value.song === null,
)
/** The chart this form loaded was deleted in another window; the song is still there. */
const chartDeleted = computed(
  () =>
    !isNew.value &&
    loaded.value &&
    !songDeleted.value &&
    tokens.value.arrangementId !== null &&
    arrangement.value === null,
)
const deleted = computed(() => songDeleted.value || chartDeleted.value)
const inputClass = 'min-h-11 rounded-md border bg-background px-3'
</script>

<template>
  <section aria-labelledby="form-heading" class="mx-auto max-w-3xl">
    <LibraryGate>
      <div v-if="notFound" class="flex flex-col gap-4">
        <h1 id="form-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
          {{ t('song.notFound') }}
        </h1>
        <RouterLink :to="{ name: 'library' }" :class="buttonVariants({ variant: 'outline' })">
          {{ t('song.backToLibrary') }}
        </RouterLink>
      </div>
      <form
        v-else-if="loaded"
        class="flex flex-col gap-6"
        novalidate
        data-testid="song-form"
        @submit.prevent="save"
      >
        <h1 id="form-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
          {{ heading }}
        </h1>

        <fieldset class="flex flex-col gap-4">
          <legend class="text-lg font-semibold">{{ t('form.songGroup') }}</legend>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.title') }}</span>
            <input
              v-model="form.title"
              name="title"
              :class="inputClass"
              :aria-invalid="errors.title !== undefined"
              aria-describedby="title-error"
            />
            <span v-if="errors.title" id="title-error" class="text-sm text-destructive">{{
              t(errors.title)
            }}</span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.alternateTitle') }}</span>
            <input
              v-model="form.alternateTitle"
              name="alternateTitle"
              :class="inputClass"
              :aria-invalid="errors.alternateTitle !== undefined"
            />
            <span v-if="errors.alternateTitle" class="text-sm text-destructive">{{
              t(errors.alternateTitle)
            }}</span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.language') }}</span>
            <select v-model="form.language" name="language" :class="inputClass">
              <option v-for="option in languageOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <div class="flex flex-col gap-2">
            <span id="tags-label" class="text-sm font-medium">{{ t('form.tags') }}</span>
            <div v-if="form.tags.length > 0" class="flex flex-wrap gap-2">
              <Button
                v-for="tag in form.tags"
                :key="tag"
                type="button"
                variant="outline"
                :aria-label="format('form.removeTag', { tag })"
                @click="removeTag(tag)"
              >
                {{ tag }} <X aria-hidden="true" />
              </Button>
            </div>
            <input
              v-model="form.newTags"
              name="newTags"
              :class="inputClass"
              :aria-invalid="errors.tags !== undefined"
              aria-labelledby="tags-label"
              aria-describedby="tags-hint"
            />
            <span id="tags-hint" class="text-sm text-muted-foreground">{{
              t('form.tagsHint')
            }}</span>
            <span v-if="errors.tags" class="text-sm text-destructive">{{ t(errors.tags) }}</span>
          </div>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.notes') }}</span>
            <textarea
              v-model="form.notes"
              name="notes"
              rows="4"
              class="rounded-md border bg-background p-3"
              :aria-invalid="errors.notes !== undefined"
            />
            <span v-if="errors.notes" class="text-sm text-destructive">{{ t(errors.notes) }}</span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.sourceReference') }}</span>
            <input
              v-model="form.sourceReference"
              name="sourceReference"
              :class="inputClass"
              :aria-invalid="errors.sourceReference !== undefined"
            />
            <span v-if="errors.sourceReference" class="text-sm text-destructive">{{
              t(errors.sourceReference)
            }}</span>
          </label>
          <label class="flex min-h-11 items-center gap-2">
            <input v-model="form.draft" type="checkbox" name="draft" class="size-5" />
            <span>{{ t('form.draft') }}</span>
          </label>
        </fieldset>

        <fieldset class="flex flex-col gap-4">
          <legend class="text-lg font-semibold">{{ chartHeading }}</legend>
          <div
            v-for="field in ['artists', 'composers'] as const"
            :key="field"
            class="flex flex-col gap-2"
          >
            <span class="text-sm font-medium">{{ labelOf(field) }}</span>
            <div v-for="(_value, index) in form[field]" :key="index" class="flex gap-2">
              <input
                v-model="form[field][index]"
                :name="`${field}.${index}`"
                :class="`${inputClass} flex-1`"
                :aria-label="labelOf(field)"
                :aria-invalid="errors[field] !== undefined"
              />
              <Button
                type="button"
                variant="outline"
                :aria-label="format('form.removeEntry', { value: form[field][index] ?? '' })"
                @click="removeEntry(field, index)"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            <span v-if="errors[field]" class="text-sm text-destructive">{{
              t(errors[field])
            }}</span>
            <Button
              type="button"
              variant="outline"
              class="self-start"
              @click="form[field].push('')"
            >
              {{ field === 'artists' ? t('form.addArtist') : t('form.addComposer') }}
            </Button>
          </div>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.key') }}</span>
            <select v-model="form.key" name="key" :class="inputClass">
              <option value="">{{ t('form.keyNone') }}</option>
              <option v-for="key in keyOptions" :key="key" :value="key">{{ key }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.tempo') }}</span>
            <input
              v-model="form.tempo"
              name="tempo"
              inputmode="numeric"
              :class="inputClass"
              :aria-invalid="errors.tempo !== undefined"
            />
            <span v-if="errors.tempo" class="text-sm text-destructive">{{ t(errors.tempo) }}</span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.time') }}</span>
            <input
              v-model="form.time"
              name="time"
              :class="inputClass"
              :aria-invalid="errors.time !== undefined"
            />
            <span v-if="errors.time" class="text-sm text-destructive">{{ t(errors.time) }}</span>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('form.copyright') }}</span>
            <input
              v-model="form.copyright"
              name="copyright"
              :class="inputClass"
              :aria-invalid="errors.copyright !== undefined"
            />
            <span v-if="errors.copyright" class="text-sm text-destructive">{{
              t(errors.copyright)
            }}</span>
          </label>
        </fieldset>

        <div class="flex flex-col gap-3" data-testid="save-status" :data-state="status.kind">
          <div
            v-if="deleted"
            role="alert"
            class="flex flex-wrap items-center gap-2"
            data-testid="deleted-elsewhere"
          >
            <p>{{ chartDeleted ? t('form.chartDeletedElsewhere') : t('form.deletedElsewhere') }}</p>
            <Button type="button" variant="outline" @click="exportCopy">{{
              t('action.exportCopy')
            }}</Button>
          </div>
          <p v-if="status.kind === 'saving'" role="status">{{ t('save.saving') }}</p>
          <p v-else-if="status.kind === 'saved'" role="status">
            {{ readiness.online ? t('save.saved') : t('save.savedOnDevice') }}
          </p>
          <template v-else-if="status.kind === 'failed' && !deleted">
            <p role="alert">
              {{ t(failureKey(status.reason, 'form')) }}
            </p>
            <div class="flex flex-wrap gap-2">
              <Button
                v-if="status.reason === 'changed' && !deleted"
                type="button"
                @click="loadLatest"
                >{{ t('action.loadLatest') }}</Button
              >
              <Button v-else type="submit">{{ t('action.tryAgain') }}</Button>
              <Button type="button" variant="outline" @click="exportCopy">{{
                t('action.exportCopy')
              }}</Button>
            </div>
          </template>
          <div
            v-if="status.kind === 'idle' && dirty && !deleted"
            class="flex flex-wrap items-center gap-2"
          >
            <p data-testid="unsaved-line">{{ t('save.unsaved') }}</p>
            <Button type="button" variant="outline" @click="exportCopy">{{
              t('action.exportCopy')
            }}</Button>
          </div>
          <p v-if="bothChanged.length > 0" role="status">
            {{ format('form.bothChanged', { fields: bothChanged.join(', ') }) }}
          </p>
          <div class="flex flex-wrap gap-2">
            <Button type="submit" :disabled="status.kind === 'saving' || deleted">{{
              t('action.save')
            }}</Button>
            <RouterLink
              :to="isNew ? { name: 'library' } : { name: 'song', params: { songId } }"
              :class="buttonVariants({ variant: 'outline' })"
            >
              {{ t('action.cancel') }}
            </RouterLink>
          </div>
        </div>
      </form>
      <ConfirmDialog
        v-model:open="leaveOpen"
        :title="t('confirm.leave.title')"
        :body="t('confirm.leave.body')"
        :confirm="t('action.leave')"
        :cancel="t('action.keepEditing')"
        @confirm="pendingLeave?.()"
      />
    </LibraryGate>
  </section>
</template>
