<script setup lang="ts">
import { Ellipsis, ListOrdered, Music, Redo2, Undo2 } from '@lucide/vue'
import { useEventListener, useMediaQuery, useOnline, useTitle } from '@vueuse/core'
import {
  computed,
  defineAsyncComponent,
  inject,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowReactive,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import {
  isNavigationFailure,
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  RouterLink,
  useRoute,
  useRouter,
  type RouteLocationNormalized,
} from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ReadinessNotice from '@/components/ReadinessNotice.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ChordPalette, { type PaletteTarget } from '@/components/editor/ChordPalette.vue'
import SaveStatus from '@/components/editor/SaveStatus.vue'
import SectionsPanel from '@/components/editor/SectionsPanel.vue'
import SourceCheatSheet from '@/components/editor/SourceCheatSheet.vue'
import SourceIssues from '@/components/editor/SourceIssues.vue'
import SourceToolbar, { type SourceSnippet } from '@/components/editor/SourceToolbar.vue'
import ChartView from '@/components/music/ChartView.vue'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NativeSelect } from '@/components/ui/native-select'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { documentTitle, documentTitleFor, format, t, type CopyKey } from '@/copy'
import type { LibrarySession } from '@/db/library/access'
import { addArrangementFrom, saveChart, type ChartTarget } from '@/db/library/operations'
import { canExportDraft, readArrangement, readSong } from '@/db/library/live'
import { localRevOf } from '@/db/library/records'
import { Autosave, type AutosaveState, type Timers } from '@/editor/autosave'
import { EDITOR_TIMERS } from '@/editor/timers'
import { chordsInSong, keyAt, paletteLists } from '@/editor/chords'
import { chartCopy } from '@/editor/export'
import { EditorSession } from '@/editor/session'
import type { CompletionLists } from '@/editor/source/complete'
import type { SourceContext } from '@/editor/source/context'
import { chartProblems } from '@/editor/source/lint'
import {
  forget,
  keep,
  lettingGo,
  recoveriesOf,
  recoveryToOffer,
  registerEditor,
  restoreOutcome,
  type OpenEditor,
  type Recovery,
} from '@/editor/unsaved'
import { computeCheatSheetMaxHeight, useViewportPin } from '@/editor/use-viewport-pin'
import type { VisualContext } from '@/editor/visual/commands'
import type { VisualRefusal } from '@/editor/visual/create'
import { BOM, project } from '@/editor/visual/project'
import { accountNotice } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { lockedDescription } from '@/editor/visual/views'
import { saveFile } from '@/export/download'
import { isChunkLoadError } from '@/lib/chunk-error'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { layoutChart, parseChart, parseKey, splitLines, type ParsedChart } from '@/music'
import { updateDirectives } from '@/music/light'
import { returnFromMissingSong } from '@/router'
import { useAccountStore } from '@/stores/account'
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
const account = useAccountStore()
const online = useOnline()
/**
 * Tailwind's `lg` (64rem, so it follows the browser's font size as the CSS does, Opus R2): the
 * palette and sections sit beside the chart instead of in panels.
 */
const wide = useMediaQuery('(min-width: 64rem)')

/**
 * Signed in as someone else: the notice Settings shows, here too, so the switch dialog can open
 * with this chart still open and save it first (§9.5, Sol R1).
 */
const switching = ref(false)
const { signals, onSongbookAction } = useSongbookNotices(() => {
  switching.value = true
})
const accountEntry = computed(() =>
  account.mismatch === null ? null : accountNotice(signals.value, online.value),
)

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
  /** A new key for every session: the editors are rebuilt for each one (Sol R1). */
  readonly key: number
  readonly songId: string
  /** The song's title as last read, kept if the song is deleted elsewhere. */
  title: string
  arrangementId: string | null
  arrangementName: string
  readonly owner: LibrarySession
  readonly session: EditorSession
  readonly autosave: Autosave
  /** This session as the unsaved registry knows it, once registered. */
  entry: OpenEditor | null
  /**
   * Restored text still waiting on a conflict keeps the chart and version it was written against:
   * a later switch keeps it on those, never on the newer chart it was shown beside (Astra R12).
   */
  restoredBase: Pick<
    Recovery,
    'arrangementId' | 'arrangementName' | 'baseRev' | 'baseText' | 'title'
  > | null
  /** Read-only while a confirmed switch runs (§18 AM2), and from an approved leave to unmount. */
  holds: { switching: boolean; leaving: boolean }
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
/** Kept text for a song deleted since: the missing-song screen still offers it (Sol R7). */
const orphan = ref<Recovery | null>(null)
const exportFailed = ref(false)
const inert = ref(false)
/**
 * The sessions whose copy is being saved: a second press makes no second copy (Neon R2), and only
 * that session's live updates wait as conflicts meanwhile (Sol R5).
 */
const copying = shallowReactive(new Set<Binding>())
const savingCopy = computed(() => binding.value !== null && copying.has(binding.value))
/**
 * Bumped when the session moves to another arrangement without a new session (a finished copy):
 * the Sections panel starts afresh, so nothing opened on the original acts on the copy (Sol R11).
 */
const panelVersion = ref(0)
/** Where each editor's cursor is, as it last said (the palette's target). */
const visualContext = ref<VisualContext>({ kind: 'none' })
const sourceContext = ref<SourceContext | null>(null)
const sideBySide = ref(true)
const showChords = ref(false)
const showSections = ref(false)
/** Mobile panels are mutually exclusive so Chords and Sections never stack above the chart. */
function toggleChords(open: boolean): void {
  showChords.value = open
  if (open) showSections.value = false
}
function toggleSections(open: boolean): void {
  showSections.value = open
  if (open) showChords.value = false
}
/** Key override chosen in the chord palette for this editing session only (Astra R13). */
const chosenPaletteKey = ref('')
const customConfirmed = ref(false)
let leaving = false
/** A navigation away is being checked: the address isn't rewritten meanwhile (Sol R1). */
let navigating = false
/** A copy that finished while a navigation was being checked: named once the musician stays. */
let deferredCopy: string | null = null
let sessions = 0

