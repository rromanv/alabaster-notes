<script setup lang="ts">
import { useEventListener, useOnline, useTitle } from '@vueuse/core'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  RouterLink,
  useRoute,
  useRouter,
} from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ChordPalette, { type PaletteTarget } from '@/components/editor/ChordPalette.vue'
import SaveStatus from '@/components/editor/SaveStatus.vue'
import SectionsPanel from '@/components/editor/SectionsPanel.vue'
import SourceIssues from '@/components/editor/SourceIssues.vue'
import ChartView from '@/components/music/ChartView.vue'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { documentTitle, documentTitleFor, format, t, type CopyKey } from '@/copy/en'
import type { LibrarySession } from '@/db/library/access'
import { addArrangementFrom, saveChart, type ChartTarget } from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import { Autosave, type AutosaveState } from '@/editor/autosave'
import { chordsInSong, keyAt, paletteLists } from '@/editor/chords'
import { chartCopy } from '@/editor/export'
import { EditorSession } from '@/editor/session'
import type { CompletionLists } from '@/editor/source/complete'
import type { SourceContext } from '@/editor/source/context'
import { chartProblems } from '@/editor/source/lint'
import {
  forget,
  isDiscarding,
  keep,
  recoveryFor,
  registerEditor,
  type Recovery,
} from '@/editor/unsaved'
import type { VisualContext } from '@/editor/visual/commands'
import type { VisualRefusal } from '@/editor/visual/create'
import { project } from '@/editor/visual/project'
import { lockedDescription } from '@/editor/visual/views'
import { saveFile } from '@/export/download'
import { isChunkLoadError } from '@/lib/chunk-error'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { layoutChart, parseChart, splitLines, type ParsedChart } from '@/music'
import { updateDirectives } from '@/music/light'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import { fitUtf16, LIMITS } from '../../shared/limits'

/**
 * The chart editor (B3 PLAN.md §2, §9, §10): Visual, Source and Preview of one arrangement's
 * ChordPro text, saved on this device as the musician types. The session is bound to the
 * arrangement it opened, and to the songbook it opened in: another window's change is never
 * overwritten unasked, and nothing typed here is ever saved into another account's songbook.
 */
const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const library = useLibraryStore()
const readiness = useReadinessStore()
const online = useOnline()

const songId = computed(() => String(route.params.songId ?? ''))
const detail = useSongDetail(songId)
const song = computed(() => detail.value?.song ?? null)
const arrangements = computed(() => detail.value?.arrangements ?? [])
const instrument = usePreference('instrument')
const preferredMode = usePreference('editor.mode')

/** A missing editor file shows Reload, as the song screen does; storage is never touched. */
function chunkFailed(error: unknown): never {
  if (isChunkLoadError(error)) readiness.reportChunkFailure()
  throw error
}
const VisualEditor = defineAsyncComponent(() =>
  import('@/components/editor/VisualEditor.vue').catch(chunkFailed),
)
const SourceEditor = defineAsyncComponent(() =>
  import('@/components/editor/SourceEditor.vue').catch(chunkFailed),
)

type Mode = 'visual' | 'source' | 'preview'
type Conflict = 'changed' | 'arrangementDeleted' | 'songDeleted'

interface Binding {
  readonly songId: string
  arrangementId: string | null
  readonly owner: LibrarySession
  readonly session: EditorSession
  readonly autosave: Autosave
  dispose(): void
}

const binding = shallowRef<Binding | null>(null)
const text = ref('')
const generation = ref(0)
const saveState = ref<AutosaveState>({ kind: 'idle' })
const conflict = ref<Conflict | null>(null)
const mode = ref<Mode>('visual')
const modeChosen = ref(false)
const notice = ref<CopyKey | null>(null)
const polite = ref<string | null>(null)
const assertive = ref<string | null>(null)
const recovery = ref<Recovery | null>(null)
const inert = ref(false)
const sideBySide = ref(true)
const showChords = ref(false)
const showSections = ref(false)
const customConfirmed = ref(false)
let leaving = false

