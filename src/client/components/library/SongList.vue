<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import EmptyState from '@/components/EmptyState.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { setFlag } from '@/db/library/operations'
import {
  applyQuery,
  readQuery,
  STATUSES,
  writeQuery,
  type ListQuery,
  type Status,
} from '@/library/filters'
import { failureKey, languageName } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { useLibraryStore } from '@/stores/library'

import ExportPanel from './ExportPanel.vue'
import SongRow from './SongRow.vue'

/**
 * The song list behind Library and Drafts (B2 PLAN.md §6.1, LIB-03, LIB-04). The query lives in
 * the URL. Rows come 100 at a time; Select all means every song matching the filters.
 */
const props = defineProps<{ locked?: Status }>()

const PAGE = 100
const library = useLibraryStore()
const owner = useOwnerSession()
const route = useRoute()
const router = useRouter()

const query = computed<ListQuery>(() => readQuery(route.query, props.locked))
const search = ref(query.value.q)
watch(
  () => query.value.q,
  (value) => {
    if (value !== search.value) search.value = value
  },
)

function update(patch: Partial<ListQuery>): void {
  void router.replace({ query: writeQuery({ ...query.value, ...patch }, props.locked) })
}

let typing: ReturnType<typeof setTimeout> | undefined
function onSearch(value: string): void {
  search.value = value
  clearTimeout(typing)
  typing = setTimeout(() => {
    update({ q: value })
  }, 120)
}
onBeforeUnmount(() => {
  clearTimeout(typing)
})

const languages = computed(() =>
  [
    ...new Set(
      library.listSongs
        .map((song) => song.language)
        .filter((value): value is string => value !== null),
    ),
  ].sort(),
)
const tags = computed(() =>
  [...library.tagLabels.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label)),
)
const tagIdsOf = (songId: string): readonly string[] => library.tagIdsBySong.get(songId) ?? []

const hits = computed(() => (query.value.q.trim() === '' ? null : library.search(query.value.q)))
const results = computed(() => applyQuery(library.listSongs, query.value, tagIdsOf, hits.value))
/** Songs in this list before any search or filter: decides which empty state is true. */
const inScope = computed(() =>
  library.listSongs.filter((song) =>
    props.locked === 'drafts' ? song.isDraft && !song.isArchived : !song.isArchived,
  ),
)
const filtered = computed(
  () =>
    query.value.favorites ||
    query.value.language !== null ||
    query.value.tags.length > 0 ||
    (props.locked === undefined && query.value.status !== 'active'),
)

const limit = ref(PAGE)
watch(query, () => {
  limit.value = PAGE
})
const shown = computed(() => results.value.slice(0, limit.value))

const countLine = computed(() => {
  const n = results.value.length
  if (props.locked === 'drafts')
    return n === 1 ? t('drafts.count.one') : format('drafts.count.other', { count: n })
  return n === 1 ? t('library.count.one') : format('library.count.other', { count: n })
})

// Favorites ------------------------------------------------------------------------------------

const failure = ref<string | null>(null)
async function onFavorite(songId: string, value: boolean): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  const result = await setFlag(deps, songId, 'isFavorite', value)
  failure.value = result.kind === 'ok' ? null : t(failureKey(result.kind))
}

// Select and export ------------------------------------------------------------------------------

const selecting = ref(false)
const selected = ref(new Set<string>())
function toggle(songId: string, value: boolean): void {
  const next = new Set(selected.value)
  if (value) next.add(songId)
  else next.delete(songId)
  selected.value = next
}
const selectionKey = computed(() => [...selected.value].sort().join(','))
// A selection holds only songs that match the current search and filters, on any page, so an
// export never includes songs that are no longer listed (MR F8, OD3).
watch(results, (matching) => {
  const ids = new Set(matching.map((song) => song.id))
  if ([...selected.value].every((id) => ids.has(id))) return
  selected.value = new Set([...selected.value].filter((id) => ids.has(id)))
})
function selectAll(): void {
  selected.value = new Set(results.value.map((song) => song.id))
}
function doneSelecting(): void {
  selecting.value = false
  selected.value = new Set()
}