const nativeTimers: Timers = {
  set: (run: () => void, ms: number): unknown => setTimeout(run, ms),
  clear: (handle: unknown): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}
const timers = inject(EDITOR_TIMERS, nativeTimers)

const parsed = shallowRef<ParsedChart>(parseChart(''))
let parseTimer: unknown = null
function scheduleParse(next: string): void {
  cancelParse()
  const bound = binding.value
  parseTimer = timers.set(() => {
    parseTimer = null
    // Only for the session that asked, still showing that text (Sol R9): never another chart's.
    if (bound !== null && binding.value === bound && bound.session.text === next) {
      parsed.value = parseChart(next)
    }
  }, 150)
}
function cancelParse(): void {
  if (parseTimer !== null) timers.clear(parseTimer)
  parseTimer = null
}
const notation = usePreference('notation')
const layout = computed(() => layoutChart(parsed.value, { notation: notation.value.value }))
const problems = computed(() => chartProblems(parsed.value))
/** Source mode: the cursor line's issue, and any issue with the whole chart (§4.3). */
const lineIssue = computed(() => {
  const line = sourceContext.value?.line ?? null
  if (mode.value !== 'source' || line === null) return null
  return problems.value.find((problem) => problem.line === line)?.message ?? null
})
const chartIssue = computed(
  () => problems.value.find((problem) => problem.line === null)?.message ?? null,
)

const visualRef = useTemplateRef<{
  insertChord(inner: string): boolean
  replaceChord(pos: number, inner: string, expected?: string, caretAfter?: boolean): boolean
  removeChord(pos: number, expected?: string): boolean
  focus(pinAcrossLayout?: boolean): void
}>('visual')
const sourceRef = useTemplateRef<{
  edit(from: number, to: number, insert: string, cursorAt: number): void
  insertSnippet(before: string, after?: string, opts?: { readonly block?: boolean }): void
  focusOffset(offset: number): void
  focus(): void
}>('source')
const paletteRef = useTemplateRef<{ focusEntry(): Promise<void> }>('palette')
const editorHeaderRef = useTemplateRef<HTMLElement>('editorHeader')
const toolbarRef = useTemplateRef<HTMLElement>('toolbar')
const { state: toolbarPin, sync: syncToolbarPin } = useViewportPin(editorHeaderRef, toolbarRef)

const toolbarPinnedStyle = computed(() =>
  toolbarPin.value.pinned
    ? {
        top: `${toolbarPin.value.top}px`,
        left: `${toolbarPin.value.left}px`,
        width: `${toolbarPin.value.width}px`,
      }
    : undefined,
)

const cheatSheetMaxHeight = computed(() =>
  computeCheatSheetMaxHeight(
    toolbarPin.value.visualHeight,
    toolbarRef.value?.offsetHeight ?? toolbarPin.value.slotMinHeight,
  ),
)

function sourceScrollMarginTop(): number {
  return (toolbarRef.value?.offsetHeight ?? 0) + 16
}

watch([mode, () => binding.value?.key ?? null], () => {
  void nextTick(syncToolbarPin)
})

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
    notice.value = unavailableReason(initial)
  } else if (projection.hasCustom) {
    mode.value = 'source'
    notice.value = 'editor.customFormatting'
  } else {
    mode.value = preferredMode.value.value
  }
}

/** Why Visual can't open this text: too long to read, or a part that can't be read. */
function unavailableReason(source: string): CopyKey {
  return parseChart(source).issues.some((issue) => issue.code === 'tooLarge')
    ? 'editor.visualTooLong'
    : 'editor.visualUnavailable'
}

// A kept draft can be restored onto a sibling after the original disappears. Its source
// stays the original (including a first draft with no ID) until the conflict is resolved.
function draftSource(bound: Binding): string | null {
  return conflict.value !== null && bound.restoredBase !== null
    ? bound.restoredBase.arrangementId
    : bound.arrangementId
}

function draftBase(bound: Binding) {
  if (conflict.value !== null && bound.restoredBase) return bound.restoredBase
  const saved = bound.autosave.target
  return {
    arrangementId: bound.arrangementId,
    arrangementName: bound.arrangementName,
    title: bound.title,
    baseRev: saved.kind === 'arrangement' ? saved.rev : null,
    baseText: bound.autosave.savedText,
  }
}

async function exportDraft(draft: Binding | Recovery): Promise<boolean> {
  const deps = library.writeDepsFor(draft.owner)
  const id = 'session' in draft ? draftSource(draft) : draft.arrangementId
  const source = 'session' in draft ? draft.session.text : draft.text
  const title = draft.title
  const stamp = generation.value
  exportFailed.value = false
  const allowed =
    deps !== null &&
    (await canExportDraft(deps.access, deps.session, draft.songId, id).catch(() => false))
  if (draft !== binding.value && draft !== orphan.value) return false
  if (
    !allowed ||
    !library.writeDepsFor(draft.owner) ||
    title !== draft.title ||
    ('session' in draft && (stamp !== generation.value || draftSource(draft) !== id))
  ) {
    exportFailed.value = true
    return false
  }
  try {
    saveFile(chartCopy(title, source))
    return true
  } catch {
    exportFailed.value = true
    return false
  }
}

function exportCopy(): void {
  if (binding.value !== null) void exportDraft(binding.value)
}

/** The session takes changes only while nothing holds it. */
function applyHolds(bound: Binding): void {
  const held = bound.holds.switching || bound.holds.leaving
  bound.session.locked = held
  if (binding.value === bound) inert.value = held
}

