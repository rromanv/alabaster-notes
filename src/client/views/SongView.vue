<script setup lang="ts">
import { ArrowLeft, ChevronDown, Ellipsis, Pencil, Play, Star } from '@lucide/vue'
import { useTitle } from '@vueuse/core'
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import AddToSetlistDialog from '@/components/library/AddToSetlistDialog.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import RenameDialog from '@/components/library/RenameDialog.vue'
import ChartView from '@/components/music/ChartView.vue'
import ChordDiagramPopover from '@/components/music/ChordDiagramPopover.vue'
import SongMapRibbon from '@/components/music/SongMapRibbon.vue'
import TunerDialog from '@/components/performance/TunerDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NativeSelect } from '@/components/ui/native-select'
import { Toggle } from '@/components/ui/toggle'
import { documentTitle, documentTitleFor, format, t } from '@/copy/en'
import {
  addArrangement,
  deleteArrangement,
  deleteSong,
  duplicateSong,
  renameArrangement,
  setFlag,
} from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import type { AddSongsToSetlistItem } from '@/db/library/setlist-operations'
import { resolveConflict } from '@/db/library/sync-operations'
import type { WriteResult } from '@/db/library/writes'
import type { ExportKind } from '@/export/batch'
import { failureKey, languageName } from '@/library/messages'
import { NOTATION_LABELS, NOTATION_OPTIONS } from '@/library/notation-options'
import { buildSongMap } from '@/library/section-map'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { useSongDetail } from '@/library/use-song'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import type { ChartLayout, DisplayChord, ParsedChart } from '@/music'
import {
  formatDuration,
  formatKeyLabelInNotation,
  isNotationSystem,
  parseDurationSeconds,
  readHeader,
} from '@/music/light'
import {
  buildChordDiagramSelection,
  type ChordDiagramSelection,
} from '@/performance/chord-selection'
import { getSongListOrigin } from '@/router'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import {
  conflictSongId,
  conflictSummaryCopy,
  isLiveArrangementConflict,
  orderConflicts,
} from '@/sync/conflict-display'

import { fitUtf16, LIMITS } from '../../shared/limits'

/**
 * One song (B2 PLAN.md §6.2, E0-06–E0-08): responsive musical header with reliable Back button,
 * metadata/capo pills, clickable Song Map ribbon, left-accented section cards, and song actions.
 */
const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const account = useAccountStore()
const library = useLibraryStore()
const readiness = useReadinessStore()

const sectionIdPrefix = useId()
const songId = computed(() => String(route.params.songId ?? ''))

// Inline conflict notice scoped to this song and its arrangements/tags (C3 PLAN.md §3.4).
const songConflicts = computed(() =>
  orderConflicts(
    (library.syncSummary?.openConflicts ?? []).filter((c) => conflictSongId(c) === songId.value),
  ),
)
const songSingleLiveArr = computed(() => {
  const first = songConflicts.value[0]
  return (
    songConflicts.value.length === 1 &&
    first !== undefined &&
    isLiveArrangementConflict(first, library.songsById)
  )
})
const songConflictCopy = computed(() =>
  conflictSummaryCopy(
    songConflicts.value,
    library.songsById,
    library.syncSummary?.setlistsById ?? new Map(),
  ),
)
const songQuickResolving = ref(false)
const songQuickError = ref<string | null>(null)
const songStorageBlocked = computed(
  () => readiness.resuming || readiness.database !== 'open' || readiness.libraryStorage !== null,
)