const parsed = shallowRef<ParsedChart>(parseChart(''))
let parseTimer: ReturnType<typeof setTimeout> | null = null
function scheduleParse(next: string): void {
  if (parseTimer !== null) clearTimeout(parseTimer)
  parseTimer = setTimeout(() => {
    parseTimer = null
    parsed.value = parseChart(next)
  }, 150)
}
const layout = computed(() => layoutChart(parsed.value, {}))
const problems = computed(() => chartProblems(parsed.value))

const visualRef = useTemplateRef<{
  insertChord(inner: string): boolean
  replaceChord(pos: number, inner: string): boolean
  removeChord(pos: number): boolean
  focus(): void
  setInert(inert: boolean): void
}>('visual')
const sourceRef = useTemplateRef<{
  edit(from: number, to: number, insert: string, cursorAt: number): void
  focusOffset(offset: number): void
  focus(): void
  setInert(inert: boolean): void
}>('source')
const paletteRef = useTemplateRef<{ focusEntry(): Promise<void> }>('palette')

// Binding --------------------------------------------------------------------------------------

/** A chart-less song starts from its title line (§10.1); nothing is saved until it changes. */
function prefill(title: string): string {
  const built = updateDirectives('', [{ field: 'title', op: { set: title } }])
  if (!built.ok) return ''
  return built.source.endsWith('\n') ? built.source : `${built.source}\n`
}

function chooseStartMode(initial: string): void {
  notice.value = null
  const projection = project(initial)
  if (projection === null) {
    mode.value = 'source'
    notice.value = 'editor.visualUnavailable'
  } else if (projection.hasCustom) {
    mode.value = 'source'
    notice.value = 'editor.customFormatting'
  } else {
    mode.value = preferredMode.value.value
  }
}