function bind(): void {
  const current = detail.value
  const session = library.session
  if (current?.song === undefined || current.song === null || session === null) return
  const wanted = route.query.arrangement
  const arrangement =
    current.arrangements.find((entry) => entry.id === wanted) ?? current.arrangements[0] ?? null
  sessions += 1
  const initial = arrangement?.source ?? prefill(current.song.title)
  const target: ChartTarget =
    arrangement === null
      ? { kind: 'first', name: t('name.original') }
      : { kind: 'arrangement', id: arrangement.id, rev: localRevOf(arrangement) }
  const editorSession = new EditorSession(initial)
  const id = current.song.id
  const handle = () => library.access()?.library() ?? null
  const registryHandle = () => library.access()?.registryHandle?.() ?? null
  const storesOpen = (): boolean => {
    const access = library.access()
    const db = access?.library() ?? null
    if (db === null || db.state !== 'open') return false
    const reg = access?.registryHandle?.() ?? null
    return reg === null ? access?.registry() !== null : reg.state === 'open'
  }
  const bound: Binding = {
    key: sessions,
    songId: id,
    title: current.song.title,
    arrangementId: arrangement?.id ?? null,
    arrangementName: arrangement?.name ?? t('name.original'),
    owner: session,
    session: editorSession,
    autosave: new Autosave(
      {
        save: (source, saveTarget) => {
          const deps = owner.deps()
          if (deps === null) return Promise.resolve({ kind: 'stale', reason: 'switched' })
          return saveChart(deps, { songId: id, target: saveTarget, source })
        },
        isOpen: storesOpen,
        reread: async (arrangementId) => {
          const db = handle()?.db ?? null
          const record = db === null ? null : await readArrangement(db, arrangementId, session)
          return record?.songId !== id
            ? null
            : { localRev: localRevOf(record), source: record.source }
        },
        onOpen: (listener) => {
          const notify = (): void => {
            if (storesOpen()) listener()
          }
          const stopLibrary = handle()?.subscribe((state) => {
            if (state === 'open') notify()
          })
          const stopRegistry = registryHandle()?.subscribe((state) => {
            if (state === 'open') notify()
          })
          return () => {
            stopLibrary?.()
            stopRegistry?.()
          }
        },
        timers,
        onState: (state) => {
          saveState.value = state
        },
        onSaved: (saved) => {
          if (bound.arrangementId === null) {
            // The song's first chart now exists; the address names it (no new session), unless
            // the musician is leaving, which a rewrite would cancel.
            bound.arrangementId = saved.arrangementId
            if (!navigating && heldFor === null) {
              void router.replace({ query: { ...route.query, arrangement: saved.arrangementId } })
            }
          }
        },
      },
      { target, savedText: arrangement?.source ?? null, cleanText: initial },
    ),
    entry: null,
    restoredBase: null,
    holds: { switching: false, leaving: false },
    dispose: () => undefined,
  }
  const stopChange = editorSession.onChange((next) => {
    clearHint()
    text.value = next
    generation.value += 1
    bound.autosave.edit(next)
    scheduleParse(next)
  })
  const entry: OpenEditor = {
    flush: () => bound.autosave.flush(),
    hasUnsaved: () => atRisk(bound),
    risk: () => riskOf(bound),
    title: () => bound.title,
    exportCopy: () => (binding.value === bound ? exportDraft(bound) : Promise.resolve(false)),
    setInert: (value) => {
      bound.holds.switching = value
      applyHolds(bound)
    },
    generation: () => generation.value,
    draftSnapshot: () => {
      const r = riskOf(bound)
      if (r === null) return null
      const base = draftBase(bound)
      return {
        owner: bound.owner,
        kind: r === 'conflict' ? 'conflict' : 'unsaved',
        songId: bound.songId,
        songTitle: base.title,
        arrangementId: base.arrangementId,
        arrangementName: base.arrangementName ?? null,
        baseRev: base.baseRev,
        baseText: base.baseText,
        text: text.value,
      }
    },
    stored: async () => {
      const saved = bound.autosave.target
      // A song's first chart isn't stored yet: nothing typed means nothing elsewhere to lose.
      if (saved.kind !== 'arrangement') return true
      const db = handle()?.db ?? null
      if (db === null) return false
      const [song, record] = await Promise.all([
        readSong(db, id, session),
        readArrangement(db, saved.id, session),
      ])
      // A clean chart replaced elsewhere just takes the newer one; only a deletion puts it at risk.
      if (song !== null && record?.songId === id) return true
      // What the live view will say once it hears, said now so the warning can name it.
      if (binding.value === bound && conflict.value === null) {
        conflict.value = song === null ? 'songDeleted' : 'arrangementDeleted'
        bound.autosave.pause()
      }
      return false
    },
  }
  bound.entry = entry
  const unregister = registerEditor(entry)
  bound.dispose = () => {
    stopChange()
    unregister()
    bound.autosave.dispose()
  }
  binding.value = bound
  // Registering may already have held it (a chart opened while a confirmed switch runs, Sol R2).
  applyHolds(bound)
  text.value = initial
  cancelParse()
  parsed.value = parseChart(initial)
  saveState.value = { kind: 'idle' }
  conflict.value = null
  chosenPaletteKey.value = ''
  customConfirmed.value = false
  modeChosen.value = false
  chooseStartMode(initial)
  // The palette acts on this session's editor only, once it says where its cursor is (Sol R2).
  resetContexts()
  recovery.value = recoveryToOffer(session, id, {
    bound: bound.arrangementId,
    existing: current.arrangements.map((entry) => entry.id),
  })
}

/** Refreshes the recovery banner to show any other kept draft for this session (Astra R13). */
function nextRecovery(bound: Binding): Recovery | null {
  return recoveryToOffer(bound.owner, bound.songId, {
    bound: bound.arrangementId,
    existing: arrangements.value.map((entry) => entry.id),
  })
}

/**
 * The arrangement an address opens: the one it names (which may not be in the live list yet, as
 * just after Save as New Arrangement), else the song's first.
 */
function arrangementFor(query: unknown): string | null {
  if (typeof query === 'string') return query
  return arrangements.value[0]?.id ?? null
}

function unbind(): void {
  cancelParse()
  exportFailed.value = false
  orphan.value = null
  heldFor = null
  deferredCopy = null
  binding.value?.dispose()
  binding.value = null
}

