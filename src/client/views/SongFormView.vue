<script setup lang="ts">
import { X } from '@lucide/vue'
import { useEventListener, useTitle } from '@vueuse/core'
import {
  computed,
  nextTick,
  onScopeDispose,
  reactive,
  ref,
  toRaw,
  useTemplateRef,
  watch,
} from 'vue'
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from 'vue-router'

import type { SongFormInput } from '@/backup/forms'
import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { documentTitle, documentTitleFor, format, t, type CopyKey } from '@/copy'
import { createSong, updateSong } from '@/db/library/operations'
import { canExportDraft } from '@/db/library/live'
import { bodyOf, localRevOf } from '@/db/library/records'
import type { WriteFailure } from '@/db/library/writes'
import { formOrigin } from '@/editor/form-origin'
import { registerDirtyForm } from '@/editor/unsaved'
import { failureKey } from '@/library/messages'
import { useSongDetail } from '@/library/use-song'
import { readHeader, updateDirectives, type DirectiveChange } from '@/music/light'
import { useOwnerSession } from '@/library/use-owner'
import { validateSongForm } from '@/library/song-form'
import { KEYS } from '@/library/key-options'
import { useRouteHeading } from '@/library/use-route-heading'
import { returnFromMissingSong } from '@/router'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS } from '../../shared/limits'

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

type FormState = SongFormInput['entered']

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
    duration: '',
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
const contributors = new Set<string>()
const loadedArrangements = new Set<string>()
const sources: SongFormInput['sources'] = []
let originCheck: ReturnType<typeof formOrigin> = null
let loadedSong = ''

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
    duration: header?.duration ?? '',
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
  const current = detail.value
  const song = current?.song
  const selected = arrangement.value
  if (originCheck && current && song) {
    const tags: SongFormInput['sources'][number]['tags'] = []
    for (const [index, tag] of current.tags.entries()) {
      const link = current.tagLinks?.[index]
      if (!link || link.tagId !== tag.id || link.songId !== song.id) {
        originCheck = null
        break
      }
      tags.push({
        id: tag.id,
        version: localRevOf(tag),
        label: tag.label,
        link: link.id,
        linkVersion: localRevOf(link),
      })
    }
    sources.push({
      id: song.id,
      version: localRevOf(song),
      body: bodyOf('song', song),
      tags,
      arrangement: selected
        ? {
            id: selected.id,
            version: localRevOf(selected),
            name: selected.name,
            text: selected.source,
            ...(selected.createdAt === undefined ? {} : { createdAt: selected.createdAt }),
          }
        : null,
    })
  }
  if (song) loadedSong = song.id
  if (arrangement.value) loadedArrangements.add(arrangement.value.id)
  for (const tag of detail.value?.tags ?? []) contributors.add(tag.id)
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
    originCheck = formOrigin(owner.deps())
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
  'duration',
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
  return current !== '' && !(KEYS as readonly string[]).includes(current)
    ? [current, ...KEYS]
    : [...KEYS]
})

// Validation ---------------------------------------------------------------------------------

const errors = computed<Partial<Record<SongField, CopyKey>>>(() =>
  validateSongForm(form, new Set(changed.value)),
)

/**
 * An error shows once the musician has changed a field and moved on, or tried to save (MR F10):
 * a new song's empty title isn't marked wrong before anything was typed.
 */
const attempted = ref(false)
const left = ref(new Set<SongField>())
function leave(field: SongField): void {
  // Typing a new tag changes `newTags`, which the tags field shows its error for.
  const typed = field === 'tags' && form.newTags.trim() !== ''
  if ((!changed.value.includes(field) && !typed) || left.value.has(field)) return
  left.value = new Set([...left.value, field])
}
function shownError(field: SongField): CopyKey | undefined {
  const error = errors.value[field]
  return error !== undefined && (attempted.value || left.value.has(field)) ? error : undefined
}
/** The ids a control's description and error use, only when they exist (MR F10). */
function describedBy(field: SongField, ...always: string[]): string | undefined {
  const ids = [...always, ...(shownError(field) === undefined ? [] : [`${field}-error`])]
  return ids.length === 0 ? undefined : ids.join(' ')
}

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
  for (const field of ['key', 'tempo', 'time', 'duration', 'copyright'] as const) {
    if (touched.has(field)) changes.push({ field, op: { set: text(form[field]) } })
  }
  return changes
}