const timers = {
  set: (run: () => void, ms: number): unknown => setTimeout(run, ms),
  clear: (handle: unknown): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

function exportCopy(): Promise<void> {
  saveFile(chartCopy(song.value?.title ?? '', binding.value?.session.text ?? text.value))
  return Promise.resolve()
}

function setInert(value: boolean): void {
  inert.value = value
  visualRef.value?.setInert(value)
  sourceRef.value?.setInert(value)
}

function bind(): void {
  const current = detail.value
  const session = library.session
  if (current?.song === undefined || current.song === null || session === null) return
  const wanted = route.query.arrangement
  const arrangement =
    current.arrangements.find((entry) => entry.id === wanted) ?? current.arrangements[0] ?? null
  const initial = arrangement?.source ?? prefill(current.song.title)
  const target: ChartTarget =
    arrangement === null
      ? { kind: 'first', name: t('name.original') }
      : { kind: 'arrangement', id: arrangement.id, rev: localRevOf(arrangement) }
  const editorSession = new EditorSession(initial)
  const id = current.song.id
  const handle = () => library.access()?.library() ?? null
  const bound: Binding = {
    songId: id,
    arrangementId: arrangement?.id ?? null,
    owner: session,
    session: editorSession,
    autosave: new Autosave(
      {
        save: (source, saveTarget) => {
          const deps = owner.deps()
          if (deps === null) return Promise.resolve({ kind: 'stale', reason: 'switched' })
          return saveChart(deps, { songId: id, target: saveTarget, source })
        },
        isOpen: () => handle()?.state === 'open',
        onOpen: (listener) => {
          const database = handle()
          if (database === null) return () => undefined
          return database.subscribe((state) => {
            if (state === 'open') listener()
          })
        },
        timers,
        onState: (state) => {
          saveState.value = state
        },
        onSaved: (saved) => {
          if (bound.arrangementId === null) {
            // The song's first chart now exists; the address names it (no new session).
            bound.arrangementId = saved.arrangementId
            void router.replace({ query: { ...route.query, arrangement: saved.arrangementId } })
          }
        },
      },
      { target, savedText: arrangement?.source ?? null, cleanText: initial },
    ),
    dispose: () => undefined,
  }
  const stopChange = editorSession.onChange((next) => {
    text.value = next
    generation.value += 1
    bound.autosave.edit(next)
    scheduleParse(next)
  })
  const unregister = registerEditor({
    flush: () => bound.autosave.flush(),
    hasUnsaved: () => bound.autosave.hasUnsaved,
    title: () => song.value?.title ?? '',
    exportCopy,
    setInert,
    generation: () => generation.value,
  })
  bound.dispose = () => {
    stopChange()
    unregister()
    bound.autosave.dispose()
  }
  binding.value = bound
  text.value = initial
  parsed.value = parseChart(initial)
  saveState.value = { kind: 'idle' }
  conflict.value = null
  customConfirmed.value = false
  modeChosen.value = false
  chooseStartMode(initial)
  recovery.value = recoveryFor(session, id, bound.arrangementId) ?? null
}

function unbind(): void {
  binding.value?.dispose()
  binding.value = null
}

watch(
  detail,
  () => {
    if (binding.value === null) {
      if (detail.value?.song) bind()
      return
    }
    checkLive()
  },
  { immediate: true },
)

watch(songId, () => {
  unbind()
})

watch(
  () => route.query.arrangement,
  (wanted) => {
    const bound = binding.value
    if (bound === null || wanted === undefined || wanted === bound.arrangementId) return
    // The guard already saved or let go of the outgoing chart: a new session for this one.
    unbind()
    bind()
  },
)

watch(
  () => preferredMode.value.value,
  (value) => {
    if (!modeChosen.value && notice.value === null && mode.value !== 'preview') mode.value = value
  },
)

/** Another window (§9.4): its saves, renames and deletions, against this session. */
function checkLive(): void {
  const bound = binding.value
  if (bound === null) return
  if (owner.deps() === null) {
    // The songbook was switched: that comes before any "deleted elsewhere" (§9.4).
    bound.autosave.switched()
    return
  }
  if (detail.value === undefined) return
  if (detail.value.song === null) {
    conflict.value = 'songDeleted'
    bound.autosave.pause()
    return
  }
  const clean = !bound.autosave.hasUnsaved && ['idle', 'saved'].includes(bound.autosave.state.kind)
  if (bound.arrangementId === null) {
    const first = arrangements.value[0]
    if (first === undefined) return
    const verdict = bound.autosave.classify({
      id: first.id,
      localRev: localRevOf(first),
      source: first.source,
    })
    if (verdict === 'own') return
    if (clean) {
      bound.arrangementId = first.id
      adoptLatest(bound, first.id)
      void router.replace({ query: { ...route.query, arrangement: first.id } })
    } else {
      conflict.value = 'changed'
      bound.autosave.pause()
    }
    return
  }
  const record = arrangements.value.find((entry) => entry.id === bound.arrangementId)
  if (record === undefined) {
    conflict.value = 'arrangementDeleted'
    bound.autosave.pause()
    return
  }
  const verdict = bound.autosave.classify({
    id: record.id,
    localRev: localRevOf(record),
    source: record.source,
  })
  if (verdict === 'own' || verdict === 'older') return
  if (verdict === 'same') {
    bound.autosave.advance(record.id, localRevOf(record))
    return
  }
  if (clean && conflict.value === null) {
    adoptLatest(bound, record.id)
    polite.value = t('editor.updatedElsewhere')
  } else {
    conflict.value = 'changed'
    bound.autosave.pause()
  }
}

/** Shows the stored version behind a history barrier, and saves from there (§8, §9.4). */
function adoptLatest(bound: Binding, id: string): void {
  const record = arrangements.value.find((entry) => entry.id === id)
  if (record === undefined) return
  bound.session.replaceAll(record.source)
  refreshHistory()
  bound.autosave.rebase(
    {
      target: { kind: 'arrangement', id, rev: localRevOf(record) },
      savedText: record.source,
      cleanText: record.source,
    },
    record.source,
  )
  conflict.value = null
}

// Choices after another window's change ----------------------------------------------------

const loadLatestOpen = ref(false)
function loadLatest(): void {
  const bound = binding.value
  const id = bound?.arrangementId ?? arrangements.value[0]?.id
  loadLatestOpen.value = false
  if (bound === null || id === undefined) return
  bound.arrangementId = id
  adoptLatest(bound, id)
}

const currentName = computed(() => {
  const id = binding.value?.arrangementId
  return arrangements.value.find((entry) => entry.id === id)?.name ?? t('name.original')
})

async function saveAsArrangement(): Promise<void> {
  const bound = binding.value
  const deps = owner.deps()
  if (bound === null) return
  if (deps === null) {
    bound.autosave.switched()
    return
  }
  const name = fitUtf16(format('name.copy', { name: currentName.value }), LIMITS.arrangementName)
  const source = bound.session.text
  const result = await addArrangementFrom(deps, { songId: bound.songId, name, source })
  if (result.kind !== 'ok') {
    assertive.value =
      result.kind === 'stale' && result.reason === 'switched'
        ? t('editor.switched')
        : t(failureKey(result.kind, 'form'))
    return
  }
  bound.arrangementId = result.value.arrangementId
  bound.session.history.barrier()
  refreshHistory()
  bound.autosave.rebase(
    {
      target: { kind: 'arrangement', id: result.value.arrangementId, rev: result.value.rev },
      savedText: source,
      cleanText: source,
    },
    bound.session.text,
  )
  conflict.value = null
  polite.value = format('editor.savedAsArrangement', { name })
  void router.replace({ query: { ...route.query, arrangement: result.value.arrangementId } })
}

// Recovery after a switch in another window (§9.5, §18 AM1) ----------------------------------

function restoreRecovery(): void {
  const kept = recovery.value
  const bound = binding.value
  if (kept === null || bound === null) return
  forget(kept)
  recovery.value = null
  const record =
    bound.arrangementId === null
      ? undefined
      : arrangements.value.find((entry) => entry.id === bound.arrangementId)
  const unchanged =
    kept.arrangementId === null
      ? arrangements.value.length === 0
      : record !== undefined &&
        localRevOf(record) === kept.baseRev &&
        record.source === kept.baseText
  bound.session.apply(kept.text)
  if (!unchanged) {
    conflict.value =
      record === undefined && kept.arrangementId !== null ? 'arrangementDeleted' : 'changed'
    bound.autosave.pause()
  }
}

function discardRecovery(): void {
  if (recovery.value !== null) forget(recovery.value)
  recovery.value = null
}

// Modes ----------------------------------------------------------------------------------------

const visualConfirmOpen = ref(false)
function setMode(next: Mode): void {
  if (next === mode.value) return
  modeChosen.value = true
  if (next === 'visual') {
    const projection = project(binding.value?.session.text ?? text.value)
    if (projection === null) {
      notice.value = 'editor.visualUnavailable'
      return
    }
    if (projection.hasCustom && !customConfirmed.value) {
      visualConfirmOpen.value = true
      return
    }
  }
  if (next !== 'preview') void preferredMode.set(next)
  notice.value = null
  mode.value = next
}
function confirmVisual(): void {
  customConfirmed.value = true
  visualConfirmOpen.value = false
  notice.value = null
  void preferredMode.set('visual')
  mode.value = 'visual'
}
function onUnprojectable(): void {
  mode.value = 'source'
  notice.value = 'editor.switchedToSource'
}

// Palette and sections ------------------------------------------------------------------------

const visualContext = ref<VisualContext>({ kind: 'none' })
const sourceContext = ref<SourceContext | null>(null)
const target = computed<PaletteTarget>(() => {
  if (mode.value === 'visual') {
    const context = visualContext.value
    if (context.kind === 'cursor') return { kind: 'insert', line: context.line }
    if (context.kind === 'chord') return { kind: 'chord', inner: context.inner, line: context.line }
    return { kind: 'blocked', line: context.kind === 'locked' ? context.line : null }
  }
  if (mode.value === 'source') {
    const context = sourceContext.value
    if (context?.kind === 'cursor') return { kind: 'insert', line: context.line }
    if (context?.kind === 'chord')
      return { kind: 'chord', inner: context.inner, line: context.line }
    return { kind: 'blocked', line: context?.line ?? null }
  }
  return { kind: 'blocked', line: null }
})

function insertChord(inner: string): void {
  if (mode.value === 'visual') {
    visualRef.value?.insertChord(inner)
    visualRef.value?.focus()
  } else if (sourceContext.value?.kind === 'cursor') {
    const at = sourceContext.value.offset
    sourceRef.value?.edit(at, at, `[${inner}]`, at + inner.length + 2)
  }
}
function replaceChord(inner: string): void {
  const context = mode.value === 'visual' ? visualContext.value : sourceContext.value
  if (context?.kind !== 'chord') return
  if (mode.value === 'visual' && 'pos' in context) {
    visualRef.value?.replaceChord(context.pos, inner)
    visualRef.value?.focus()
  } else if ('from' in context) {
    sourceRef.value?.edit(context.from, context.to, `[${inner}]`, context.from + inner.length + 2)
  }
}
function removeChord(): void {
  const context = mode.value === 'visual' ? visualContext.value : sourceContext.value
  if (context?.kind !== 'chord') return
  if (mode.value === 'visual' && 'pos' in context) {
    visualRef.value?.removeChord(context.pos)
    visualRef.value?.focus()
  } else if ('from' in context) {
    sourceRef.value?.edit(context.from, context.to, '', context.from)
  }
}
function backToEditor(): void {
  if (mode.value === 'visual') visualRef.value?.focus()
  else sourceRef.value?.focus()
}
async function openChordEntry(): Promise<void> {
  showChords.value = true
  await paletteRef.value?.focusEntry()
}

const completions = (): CompletionLists => {
  const line = sourceContext.value?.line ?? null
  const lists = paletteLists(keyAt(parsed.value, line))
  return {
    suggestions: [...lists.triads, ...lists.sevenths].map((entry) => entry.symbol),
    songChords: chordsInSong(parsed.value),
  }
}

function applySections(source: string, cursorLine: number): void {
  const offset = splitLines(source)[cursorLine]?.start ?? null
  binding.value?.session.apply(source, offset)
  parsed.value = parseChart(source)
}

function goToOffset(offset: number): void {
  sourceRef.value?.focusOffset(offset)
}

const HINTS: Readonly<Record<Exclude<VisualRefusal, 'locked'>, CopyKey>> = {
  syntax: 'editor.hint.syntax',
  plainOnly: 'editor.hint.plainOnly',
  lineEnding: 'editor.hint.lineEnding',
}
function onRefused(reason: VisualRefusal, role: string | null): void {
  polite.value = reason === 'locked' ? lockedDescription(role ?? 'custom') : t(HINTS[reason])
}

/** Undo and Redo availability, read again after every change to the text or its history. */
const canUndo = ref(false)
const canRedo = ref(false)
function refreshHistory(): void {
  canUndo.value = binding.value?.session.history.canUndo ?? false
  canRedo.value = binding.value?.session.history.canRedo ?? false
}
watch([generation, binding], refreshHistory)
function undo(): void {
  binding.value?.session.undo()
}
function redo(): void {
  binding.value?.session.redo()
}
function saveNow(): void {
  void binding.value?.autosave.flush()
}

// Announcements ------------------------------------------------------------------------------

/** Set by a failure; the next committed save is announced (§9.2), then it clears. */
let recovering = false
watch(saveState, (state) => {
  if (state.kind === 'failed') {
    recovering = true
    assertive.value = t(
      state.reason === 'storage-full'
        ? 'form.storageFull'
        : state.reason === 'invalid'
          ? 'editor.tooLong'
          : 'save.failed',
    )
  } else if (state.kind === 'switched') {
    assertive.value = t('editor.switched')
  } else if (state.kind === 'saved' && recovering) {
    recovering = false
    assertive.value = null
    polite.value = t(online.value ? 'save.saved' : 'save.savedOnDevice')
  }
})
watch(conflict, (value) => {
  if (value !== null) assertive.value = t(conflictKey(value))
})
function conflictKey(value: Conflict): CopyKey {
  return value === 'changed'
    ? 'editor.changedElsewhere'
    : value === 'arrangementDeleted'
      ? 'form.chartDeletedElsewhere'
      : 'form.deletedElsewhere'
}

// Leaving ------------------------------------------------------------------------------------

const leaveOpen = ref(false)
let resolveLeave: ((leave: boolean) => void) | null = null
function confirmLeave(): Promise<boolean> {
  leaveOpen.value = true
  return new Promise((resolve) => {
    resolveLeave = resolve
  })
}
watch(leaveOpen, (open) => {
  if (!open) {
    resolveLeave?.(false)
    resolveLeave = null
  }
})
function leaveAnyway(): void {
  resolveLeave?.(true)
  resolveLeave = null
  leaveOpen.value = false
}

/** Saves first; leaves without asking only once the latest text is committed (§9.3). */
async function mayLeave(): Promise<boolean> {
  const bound = binding.value
  if (leaving || bound === null || !bound.autosave.hasUnsaved) return true
  if (bound.autosave.state.kind !== 'switched' && (await bound.autosave.flush())) return true
  const leave = await confirmLeave()
  if (leave) leaving = true
  return leave
}
onBeforeRouteLeave(() => mayLeave())
onBeforeRouteUpdate(async (to) => {
  const bound = binding.value
  const sameSong = String(to.params.songId ?? '') === songId.value
  if (
    sameSong &&
    (to.query.arrangement === undefined || to.query.arrangement === bound?.arrangementId)
  ) {
    return true
  }
  const leave = await mayLeave()
  if (leave) leaving = false
  return leave
})

useEventListener(document, 'visibilitychange', () => {
  // Switching apps fires this while the page can still write; `pagehide` closes storage (§9.3).
  if (document.visibilityState === 'hidden') void binding.value?.autosave.flush()
})
useEventListener(window, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (!leaving && binding.value?.autosave.hasUnsaved === true) event.preventDefault()
})