watch(
  detail,
  () => {
    if (binding.value === null) {
      if (detail.value?.song) bind()
      else findOrphan()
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
    if (bound === null || arrangementFor(wanted) === bound.arrangementId) return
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
  bound.title = detail.value.song.title
  // A copy being written holds the text it copies: another window's change waits as a conflict
  // instead of replacing it (Sol, Opus R4).
  const clean =
    !copying.has(bound) &&
    !bound.autosave.hasUnsaved &&
    ['idle', 'saved'].includes(bound.autosave.state.kind)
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
      // Never rewrite the address while a leave is being checked or finishing (Astra, Opus R13).
      if (navigating || heldFor !== null) deferredCopy = first.id
      else void router.replace({ query: { ...route.query, arrangement: first.id } })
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
    // A save refused for this revision alone carries on from the new one (§18 AM9).
    bound.arrangementName = record.name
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
  bound.arrangementName = record.name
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
  if (savingCopy.value || inert.value) return
  const bound = binding.value
  const id = bound?.arrangementId ?? arrangements.value[0]?.id
  loadLatestOpen.value = false
  if (bound === null || id === undefined) return
  bound.arrangementId = id
  adoptLatest(bound, id)
}

async function saveAsArrangement(): Promise<void> {
  const bound = binding.value
  if (bound === null || copying.has(bound) || inert.value) return
  copying.add(bound)
  try {
    await saveCopy(bound)
  } finally {
    copying.delete(bound)
  }
}

async function saveCopy(bound: Binding): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    bound.autosave.switched()
    return
  }
  // Nothing typed from here reaches the original chart (Sol R1): its saves wait for the outcome.
  const wasPaused = bound.autosave.paused
  await bound.autosave.hold()
  if (binding.value !== bound) return
  const sourceId = draftSource(bound)
  // Restoring a deleted source may leave another arrangement selected. Its name and
  // history must never contribute to a new key for the recovered draft.
  const original =
    arrangements.value.find((entry) => entry.id === sourceId)?.name ?? t('name.original')
  const name = fitUtf16(format('name.copy', { name: original }), LIMITS.arrangementName)
  const source = bound.session.text
  const result = await addArrangementFrom(deps, {
    songId: bound.songId,
    sourceId,
    name,
    source,
  })
  // The musician moved to another chart while the copy was written: it's saved, and that's all.
  if (binding.value !== bound || draftSource(bound) !== sourceId || !owner.deps()) {
    if (result.kind === 'ok') polite.value = format('editor.savedAsArrangement', { name })
    else assertive.value = t(failureKey(result.kind, 'form'))
    return
  }
  if (result.kind !== 'ok') {
    assertive.value =
      result.kind === 'stale' && result.reason === 'switched'
        ? t('editor.switched')
        : t(failureKey(result.kind, 'form'))
    // A change elsewhere that arrived meanwhile keeps the original paused for the musician's choice.
    if (!wasPaused && conflict.value === null) bound.autosave.resume()
    return
  }
  bound.arrangementId = result.value.arrangementId
  bound.arrangementName = name
  panelVersion.value += 1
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
  // While the musician answers the leave dialog or a leave is finishing, the address is theirs:
  // it names the copy only if they stay (Sol R4, Astra R12).
  if (navigating || heldFor !== null) deferredCopy = result.value.arrangementId
  else void router.replace({ query: { ...route.query, arrangement: result.value.arrangementId } })
}

// Recovery after a switch in another window (§9.5, §18 AM1) ----------------------------------

function restoreRecovery(): void {
  const kept = recovery.value
  const bound = binding.value
  if (kept === null || bound === null || inert.value || copying.has(bound) || !owner.deps()) return
  if (atRisk(bound)) {
    keep({
      owner: bound.owner,
      songId: bound.songId,
      ...draftBase(bound),
      text: bound.session.text,
    })
  }
  forget(kept)
  // Hide the banner until the restored draft settles (saved, copied, or loaded latest), so a
  // second click on the same button cannot overwrite the draft just restored (Astra, Opus R14).
  recovery.value = null
  // Checked against the chart the text was kept for, which may not be the one open now.
  const record = arrangements.value.find((entry) => entry.id === kept.arrangementId)
  const outcome = restoreOutcome(
    kept,
    bound.arrangementId,
    record === undefined ? null : { localRev: localRevOf(record), source: record.source },
    arrangements.value.length,
  )
  // Anything but the same chart unchanged waits for the musician: nothing is written meanwhile.
  if (outcome !== 'unchanged') {
    conflict.value = outcome === 'deleted' ? 'arrangementDeleted' : 'changed'
    bound.autosave.pause()
    bound.restoredBase = {
      title: kept.title,
      arrangementName: kept.arrangementName ?? null,
      arrangementId: kept.arrangementId,
      baseRev: kept.baseRev,
      baseText: kept.baseText,
    }
  }
  bound.session.replaceAll(kept.text)
  refreshHistory()
  if (!atRisk(bound)) recovery.value = nextRecovery(bound)
}

function discardRecovery(): void {
  if (savingCopy.value || inert.value || !owner.deps()) return
  if (recovery.value !== null) forget(recovery.value)
  const bound = binding.value
  recovery.value = bound === null || atRisk(bound) ? null : nextRecovery(bound)
}

/** The song is gone: its kept text can still be exported, never brought back as the song. */
function findOrphan(): void {
  const session = library.session
  const gone = detail.value !== undefined && detail.value.song === null
  orphan.value = !gone || session === null ? null : (recoveriesOf(session, songId.value)[0] ?? null)
}
function discardOrphan(): void {
  exportFailed.value = false
  if (orphan.value !== null) forget(orphan.value)
  findOrphan()
}

// Modes ----------------------------------------------------------------------------------------