function newTagLabels(): string[] {
  return form.newTags
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label !== '' && label.length <= LIMITS.tag)
}

const formElement = useTemplateRef<HTMLFormElement>('formElement')
const saveButton = useTemplateRef<{ $el: HTMLElement }>('saveButton')
/**
 * The fields are frozen while a save runs and after it, until the song screen opens, so nothing
 * typed meanwhile is left out of it or dropped by a navigation that's still loading (F11). If that
 * navigation never completes, the form stays saved and frozen; Cancel still leaves it.
 */
const frozen = computed(() => status.value.kind === 'saving' || status.value.kind === 'saved')
const isSaved = () => status.value.kind === 'saved'

/**
 * Freezing a field takes focus from it, so focus waits on the busy Save button instead; the
 * returned function puts it back if the save doesn't leave the form.
 */
function holdFocus(): () => void {
  const active = document.activeElement
  const frozen =
    active instanceof HTMLElement &&
    active.closest('fieldset') !== null &&
    formElement.value?.contains(active) === true
  if (!frozen) return () => {}
  saveButton.value?.$el.focus()
  return () => {
    if (active.isConnected && document.activeElement === saveButton.value?.$el) active.focus()
  }
}

async function save(): Promise<void> {
  // Enter submits the form even while Save is busy or unavailable, so the guard lives here (A5).
  // A saved form is on its way to the song; another Enter then must not save it again.
  if (deleted.value || status.value.kind === 'saving' || status.value.kind === 'saved') return
  if (Object.keys(errors.value).length > 0) {
    attempted.value = true
    await nextTick()
    formElement.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    return
  }
  if (owner.deps() === null) {
    status.value = { kind: 'failed', reason: 'stale' }
    return
  }
  status.value = { kind: 'saving' }
  const giveBackFocus = holdFocus()
  try {
    await write()
  } finally {
    if (!isSaved()) {
      await nextTick()
      giveBackFocus()
    }
  }
}

async function write(): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    status.value = { kind: 'failed', reason: 'stale' }
    return
  }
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
      ['artists', 'composers', 'key', 'tempo', 'time', 'duration', 'copyright'] as const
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
  void router.replace({ name: 'song', params: { songId: target } })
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
    duration: 'form.duration',
    copyright: 'form.copyright',
  }
  return t(keys[field])
}

const exportError = ref(false)
let exportRun = 0
onScopeDispose(() => {
  exportRun++
})
async function exportCopy(): Promise<void> {
  const current = ++exportRun
  exportError.value = false
  const origin = owner.deps()
  const stamp = JSON.stringify(form)
  try {
    if (!origin || readiness.resuming) throw new Error('Export unavailable')
    await prepareCopy(async () => {
      for (const id of loadedArrangements.size ? loadedArrangements : [null]) {
        if (
          !(await canExportDraft(origin.access, origin.session, loadedSong, id, [...contributors]))
        )
          return false
      }
      return (
        current === exportRun &&
        !readiness.resuming &&
        owner.deps()?.session === origin.session &&
        loadedSong === songId.value &&
        stamp === JSON.stringify(form)
      )
    })
  } catch {
    if (current === exportRun) exportError.value = true
  }
}