onBeforeUnmount(() => {
  const bound = binding.value
  if (parseTimer !== null) clearTimeout(parseTimer)
  // A switch made in another window: keep the text for this owner only (§9.5, §18 AM1).
  if (bound !== null && bound.autosave.hasUnsaved && !isDiscarding() && owner.deps() === null) {
    const saved = bound.autosave.target
    keep({
      owner: bound.owner,
      songId: bound.songId,
      arrangementId: bound.arrangementId,
      baseRev: saved.kind === 'arrangement' ? saved.rev : null,
      baseText: bound.autosave.savedText,
      text: bound.session.text,
    })
  }
  unbind()
})

// Screen -------------------------------------------------------------------------------------

const headingElement = useTemplateRef<HTMLElement>('headingElement')
useRouteHeading(headingElement)
useTitle(
  computed(() => {
    if (detail.value?.song) return documentTitleFor(detail.value.song.title)
    if (detail.value !== undefined) return documentTitle('song.notFound')
    return documentTitle('editor.title')
  }),
  { restoreOnUnmount: false },
)

function chooseArrangement(id: string): void {
  void router.replace({ query: { ...route.query, arrangement: id } })
}
</script>

<template>
  <section
    :aria-labelledby="headingElement ? 'editor-heading' : undefined"
    class="mx-auto max-w-6xl"
  >
    <LibraryGate>
      <template v-if="detail !== undefined">
        <div v-if="song === null && binding === null" class="flex flex-col gap-4">
          <h1
            id="editor-heading"
            ref="headingElement"
            tabindex="-1"
            class="text-2xl font-semibold tracking-tight"
          >
            {{ t('song.notFound') }}
          </h1>
          <RouterLink :to="{ name: 'library' }" :class="buttonVariants({ variant: 'outline' })">
            {{ t('song.backToLibrary') }}
          </RouterLink>
        </div>
        <div v-else-if="binding !== null" class="flex flex-col gap-4" data-testid="chart-editor">
          <header class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <h1
                id="editor-heading"
                ref="headingElement"
                tabindex="-1"
                class="text-2xl font-semibold tracking-tight break-words"
              >
                {{ format('editor.titleOf', { title: song?.title ?? '' }) }}
              </h1>
              <label v-if="arrangements.length > 1" class="mt-2 flex max-w-sm flex-col gap-1">
                <span class="text-sm font-medium">{{ t('song.arrangement') }}</span>
                <NativeSelect
                  :model-value="binding.arrangementId ?? undefined"
                  data-testid="editor-arrangement"
                  :disabled="inert"
                  @update:model-value="(id) => id !== undefined && chooseArrangement(id)"
                >
                  <option v-for="entry in arrangements" :key="entry.id" :value="entry.id">
                    {{ entry.name }}
                  </option>
                </NativeSelect>
              </label>
            </div>
            <div class="flex flex-wrap gap-2">
              <RouterLink
                :to="{
                  name: 'song-edit',
                  params: { songId },
                  query: binding.arrangementId ? { arrangement: binding.arrangementId } : {},
                }"
                :class="buttonVariants({ variant: 'outline' })"
              >
                {{ t('action.editDetails') }}
              </RouterLink>
              <RouterLink
                :to="{
                  name: 'song',
                  params: { songId },
                  query: binding.arrangementId ? { arrangement: binding.arrangementId } : {},
                }"
                :class="buttonVariants()"
                data-testid="editor-done"
              >
                {{ t('action.done') }}
              </RouterLink>
            </div>
          </header>

          <div
            role="toolbar"
            :aria-label="t('editor.toolbar')"
            class="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background py-2"
          >
            <ToggleGroup
              type="single"
              variant="filter"
              :spacing="2"
              :aria-label="t('editor.mode.label')"
              :model-value="mode"
              @update:model-value="(value) => typeof value === 'string' && setMode(value as Mode)"
            >
              <ToggleGroupItem value="visual" data-testid="mode-visual">{{
                t('editor.mode.visual')
              }}</ToggleGroupItem>
              <ToggleGroupItem value="source" data-testid="mode-source">{{
                t('editor.mode.source')
              }}</ToggleGroupItem>
              <ToggleGroupItem value="preview" data-testid="mode-preview">{{
                t('editor.mode.preview')
              }}</ToggleGroupItem>
            </ToggleGroup>
            <Button
              variant="outline"
              :disabled="inert || !canUndo"
              data-testid="editor-undo"
              @click="undo"
            >
              {{ t('action.undo') }}
            </Button>
            <Button
              variant="outline"
              :disabled="inert || !canRedo"
              data-testid="editor-redo"
              @click="redo"
            >
              {{ t('action.redo') }}
            </Button>
            <Toggle
              variant="filter"
              class="lg:hidden"
              :model-value="showChords"
              data-testid="toggle-chords"
              @update:model-value="(value) => (showChords = value)"
            >
              {{ t('palette.heading') }}
            </Toggle>
            <Toggle
              variant="filter"
              class="lg:hidden"
              :model-value="showSections"
              data-testid="toggle-sections"
              @update:model-value="(value) => (showSections = value)"
            >
              {{ t('sections.heading') }}
            </Toggle>
            <Toggle
              variant="filter"
              class="hidden lg:inline-flex"
              :model-value="sideBySide"
              @update:model-value="(value) => (sideBySide = value)"
            >
              {{ t('editor.sideBySide') }}
            </Toggle>
            <Button
              v-if="binding.arrangementId !== null || conflict !== null"
              variant="outline"
              :disabled="inert || conflict === 'songDeleted'"
              data-testid="save-as-arrangement"
              @click="saveAsArrangement"
            >
              {{ t('action.saveAsArrangement') }}
            </Button>
            <SaveStatus
              class="ml-auto"
              :state="saveState"
              :online="online"
              @retry="binding.autosave.retry()"
              @export-copy="exportCopy"
            />
          </div>

          <LiveRegion :text="polite" />
          <LiveRegion role="alert" :text="assertive" class="sr-only" />

          <Alert v-if="recovery !== null" data-testid="editor-recovery">
            <div class="col-start-2 flex flex-col gap-2">
              <span>{{ t('editor.recovery') }}</span>
              <span class="flex flex-wrap gap-2">
                <Button @click="restoreRecovery">{{ t('action.restoreThem') }}</Button>
                <Button variant="outline" @click="discardRecovery">{{
                  t('action.discard')
                }}</Button>
              </span>
            </div>
          </Alert>
          <Alert v-if="conflict !== null" variant="destructive" data-testid="editor-conflict">
            <div class="col-start-2 flex flex-col gap-2">
              <span>{{ t(conflictKey(conflict)) }}</span>
              <span class="flex flex-wrap gap-2">
                <Button
                  v-if="conflict !== 'songDeleted'"
                  :disabled="inert"
                  @click="saveAsArrangement"
                >
                  {{ t('action.saveAsArrangement') }}
                </Button>
                <Button
                  v-if="conflict === 'changed'"
                  variant="outline"
                  :disabled="inert"
                  data-testid="load-latest"
                  @click="loadLatestOpen = true"
                >
                  {{ t('action.loadLatest') }}
                </Button>
                <Button variant="outline" @click="exportCopy">{{ t('action.exportCopy') }}</Button>
              </span>
            </div>
          </Alert>
          <p
            v-if="notice !== null"
            class="rounded-lg border bg-card p-3 text-sm text-card-foreground"
            data-testid="editor-notice"
          >
            {{ t(notice) }}
          </p>

          <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div class="flex min-w-0 flex-col gap-4">
              <div v-if="showChords" class="rounded-lg border p-3 lg:hidden">
                <ChordPalette
                  ref="palette"
                  :parsed="parsed"
                  :target="target"
                  :instrument="instrument.value.value"
                  :disabled="inert"
                  :blocked-note="mode === 'preview' ? 'palette.inPreview' : undefined"
                  @insert="insertChord"
                  @replace="replaceChord"
                  @remove="removeChord"
                  @instrument="(value) => instrument.set(value)"
                  @done="backToEditor"
                />
              </div>
              <div v-if="showSections" class="rounded-lg border p-3 lg:hidden">
                <SectionsPanel
                  :text="text"
                  :parsed="parsed"
                  :cursor-line="target.line"
                  :disabled="inert"
                  @change="applySections"
                />
              </div>
              <VisualEditor
                v-if="mode === 'visual'"
                ref="visual"
                :session="binding.session"
                @context="(context: VisualContext) => (visualContext = context)"
                @refused="onRefused"
                @unprojectable="onUnprojectable"
                @save="saveNow"
                @chord-entry="openChordEntry"
              />
              <template v-else-if="mode === 'source'">
                <SourceEditor
                  ref="source"
                  :session="binding.session"
                  :completions="completions"
                  @context="(context: SourceContext) => (sourceContext = context)"
                  @save="saveNow"
                />
                <SourceIssues :problems="problems" @go-to="goToOffset" />
              </template>
              <section v-else aria-labelledby="preview-heading" data-testid="editor-preview">
                <h2 id="preview-heading" class="sr-only">{{ t('editor.previewHeading') }}</h2>
                <ChartView :layout="layout" />
              </section>
            </div>
            <aside class="hidden flex-col gap-6 lg:flex">
              <section
                v-if="sideBySide && mode !== 'preview'"
                aria-labelledby="side-preview-heading"
              >
                <h2 id="side-preview-heading" class="text-lg font-semibold">
                  {{ t('editor.previewHeading') }}
                </h2>
                <ChartView class="mt-2" :layout="layout" />
              </section>
              <ChordPalette
                v-if="!showChords"
                ref="palette"
                :parsed="parsed"
                :target="target"
                :instrument="instrument.value.value"
                :disabled="inert"
                :blocked-note="mode === 'preview' ? 'palette.inPreview' : undefined"
                @insert="insertChord"
                @replace="replaceChord"
                @remove="removeChord"
                @instrument="(value) => instrument.set(value)"
                @done="backToEditor"
              />
              <SectionsPanel
                v-if="!showSections"
                :text="text"
                :parsed="parsed"
                :cursor-line="target.line"
                :disabled="inert"
                @change="applySections"
              />
            </aside>
          </div>

          <ConfirmDialog
            v-model:open="leaveOpen"
            :title="t('confirm.leave.title')"
            :body="t('confirm.leave.body')"
            :confirm="t('action.leave')"
            :cancel="t('action.keepEditing')"
            @confirm="leaveAnyway"
          />
          <ConfirmDialog
            v-model:open="loadLatestOpen"
            :title="t('confirm.loadLatest.title')"
            :body="t('confirm.loadLatest.body')"
            :confirm="t('action.loadLatest')"
            :cancel="t('action.keepMine')"
            @confirm="loadLatest"
          />
          <ConfirmDialog
            v-model:open="visualConfirmOpen"
            :title="t('editor.visualConfirmTitle')"
            :body="t('editor.customFormatting')"
            :confirm="t('action.switchToVisual')"
            :cancel="t('action.keepSource')"
            @confirm="confirmVisual"
          />
        </div>
      </template>
    </LibraryGate>
  </section>
</template>