async function onSongQuickKeepBoth(): Promise<void> {
  const conflict = songConflicts.value[0]
  const snap =
    conflict === undefined ? undefined : library.syncSummary?.openConflictSnapshots.get(conflict.id)
  if (
    conflict === undefined ||
    snap === undefined ||
    !songSingleLiveArr.value ||
    songQuickResolving.value ||
    songStorageBlocked.value
  ) {
    return
  }
  const deps = library.writeDeps()
  if (deps === null) return
  songQuickResolving.value = true
  songQuickError.value = null
  try {
    const res = await resolveConflict(deps, {
      conflictId: conflict.id,
      choice: 'save-as-new',
      expectedLocalRev: snap.localRev,
      expectedLocalDeleted: snap.localDeleted,
      expectedRemoteRevision: conflict.remoteRevision ?? null,
      copySuffix: t('sync.conflict.copySuffix'),
      fallbackSongTitle: t('sync.entity.song'),
      fallbackSetlistName: t('sync.entity.setlist'),
    })
    if (res.kind === 'changed') {
      account.openConflictDialog(conflict.id)
      return
    }
    if (res.kind !== 'ok') {
      songQuickError.value =
        res.kind === 'storage-full' ? t('storage.full') : t('sync.conflict.failed')
      return
    }
    account.announceSync(t('sync.conflict.resolved'))
    if (readiness.online) void account.syncNow()
  } finally {
    songQuickResolving.value = false
  }
}

const detail = useSongDetail(songId)
const song = computed(() => detail.value?.song ?? null)
const arrangements = computed(() => detail.value?.arrangements ?? [])
const selectedId = computed(() => {
  const wanted = route.query.arrangement
  return (
    arrangements.value.find((entry) => entry.id === wanted)?.id ?? arrangements.value[0]?.id ?? null
  )
})
const arrangement = computed(
  () => arrangements.value.find((entry) => entry.id === selectedId.value) ?? null,
)
const header = computed(() =>
  arrangement.value === null ? null : readHeader(arrangement.value.source),
)

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const lastEdited = computed(() =>
  song.value === null
    ? ''
    : format('song.lastEdited', {
        date: dateFormat.format(new Date(song.value.touchedAt ?? song.value.updatedAt)),
      }),
)

const details = computed(() => {
  const rows: { label: string; value: string }[] = []
  const h = header.value
  if (h !== null) {
    if (h.artists.length > 0) rows.push({ label: t('form.artist'), value: h.artists.join(', ') })
    if (h.composers.length > 0)
      rows.push({ label: t('form.composer'), value: h.composers.join(', ') })
    if (h.key !== null) rows.push({ label: t('form.key'), value: h.key })
    if (h.tempo !== null) rows.push({ label: t('form.tempo'), value: h.tempo })
    if (h.time !== null) rows.push({ label: t('form.time'), value: h.time })
    if (h.duration !== null) rows.push({ label: t('form.duration'), value: h.duration })
    if (h.copyright !== null) rows.push({ label: t('form.copyright'), value: h.copyright })
  }
  const s = song.value
  if (s?.language) rows.push({ label: t('form.language'), value: languageName(s.language) })
  if (s?.sourceReference) rows.push({ label: t('form.sourceReference'), value: s.sourceReference })
  return rows
})

const detailsOpen = ref(false)
const activeExport = ref<ExportKind>('chordpro')
const exportPanel = useTemplateRef<InstanceType<typeof ExportPanel>>('exportPanel')
const songMoreButton = useTemplateRef<{ $el: HTMLElement }>('songMoreButton')
const moreTrigger = (): HTMLElement | null => songMoreButton.value?.$el ?? null
watch(selectedId, () => {
  exportPanel.value?.reset()
})
function startExport(kind: ExportKind): void {
  activeExport.value = kind
  exportPanel.value?.start(() => prepare(kind))
}
function onExportDismiss(): void {
  void nextTick(() => {
    moreTrigger()?.focus()
  })
}

const artistsText = computed(() => {
  const artists = header.value?.artists ?? []
  return artists.length > 0 ? artists.join(', ') : null
})

const hasExtraDetails = computed(
  () =>
    details.value.length > 0 || (detail.value?.tags.length ?? 0) > 0 || Boolean(song.value?.notes),
)

const instrument = usePreference('instrument')
const notation = usePreference('notation')
const musicModule = shallowRef<typeof import('@/music') | null>(null)
const parsedChart = shallowRef<ParsedChart | null>(null)
const activeChord = shallowRef<ChordDiagramSelection | null>(null)
const tunerPreset = usePreference('perf.tunerPreset')
const tunerOpen = ref(false)