async function prepareCopy(verify: () => Promise<boolean>): Promise<void> {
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
  const base = loadedChart.value
  const applied = updateDirectives(base, chartChanges())
  const chart = applied.ok ? applied.source : base
  const name = sanitizeFilename(
    form.title.trim() === '' ? t('name.untitled') : form.title,
    t('name.untitled'),
  )
  if (!(await verify())) throw new Error('Export changed')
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
    void router.replace(to)
  }
  leaveOpen.value = true
  return false
})
useEventListener(window, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (!leaving && dirty.value) event.preventDefault()
})
const unregisterDirtyForm = registerDirtyForm(
  () => !leaving && dirty.value,
  () => [
    form,
    initial.value,
    tokens.value,
    loadedChart.value,
    frozen.value,
    songId.value,
    isNew.value,
  ],
  () =>
    originCheck
      ? {
          owns: originCheck,
          read: () => {
            if (
              !loaded.value ||
              frozen.value ||
              (isNew.value ? sources.length !== 0 : !sources.length || songId.value !== loadedSong)
            )
              return null
            const latestChart = sources.findLast((source) => source.arrangement)?.arrangement
            if (loadedChart.value !== (latestChart?.text ?? '')) return null
            return { kind: 'song', sources, original: plain(initial.value), entered: plain(form) }
          },
        }
      : null,
)
onScopeDispose(unregisterDirtyForm)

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

const headingElement = useTemplateRef<HTMLElement>('headingElement')
useRouteHeading(headingElement)

// Editing names the song once it's read; never empty, and nothing read from the route (MR F27).
useTitle(
  computed(() => {
    if (isNew.value) return documentTitle('form.newTitle')
    // No such song: say so, as the song screen does; still reading: the plain Edit title.
    if (notFound.value) return documentTitle('song.notFound')
    const title = detail.value?.song?.title
    return title === undefined
      ? documentTitle('form.editTitle')
      : documentTitleFor(format('form.editTitleOf', { title }))
  }),
  { restoreOnUnmount: false },
)

const saveLine = computed(() => {
  if (status.value.kind === 'saving') return t('save.saving')
  if (status.value.kind === 'saved')
    return readiness.online ? t('save.saved') : t('save.savedOnDevice')
  if (bothChanged.value.length > 0) {
    return format('form.bothChanged', { fields: bothChanged.value.join(', ') })
  }
  return null
})
const failureLine = computed(() => {
  if (deleted.value) {
    return chartDeleted.value ? t('form.chartDeletedElsewhere') : t('form.deletedElsewhere')
  }
  return status.value.kind === 'failed' ? t(failureKey(status.value.reason, 'form')) : null
})
</script>

