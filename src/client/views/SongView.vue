<script setup lang="ts">
import { ChevronDown, Ellipsis, Pencil, Play, Star } from '@lucide/vue'
import { useTitle } from '@vueuse/core'
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import RenameDialog from '@/components/library/RenameDialog.vue'
import ChartView from '@/components/music/ChartView.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NativeSelect } from '@/components/ui/native-select'
import { Toggle } from '@/components/ui/toggle'
import { documentTitle, documentTitleFor, format, t } from '@/copy/en'
import { localRevOf, TABLE_OF } from '@/db/library/records'
import {
  addArrangement,
  deleteArrangement,
  deleteSong,
  duplicateSong,
  renameArrangement,
  setFlag,
} from '@/db/library/operations'
import { resolveConflict } from '@/db/library/sync-operations'
import type { WriteResult } from '@/db/library/writes'
import type { ExportKind } from '@/export/batch'
import { failureKey, languageName } from '@/library/messages'
import { useSongDetail } from '@/library/use-song'
import type { ChartLayout } from '@/music'
import { readHeader } from '@/music/light'
import { useOwnerSession } from '@/library/use-owner'
import { useRouteHeading } from '@/library/use-route-heading'
import { isChunkLoadError } from '@/lib/chunk-error'
import { cn } from '@/lib/utils'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import { conflictSongId, isLiveArrangementConflict, orderConflicts } from '@/sync/conflict-display'

import { fitUtf16, LIMITS } from '../../shared/limits'

/**
 * One song (B2 PLAN.md §6.2): its details, its arrangements, the chart as written, and every
 * song action. Destructive actions are confirmed; nothing is called saved until it was.
 */
const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const account = useAccountStore()
const library = useLibraryStore()
const readiness = useReadinessStore()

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
const songConflictHeadline = computed(() => {
  const first = songConflicts.value[0]
  if (songConflicts.value.length > 1 || first === undefined) {
    return format('sync.conflict.multipleHeadline', { count: songConflicts.value.length })
  }
  const title = song.value?.title ?? 'Song'
  if (first.conflictReason === 'live-children') {
    return format('sync.conflict.liveChildrenHeadline', { title })
  }
  if (first.remoteDeleted === true || first.conflictReason === 'parent-deleted') {
    return format('sync.conflict.remoteDeletedHeadline', { title })
  }
  if (first.localDeleted === true) {
    return format('sync.conflict.localDeletedHeadline', { title })
  }
  return format('sync.conflict.headline', { title })
})
const songConflictBody = computed(() => {
  const first = songConflicts.value[0]
  if (songConflicts.value.length > 1 || first === undefined) return t('sync.conflict.multipleBody')
  if (first.conflictReason === 'live-children') return t('sync.conflict.liveChildrenBody')
  if (first.remoteDeleted === true || first.conflictReason === 'parent-deleted') {
    return t('sync.conflict.remoteDeletedBody')
  }
  if (first.localDeleted === true) return t('sync.conflict.localDeletedBody')
  if (songSingleLiveArr.value) return t('sync.conflict.body')
  if (first.entityType === 'song') return t('sync.conflict.songBody')
  return t('sync.conflict.entityBody')
})
const songQuickResolving = ref(false)
const songQuickError = ref<string | null>(null)

