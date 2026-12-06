<script setup lang="ts">
import { Star } from '@lucide/vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import RenameDialog from '@/components/library/RenameDialog.vue'
import ChartView from '@/components/music/ChartView.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { localRevOf } from '@/db/library/records'
import {
  addArrangement,
  deleteArrangement,
  deleteSong,
  duplicateSong,
  renameArrangement,
  setFlag,
} from '@/db/library/operations'
import type { WriteResult } from '@/db/library/writes'
import type { ExportKind } from '@/export/batch'
import { failureKey, languageName } from '@/library/messages'
import { useSongDetail } from '@/library/use-song'
import type { ChartLayout } from '@/music'
import { readHeader } from '@/music/light'
import { useOwnerSession } from '@/library/use-owner'
import { isChunkLoadError } from '@/lib/chunk-error'
import { useReadinessStore } from '@/stores/readiness'

/**
 * One song (B2 PLAN.md §6.2): its details, its arrangements, the chart as written, and every
 * song action. Destructive actions are confirmed; nothing is called saved until it was.
 */
const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const readiness = useReadinessStore()

const songId = computed(() => String(route.params.songId ?? ''))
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
        : duplicateSong(d, songId.value, format('name.copy', { name: title }).slice(0, 300))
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
        : addArrangement(d, from.id, format('name.copy', { name: from.name }).slice(0, 120))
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
      }
    case 'arrangement':
      return {
        title: format('confirm.deleteArrangement.title', { name: confirmTarget.value?.name ?? '' }),
        body: t('confirm.deleteArrangement.body'),
        confirm: t('action.deleteArrangement'),
      }
    case 'archive':
      return {
        title: format('confirm.archive.title', { title }),
        body: t('confirm.archive.body'),
        confirm: t('action.archive'),
      }
    case null:
      return { title: '', body: '', confirm: '' }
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
</script>