// The chart, through the lazily loaded engine.
watch(
  () => arrangement.value?.source,
  async (source) => {
    parsedChart.value = null
    activeChord.value = null
    if (source === undefined) return
    // A missing engine chunk shows Reload; it never touches storage (MR F5).
    const music = await import('@/music').catch((error: unknown) => {
      if (isChunkLoadError(error)) readiness.reportChunkFailure()
      return null
    })
    if (music !== null && arrangement.value?.source === source) {
      musicModule.value = music
      parsedChart.value = music.parseChart(source)
    }
  },
  { immediate: true },
)

const layout = computed<ChartLayout | null>(() => {
  const music = musicModule.value
  const parsed = parsedChart.value
  if (music === null || parsed === null) return null
  return music.layoutChart(parsed, { notation: notation.value.value })
})

const customChords = computed(() => {
  const music = musicModule.value
  const parsed = parsedChart.value
  if (music === null || parsed === null) return []
  return music.extractChordDefinitions(parsed).definitions
})

const displayedKeyPill = computed(() => {
  const currentLayout = layout.value
  const music = musicModule.value
  if (currentLayout?.soundingKey != null && music !== null) {
    return music.formatKeyInNotation(currentLayout.soundingKey, notation.value.value)
  }
  const raw = header.value?.key ?? null
  return raw === null ? null : formatKeyLabelInNotation(raw, notation.value.value)
})

watch([songId, selectedId, () => notation.value.value], () => {
  activeChord.value = null
})

function onNotationChange(value: unknown): void {
  if (readiness.resuming) return
  if (isNotationSystem(value)) void notation.set(value)
}

function onSelectChord(payload: {
  readonly mark: DisplayChord
  readonly anchor: HTMLElement
}): void {
  if (activeChord.value?.anchor === payload.anchor) {
    activeChord.value = null
    return
  }
  const music = musicModule.value
  const currentLayout = layout.value
  if (music === null || currentLayout === null) return
  activeChord.value = buildChordDiagramSelection(
    music,
    payload.mark,
    payload.anchor,
    currentLayout.capo,
    { notation: notation.value.value, customChords: customChords.value },
  )
}

const formattedDuration = computed(() => {
  const seconds = parseDurationSeconds(header.value?.duration)
  return seconds === null ? null : formatDuration(seconds)
})

const capoHint = computed(() => {
  const fret = layout.value?.capoHint ?? null
  return fret !== null && fret > 0 ? fret : null
})

const hasHeaderMeta = computed(
  () =>
    artistsText.value !== null ||
    header.value?.key != null ||
    header.value?.tempo != null ||
    header.value?.time != null ||
    formattedDuration.value !== null ||
    capoHint.value !== null,
)

const songMapEntries = computed(() =>
  layout.value === null ? [] : buildSongMap(layout.value.blocks),
)

function onBack(): void {
  const origin = getSongListOrigin()
  const historyBack =
    typeof window !== 'undefined' && typeof window.history.state?.back === 'string'
      ? (window.history.state.back as string)
      : null
  if (origin !== null && historyBack === origin.fullPath) {
    router.back()
    return
  }
  void router.push(
    origin !== null ? { name: origin.name, query: origin.query } : { name: 'library' },
  )
}

function chooseArrangement(id: string): void {
  void router.replace({ query: { ...route.query, arrangement: id } })
}

// Add to Setlist -------------------------------------------------------------------------------

const setlistDialogOpen = ref(false)
const statusMessage = ref<string | null>(null)
const addToSetlistItems = computed<readonly AddSongsToSetlistItem[]>(() => {
  if (song.value === null || arrangement.value === null) return []
  return [{ songId: song.value.id, arrangementId: arrangement.value.id }]
})

function onAddedToSetlist(payload: { readonly setlistName: string }): void {
  statusMessage.value = format('library.bulk.addedToSetlist.one', { name: payload.setlistName })
}