async function onSongQuickKeepBoth(): Promise<void> {
  const conflict = songConflicts.value[0]
  if (
    conflict === undefined ||
    !songSingleLiveArr.value ||
    songQuickResolving.value ||
    readiness.resuming
  ) {
    return
  }
  const deps = library.writeDeps()
  const db = library.access()?.library()?.db ?? null
  if (deps === null || db === null) return
  songQuickResolving.value = true
  songQuickError.value = null
  try {
    const liveRec = await db
      .table<{ readonly deletedAt: number | null; readonly localRev?: number }, string>(
        TABLE_OF.arrangement,
      )
      .get(conflict.entityId)
    const res = await resolveConflict(deps, {
      conflictId: conflict.id,
      choice: 'save-as-new',
      expectedLocalRev: liveRec === undefined ? null : localRevOf(liveRec),
      expectedLocalDeleted: liveRec === undefined ? true : liveRec.deletedAt !== null,
      expectedRemoteRevision: conflict.remoteRevision ?? null,
      copySuffix: t('sync.conflict.copySuffix'),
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

const summaryLine = computed(() => {
  const parts: string[] = []
  const h = header.value
  if (h !== null) {
    if (h.artists.length > 0) parts.push(h.artists.join(', '))
    if (h.key !== null) parts.push(h.key)
    if (h.tempo !== null) parts.push(h.tempo)
    if (h.time !== null) parts.push(h.time)
  }
  return parts.join(' · ')
})

const hasExtraDetails = computed(
  () =>
    details.value.length > 0 || (detail.value?.tags.length ?? 0) > 0 || Boolean(song.value?.notes),
)

// The chart, through the lazily loaded engine.
const layout = shallowRef<ChartLayout | null>(null)
watch(
  () => arrangement.value?.source,
  async (source) => {
    layout.value = null
    if (source === undefined) return
    // A missing engine chunk shows Reload; it never touches storage (MR F5).
    const music = await import('@/music').catch((error: unknown) => {
      if (isChunkLoadError(error)) readiness.reportChunkFailure()
      return null
    })
    if (music !== null && arrangement.value?.source === source) {
      layout.value = music.layoutChart(music.parseChart(source), {})
    }
  },
  { immediate: true },
)

function chooseArrangement(id: string): void {
  void router.replace({ query: { ...route.query, arrangement: id } })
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
        void router.push({ name: 'library' })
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
        <article v-else class="flex flex-col gap-4" data-testid="song-view">
          <Alert
            v-if="songConflicts.length > 0"
            role="status"
            class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            data-testid="song-conflict-notice"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p class="font-medium">{{ songConflictHeadline }}</p>
              <p class="text-sm leading-relaxed text-muted-foreground">{{ songConflictBody }}</p>
              <p v-if="songQuickError" class="text-sm text-destructive">{{ songQuickError }}</p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                class="min-h-11"
                :disabled="readiness.resuming || songQuickResolving"
                data-testid="song-conflict-compare"
                @click="account.openConflictDialog(songConflicts[0]?.id ?? null)"
              >
                {{ t('action.compareVersions') }}
              </Button>
              <Button
                v-if="songSingleLiveArr"
                variant="outline"
                class="min-h-11"
                :disabled="readiness.resuming || songQuickResolving"
                data-testid="song-conflict-keep-both"
                @click="onSongQuickKeepBoth"
              >
                {{ t('action.keepBothArrangements') }}
              </Button>
            </div>
          </Alert>

          <header class="flex flex-col gap-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <h1
                  id="song-heading"
                  ref="headingElement"
                  tabindex="-1"
                  class="text-xl font-semibold tracking-tight wrap-anywhere sm:text-2xl"
                >
                  {{ song.title }}
                </h1>
                <p v-if="song.alternateTitle" class="text-sm text-muted-foreground wrap-anywhere">
                  {{ song.alternateTitle }}
                </p>
              </div>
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
                  <Star :class="cn(song.isFavorite === 1 && 'fill-current')" aria-hidden="true" />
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
                          void router.push({
                            name: 'song-edit',
                            params: { songId: song.id },
                            query: selectedId ? { arrangement: selectedId } : {},
                          })
                        "
                      >
                        {{ t('action.editDetails') }}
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

            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <Badge variant="outline" data-testid="song-status">{{
                song.isArchived === 1
                  ? t('song.archived')
                  : song.isDraft === 1
                    ? t('song.draft')
                    : t('song.finished')
              }}</Badge>
              <span v-if="summaryLine" class="min-w-0 break-words">{{ summaryLine }}</span>
              <span v-else>{{ lastEdited }}</span>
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
            class="rounded-lg border bg-card p-3 text-sm"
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

          <LiveRegion role="alert" :text="message" class="text-destructive" />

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
              <label v-if="arrangements.length > 1" class="flex items-center gap-2 sm:max-w-sm">
                <span class="sr-only">{{ t('song.arrangement') }}</span>
                <NativeSelect
                  :model-value="selectedId ?? undefined"
                  :aria-label="t('song.arrangement')"
                  @update:model-value="(id) => id !== undefined && chooseArrangement(id)"
                >
                  <option v-for="entry in arrangements" :key="entry.id" :value="entry.id">
                    {{ entry.name }}
                  </option>
                </NativeSelect>
              </label>
              <ChartView v-if="layout" :layout="layout" />
              <RenameDialog
                v-model:open="renaming"
                :name="arrangement.name"
                :return-focus="moreTrigger"
                @rename="rename"
              />
            </template>
          </section>

          <ConfirmDialog
            v-model:open="confirmOpen"
            :title="confirmCopy.title"
            :body="confirmCopy.body"
            :confirm="confirmCopy.confirm"
            :destructive="confirmCopy.destructive"
            :return-focus="moreTrigger"
            @confirm="onConfirm"
          />
        </article>
      </template>
    </LibraryGate>
  </section>
</template>