const leftOut = ref<readonly string[]>([])
// The "left out" line describes one prepared file; a new selection starts over, and a
// preparation still reading the old selection never writes its line afterwards.
let selectionRound = 0
watch(selectionKey, () => {
  selectionRound += 1
  leftOut.value = []
})
async function prepareBatch(kind: 'chordpro' | 'text') {
  const round = selectionRound
  const ids = [...selected.value]
  const songs = ids
    .map((id) => library.songsById.get(id))
    .filter((song) => song !== undefined)
    .map((song) => ({ id: song.id, title: song.title }))
  const [{ batchFiles }, { zipFile, batchName }] = await Promise.all([
    import('@/export/batch'),
    import('@/export/download'),
  ])
  const batch = await batchFiles(songs, await library.arrangementsOf(ids), kind, t('name.untitled'))
  if (round !== selectionRound) return null
  leftOut.value = batch.leftOut
  if (batch.files.length === 0) return null
  return zipFile(batchName(new Date()), batch.files)
}

function clearSearch(): void {
  search.value = ''
  update({ q: '' })
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="song-list">
    <EmptyState
      v-if="inScope.length === 0 && props.locked === 'drafts'"
      headline="empty.drafts.headline"
      body="empty.drafts.body"
    >
      <RouterLink :to="{ name: 'song-new', query: { draft: '1' } }" :class="buttonVariants()">
        {{ t('action.startDraft') }}
      </RouterLink>
    </EmptyState>
    <EmptyState
      v-else-if="library.listSongs.length === 0"
      headline="empty.library.headline"
      body="empty.library.body"
    >
      <RouterLink :to="{ name: 'song-new' }" :class="buttonVariants()">
        {{ t('action.newSong') }}
      </RouterLink>
      <RouterLink :to="{ name: 'import' }" :class="buttonVariants({ variant: 'outline' })">
        {{ t('action.importCharts') }}
      </RouterLink>
    </EmptyState>

    <template v-else>
      <div class="flex flex-col gap-3">
        <label class="flex flex-col gap-1">
          <span class="text-sm font-medium">{{ t('library.search.label') }}</span>
          <input
            type="search"
            data-testid="library-search"
            class="min-h-11 rounded-md border bg-background px-3"
            :value="search"
            @input="onSearch(($event.target as HTMLInputElement).value)"
          />
        </label>
        <p
          v-if="!library.indexReady && query.q !== ''"
          role="status"
          class="text-sm text-muted-foreground"
        >
          {{ t('library.search.preparing') }}
        </p>
        <div class="flex flex-wrap items-end gap-3">
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('library.sort.label') }}</span>
            <select
              class="min-h-11 rounded-md border bg-background px-2"
              :value="query.sort"
              @change="
                update({
                  sort:
                    ($event.target as HTMLSelectElement).value === 'recent' ? 'recent' : 'title',
                })
              "
            >
              <option value="title">{{ t('library.sort.title') }}</option>
              <option value="recent">{{ t('library.sort.recent') }}</option>
            </select>
          </label>
          <label v-if="props.locked === undefined" class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('library.filter.status') }}</span>
            <select
              class="min-h-11 rounded-md border bg-background px-2"
              data-testid="filter-status"
              :value="query.status"
              @change="
                update({
                  status:
                    STATUSES.find((s) => s === ($event.target as HTMLSelectElement).value) ??
                    'active',
                })
              "
            >
              <option value="active">{{ t('library.status.active') }}</option>
              <option value="drafts">{{ t('library.status.drafts') }}</option>
              <option value="archived">{{ t('library.status.archived') }}</option>
            </select>
          </label>
          <label v-if="languages.length > 0" class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('library.filter.language') }}</span>
            <select
              class="min-h-11 rounded-md border bg-background px-2"
              :value="query.language ?? ''"
              @change="update({ language: ($event.target as HTMLSelectElement).value || null })"
            >
              <option value="">{{ t('library.filter.anyLanguage') }}</option>
              <option v-for="language in languages" :key="language" :value="language">
                {{ languageName(language) }}
              </option>
            </select>
          </label>
          <label class="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              class="size-5"
              :checked="query.favorites"
              @change="update({ favorites: ($event.target as HTMLInputElement).checked })"
            />
            <span>{{ t('library.filter.favorites') }}</span>
          </label>
        </div>
        <div v-if="tags.length > 0" class="flex flex-wrap items-center gap-2">
          <span class="text-sm font-medium">{{ t('library.filter.tags') }}</span>
          <button
            v-for="tag in tags"
            :key="tag.id"
            type="button"
            :class="
              buttonVariants({ variant: query.tags.includes(tag.id) ? 'default' : 'outline' })
            "
            :aria-pressed="query.tags.includes(tag.id)"
            @click="
              update({
                tags: query.tags.includes(tag.id)
                  ? query.tags.filter((id) => id !== tag.id)
                  : [...query.tags, tag.id],
              })
            "
          >
            {{ tag.label }}
          </button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <p data-testid="song-count" class="text-sm text-muted-foreground">{{ countLine }}</p>
        <div class="flex flex-wrap gap-2">
          <template v-if="selecting">
            <Button variant="outline" @click="selectAll">
              {{ format('library.selectAll', { count: results.length }) }}
            </Button>
            <Button variant="outline" @click="doneSelecting">{{ t('library.selectDone') }}</Button>
          </template>
          <Button v-else-if="results.length > 0" variant="outline" @click="selecting = true">
            {{ t('library.select') }}
          </Button>
        </div>
      </div>

      <section
        v-if="selecting && selected.size > 0"
        class="flex flex-col gap-3 rounded-lg border p-4"
        data-testid="batch-export"
      >
        <p>{{ format('library.selectedCount', { count: selected.size }) }}</p>
        <div class="flex flex-wrap gap-4">
          <!-- Keyed by the selection, so a prepared file never outlives the songs it was made from. -->
          <ExportPanel
            :key="`c-${selectionKey}`"
            :label="t('export.chordpro')"
            :prepare="() => prepareBatch('chordpro')"
          />
          <ExportPanel
            :key="`t-${selectionKey}`"
            :label="t('export.plainText')"
            :prepare="() => prepareBatch('text')"
          />
        </div>
        <p class="text-sm text-muted-foreground">{{ t('export.notBackup') }}</p>
        <p v-if="leftOut.length > 0" class="text-sm">
          {{ format('export.leftOut', { titles: leftOut.join(', ') }) }}
        </p>
      </section>

      <p v-if="failure" role="alert" class="text-destructive">{{ failure }}</p>

      <EmptyState
        v-if="results.length === 0 && query.q.trim() !== ''"
        headline="empty.search.headline"
        body="empty.search.body"
        :params="{ query: query.q }"
      >
        <Button variant="outline" @click="clearSearch">{{ t('action.clearSearch') }}</Button>
      </EmptyState>
      <p v-else-if="results.length === 0 && filtered" role="status">
        {{ t('library.empty.filtered') }}
      </p>

      <ul v-if="shown.length > 0" class="rounded-lg border">
        <SongRow
          v-for="song in shown"
          :key="song.id"
          :song="song"
          :alternate-title="library.songsById.get(song.id)?.alternateTitle ?? null"
          :summary="library.summaryOf(song.id)"
          :tags="library.labelsOf(song.id)"
          :selecting="selecting"
          :selected="selected.has(song.id)"
          @favorite="(value) => onFavorite(song.id, value)"
          @select="(value) => toggle(song.id, value)"
        />
      </ul>
      <Button
        v-if="results.length > shown.length"
        variant="outline"
        class="self-center"
        @click="limit += PAGE"
      >
        {{ t('library.showMore') }}
      </Button>
    </template>
  </div>
</template>