// Actions ----------------------------------------------------------------------------------------

const message = ref<string | null>(null)
async function act<T>(
  run: () => Promise<WriteResult<T>> | null,
  after?: (value: T) => void,
): Promise<void> {
  const pending = run()
  if (pending === null) {
    message.value = t(failureKey('stale'))
    return
  }
  const result = await pending
  if (result.kind === 'ok') {
    message.value = null
    after?.(result.value)
  } else {
    message.value = t(failureKey(result.kind))
  }
}
const deps = () => owner.deps()

function toggle(flag: 'isFavorite' | 'isDraft' | 'isArchived', value: boolean): void {
  void act(() => {
    const d = deps()
    return d === null ? null : setFlag(d, songId.value, flag, value)
  })
}

function duplicate(): void {
  const title = song.value?.title
  if (title === undefined) return
  void act(
    () => {
      const d = deps()
      return d === null
        ? null
        : duplicateSong(
            d,
            songId.value,
            fitUtf16(format('name.copy', { name: title }), LIMITS.title),
          )
    },
    (id) => {
      void router.push({ name: 'song', params: { songId: id } })
    },
  )
}

function addOne(): void {
  const from = arrangement.value
  if (from === null) return
  void act(
    () => {
      const d = deps()
      return d === null
        ? null
        : addArrangement(
            d,
            from.id,
            fitUtf16(format('name.copy', { name: from.name }), LIMITS.arrangementName),
          )
    },
    (id) => {
      chooseArrangement(id)
    },
  )
}

// The rename is checked against the arrangement as it was when the dialog opened, so a change
// made elsewhere while the dialog is open comes back as `changed` (B2 PLAN.md §5.2).
const renaming = ref(false)
const renameFrom = ref<{ id: string; localRev: number } | null>(null)
function startRename(): void {
  const current = arrangement.value
  if (current === null) return
  renameFrom.value = { id: current.id, localRev: localRevOf(current) }
  renaming.value = true
}
function rename(name: string): void {
  const from = renameFrom.value
  if (from === null) return
  void act(() => {
    const d = deps()
    return d === null ? null : renameArrangement(d, from.id, from.localRev, name)
  })
}

// What the open dialog confirms. It outlives the dialog's own close, which runs before the click.
// An arrangement is captured when the dialog opens, so confirming never acts on whatever happens to
// be selected by then (LIB-01, §6.2).
const confirming = ref<'song' | 'arrangement' | 'archive' | null>(null)
const confirmTarget = ref<{ id: string; name: string } | null>(null)
const confirmOpen = ref(false)
function ask(what: 'song' | 'arrangement' | 'archive'): void {
  const current = arrangement.value
  confirmTarget.value =
    what === 'arrangement' && current !== null ? { id: current.id, name: current.name } : null
  if (what === 'arrangement' && confirmTarget.value === null) return
  confirming.value = what
  confirmOpen.value = true
}
// The captured arrangement went away while the dialog was open: there is nothing left to confirm.
watch(
  () => arrangements.value.map((entry) => entry.id),
  (ids) => {
    const target = confirmTarget.value
    if (confirming.value === 'arrangement' && target !== null && !ids.includes(target.id)) {
      confirmOpen.value = false
      confirming.value = null
      confirmTarget.value = null
    }
  },
)
const confirmCopy = computed(() => {
  const title = song.value?.title ?? ''
  switch (confirming.value) {
    case 'song':
      return {
        title: format('confirm.deleteSong.title', { title }),
        body: t('confirm.deleteSong.body'),
        confirm: t('action.deleteSong'),
        destructive: true,
      }
    case 'arrangement':
      return {
        title: format('confirm.deleteArrangement.title', { name: confirmTarget.value?.name ?? '' }),
        body: t('confirm.deleteArrangement.body'),
        confirm: t('action.deleteArrangement'),
        destructive: true,
      }
    case 'archive':
      return {
        title: format('confirm.archive.title', { title }),
        body: t('confirm.archive.body'),
        confirm: t('action.archive'),
        destructive: false,
      }
    case null:
      return { title: '', body: '', confirm: '', destructive: false }
  }
})