const visualConfirmOpen = ref(false)
function setMode(next: Mode): void {
  if (next === mode.value) return
  modeChosen.value = true
  if (next === 'visual') {
    const source = binding.value?.session.text ?? text.value
    const projection = project(source)
    if (projection === null) {
      notice.value = unavailableReason(source)
      return
    }
    if (projection.hasCustom && !customConfirmed.value) {
      visualConfirmOpen.value = true
      return
    }
  }
  if (next !== 'preview') void preferredMode.set(next)
  notice.value = null
  resetContexts()
  mode.value = next
}
/** A new editor says where its cursor is before the palette acts on it. */
function resetContexts(): void {
  visualContext.value = { kind: 'none' }
  sourceContext.value = null
}
function confirmVisual(): void {
  customConfirmed.value = true
  visualConfirmOpen.value = false
  notice.value = null
  void preferredMode.set('visual')
  resetContexts()
  mode.value = 'visual'
}
function onUnprojectable(): void {
  resetContexts()
  mode.value = 'source'
  notice.value = 'editor.switchedToSource'
}

// Palette and sections ------------------------------------------------------------------------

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

function returnToEditor(): void {
  const closedMobile = !wide.value && showChords.value
  if (closedMobile) showChords.value = false
  if (mode.value === 'visual') {
    visualRef.value?.focus(closedMobile)
  } else if (mode.value === 'source') {
    sourceRef.value?.focus()
    if (closedMobile) {
      void nextTick(() => {
        sourceRef.value?.focus()
      })
    }
  } else {
    toolbarRef.value?.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.focus()
  }
}

const sourceGuideOpen = ref(false)
watch(
  () => mode.value,
  (nextMode) => {
    if (nextMode !== 'source') sourceGuideOpen.value = false
  },
)

function onSourceSnippet(snippet: SourceSnippet): void {
  if (inert.value || mode.value !== 'source') return
  sourceRef.value?.insertSnippet(snippet.before, snippet.after, { block: snippet.block })
}

function insertChord(inner: string): void {
  if (mode.value === 'visual') {
    visualRef.value?.insertChord(inner)
    returnToEditor()
  } else if (sourceContext.value?.kind === 'cursor') {
    // A leading BOM belongs to the document alone (§3.2): a chord at the very start goes after it
    // (Sol R9). Typing in Source itself stays unrestricted.
    const offset = sourceContext.value.offset
    const text = binding.value?.session.text ?? ''
    // Never between a `\` and the character it escapes (Sol R10): the chord goes before the pair.
    const at =
      offset === 0 && text.startsWith(BOM) ? 1 : offset - (escapesNext(text, offset) ? 1 : 0)
    sourceRef.value?.edit(at, at, `[${inner}]`, at + inner.length + 2)
    if (!wide.value && showChords.value) returnToEditor()
  }
}
/** Whether the character at `offset` is escaped: an odd run of `\` ends just before it. */
function escapesNext(text: string, offset: number): boolean {
  let run = 0
  while (offset - run - 1 >= 0 && text[offset - run - 1] === '\\') run += 1
  return run % 2 === 1
}
/** Whether the text still holds the palette's chord where Source last said it was (Sol R2). */
function chordStillAt(from: number, to: number, inner: string): boolean {
  return binding.value?.session.text.slice(from, to) === `[${inner}]`
}
function replaceChord(inner: string): void {
  const context = mode.value === 'visual' ? visualContext.value : sourceContext.value
  if (context?.kind !== 'chord') return
  if (mode.value === 'visual' && 'pos' in context) {
    // On narrow viewports closing Chords returns straight to typing, so place a text caret right
    // after the replaced chord instead of keeping the chord node selected (Sol device-UX R1).
    visualRef.value?.replaceChord(context.pos, inner, context.inner, !wide.value)
    returnToEditor()
  } else if ('from' in context && chordStillAt(context.from, context.to, context.inner)) {
    sourceRef.value?.edit(context.from, context.to, `[${inner}]`, context.from + inner.length + 2)
    if (!wide.value && showChords.value) returnToEditor()
  }
}
function removeChord(): void {
  const context = mode.value === 'visual' ? visualContext.value : sourceContext.value
  if (context?.kind !== 'chord') return
  if (mode.value === 'visual' && 'pos' in context) {
    visualRef.value?.removeChord(context.pos, context.inner)
    returnToEditor()
  } else if ('from' in context && chordStillAt(context.from, context.to, context.inner)) {
    sourceRef.value?.edit(context.from, context.to, '', context.from)
    if (!wide.value && showChords.value) returnToEditor()
  }
}
function backToEditor(): void {
  returnToEditor()
}
async function openChordEntry(): Promise<void> {
  // Narrow screens open the Chords panel (closing Sections); wide ones always show the palette.
  if (!wide.value) toggleChords(true)
  await nextTick()
  await paletteRef.value?.focusEntry()
}

const completions = (): CompletionLists => {
  const line = sourceContext.value?.line ?? null
  const override =
    chosenPaletteKey.value === '' ? null : (parseKey(chosenPaletteKey.value)?.key ?? null)
  const lists = paletteLists(override ?? keyAt(parsed.value, line))
  return {
    suggestions: [...lists.triads, ...lists.sevenths].map((entry) => entry.symbol),
    songChords: chordsInSong(parsed.value),
  }
}

function applySections(source: string, cursorLine: number): void {
  const bound = binding.value
  if (bound === null) return
  const offset = splitLines(source)[cursorLine]?.start ?? null
  bound.session.apply(source, offset)
  // Read once, and only once it went in: the change's own debounced parse is this one (Opus R10).
  if (bound.session.text === source) {
    cancelParse()
    parsed.value = parseChart(source)
  }
}

function goToOffset(offset: number): void {
  sourceRef.value?.focusOffset(offset)
}