<template>
  <section :aria-labelledby="headingElement ? 'form-heading' : undefined" class="mx-auto max-w-3xl">
    <LibraryGate>
      <div v-if="notFound" class="flex flex-col gap-4">
        <h1
          id="form-heading"
          ref="headingElement"
          tabindex="-1"
          class="text-2xl font-semibold tracking-tight"
        >
          {{ t('song.notFound') }}
        </h1>
        <Button variant="outline" @click="returnFromMissingSong(router)">
          {{ t('song.backToLibrary') }}
        </Button>
      </div>
      <form
        v-else-if="loaded"
        ref="formElement"
        class="flex flex-col gap-10"
        novalidate
        data-testid="song-form"
        @submit.prevent="save"
      >
        <h1
          id="form-heading"
          ref="headingElement"
          tabindex="-1"
          class="text-2xl font-semibold tracking-tight"
        >
          {{ heading }}
        </h1>

        <FieldSet :disabled="frozen">
          <FieldLegend class="text-lg font-semibold">{{ t('form.songGroup') }}</FieldLegend>
          <FieldGroup class="gap-6">
            <Field :data-invalid="shownError('title') ? 'true' : undefined">
              <FieldLabel for="field-title">{{ t('form.title') }}</FieldLabel>
              <Input
                id="field-title"
                v-model="form.title"
                name="title"
                :aria-invalid="shownError('title') ? 'true' : undefined"
                :aria-describedby="describedBy('title')"
                @blur="leave('title')"
              />
              <FieldError v-if="shownError('title')" id="title-error">{{
                t(shownError('title') ?? 'form.error.title')
              }}</FieldError>
            </Field>
            <Field :data-invalid="shownError('alternateTitle') ? 'true' : undefined">
              <FieldLabel for="field-alternate-title">{{ t('form.alternateTitle') }}</FieldLabel>
              <Input
                id="field-alternate-title"
                v-model="form.alternateTitle"
                name="alternateTitle"
                :aria-invalid="shownError('alternateTitle') ? 'true' : undefined"
                :aria-describedby="describedBy('alternateTitle')"
                @blur="leave('alternateTitle')"
              />
              <FieldError v-if="shownError('alternateTitle')" id="alternateTitle-error">{{
                t(shownError('alternateTitle') ?? 'form.error.tooLong')
              }}</FieldError>
            </Field>
            <Field>
              <FieldLabel for="field-language">{{ t('form.language') }}</FieldLabel>
              <NativeSelect id="field-language" v-model="form.language" name="language">
                <option v-for="option in languageOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </NativeSelect>
            </Field>
            <Field :data-invalid="shownError('tags') ? 'true' : undefined">
              <FieldLabel for="field-tags">{{ t('form.tags') }}</FieldLabel>
              <div v-if="form.tags.length > 0" class="flex flex-wrap gap-2">
                <!-- A tag can be one 60-character word, so its chip wraps anywhere (WCAG 1.4.10). -->
                <Button
                  v-for="tag in form.tags"
                  :key="tag"
                  type="button"
                  variant="outline"
                  class="h-auto max-w-full shrink py-2 text-left wrap-anywhere whitespace-normal"
                  :aria-label="format('form.removeTag', { tag })"
                  @click="removeTag(tag)"
                >
                  {{ tag }} <X aria-hidden="true" />
                </Button>
              </div>
              <Input
                id="field-tags"
                v-model="form.newTags"
                name="newTags"
                :aria-invalid="shownError('tags') ? 'true' : undefined"
                :aria-describedby="describedBy('tags', 'tags-hint')"
                @blur="leave('tags')"
              />
              <FieldDescription id="tags-hint">{{ t('form.tagsHint') }}</FieldDescription>
              <FieldError v-if="shownError('tags')" id="tags-error">{{
                t(shownError('tags') ?? 'form.error.tooLong')
              }}</FieldError>
            </Field>
            <Field :data-invalid="shownError('notes') ? 'true' : undefined">
              <FieldLabel for="field-notes">{{ t('form.notes') }}</FieldLabel>
              <Textarea
                id="field-notes"
                v-model="form.notes"
                name="notes"
                rows="4"
                :aria-invalid="shownError('notes') ? 'true' : undefined"
                :aria-describedby="describedBy('notes')"
                @blur="leave('notes')"
              />
              <FieldError v-if="shownError('notes')" id="notes-error">{{
                t(shownError('notes') ?? 'form.error.tooLong')
              }}</FieldError>
            </Field>
            <Field :data-invalid="shownError('sourceReference') ? 'true' : undefined">
              <FieldLabel for="field-source">{{ t('form.sourceReference') }}</FieldLabel>
              <Input
                id="field-source"
                v-model="form.sourceReference"
                name="sourceReference"
                :aria-invalid="shownError('sourceReference') ? 'true' : undefined"
                :aria-describedby="describedBy('sourceReference')"
                @blur="leave('sourceReference')"
              />
              <FieldError v-if="shownError('sourceReference')" id="sourceReference-error">{{
                t(shownError('sourceReference') ?? 'form.error.tooLong')
              }}</FieldError>
            </Field>
            <Field orientation="horizontal">
              <label class="flex min-h-11 items-center gap-3">
                <Checkbox v-model="form.draft" name="draft" />
                <span>{{ t('form.draft') }}</span>
              </label>
            </Field>
          </FieldGroup>
        </FieldSet>

        <FieldSet :disabled="frozen">
          <FieldLegend class="text-lg font-semibold">{{ chartHeading }}</FieldLegend>
          <FieldGroup class="gap-6">
            <Field
              v-for="field in ['artists', 'composers'] as const"
              :key="field"
              :data-invalid="shownError(field) ? 'true' : undefined"
            >
              <span class="text-sm font-medium">{{ labelOf(field) }}</span>
              <div v-for="(value, index) in form[field]" :key="index" class="flex gap-2">
                <Input
                  v-model="form[field][index]"
                  :name="`${field}.${index}`"
                  class="flex-1"
                  :aria-label="
                    format(field === 'artists' ? 'form.artistN' : 'form.composerN', {
                      n: index + 1,
                    })
                  "
                  :aria-invalid="shownError(field) ? 'true' : undefined"
                  :aria-describedby="describedBy(field)"
                  @blur="leave(field)"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  :aria-label="
                    (value ?? '').trim() === ''
                      ? t(
                          field === 'artists'
                            ? 'form.removeEmptyArtist'
                            : 'form.removeEmptyComposer',
                        )
                      : format('form.removeEntry', { value: value ?? '' })
                  "
                  @click="removeEntry(field, index)"
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <FieldError v-if="shownError(field)" :id="`${field}-error`">{{
                t(shownError(field) ?? 'form.error.tooLong')
              }}</FieldError>
              <div>
                <Button type="button" variant="outline" @click="form[field].push('')">
                  {{ field === 'artists' ? t('form.addArtist') : t('form.addComposer') }}
                </Button>
              </div>
            </Field>
            <Field>
              <FieldLabel for="field-key">{{ t('form.key') }}</FieldLabel>
              <NativeSelect id="field-key" v-model="form.key" name="key">
                <option value="">{{ t('form.keyNone') }}</option>
                <option v-for="key in keyOptions" :key="key" :value="key">{{ key }}</option>
              </NativeSelect>
            </Field>
            <Field
              v-for="field in ['tempo', 'time', 'duration', 'copyright'] as const"
              :key="field"
              :data-invalid="shownError(field) ? 'true' : undefined"
            >
              <FieldLabel :for="`field-${field}`">{{ labelOf(field) }}</FieldLabel>
              <Input
                :id="`field-${field}`"
                v-model="form[field]"
                :name="field"
                :placeholder="field === 'duration' ? t('form.durationPlaceholder') : undefined"
                :inputmode="field === 'tempo' ? 'numeric' : undefined"
                :aria-invalid="shownError(field) ? 'true' : undefined"
                :aria-describedby="describedBy(field)"
                @blur="leave(field)"
              />
              <FieldError v-if="shownError(field)" :id="`${field}-error`">{{
                t(shownError(field) ?? 'form.error.tooLong')
              }}</FieldError>
            </Field>
          </FieldGroup>
        </FieldSet>

        <div class="flex flex-col gap-3" data-testid="save-status" :data-state="status.kind">
          <LiveRegion role="alert" :text="failureLine" data-testid="save-failure" />
          <LiveRegion role="alert" :text="exportError ? t('export.failed') : null" />
          <div v-if="deleted" class="flex flex-wrap gap-2" data-testid="deleted-elsewhere">
            <Button type="button" variant="outline" @click="exportCopy">{{
              t('action.exportCopy')
            }}</Button>
          </div>
          <div v-else-if="status.kind === 'failed'" class="flex flex-wrap gap-2">
            <Button v-if="status.reason === 'changed'" type="button" @click="loadLatest">{{
              t('action.loadLatest')
            }}</Button>
            <Button v-else type="submit">{{ t('action.tryAgain') }}</Button>
            <Button type="button" variant="outline" @click="exportCopy">{{
              t('action.exportCopy')
            }}</Button>
          </div>
          <div
            v-if="status.kind === 'idle' && dirty && !deleted"
            class="flex flex-wrap items-center gap-2"
          >
            <p data-testid="unsaved-line">{{ t('save.unsaved') }}</p>
            <Button type="button" variant="outline" @click="exportCopy">{{
              t('action.exportCopy')
            }}</Button>
          </div>
          <LiveRegion :text="saveLine" />
          <div class="flex flex-wrap gap-2">
            <Button
              ref="saveButton"
              type="submit"
              :disabled="deleted"
              :aria-disabled="
                status.kind === 'saving' || status.kind === 'saved' ? 'true' : undefined
              "
              :aria-busy="status.kind === 'saving' ? 'true' : undefined"
            >
              <Spinner v-if="status.kind === 'saving'" />
              {{ t('action.save') }}
            </Button>
            <RouterLink
              :to="isNew ? { name: 'library' } : { name: 'song', params: { songId } }"
              replace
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