function onConfirm(): void {
  const what = confirming.value
  confirming.value = null
  confirmOpen.value = false
  if (what === 'archive') toggle('isArchived', true)
  if (what === 'song') {
    void act(
      () => {
        const d = deps()
        return d === null ? null : deleteSong(d, songId.value)
      },
      () => {
        void router.replace({ name: 'library' })
      },
    )
  }
  if (what === 'arrangement') {
    const target = confirmTarget.value
    confirmTarget.value = null
    if (target === null) return
    void act(
      () => {
        const d = deps()
        return d === null ? null : deleteArrangement(d, target.id)
      },
      () => {
        const next = arrangements.value.find((entry) => entry.id !== target.id)
        if (next !== undefined) chooseArrangement(next.id)
      },
    )
  }
}

const headingElement = useTemplateRef<HTMLElement>('headingElement')
useRouteHeading(headingElement)

// The song's own title once it's read; the screen's title until then, so it's never empty. It
// reads nothing from the route, so leaving the screen can't overwrite the next one's (MR F27).
useTitle(
  computed(() => {
    if (detail.value?.song) return documentTitleFor(detail.value.song.title)
    if (detail.value !== undefined) return documentTitle('song.notFound')
    return documentTitle('nav.library')
  }),
  { restoreOnUnmount: false },
)

async function prepare(kind: ExportKind) {
  const current = arrangement.value
  const title = song.value?.title
  if (current === null || title === undefined) return null
  const [{ arrangementBase, sanitizeFilename }, { EXTENSIONS }, { textFile }] = await Promise.all([
    import('@/export/filename'),
    import('@/export/batch'),
    import('@/export/download'),
  ])
  const text =
    kind === 'text'
      ? (await import('@/export/plain-text')).plainText(current.source, title)
      : current.source
  const several = arrangements.value.length > 1
  const base = sanitizeFilename(arrangementBase(title, current.name, several), t('name.untitled'))
  return textFile(`${base}${EXTENSIONS[kind]}`, text)
}

function prepareActive() {
  return prepare(activeExport.value)
}
</script>