<template>
  <section aria-labelledby="song-heading" class="mx-auto max-w-3xl">
    <LibraryGate>
      <template v-if="detail !== undefined">
        <div v-if="song === null" class="flex flex-col gap-4">
          <h1 id="song-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
            {{ t('song.notFound') }}
          </h1>
          <RouterLink :to="{ name: 'library' }" :class="buttonVariants({ variant: 'outline' })">
            {{ t('song.backToLibrary') }}
          </RouterLink>
        </div>
        <article v-else class="flex flex-col gap-6" data-testid="song-view">
          <header class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h1
                id="song-heading"
                tabindex="-1"
                class="text-2xl font-semibold tracking-tight break-words"
              >
                {{ song.title }}
              </h1>
              <p v-if="song.alternateTitle" class="text-muted-foreground">
                {{ song.alternateTitle }}
              </p>
              <p class="mt-1 flex flex-wrap gap-2 text-sm text-muted-foreground">
                <span data-testid="song-status">{{
                  song.isArchived === 1
                    ? t('song.archived')
                    : song.isDraft === 1
                      ? t('song.draft')
                      : t('song.finished')
                }}</span>
                <span>{{ lastEdited }}</span>
              </p>
            </div>
            <button
              type="button"
              :class="buttonVariants({ variant: 'ghost', size: 'icon' })"
              :aria-pressed="song.isFavorite === 1"
              :aria-label="
                format(song.isFavorite === 1 ? 'song.unfavorite' : 'song.favorite', {
                  title: song.title,
                })
              "
              @click="toggle('isFavorite', song.isFavorite !== 1)"
            >
              <Star :class="song.isFavorite === 1 ? 'fill-current' : ''" aria-hidden="true" />
            </button>
          </header>

          <p v-if="message" role="alert" class="text-destructive">{{ message }}</p>

          <section aria-labelledby="song-details-heading">
            <h2 id="song-details-heading" class="text-lg font-semibold">{{ t('song.details') }}</h2>
            <dl v-if="details.length > 0" class="mt-2 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
              <template v-for="row in details" :key="row.label">
                <dt class="text-muted-foreground">{{ row.label }}</dt>
                <dd class="break-words">{{ row.value }}</dd>
              </template>
            </dl>
            <p v-if="detail.tags.length > 0" class="mt-2 flex flex-wrap gap-2">
              <span class="sr-only">{{ t('song.tags') }}</span>
              <span
                v-for="tag in detail.tags"
                :key="tag.id"
                class="rounded bg-muted px-2 py-0.5 text-sm"
              >
                {{ tag.label }}
              </span>
            </p>
            <div v-if="song.notes" class="mt-3">
              <h3 class="text-sm font-medium">{{ t('song.notes') }}</h3>
              <p class="whitespace-pre-wrap">{{ song.notes }}</p>
            </div>
          </section>

          <div class="flex flex-wrap gap-2" role="group" :aria-label="t('song.actions')">
            <RouterLink
              :to="{
                name: 'song-edit',
                params: { songId: song.id },
                query: selectedId ? { arrangement: selectedId } : {},
              }"
              :class="buttonVariants()"
            >
              {{ t('action.editDetails') }}
            </RouterLink>
            <Button variant="outline" @click="toggle('isDraft', song.isDraft !== 1)">
              {{ song.isDraft === 1 ? t('action.markFinished') : t('action.markDraft') }}
            </Button>
            <Button variant="outline" @click="duplicate">{{ t('action.duplicateSong') }}</Button>
            <Button
              v-if="song.isArchived === 1"
              variant="outline"
              @click="toggle('isArchived', false)"
            >
              {{ t('action.restore') }}
            </Button>
            <Button v-else variant="outline" @click="ask('archive')">{{
              t('action.archive')
            }}</Button>
            <Button variant="outline" @click="ask('song')">{{ t('action.deleteSong') }}</Button>
          </div>

          <section aria-labelledby="song-chart-heading" class="flex flex-col gap-3">
            <h2 id="song-chart-heading" class="text-lg font-semibold">{{ t('song.chart') }}</h2>
            <p v-if="arrangement === null">{{ t('song.noChart') }}</p>
            <template v-else>
              <label v-if="arrangements.length > 1" class="flex flex-col gap-1">
                <span class="text-sm font-medium">{{ t('song.arrangement') }}</span>
                <select
                  class="min-h-11 rounded-md border bg-background px-2"
                  :value="selectedId"
                  @change="chooseArrangement(($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="entry in arrangements" :key="entry.id" :value="entry.id">
                    {{ entry.name }}
                  </option>
                </select>
              </label>
              <div class="flex flex-wrap gap-2">
                <Button variant="outline" @click="addOne">{{ t('action.addArrangement') }}</Button>
                <Button variant="outline" @click="startRename">{{
                  t('action.renameArrangement')
                }}</Button>
                <Button
                  v-if="arrangements.length > 1"
                  variant="outline"
                  @click="ask('arrangement')"
                >
                  {{ t('action.deleteArrangement') }}
                </Button>
              </div>
              <div class="flex flex-wrap gap-4">
                <ExportPanel
                  :key="`c-${selectedId}`"
                  :label="t('export.chordpro')"
                  :prepare="() => prepare('chordpro')"
                />
                <ExportPanel
                  :key="`t-${selectedId}`"
                  :label="t('export.plainText')"
                  :prepare="() => prepare('text')"
                />
              </div>
              <ChartView v-if="layout" :layout="layout" />
              <RenameDialog v-model:open="renaming" :name="arrangement.name" @rename="rename" />
            </template>
          </section>

          <ConfirmDialog
            v-model:open="confirmOpen"
            :title="confirmCopy.title"
            :body="confirmCopy.body"
            :confirm="confirmCopy.confirm"
            @confirm="onConfirm"
          />
        </article>
      </template>
    </LibraryGate>
  </section>
</template>