const HINTS: Readonly<Record<Exclude<VisualRefusal, 'locked'>, CopyKey>> = {
  syntax: 'editor.hint.syntax',
  plainOnly: 'editor.hint.plainOnly',
  lineEnding: 'editor.hint.lineEnding',
  pasteBreaks: 'editor.hint.pasteLineEnding',
  tooLong: 'editor.hint.tooLong',
}
/** A refusal's hint stays until the next change that goes in (Neon R1). */
let hinting = false
function onRefused(reason: VisualRefusal, role: string | null): void {
  polite.value = reason === 'locked' ? lockedDescription(role ?? 'custom') : t(HINTS[reason])
  hinting = true
}
function onSourceRefused(): void {
  polite.value = t('editor.hint.sourceLineEnding')
  hinting = true
}
function clearHint(): void {
  if (!hinting) return
  hinting = false
  polite.value = null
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
/** The recovery's "Saved", while it's still the latest word on that save. */
let announcedSave: string | null = null
watch(saveState, (state) => {
  // Paused by a change elsewhere: what changed decides between carrying on and asking.
  if (state.kind === 'changed' && conflict.value === null) checkLive()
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
    announcedSave = polite.value
    return
  }
  // A "Saved" said for one write goes with the next change of state (Astra R12).
  if (announcedSave !== null && polite.value === announcedSave) polite.value = null
  announcedSave = null
})
watch(binding, () => {
  if (announcedSave !== null && polite.value === announcedSave) polite.value = null
  announcedSave = null
})
watch(conflict, (value) => {
  if (value !== null) assertive.value = t(conflictKey(value))
  // Resolved (Load Latest, Save as New): the text now has a base of its own.
  else if (binding.value !== null) binding.value.restoredBase = null
})
// Reveal any remaining stacked recovery once the current work is settled and no copy is running.
watch([saveState, conflict, savingCopy], () => {
  const bound = binding.value
  if (bound === null || recovery.value !== null || savingCopy.value || atRisk(bound)) return
  recovery.value = nextRecovery(bound)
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
// The warning goes once nothing is at risk any more (a copy or a retry saved it): the musician
// goes where they asked to (Sol R6).
watch([saveState, conflict, generation], () => {
  const bound = binding.value
  if (leaveOpen.value && bound !== null && !atRisk(bound)) leaveAnyway()
})
function leaveAnyway(): void {
  resolveLeave?.(true)
  resolveLeave = null
  leaveOpen.value = false
}

/**
 * Saves first; leaves without asking only once the latest text is committed (§9.3), counting a
 * write still in flight (Sol R1).
 */
/**
 * Text that leaving would lose: unsaved, still on its way to storage, or held by a conflict, where
 * what's on screen may be the only copy left (Sol R5).
 */
function atRisk(bound: Binding): boolean {
  return riskOf(bound) !== null
}
function riskOf(bound: Binding): 'changes' | 'conflict' | null {
  if (bound.autosave.pending) return 'changes'
  return binding.value === bound && conflict.value !== null ? 'conflict' : null
}

async function mayLeave(): Promise<boolean> {
  const bound = binding.value
  if (leaving || bound === null || !atRisk(bound)) return true
  navigating = true
  let leave = true
  try {
    // A conflict asks first even with nothing typed: saving can't keep what it holds (Sol R5).
    const asks =
      conflict.value !== null ||
      bound.autosave.state.kind === 'switched' ||
      !(await bound.autosave.flush())
    if (asks) {
      leave = await confirmLeave()
      if (leave) leaving = true
    }
    return leave
  } finally {
    navigating = false
    if (!leave) {
      const copy = deferredCopy
      deferredCopy = null
      if (copy !== null) {
        void nextTick(() => router.replace({ query: { ...route.query, arrangement: copy } }))
      }
    }
  }
}
/**
 * An approved leave holds the outgoing session read-only until it's gone (Astra R12): anything typed
 * while the next screen loads would otherwise be lost when the editor closes. A navigation that
 * fails or is cancelled gives it back.
 */
let heldFor: RouteLocationNormalized | null = null
function holdForLeave(to: RouteLocationNormalized): void {
  const bound = binding.value
  if (bound === null) return
  heldFor = to
  bound.holds.leaving = true
  applyHolds(bound)
}
function releaseLeave(): void {
  heldFor = null
  leaving = false
  const bound = binding.value
  if (bound === null || !bound.holds.leaving) return
  bound.holds.leaving = false
  applyHolds(bound)
  const copy = deferredCopy
  deferredCopy = null
  if (copy !== null) {
    void nextTick(() => router.replace({ query: { ...route.query, arrangement: copy } }))
  }
}
const stopAfterEach = router.afterEach((to, _from, failure) => {
  if (to === heldFor && failure !== undefined) releaseLeave()
})
const stopOnError = router.onError((_error, to) => {
  if (to === heldFor) releaseLeave()
})
onBeforeRouteLeave(async (to) => {
  const leave = await mayLeave()
  if (leave) holdForLeave(to)
  return leave
})
onBeforeRouteUpdate(async (to) => {
  const bound = binding.value
  const sameSong = String(to.params.songId ?? '') === songId.value
  // An address without an arrangement opens the song's first one (Sol R1).
  if (sameSong && arrangementFor(to.query.arrangement) === bound?.arrangementId) return true
  const leave = await mayLeave()
  if (leave) {
    leaving = false
    holdForLeave(to)
  }
  return leave
})

useEventListener(document, 'visibilitychange', () => {
  // Switching apps fires this while the page can still write; `pagehide` closes storage (§9.3).
  if (document.visibilityState === 'hidden') void binding.value?.autosave.flush()
})
useEventListener(window, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (!leaving && binding.value !== null && atRisk(binding.value)) event.preventDefault()
})

onBeforeUnmount(() => {
  const bound = binding.value
  cancelParse()
  stopAfterEach()
  stopOnError()
  // A switch made in another window: keep the text for this owner only (§9.5, §18 AM1).
  // Whatever leaving would lose, a conflict's chart included (Sol R6), unless a confirmed switch
  // lets go of exactly what its warning showed (Sol R7).
  const shown = bound?.entry ?? null
  if (
    bound !== null &&
    atRisk(bound) &&
    !(shown !== null && lettingGo(shown)) &&
    owner.deps() === null
  ) {
    // Restored text whose conflict is still open is kept against what it was written on.
    keep({
      owner: bound.owner,
      songId: bound.songId,
      ...draftBase(bound),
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
    if (binding.value !== null) return documentTitleFor(binding.value.title)
    if (detail.value?.song) return documentTitleFor(detail.value.song.title)
    if (detail.value !== undefined) return documentTitle('song.notFound')
    return documentTitle('editor.title')
  }),
  { restoreOnUnmount: false },
)

/** Bumped when a choice is refused (Keep Editing), so the select shows the open chart again. */
const selectVersion = ref(0)
async function chooseArrangement(id: string): Promise<void> {
  const failure = await router.replace({ query: { ...route.query, arrangement: id } })
  if (isNavigationFailure(failure)) selectVersion.value += 1
}
</script>

<template>
  <section
    :aria-labelledby="headingElement ? 'editor-heading' : undefined"
    class="mx-auto max-w-6xl"
  >
    <LibraryGate>
      <Alert v-if="exportFailed" role="alert" variant="destructive">{{ t('export.failed') }}</Alert>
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
          <Alert v-if="orphan !== null" data-testid="editor-orphan">
            <div class="col-start-2 flex flex-col gap-2">
              <span>{{ format('editor.recoveryDeleted', { title: orphan.title }) }}</span>
              <span class="flex flex-wrap gap-2">
                <Button data-testid="export-orphan" @click="exportDraft(orphan)">{{
                  t('action.exportCopy')
                }}</Button>
                <Button variant="outline" data-testid="discard-orphan" @click="discardOrphan">{{
                  t('action.discard')
                }}</Button>
              </span>
            </div>
          </Alert>
          <Button variant="outline" @click="returnFromMissingSong(router)">
            {{ t('song.backToLibrary') }}
          </Button>
        </div>
        <div v-else-if="binding !== null" class="flex flex-col gap-3" data-testid="chart-editor">
          <header ref="editorHeader" class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <h1
                  id="editor-heading"
                  ref="headingElement"
                  tabindex="-1"
                  class="truncate text-lg font-semibold tracking-tight sm:text-2xl"
                  :aria-label="format('editor.titleOf', { title: binding.title })"
                >
                  {{ binding.title }}
                </h1>
                <SaveStatus
                  :state="saveState"
                  :online="online"
                  class="text-xs sm:text-sm"
                  @retry="binding.autosave.retry()"
                  @export-copy="exportCopy"
                />
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button
                      variant="outline"
                      size="icon"
                      :aria-label="t('editor.moreActions')"
                      data-testid="editor-more"
                    >
                      <Ellipsis aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    :inert="readiness.resuming"
                    data-testid="editor-menu"
                  >
                    <DropdownMenuItem
                      @select="
                        void router.replace({
                          name: 'song-edit',
                          params: { songId },
                          query: binding.arrangementId
                            ? { arrangement: binding.arrangementId }
                            : {},
                        })
                      "
                    >
                      {{ t('action.editDetails') }}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      v-if="binding.arrangementId !== null || conflict !== null"
                      :disabled="inert || savingCopy || conflict === 'songDeleted'"
                      data-testid="save-as-arrangement"
                      @select="saveAsArrangement"
                    >
                      {{ t('action.saveAsArrangement') }}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <RouterLink
                  :to="{
                    name: 'song',
                    params: { songId },
                    query: binding.arrangementId ? { arrangement: binding.arrangementId } : {},
                  }"
                  replace
                  :class="buttonVariants()"
                  data-testid="editor-done"
                >
                  {{ t('action.done') }}
                </RouterLink>
              </div>
            </div>
            <label v-if="arrangements.length > 1" class="flex items-center gap-2 sm:max-w-sm">
              <span class="sr-only">{{ t('song.arrangement') }}</span>
              <NativeSelect
                :key="selectVersion"
                :model-value="binding.arrangementId ?? undefined"
                :aria-label="t('song.arrangement')"
                data-testid="editor-arrangement"
                :disabled="inert"
                @update:model-value="(id) => id !== undefined && chooseArrangement(id)"
              >
                <option v-for="entry in arrangements" :key="entry.id" :value="entry.id">
                  {{ entry.name }}
                </option>
              </NativeSelect>
            </label>
          </header>

          <div
            v-if="toolbarPin.pinned"
            aria-hidden="true"
            :style="{ height: `${toolbarPin.slotMinHeight}px` }"
          />

          <div
            ref="toolbar"
            :data-viewport-pinned="toolbarPin.pinned ? 'true' : undefined"
            :style="toolbarPinnedStyle"
            :class="
              toolbarPin.pinned
                ? 'fixed z-30 flex flex-col gap-1 border-b bg-background py-1.5 shadow-sm sm:py-2'
                : 'sticky top-0 z-10 flex flex-col gap-1 border-b bg-background py-1.5 sm:py-2'
            "
          >
            <div
              role="toolbar"
              :aria-label="t('editor.toolbar')"
              class="flex flex-wrap items-center gap-1 sm:gap-2"
            >
              <ToggleGroup
                type="single"
                variant="filter"
                :spacing="0"
                :aria-label="t('editor.mode.label')"
                :disabled="inert"
                :model-value="mode"
                @update:model-value="(value) => typeof value === 'string' && setMode(value as Mode)"
              >
                <ToggleGroupItem
                  value="visual"
                  class="-ml-px px-2 text-xs first:ml-0 sm:px-3 sm:text-sm"
                  data-testid="mode-visual"
                  >{{ t('editor.mode.visual') }}</ToggleGroupItem
                >
                <ToggleGroupItem
                  value="source"
                  class="-ml-px px-2 text-xs first:ml-0 sm:px-3 sm:text-sm"
                  data-testid="mode-source"
                  >{{ t('editor.mode.source') }}</ToggleGroupItem
                >
                <ToggleGroupItem
                  value="preview"
                  class="-ml-px px-2 text-xs first:ml-0 sm:px-3 sm:text-sm"
                  data-testid="mode-preview"
                  >{{ t('editor.mode.preview') }}</ToggleGroupItem
                >
              </ToggleGroup>
              <Button
                variant="outline"
                class="size-11 px-0 sm:w-auto sm:px-3"
                :disabled="inert || !canUndo"
                :aria-label="t('action.undo')"
                data-testid="editor-undo"
                @click="undo"
              >
                <Undo2 class="size-4" aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('action.undo') }}</span>
              </Button>
              <Button
                variant="outline"
                class="size-11 px-0 sm:w-auto sm:px-3"
                :disabled="inert || !canRedo"
                :aria-label="t('action.redo')"
                data-testid="editor-redo"
                @click="redo"
              >
                <Redo2 class="size-4" aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('action.redo') }}</span>
              </Button>
              <Toggle
                variant="filter"
                class="size-11 px-0 sm:w-auto sm:px-3 lg:hidden"
                :model-value="showChords"
                :aria-label="t('palette.heading')"
                data-testid="toggle-chords"
                @update:model-value="toggleChords"
              >
                <Music class="size-4" aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('palette.heading') }}</span>
              </Toggle>
              <Toggle
                variant="filter"
                class="size-11 px-0 sm:w-auto sm:px-3 lg:hidden"
                :model-value="showSections"
                :aria-label="t('sections.heading')"
                data-testid="toggle-sections"
                @update:model-value="toggleSections"
              >
                <ListOrdered class="size-4" aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('sections.heading') }}</span>
              </Toggle>
              <Toggle
                variant="filter"
                class="hidden lg:inline-flex"
                :model-value="sideBySide"
                @update:model-value="(value) => (sideBySide = value)"
              >
                {{ t('editor.sideBySide') }}
              </Toggle>
            </div>
            <SourceToolbar
              v-if="mode === 'source'"
              :disabled="inert"
              :guide-open="sourceGuideOpen"
              @insert="onSourceSnippet"
              @toggle-guide="sourceGuideOpen = !sourceGuideOpen"
            />
            <SourceCheatSheet
              v-if="mode === 'source' && sourceGuideOpen"
              :disabled="inert"
              :max-height="cheatSheetMaxHeight"
              class="absolute inset-x-0 top-full z-20 mt-1 shadow-lg"
              @insert="onSourceSnippet"
            />
          </div>

          <LiveRegion :text="polite" />
          <LiveRegion role="alert" :text="assertive" class="sr-only" />

          <ReadinessNotice
            v-if="accountEntry"
            :entry="accountEntry"
            data-testid="editor-account-notice"
            @action="onSongbookAction"
          />
          <Alert
            v-if="recovery !== null && saveState.kind !== 'switched'"
            data-testid="editor-recovery"
          >
            <div class="col-start-2 flex flex-col gap-2">
              <span>{{ t('editor.recovery') }}</span>
              <span class="flex flex-wrap gap-2">
                <Button
                  :disabled="inert || savingCopy"
                  data-testid="restore-recovery"
                  @click="restoreRecovery"
                  >{{ t('action.restoreThem') }}</Button
                >
                <Button
                  variant="outline"
                  :disabled="inert || savingCopy"
                  @click="discardRecovery"
                  >{{ t('action.discard') }}</Button
                >
              </span>
            </div>
          </Alert>
          <Alert
            v-if="conflict !== null && saveState.kind !== 'switched'"
            variant="destructive"
            data-testid="editor-conflict"
          >
            <div class="col-start-2 flex flex-col gap-2">
              <span>{{ t(conflictKey(conflict)) }}</span>
              <span class="flex flex-wrap gap-2">
                <Button
                  v-if="conflict !== 'songDeleted'"
                  :disabled="inert || savingCopy"
                  @click="saveAsArrangement"
                >
                  {{ t('action.saveAsArrangement') }}
                </Button>
                <Button
                  v-if="conflict === 'changed'"
                  variant="outline"
                  :disabled="inert || savingCopy"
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
              <div
                v-if="!wide && showChords"
                class="rounded-lg border p-3"
                @keydown.escape.prevent="backToEditor"
              >
                <ChordPalette
                  ref="palette"
                  v-model:chosen-key="chosenPaletteKey"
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
              <div v-if="!wide && showSections" class="rounded-lg border p-3">
                <SectionsPanel
                  :key="`${binding.key}-${panelVersion}`"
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
                :key="binding.key"
                :session="binding.session"
                :inert="inert"
                @context="(context: VisualContext) => (visualContext = context)"
                @refused="onRefused"
                @unprojectable="onUnprojectable"
                @save="saveNow"
                @chord-entry="openChordEntry"
              />
              <template v-else-if="mode === 'source'">
                <LiveRegion
                  :text="lineIssue"
                  class="text-sm text-muted-foreground"
                  data-testid="source-line-issue"
                />
                <p
                  v-if="chartIssue !== null"
                  class="rounded-lg border bg-card p-3 text-sm text-card-foreground"
                  data-testid="source-chart-issue"
                >
                  {{ chartIssue }}
                </p>
                <SourceEditor
                  ref="source"
                  :key="binding.key"
                  :session="binding.session"
                  :inert="inert"
                  :completions="completions"
                  :scroll-margin-top="sourceScrollMarginTop"
                  @context="(context: SourceContext) => (sourceContext = context)"
                  @save="saveNow"
                  @refused="onSourceRefused"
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
                v-if="wide"
                ref="palette"
                v-model:chosen-key="chosenPaletteKey"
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
                v-if="wide"
                :key="`${binding.key}-${panelVersion}`"
                :text="text"
                :parsed="parsed"
                :cursor-line="target.line"
                :disabled="inert"
                @change="applySections"
              />
            </aside>
          </div>

          <SwitchAccountDialog v-model:open="switching" />
          <ConfirmDialog
            v-model:open="leaveOpen"
            :title="t('confirm.leave.title')"
            :body="
              t(
                riskOf(binding) === 'conflict'
                  ? 'confirm.leave.conflictBody'
                  : 'confirm.leave.body',
              )
            "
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