<template>
  <section :aria-labelledby="headingElement ? 'song-heading' : undefined" class="mx-auto max-w-3xl">
    <LibraryGate>
      <template v-if="detail !== undefined">
        <div v-if="song === null" class="flex flex-col gap-4">
          <h1
            id="song-heading"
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
        <article v-else class="flex flex-col gap-3.5" data-testid="song-view">
          <Alert
            v-if="songConflicts.length > 0"
            role="status"
            class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            data-testid="song-conflict-notice"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p class="font-medium">{{ songConflictCopy.headline }}</p>
              <p class="text-sm leading-relaxed text-muted-foreground">
                {{ songConflictCopy.body }}
              </p>
              <p v-if="songQuickError" class="text-sm text-destructive">{{ songQuickError }}</p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                class="min-h-11"
                :disabled="songStorageBlocked || songQuickResolving"
                data-testid="song-conflict-compare"
                @click="account.openConflictDialog(songConflicts[0]?.id ?? null)"
              >
                {{ t('action.compareVersions') }}
              </Button>
              <Button
                v-if="songSingleLiveArr"
                variant="outline"
                class="min-h-11"
                :disabled="songStorageBlocked || songQuickResolving"
                data-testid="song-conflict-keep-both"
                @click="onSongQuickKeepBoth"
              >
                {{ t('action.keepBothArrangements') }}
              </Button>
            </div>
          </Alert>

          <header class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                class="-ml-2 shrink-0 px-2.5 text-muted-foreground"
                data-testid="song-back"
                @click="onBack"
              >
                <ArrowLeft class="size-4" aria-hidden="true" />
                <span>{{ t('action.back') }}</span>
              </Button>

              <div
                class="flex shrink-0 items-center gap-1.5"
                role="group"
                :aria-label="t('song.actions')"
              >
                <RouterLink
                  v-if="arrangement !== null"
                  :to="{
                    name: 'perform-song',
                    params: { songId: song.id },
                    query: selectedId ? { arrangement: selectedId } : {},
                  }"
                  replace
                  :class="cn(buttonVariants({ variant: 'outline' }), 'px-3')"
                  :aria-label="t('action.perform')"
                  data-testid="perform-song"
                >
                  <Play class="size-4" aria-hidden="true" />
                  <span class="hidden sm:inline">{{ t('action.perform') }}</span>
                </RouterLink>
                <RouterLink
                  :to="{
                    name: 'song-chart',
                    params: { songId: song.id },
                    query: selectedId ? { arrangement: selectedId } : {},
                  }"
                  replace
                  :class="cn(buttonVariants(), 'px-3')"
                  :aria-label="t('action.editChart')"
                  data-testid="edit-chart"
                >
                  <Pencil class="size-4" aria-hidden="true" />
                  <span class="hidden sm:inline">{{ t('action.editChart') }}</span>
                </RouterLink>
                <Toggle
                  size="icon"
                  :model-value="song.isFavorite === 1"
                  :aria-label="format('song.favorite', { title: song.title })"
                  @update:model-value="(value) => toggle('isFavorite', value)"
                >
                  <Star
                    :class="
                      cn(
                        'size-4',
                        song.isFavorite === 1
                          ? 'fill-star-fill stroke-star-stroke'
                          : 'text-muted-foreground',
                      )
                    "
                    aria-hidden="true"
                  />
                </Toggle>
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button
                      ref="songMoreButton"
                      variant="outline"
                      size="icon"
                      :aria-label="t('song.moreActions')"
                      data-testid="song-more"
                    >
                      <Ellipsis aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    :inert="readiness.resuming"
                    data-testid="song-menu"
                  >
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{{ t('song.group.song') }}</DropdownMenuLabel>
                      <DropdownMenuItem
                        @select="
                          void router.replace({
                            name: 'song-edit',
                            params: { songId: song.id },
                            query: selectedId ? { arrangement: selectedId } : {},
                          })
                        "
                      >
                        {{ t('action.editDetails') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        v-if="arrangement !== null"
                        @select="setlistDialogOpen = true"
                      >
                        {{ t('action.addToSetlist') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem data-testid="song-open-tuner" @select="tunerOpen = true">
                        {{ t('tuner.title') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="toggle('isDraft', song.isDraft !== 1)">
                        {{ song.isDraft === 1 ? t('action.markFinished') : t('action.markDraft') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="duplicate">
                        {{ t('action.duplicateSong') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        v-if="song.isArchived === 1"
                        @select="toggle('isArchived', false)"
                      >
                        {{ t('action.restore') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem v-else @select="ask('archive')">
                        {{ t('action.archive') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" @select="ask('song')">
                        {{ t('action.deleteSong') }}
                      </DropdownMenuItem>
                    </DropdownMenuGroup>

                    <template v-if="arrangement !== null">
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>{{ t('song.group.arrangement') }}</DropdownMenuLabel>
                        <DropdownMenuItem @select="addOne">
                          {{ t('action.addArrangement') }}
                        </DropdownMenuItem>
                        <DropdownMenuItem @select="startRename">
                          {{ t('action.renameArrangement') }}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          v-if="arrangements.length > 1"
                          variant="destructive"
                          @select="ask('arrangement')"
                        >
                          {{ t('action.deleteArrangement') }}
                        </DropdownMenuItem>
                      </DropdownMenuGroup>

                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>{{ t('song.group.export') }}</DropdownMenuLabel>
                        <DropdownMenuItem
                          data-testid="song-print"
                          @select="
                            void router.replace({
                              name: 'song-print',
                              params: { songId: song.id },
                              query: selectedId ? { arrangement: selectedId } : {},
                            })
                          "
                        >
                          {{ t('print.action.printNow') }}
                        </DropdownMenuItem>
                        <DropdownMenuItem @select="startExport('chordpro')">
                          {{ t('export.chordpro') }}
                        </DropdownMenuItem>
                        <DropdownMenuItem @select="startExport('text')">
                          {{ t('export.plainText') }}
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </template>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            <div class="flex flex-col gap-0.5">
              <h1
                id="song-heading"
                ref="headingElement"
                tabindex="-1"
                class="text-2xl font-semibold tracking-tight wrap-anywhere"
              >
                {{ song.title }}
              </h1>
              <p v-if="song.alternateTitle" class="text-sm text-muted-foreground wrap-anywhere">
                {{ song.alternateTitle }}
              </p>
              <p
                v-if="artistsText"
                class="text-sm text-muted-foreground wrap-anywhere"
                data-testid="song-artist"
              >
                {{ artistsText }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 text-sm">
              <span
                v-if="displayedKeyPill"
                class="rounded-md bg-key-pill px-2 py-0.5 font-mono text-xs font-semibold text-key-pill-fg"
                data-testid="song-key-pill"
              >
                {{ displayedKeyPill }}
              </span>
              <span
                v-if="capoHint !== null"
                class="rounded-md bg-raised px-2 py-0.5 text-xs font-medium text-foreground"
                data-testid="song-capo-pill"
              >
                {{ format('setlist.entry.capoFret', { fret: capoHint }) }}
              </span>
              <span
                v-if="header?.tempo"
                class="rounded-md bg-raised px-2 py-0.5 text-xs font-medium text-foreground"
                data-testid="song-tempo-pill"
              >
                {{ header.tempo }}
              </span>
              <span
                v-if="header?.time"
                class="rounded-md bg-raised px-2 py-0.5 text-xs font-medium text-foreground"
                data-testid="song-time-pill"
              >
                {{ header.time }}
              </span>
              <span
                v-if="formattedDuration !== null"
                class="rounded-md bg-raised px-2 py-0.5 text-xs font-medium text-foreground tabular-nums"
                data-testid="song-duration-pill"
              >
                {{ formattedDuration }}
              </span>
              <Badge variant="outline" data-testid="song-status">{{
                song.isArchived === 1
                  ? t('song.archived')
                  : song.isDraft === 1
                    ? t('song.draft')
                    : t('song.finished')
              }}</Badge>
              <span v-if="!hasHeaderMeta" class="text-xs text-muted-foreground">
                {{ lastEdited }}
              </span>
              <button
                v-if="hasExtraDetails"
                type="button"
                class="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                :aria-expanded="detailsOpen ? 'true' : 'false'"
                aria-controls="song-details-panel"
                data-testid="toggle-details"
                @click="detailsOpen = !detailsOpen"
              >
                <span>{{ t('song.details') }}</span>
                <ChevronDown
                  :class="cn('size-4 transition-transform', detailsOpen && 'rotate-180')"
                  aria-hidden="true"
                />
              </button>
            </div>
          </header>

          <section
            v-if="detailsOpen && hasExtraDetails"
            id="song-details-panel"
            aria-labelledby="song-details-heading"
            class="rounded-xl border bg-card p-3.5 text-sm"
            data-testid="song-details-panel"
          >
            <h2 id="song-details-heading" class="sr-only">{{ t('song.details') }}</h2>
            <dl v-if="details.length > 0" class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
              <template v-for="row in details" :key="row.label">
                <dt class="text-muted-foreground">{{ row.label }}</dt>
                <dd class="break-words">{{ row.value }}</dd>
              </template>
            </dl>
            <p class="mt-2 text-xs text-muted-foreground">{{ lastEdited }}</p>
            <p v-if="detail.tags.length > 0" class="mt-3 flex flex-wrap gap-2">
              <span class="sr-only">{{ t('song.tags') }}</span>
              <Badge v-for="tag in detail.tags" :key="tag.id" variant="secondary">
                {{ tag.label }}
              </Badge>
            </p>
            <div v-if="song.notes" class="mt-3">
              <h3 class="text-sm font-medium">{{ t('song.notes') }}</h3>
              <p class="whitespace-pre-wrap">{{ song.notes }}</p>
            </div>
          </section>

          <LiveRegion role="alert" :text="message" class="text-sm text-destructive" />
          <LiveRegion
            :text="statusMessage"
            class="sr-only"
            data-testid="song-status-announcement"
          />

          <ExportPanel
            v-if="arrangement !== null"
            ref="exportPanel"
            :label="activeExport === 'chordpro' ? t('export.chordpro') : t('export.plainText')"
            :prepare="prepareActive"
            triggered
            @dismiss="onExportDismiss"
          />

          <section aria-labelledby="song-chart-heading" class="flex flex-col gap-3">
            <h2 id="song-chart-heading" class="sr-only">{{ t('song.chart') }}</h2>
            <p v-if="arrangement === null">{{ t('song.noChart') }}</p>
            <template v-else>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label
                  v-if="arrangements.length > 1"
                  class="flex min-w-0 flex-1 items-center gap-2 sm:max-w-sm"
                >
                  <span class="sr-only">{{ t('song.arrangement') }}</span>
                  <NativeSelect
                    class="min-h-11 w-full"
                    :model-value="selectedId ?? undefined"
                    :aria-label="t('song.arrangement')"
                    @update:model-value="(id) => id !== undefined && chooseArrangement(id)"
                  >
                    <option v-for="entry in arrangements" :key="entry.id" :value="entry.id">
                      {{ entry.name }}
                    </option>
                  </NativeSelect>
                </label>
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button
                      type="button"
                      variant="outline"
                      class="min-h-11 gap-1.5 sm:ml-auto"
                      :disabled="readiness.resuming"
                      data-testid="song-notation"
                    >
                      <span class="sr-only">{{ t('settings.notation') }}</span>
                      <span>{{ t(NOTATION_LABELS[notation.value.value]) }}</span>
                      <ChevronDown class="size-4 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" data-testid="song-notation-menu">
                    <DropdownMenuLabel>{{ t('settings.notation') }}</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      :model-value="notation.value.value"
                      @update:model-value="onNotationChange"
                    >
                      <DropdownMenuRadioItem
                        v-for="option in NOTATION_OPTIONS"
                        :key="option.value"
                        :value="option.value"
                        :data-testid="`song-notation-${option.value}`"
                      >
                        {{ t(option.labelKey) }}
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <SongMapRibbon
                v-if="layout && songMapEntries.length >= 2"
                :entries="songMapEntries"
                :section-id-prefix="sectionIdPrefix"
              />
              <ChartView
                v-if="layout"
                :layout="layout"
                :section-id-prefix="sectionIdPrefix"
                interactive-chords
                @select-chord="onSelectChord"
              />
              <ChordDiagramPopover
                :selection="activeChord"
                :default-instrument="instrument.value.value"
                @close="activeChord = null"
              />
              <RenameDialog
                v-model:open="renaming"
                :name="arrangement.name"
                :return-focus="moreTrigger"
                @rename="rename"
              />
            </template>
          </section>

          <AddToSetlistDialog
            v-model:open="setlistDialogOpen"
            :items="addToSetlistItems"
            :return-focus="moreTrigger"
            @added="onAddedToSetlist"
          />

          <ConfirmDialog
            v-model:open="confirmOpen"
            :title="confirmCopy.title"
            :body="confirmCopy.body"
            :confirm="confirmCopy.confirm"
            :destructive="confirmCopy.destructive"
            :return-focus="moreTrigger"
            @confirm="onConfirm"
          />

          <TunerDialog
            v-model:open="tunerOpen"
            :preset="tunerPreset.value.value"
            :return-focus="moreTrigger"
            @update:preset="(p) => void tunerPreset.set(p)"
          />
        </article>
      </template>
    </LibraryGate>
  </section>
</template>
