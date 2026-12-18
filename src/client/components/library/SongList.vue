<script setup lang="ts">
import { Check, LibraryBig, NotebookPen, Search, SlidersHorizontal, Star, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import EmptyState from '@/components/EmptyState.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { compareStrings, format, formatNumber, formatPlural, t } from '@/copy'
import { readSongExport } from '@/db/library/live'
import { deleteSongs, setFlag, setSongsFlag } from '@/db/library/operations'
import type { AddSongsToSetlistItem } from '@/db/library/setlist-operations'
import {
  applyQuery,
  MAX_SEARCH_LENGTH,
  readQuery,
  SORTS,
  STATUSES,
  writeQuery,
  type ListQuery,
  type ListSong,
} from '@/library/filters'
import { failureKey, languageName } from '@/library/messages'
import { applySearch, currentSearch, forgetSearch, searchReset } from '@/library/private-search'
import { useListReturn, visibleBottom } from '@/library/use-list-return'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { cn } from '@/lib/utils'
import { navigateList } from '@/router'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import AddToSetlistDialog from './AddToSetlistDialog.vue'
import BulkActionBar from './BulkActionBar.vue'
import BulkTagDialog from './BulkTagDialog.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import ExportPanel from './ExportPanel.vue'
import SongRow from './SongRow.vue'

/**
 * The song list behind Library (B2 PLAN.md §6.1, E0-02–E0-05).
 * Search, Favorites quick toggle, and portaled Filters Popover live on one compact row;
 * rows support touch swipe actions and multi-select atomic bulk management.
 */
const LARGE_DELETE_THRESHOLD = 25
const library = useLibraryStore()
const readiness = useReadinessStore()
const owner = useOwnerSession()
const route = useRoute()
const router = useRouter()

const filters = computed(() => readQuery(route.query))
const query = computed(() => {
  const applied = currentSearch(library.session)
  return { ...filters.value, q: applied?.text ?? '', searchSort: applied?.order ?? 'relevance' }
})
const search = ref(query.value.q)
const searching = computed(() => query.value.q.trim() !== '')
const sort = computed(() => (searching.value ? query.value.searchSort : query.value.sort))

let typing: ReturnType<typeof setTimeout> | undefined
function clearTyping(): void {
  if (typing !== undefined) {
    clearTimeout(typing)
    typing = undefined
  }
}

function commitSearch(order?: string): void {
  clearTyping()
  if (library.session === null) return
  const next =
    search.value.trim() === ''
      ? 'relevance'
      : (SORTS.find((item) => item === order) ?? query.value.searchSort)
  if (search.value !== query.value.q || next !== query.value.searchSort)
    applySearch(library.session, search.value, next)
}

function update(patch: Partial<ListQuery>, order?: string): void {
  // A sort change can land while the first (or last) keystroke is still debouncing.
  commitSearch(order)
  if (searching.value && Object.keys(patch).length === 0) return
  const next = { ...filters.value, ...patch }
  if (!searching.value && order !== undefined) next.sort = order === 'recent' ? 'recent' : 'title'
  navigateList(router, { query: writeQuery(next) })
}

function onSearch(value: string): void {
  // A paste can be split at a surrogate pair.
  search.value = value.slice(0, MAX_SEARCH_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
  clearTyping()
  typing = setTimeout(commitSearch, 120)
}
watch(
  searchReset,
  () => {
    clearTyping()
    search.value = ''
    // The page may freeze or navigate away before Vue flushes Input's passive model.
    const input = document.querySelector<HTMLInputElement>('#library-search')
    if (input) input.value = ''
    const miss = document.querySelector<HTMLElement>(
      '[data-private-search] [data-slot="empty-title"]',
    )
    if (miss) miss.textContent = ''
  },
  { flush: 'sync' },
)
onBeforeUnmount(clearTyping)

const filtersOpen = ref(false)
const openSwipeId = ref<string | null>(null)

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
    .sort((a, b) => compareStrings(a.label, b.label)),
)
const tagIdsOf = (songId: string): readonly string[] => library.tagIdsBySong.get(songId) ?? []

const hits = computed(() => (searching.value ? library.search(query.value.q) : null))
const results = computed(() =>
  applyQuery(library.listSongs, query.value, tagIdsOf, hits.value, query.value.searchSort),
)
// Preserve membership across the live read and index update so the same results share one grace period.
const matchingIds = computed<ReadonlySet<string>>((previous) => {
  const rows = results.value
  if (previous?.size === rows.length && rows.every((row) => previous.has(row.id))) return previous
  return new Set(rows.map((row) => row.id))
})
const filtered = computed(
  () =>
    query.value.favorites ||
    query.value.language !== null ||
    query.value.tags.length > 0 ||
    query.value.status !== 'active',
)
const emptyDraftsView = computed(
  () =>
    query.value.status === 'drafts' &&
    results.value.length === 0 &&
    !searching.value &&
    !query.value.favorites &&
    query.value.language === null &&
    query.value.tags.length === 0,
)

const activeFilterCount = computed(() => {
  let count = 0
  if (sort.value !== (searching.value ? 'relevance' : 'title')) count += 1
  if (query.value.status !== 'active') count += 1
  if (query.value.language !== null) count += 1
  count += query.value.tags.length
  return count
})

interface ActiveChip {
  readonly key: string
  readonly label: string
  readonly remove: () => void
}

const activeChips = computed<readonly ActiveChip[]>(() => {
  const chips: ActiveChip[] = []
  if (query.value.favorites) {
    chips.push({
      key: 'favorites',
      label: t('library.filter.favorites'),
      remove: () => {
        update({ favorites: false })
      },
    })
  }
  if (query.value.status !== 'active') {
    const label =
      query.value.status === 'drafts' ? t('library.status.drafts') : t('library.status.archived')
    chips.push({
      key: `status:${query.value.status}`,
      label,
      remove: () => {
        update({ status: 'active' })
      },
    })
  }
  if (query.value.language !== null) {
    chips.push({
      key: `lang:${query.value.language}`,
      label: languageName(query.value.language),
      remove: () => {
        update({ language: null })
      },
    })
  }
  for (const tagId of query.value.tags) {
    const label = library.tagLabels.get(tagId)
    if (label === undefined) continue
    chips.push({
      key: `tag:${tagId}`,
      label,
      remove: () => {
        update({ tags: query.value.tags.filter((id) => id !== tagId) })
      },
    })
  }
  return chips
})

function clearFilters(): void {
  update({ status: 'active', language: null, tags: [] }, 'relevance')
}

const sortLabel = computed(() => t(`library.sort.${sort.value}`))

const listEl = ref<HTMLElement | null>(null)
const songCountEl = ref<HTMLElement | null>(null)
const { limit, showMore, highlight, restoring, skipScroll } = useListReturn({
  results,
  query,
  searching,
  fallbackFocusTarget,
  rowLinkTarget,
  clearTyping,
  clearReturnedSearch() {
    // Don't replace a focused input or discard text still in its debounce window.
    if (typing !== undefined || search.value !== query.value.q) return
    search.value = ''
    commitSearch()
  },
})
watch(query, () => (openSwipeId.value = null))
const shown = computed(() => results.value.slice(0, limit.value))

const countLine = computed(() => {
  const n = results.value.length
  if (query.value.status === 'drafts')
    return n === 1 ? t('drafts.count.one') : format('drafts.count.other', { count: n })
  return n === 1 ? t('library.count.one') : format('library.count.other', { count: n })
})

const incomplete = computed(() => searching.value && !library.indexReady)
const degraded = computed(() => searching.value && library.indexState === 'degraded')
const canRetry = computed(
  () =>
    searching.value &&
    library.canRetryIndex &&
    readiness.gate.kind === 'content' &&
    readiness.recovery === null,
)
// Avoid announcing an unchanged positive count twice on a quick favorite or sync update.
const keepCount = ref(false)
watch(
  [query, () => library.indexState, matchingIds],
  ([next, state, ids], [prior, before, oldIds], cleanup) => {
    keepCount.value = false
    if (state !== 'updating' || before !== 'ready' || next !== prior || !searching.value) return
    if (ids.size === 0 || ids !== oldIds) return
    keepCount.value = true
    const timer = setTimeout(() => (keepCount.value = false), 250)
    cleanup(() => {
      clearTimeout(timer)
    })
  },
)
const feedback = computed(() => {
  if (!incomplete.value || keepCount.value) return countLine.value
  if (degraded.value) {
    if (!canRetry.value) return t('library.search.limited')
    return library.index() === null ? t('library.search.titlesOnly') : t('library.search.delayed')
  }
  return library.indexState === 'building'
    ? t('library.search.preparing')
    : t('library.search.updating')
})
const mounted = ref(false)
onMounted(() => (mounted.value = true))
onBeforeUnmount(() => (mounted.value = false))
const announcement = computed(() => {
  if (!mounted.value || library.listSongs.length === 0) return null
  if (!searching.value) return countLine.value
  return format('library.search.summary', { results: feedback.value, order: sortLabel.value })
})

function retrySearch(): void {
  document.getElementById('library-search')?.focus()
  library.retryIndex()
}

// Single-row favorite & status announcements ---------------------------------------------------

const failure = ref<string | null>(null)
const confirmationChanged = Symbol('confirmationChanged')
const statusMessage = ref<string | typeof confirmationChanged | null>(null)
const bulkBusy = ref(false)

// Only an explicit keyboard action should advance through the list. A live removal
// of the same control (including after canceling a return) still uses the summary.
let traversal: { control: HTMLElement; favoriteId: string | null; events: AbortController } | null =
  null

function cancelTraversal(): void {
  traversal?.events.abort()
  traversal = null
}

function advanceFrom(control: HTMLElement, favoriteId: string | null): void {
  cancelTraversal()
  const events = new AbortController()
  traversal = { control, favoriteId, events }
  // The live read can lag behind the gesture. Yield even to events outside this list.
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'focusout', 'pagehide']) {
    window.addEventListener(type, cancelTraversal, { capture: true, signal: events.signal })
  }
}
onBeforeUnmount(cancelTraversal)
watch([query, searchReset, () => library.session, router.currentRoute], cancelTraversal, {
  flush: 'sync',
})

function onShowMore(event: MouseEvent): void {
  const control = event.currentTarget
  if (event.detail === 0 && control instanceof HTMLElement && control === document.activeElement)
    advanceFrom(control, null)
  showMore()
}

function takeNextTitle(control: HTMLElement, rows: ListSong[], previous: ListSong[]) {
  if (!traversal || traversal.control !== control || rows === previous) return
  const { favoriteId } = traversal
  // Index updates can precede the live read that actually removes the favorite.
  if (favoriteId !== null) {
    const retained = rows.find((song) => song.id === favoriteId)
    if (retained) {
      if (retained.isFavorite !== previous.find((song) => song.id === favoriteId)?.isFavorite)
        cancelTraversal()
      return
    }
  }
  cancelTraversal()
  if (favoriteId === null) return rows[previous.length]
  const index = previous.findIndex((song) => song.id === favoriteId)
  return rows[Math.min(index, rows.length - 1)]
}

// The return owns focus until canceled. Otherwise protect just the control focused
// immediately before this render, including when clearing search removes the toolbar.
watch(
  [shown, () => library.indexState, router.currentRoute, () => library.session, searchReset],
  async ([rows, , entry, session, reset], [previous, , oldEntry, owner, oldReset]) => {
    if (restoring.value || entry !== oldEntry || session !== owner || reset !== oldReset) return
    const list = listEl.value
    const control = document.activeElement
    if (!list || !(control instanceof HTMLElement) || !list.contains(control)) return
    const keyboardFavorite = traversal?.control === control && traversal.favoriteId !== null
    const nextTitle = takeNextTitle(control, rows, previous)
    const before =
      rows !== previous &&
      (keyboardFavorite || (searching.value && !skipScroll(control))) &&
      control.closest('[data-song]')
        ? control.getBoundingClientRect()
        : null
    const wasVisible = before && before.bottom > 0 && before.top < visibleBottom(before)
    await nextTick()
    if (
      !mounted.value ||
      entry !== router.currentRoute.value ||
      session !== library.session ||
      reset !== searchReset.value ||
      !list.isConnected ||
      readiness.resuming ||
      unavailable(list)
    )
      return
    if (
      nextTitle &&
      (document.activeElement === control || document.activeElement === document.body)
    ) {
      const link = rowLinkTarget(nextTitle.id)
      if (link && !unavailable(link)) {
        link.focus({ preventScroll: true })
        if (document.activeElement === link) keepControlVisible(link)
      }
    }
    if (document.activeElement === document.body) {
      // Moving a keyed row can blur its control without disconnecting it.
      if (list.contains(control) && !unavailable(control)) control.focus({ preventScroll: true })
      if (document.activeElement === document.body)
        fallbackFocusTarget()?.focus({ preventScroll: true })
    }
    if (document.activeElement === control && wasVisible) keepControlVisible(control, before)
  },
)

function unavailable(element: HTMLElement): boolean {
  return (
    !!element.closest(':disabled, [hidden], [aria-disabled="true"], [aria-hidden="true"]') ||
    element.closest<HTMLElement>('[inert]')?.inert === true
  )
}

function keepControlVisible(control: HTMLElement, before?: DOMRect): void {
  const after = control.getBoundingClientRect()
  if (!after.height || after.top === before?.top) return
  // Scroll only the distance needed to clear the bar, including the focus outline and offset.
  const ring = 4
  const overflow = after.bottom + ring - visibleBottom(after)
  const delta = after.top < ring ? Math.floor(after.top - ring) : Math.ceil(Math.max(0, overflow))
  if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' })
}

async function onFavorite(songId: string, value: boolean): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  const control = document.activeElement
  if (
    ((!value && query.value.favorites) || (!searching.value && sort.value === 'recent')) &&
    control instanceof HTMLElement &&
    control.matches('button[aria-pressed]:focus-visible') &&
    control.closest<HTMLElement>('[data-song]')?.dataset.song === songId
  ) {
    advanceFrom(control, songId)
  }
  const result = await setFlag(deps, songId, 'isFavorite', value)
  if (result.kind !== 'ok' && traversal?.control === control) cancelTraversal()
  failure.value = result.kind === 'ok' ? null : t(failureKey(result.kind))
}

function headingTarget(): HTMLElement | null {
  return document.getElementById('library-heading')
}

function fallbackFocusTarget(preferHeading = false): HTMLElement | null {
  if (!preferHeading && songCountEl.value !== null && songCountEl.value.isConnected) {
    return songCountEl.value
  }
  return headingTarget()
}

function rowLinkTarget(songId: string | null): HTMLElement | null {
  if (songId === null) return null
  return document.querySelector<HTMLElement>(`[data-song="${CSS.escape(songId)}"] a`)
}

let restoreToHeadingOnEmpty = false
watch(
  () => library.listSongs.length,
  (count) => {
    if (!restoreToHeadingOnEmpty) return
    restoreToHeadingOnEmpty = false
    if (count === 0) headingTarget()?.focus()
  },
  { flush: 'post' },
)

async function moveFocusAfterRemoval(willBeEmpty = false): Promise<void> {
  restoreToHeadingOnEmpty = true
  await nextTick()
  fallbackFocusTarget(willBeEmpty)?.focus()
}

// Select, bulk actions, and swipe-triggered dialogs --------------------------------------------

const selecting = ref(false)
const selected = ref(new Set<string>())
function startSelecting(): void {
  openSwipeId.value = null
  selecting.value = true
}
function toggle(songId: string, value: boolean): void {
  const next = new Set(selected.value)
  if (value) next.add(songId)
  else next.delete(songId)
  selected.value = next
}
const selectionKey = computed(() => [...selected.value].sort().join(','))
function selectAll(): void {
  selected.value = new Set(results.value.map((song) => song.id))
}
function doneSelecting(): void {
  selecting.value = false
  selected.value = new Set()
}

const selectedSongs = computed(() => results.value.filter((song) => selected.value.has(song.id)))
const allSelectedFavorited = computed(
  () => selectedSongs.value.length > 0 && selectedSongs.value.every((song) => song.isFavorite),
)
const allSelectedArchived = computed(
  () => selectedSongs.value.length > 0 && selectedSongs.value.every((song) => song.isArchived),
)

// Pending confirmation snapshots (shared by bulk bar & single-row swipe actions).
const deleteConfirmOpen = ref(false)
const deleteTargetIds = ref<readonly string[]>([])
const deleteSingleTitle = ref<string | null>(null)
const deleteReturnSongId = ref<string | null>(null)

const archiveConfirmOpen = ref(false)
const archiveTargetIds = ref<readonly string[]>([])
const archiveSingleTitle = ref<string | null>(null)
const archiveReturnSongId = ref<string | null>(null)

watch([query, deleteConfirmOpen, archiveConfirmOpen], ([next, deleting, archiving], [previous]) => {
  if (statusMessage.value === confirmationChanged && (next !== previous || deleting || archiving)) {
    statusMessage.value = null
  }
})

const setlistDialogOpen = ref(false)
const setlistTargetItems = ref<readonly AddSongsToSetlistItem[]>([])
const setlistReturnSongId = ref<string | null>(null)
const setlistNavigating = ref(false)

const tagDialogOpen = ref(false)
const tagTargetIds = ref<readonly string[]>([])
const tagReturnSongId = ref<string | null>(null)
const swipePrefs = usePreference('ui.swipeActions')

function hiddenTarget(id: string): boolean {
  // Concurrent deletions are handled separately by the tag and setlist transactions.
  return library.songsById.has(id) && !matchingIds.value.has(id)
}
watch(matchingIds, (ids) => {
  if (![...selected.value].every((id) => ids.has(id))) {
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)))
  }
  // A confirmation owns a snapshot: never silently apply it to a different selection.
  if (deleteConfirmOpen.value && deleteTargetIds.value.some((id) => !ids.has(id))) {
    deleteConfirmOpen.value = false
    statusMessage.value = confirmationChanged
  }
  if (archiveConfirmOpen.value && archiveTargetIds.value.some((id) => !ids.has(id))) {
    archiveConfirmOpen.value = false
    statusMessage.value = confirmationChanged
  }
})

const deleteDialogTitle = computed(() => {
  if (deleteSingleTitle.value !== null && deleteTargetIds.value.length === 1) {
    return format('confirm.deleteSong.title', { title: deleteSingleTitle.value })
  }
  const count = deleteTargetIds.value.length
  return count === 1
    ? t('library.bulk.deleteTitle.one')
    : format('library.bulk.deleteTitle.other', { count })
})

const deleteDialogBody = computed(() => {
  const count = deleteTargetIds.value.length
  if (count >= LARGE_DELETE_THRESHOLD) {
    return format('library.bulk.deleteBodyLarge', { count })
  }
  return count === 1 ? t('library.bulk.deleteBody.one') : t('library.bulk.deleteBody')
})

const archiveDialogTitle = computed(() => {
  if (archiveSingleTitle.value !== null && archiveTargetIds.value.length === 1) {
    return format('confirm.archive.title', { title: archiveSingleTitle.value })
  }
  const count = archiveTargetIds.value.length
  return count === 1
    ? t('library.bulk.archiveTitle.one')
    : format('library.bulk.archiveTitle.other', { count })
})

function openBulkDelete(): void {
  if (selected.value.size === 0) return
  deleteSingleTitle.value = null
  deleteReturnSongId.value = null
  deleteTargetIds.value = [...selected.value]
  deleteConfirmOpen.value = true
}

function openSwipeDelete(songId: string, title: string): void {
  deleteSingleTitle.value = title
  deleteReturnSongId.value = songId
  deleteTargetIds.value = [songId]
  deleteConfirmOpen.value = true
}

function openBulkArchive(): void {
  if (selected.value.size === 0) return
  archiveSingleTitle.value = null
  archiveReturnSongId.value = null
  archiveTargetIds.value = [...selected.value]
  archiveConfirmOpen.value = true
}

function openSwipeArchive(songId: string, title: string): void {
  archiveSingleTitle.value = title
  archiveReturnSongId.value = songId
  archiveTargetIds.value = [songId]
  archiveConfirmOpen.value = true
}

function openBulkSetlist(): void {
  if (selected.value.size === 0) return
  setlistNavigating.value = false
  setlistReturnSongId.value = null
  setlistTargetItems.value = results.value
    .filter((song) => selected.value.has(song.id))
    .map((song) => ({ songId: song.id }))
  setlistDialogOpen.value = true
}

function openSwipeSetlist(songId: string): void {
  setlistNavigating.value = false
  setlistReturnSongId.value = songId
  setlistTargetItems.value = [{ songId }]
  setlistDialogOpen.value = true
}

function openBulkTag(): void {
  if (selected.value.size === 0) return
  tagReturnSongId.value = null
  tagTargetIds.value = [...selected.value]
  tagDialogOpen.value = true
}

function openSwipeTag(songId: string): void {
  tagReturnSongId.value = songId
  tagTargetIds.value = [songId]
  tagDialogOpen.value = true
}

function dialogReturnFocus(rowSongId: string | null): HTMLElement | null {
  if (rowSongId !== null) return rowLinkTarget(rowSongId) ?? fallbackFocusTarget()
  return selecting.value && selected.value.size > 0 ? null : fallbackFocusTarget()
}

function setlistDialogReturnFocus(): HTMLElement | null {
  if (setlistNavigating.value) return null
  return dialogReturnFocus(setlistReturnSongId.value)
}

async function onConfirmDelete(): Promise<void> {
  if (
    readiness.resuming ||
    bulkBusy.value ||
    deleteTargetIds.value.length === 0 ||
    deleteTargetIds.value.some((id) => !matchingIds.value.has(id))
  )
    return
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  const wasSelecting = selecting.value
  const ids = [...deleteTargetIds.value]
  bulkBusy.value = true
  failure.value = null
  try {
    const result = await deleteSongs(deps, ids)
    if (result.kind !== 'ok') {
      failure.value = t(failureKey(result.kind))
      return
    }
    const { deletedCount } = result.value
    if (wasSelecting) doneSelecting()
    statusMessage.value =
      deletedCount === 0
        ? t('library.bulk.noneAvailable')
        : deletedCount === 1
          ? t('library.bulk.deleted.one')
          : format('library.bulk.deleted.other', { count: deletedCount })
    await moveFocusAfterRemoval()
  } finally {
    bulkBusy.value = false
  }
}

async function onConfirmArchive(): Promise<void> {
  if (
    readiness.resuming ||
    bulkBusy.value ||
    archiveTargetIds.value.length === 0 ||
    archiveTargetIds.value.some((id) => !matchingIds.value.has(id))
  )
    return
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  const wasSelecting = selecting.value
  const ids = [...archiveTargetIds.value]
  bulkBusy.value = true
  failure.value = null
  try {
    const result = await setSongsFlag(deps, ids, 'isArchived', true)
    if (result.kind !== 'ok') {
      failure.value = t(failureKey(result.kind))
      return
    }
    const { updatedCount } = result.value
    if (wasSelecting) doneSelecting()
    statusMessage.value =
      updatedCount === 0
        ? t('library.bulk.noChanges')
        : updatedCount === 1
          ? t('library.bulk.archived.one')
          : format('library.bulk.archived.other', { count: updatedCount })
    await moveFocusAfterRemoval()
  } finally {
    bulkBusy.value = false
  }
}

async function runRestore(ids: readonly string[], exitSelection: boolean): Promise<void> {
  if (readiness.resuming || bulkBusy.value || ids.length === 0) return
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  bulkBusy.value = true
  failure.value = null
  try {
    const result = await setSongsFlag(deps, ids, 'isArchived', false)
    if (result.kind !== 'ok') {
      failure.value = t(failureKey(result.kind))
      return
    }
    const { updatedCount } = result.value
    if (exitSelection) doneSelecting()
    statusMessage.value =
      updatedCount === 0
        ? t('library.bulk.noChanges')
        : updatedCount === 1
          ? t('library.bulk.restored.one')
          : format('library.bulk.restored.other', { count: updatedCount })
    await moveFocusAfterRemoval()
  } finally {
    bulkBusy.value = false
  }
}

async function onBulkToggleFavorite(): Promise<void> {
  if (readiness.resuming || bulkBusy.value || selected.value.size === 0) return
  const deps = owner.deps()
  if (deps === null) {
    failure.value = t(failureKey('stale'))
    return
  }
  const targetValue = !allSelectedFavorited.value
  const ids = [...selected.value]
  bulkBusy.value = true
  failure.value = null
  try {
    const result = await setSongsFlag(deps, ids, 'isFavorite', targetValue)
    if (result.kind !== 'ok') {
      failure.value = t(failureKey(result.kind))
      return
    }
    const { updatedCount } = result.value
    if (updatedCount === 0) {
      statusMessage.value = t('library.bulk.noChanges')
    } else if (targetValue) {
      statusMessage.value =
        updatedCount === 1
          ? t('library.bulk.favorited.one')
          : format('library.bulk.favorited.other', { count: updatedCount })
    } else {
      statusMessage.value =
        updatedCount === 1
          ? t('library.bulk.unfavorited.one')
          : format('library.bulk.unfavorited.other', { count: updatedCount })
    }
  } finally {
    bulkBusy.value = false
  }
}

function onSetlistAdded(payload: {
  readonly setlistId: string
  readonly setlistName: string
  readonly addedCount: number
}): void {
  const fromBulk = setlistReturnSongId.value === null
  failure.value = null
  if (selecting.value) doneSelecting()
  if (fromBulk) {
    setlistNavigating.value = true
    void router.push({ name: 'setlist', params: { setlistId: payload.setlistId } })
    return
  }
  statusMessage.value =
    payload.addedCount === 1
      ? format('library.bulk.addedToSetlist.one', { name: payload.setlistName })
      : format('library.bulk.addedToSetlist.other', {
          count: payload.addedCount,
          name: payload.setlistName,
        })
}

function onBulkTagged(payload: {
  readonly tag: string
  readonly taggedCount: number
  readonly alreadyTaggedCount: number
  readonly missingCount: number
}): void {
  failure.value = null
  if (selecting.value) doneSelecting()
  statusMessage.value =
    payload.taggedCount > 0
      ? payload.taggedCount === 1
        ? format('library.bulk.tagged.one', { tag: payload.tag })
        : format('library.bulk.tagged.other', { count: payload.taggedCount, tag: payload.tag })
      : payload.alreadyTaggedCount > 0
        ? format('library.bulk.alreadyTagged', { tag: payload.tag })
        : t('library.bulk.noneAvailable')
}

// Batch export (B2-2, B2-3, MR-6) --------------------------------------------------------------

const leftOut = ref<readonly string[]>([])
const exportOwner = computed(() => {
  const session = library.session
  return session === null ? null : `${session.userId}:${session.libraryId}`
})
let selectionRound = 0
watch([selectionKey, exportOwner], () => {
  selectionRound += 1
  leftOut.value = []
})
async function prepareBatch(kind: 'chordpro' | 'text') {
  const round = selectionRound
  const ids = [...selected.value]
  const deps = owner.deps()
  leftOut.value = []
  if (!deps) throw new Error('Export unavailable')
  const [{ batchFiles, batchZipFiles }, { zipFile, batchName }] = await Promise.all([
    import('@/export/batch'),
    import('@/export/download'),
  ])
  const { songs, arrangements, verify } = await readSongExport(deps.access, deps.session, ids)
  const batch = await batchFiles(songs, arrangements, kind, t('name.untitled'))
  if (round !== selectionRound) return null
  if (!owner.deps()) throw new Error('Export unavailable')
  leftOut.value = batch.leftOut
  if (batch.files.length === 0) return null
  const file = await zipFile(batchName(new Date()), batchZipFiles(batch))
  if (round !== selectionRound) return null
  if (!owner.deps()) throw new Error('Export unavailable')
  return {
    ...file,
    verify: async () =>
      (await verify()) && round === selectionRound && owner.deps()?.session === deps.session,
  }
}

function clearSearch(): void {
  forgetSearch()
}
</script>

<template>
  <div
    ref="listEl"
    :class="cn('flex flex-col gap-3', selecting && 'pb-44 md:pb-4')"
    data-testid="song-list"
  >
    <LiveRegion
      role="alert"
      :text="
        !library.lists && library.syncSummary?.ownershipBlocked ? t('perform.notReady') : failure
      "
      class="text-sm text-destructive"
    />
    <LiveRegion
      :text="statusMessage === confirmationChanged ? t('library.search.changed') : statusMessage"
      :class="statusMessage === confirmationChanged ? 'text-sm' : 'sr-only'"
      data-testid="song-list-status"
    />
    <LiveRegion :text="announcement" class="sr-only" data-testid="song-results-status" />

    <EmptyState
      v-if="library.lists && library.listSongs.length === 0 && query.status === 'drafts'"
      headline="empty.drafts.headline"
      body="empty.drafts.body"
      :icon="NotebookPen"
    >
      <RouterLink :to="{ name: 'song-new', query: { draft: '1' } }" :class="buttonVariants()">
        {{ t('action.startDraft') }}
      </RouterLink>
    </EmptyState>
    <EmptyState
      v-else-if="library.lists && library.listSongs.length === 0"
      headline="empty.library.headline"
      body="empty.library.body"
      :icon="LibraryBig"
    >
      <RouterLink :to="{ name: 'song-new' }" :class="buttonVariants()">
        {{ t('action.newSong') }}
      </RouterLink>
      <RouterLink :to="{ name: 'import' }" :class="buttonVariants({ variant: 'outline' })">
        {{ t('action.importCharts') }}
      </RouterLink>
    </EmptyState>

    <template v-else-if="library.lists">
      <div class="flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <div class="relative min-w-0 flex-1">
            <label for="library-search" class="sr-only">{{ t('library.search.label') }}</label>
            <Search
              class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="library-search"
              :key="searchReset"
              type="search"
              autocomplete="off"
              :spellcheck="false"
              data-testid="library-search"
              :maxlength="MAX_SEARCH_LENGTH"
              :placeholder="t('library.search.placeholder')"
              :model-value="search"
              :class="cn('min-h-11 bg-card pl-9', search !== '' && 'pr-11')"
              @update:model-value="onSearch"
            />
            <Button
              v-if="search !== ''"
              type="button"
              variant="ghost"
              size="icon"
              class="absolute top-1/2 right-0 -translate-y-1/2"
              :aria-label="t('action.clearSearch')"
              data-testid="clear-search-button"
              @click="clearSearch"
            >
              <X class="size-4" aria-hidden="true" />
            </Button>
          </div>

          <Toggle
            size="icon"
            class="border bg-card data-[state=on]:border-bridge data-[state=on]:bg-raised"
            data-testid="filter-favorites"
            :model-value="query.favorites"
            :aria-label="t('library.filter.favorites')"
            @update:model-value="(value) => update({ favorites: value === true })"
          >
            <Star
              :class="
                cn(
                  'size-4',
                  query.favorites ? 'fill-star-fill stroke-star-stroke' : 'text-muted-foreground',
                )
              "
              aria-hidden="true"
            />
          </Toggle>

          <Popover v-model:open="filtersOpen">
            <PopoverTrigger as-child>
              <Button
                type="button"
                variant="outline"
                class="shrink-0 bg-card px-3"
                data-testid="filters-trigger"
                :aria-label="
                  activeFilterCount > 0
                    ? formatPlural(activeFilterCount, {
                        one: 'action.filtersActive.one',
                        other: 'action.filtersActive.other',
                      })
                    : t('action.filters')
                "
              >
                <SlidersHorizontal class="size-4" aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('action.filters') }}</span>
                <span
                  v-if="activeFilterCount > 0"
                  class="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground"
                  aria-hidden="true"
                >
                  {{ formatNumber(activeFilterCount) }}
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              :inert="readiness.resuming"
              class="flex flex-col gap-4"
              data-testid="filters-popover"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-semibold">{{ t('library.filters.heading') }}</span>
                <Button
                  v-if="activeFilterCount > 0"
                  type="button"
                  variant="ghost"
                  class="px-2 text-xs"
                  data-testid="clear-filters"
                  @click="clearFilters"
                >
                  {{ t('action.clearFilters') }}
                </Button>
              </div>

              <Field>
                <FieldLabel for="library-sort">{{ t('library.sort.label') }}</FieldLabel>
                <NativeSelect
                  id="library-sort"
                  :model-value="sort"
                  @update:model-value="(value) => update({}, value)"
                >
                  <option v-if="searching" value="relevance">
                    {{ t('library.sort.relevance') }}
                  </option>
                  <option value="title">{{ t('library.sort.title') }}</option>
                  <option value="recent">{{ t('library.sort.recent') }}</option>
                </NativeSelect>
              </Field>

              <Field>
                <FieldLabel for="library-status">{{ t('library.filter.status') }}</FieldLabel>
                <NativeSelect
                  id="library-status"
                  data-testid="filter-status"
                  :model-value="query.status"
                  @update:model-value="
                    (value) => update({ status: STATUSES.find((s) => s === value) ?? 'active' })
                  "
                >
                  <option value="active">{{ t('library.status.active') }}</option>
                  <option value="drafts">{{ t('library.status.drafts') }}</option>
                  <option value="archived">{{ t('library.status.archived') }}</option>
                </NativeSelect>
              </Field>

              <Field v-if="languages.length > 0">
                <FieldLabel for="library-language">{{ t('library.filter.language') }}</FieldLabel>
                <NativeSelect
                  id="library-language"
                  :model-value="query.language ?? ''"
                  @update:model-value="(value) => update({ language: value || null })"
                >
                  <option value="">{{ t('library.filter.anyLanguage') }}</option>
                  <option v-for="language in languages" :key="language" :value="language">
                    {{ languageName(language) }}
                  </option>
                </NativeSelect>
              </Field>

              <div v-if="tags.length > 0" class="flex flex-col gap-2">
                <span id="library-tags-label" class="text-sm font-medium">{{
                  t('library.filter.tags')
                }}</span>
                <!-- One tab stop for every tag, arrow keys between them (MR F20). -->
                <ToggleGroup
                  type="multiple"
                  variant="filter"
                  :spacing="2"
                  class="w-full flex-wrap"
                  aria-labelledby="library-tags-label"
                  :model-value="query.tags"
                  @update:model-value="
                    (value) => update({ tags: Array.isArray(value) ? value.map(String) : [] })
                  "
                >
                  <ToggleGroupItem
                    v-for="tag in tags"
                    :key="tag.id"
                    :value="tag.id"
                    class="max-w-full shrink py-2 text-left wrap-anywhere break-words whitespace-normal"
                  >
                    <Check
                      v-if="query.tags.includes(tag.id)"
                      aria-hidden="true"
                      data-testid="tag-check"
                    />
                    {{ tag.label }}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <div
          v-if="activeChips.length > 0"
          class="flex flex-wrap items-center gap-1.5"
          data-testid="active-filter-chips"
        >
          <Button
            v-for="chip in activeChips"
            :key="chip.key"
            type="button"
            variant="secondary"
            class="h-auto max-w-full gap-1.5 px-3 py-1.5 text-left text-xs wrap-anywhere whitespace-normal"
            :aria-label="format('action.removeFilter', { label: chip.label })"
            @click="chip.remove()"
          >
            <span>{{ chip.label }}</span>
            <X class="size-3.5 shrink-0" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-baseline gap-2">
          <p
            ref="songCountEl"
            data-testid="song-count"
            tabindex="-1"
            data-programmatic-focus
            class="text-sm font-medium text-muted-foreground"
          >
            {{ feedback }}
          </p>
          <span class="text-xs text-muted-foreground" data-testid="song-sort-label">
            {{ sortLabel }}
          </span>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button
            v-if="canRetry"
            type="button"
            variant="outline"
            data-testid="retry-search"
            @click="retrySearch"
          >
            {{ t('action.tryAgain') }}
          </Button>
          <template v-if="selecting">
            <Button
              v-if="!incomplete || results.length > 0"
              type="button"
              variant="outline"
              @click="selectAll"
            >
              {{ format('library.selectAll', { count: results.length }) }}
            </Button>
            <Button type="button" variant="outline" @click="doneSelecting">
              {{ t('library.selectDone') }}
            </Button>
          </template>
          <Button
            v-else-if="results.length > 0"
            type="button"
            variant="outline"
            @click="startSelecting"
          >
            {{ t('library.select') }}
          </Button>
        </div>
      </div>

      <section
        v-if="selecting && selected.size > 0"
        class="flex flex-col gap-3 rounded-xl border bg-card p-4"
        data-testid="batch-export"
      >
        <p class="text-sm font-medium">
          {{ format('library.selectedCount', { count: selected.size }) }}
        </p>
        <div class="flex flex-wrap gap-4">
          <!-- Keyed by the selection, so a prepared file never outlives the songs it was made from. -->
          <ExportPanel
            :key="`c-${selectionKey}`"
            :owner-key="exportOwner"
            :label="t('export.chordpro')"
            :prepare="() => prepareBatch('chordpro')"
          />
          <ExportPanel
            :key="`t-${selectionKey}`"
            :owner-key="exportOwner"
            :label="t('export.plainText')"
            :prepare="() => prepareBatch('text')"
          />
        </div>
        <p class="text-sm text-muted-foreground">{{ t('export.notBackup') }}</p>
        <p v-if="leftOut.length > 0" class="text-sm">
          {{ format('export.leftOut', { titles: leftOut.join(', ') }) }}
        </p>
      </section>

      <EmptyState
        v-if="results.length === 0 && searching && library.indexReady"
        data-private-search
        class="wrap-anywhere"
        headline="empty.search.headline"
        body="empty.search.body"
        :params="{ query: query.q }"
        :icon="Search"
      >
        <Button type="button" variant="outline" @click="clearSearch">
          {{ t('action.clearSearch') }}
        </Button>
      </EmptyState>
      <EmptyState
        v-else-if="emptyDraftsView"
        headline="empty.drafts.headline"
        body="empty.drafts.body"
        :icon="NotebookPen"
      >
        <RouterLink :to="{ name: 'song-new', query: { draft: '1' } }" :class="buttonVariants()">
          {{ t('action.startDraft') }}
        </RouterLink>
      </EmptyState>
      <p
        v-else-if="results.length === 0 && !searching && filtered"
        class="text-sm text-muted-foreground"
      >
        {{ t('library.empty.filtered') }}
      </p>

      <ul v-if="shown.length > 0" class="rounded-xl border bg-card">
        <SongRow
          v-for="song in shown"
          :key="song.id"
          :song="song"
          :highlight="highlight === song.id"
          :alternate-title="library.songsById.get(song.id)?.alternateTitle ?? null"
          :summary="library.summaryOf(song.id)"
          :tags="library.labelsOf(song.id)"
          :sort="sort"
          :selecting="selecting"
          :selected="selected.has(song.id)"
          :open-swipe-id="openSwipeId"
          :swipe-config="swipePrefs.value.value.library"
          @update:open-swipe-id="(id) => (openSwipeId = id)"
          @favorite="(value) => onFavorite(song.id, value)"
          @select="(value) => toggle(song.id, value)"
          @add-to-setlist="openSwipeSetlist(song.id)"
          @add-tag="openSwipeTag(song.id)"
          @archive="openSwipeArchive(song.id, song.title)"
          @restore="runRestore([song.id], false)"
          @delete="openSwipeDelete(song.id, song.title)"
        />
      </ul>
      <Button
        v-if="results.length > shown.length"
        type="button"
        variant="outline"
        class="self-center"
        data-testid="show-more-songs"
        @click="onShowMore"
      >
        {{ t('library.showMore') }}
      </Button>

      <BulkActionBar
        v-if="selecting"
        :selected-count="selected.size"
        :all-favorited="allSelectedFavorited"
        :all-archived="allSelectedArchived"
        :busy="bulkBusy"
        @add-to-setlist="openBulkSetlist"
        @add-tag="openBulkTag"
        @toggle-favorite="onBulkToggleFavorite"
        @archive="openBulkArchive"
        @restore="runRestore([...selected], true)"
        @delete="openBulkDelete"
      />
    </template>

    <AddToSetlistDialog
      v-model:open="setlistDialogOpen"
      :items="setlistTargetItems"
      :targets-hidden="
        setlistDialogOpen && setlistTargetItems.some((item) => hiddenTarget(item.songId))
      "
      :return-focus="setlistDialogReturnFocus"
      @added="onSetlistAdded"
    />

    <BulkTagDialog
      v-model:open="tagDialogOpen"
      :song-ids="tagTargetIds"
      :targets-hidden="tagDialogOpen && tagTargetIds.some(hiddenTarget)"
      :existing-tags="tags.map((item) => item.label)"
      :return-focus="() => dialogReturnFocus(tagReturnSongId)"
      @tagged="onBulkTagged"
    />

    <ConfirmDialog
      v-model:open="archiveConfirmOpen"
      :title="archiveDialogTitle"
      :body="t('confirm.archive.body')"
      :confirm="t('action.archive')"
      :return-focus="() => dialogReturnFocus(archiveReturnSongId)"
      @confirm="onConfirmArchive"
    />

    <ConfirmDialog
      v-model:open="deleteConfirmOpen"
      :title="deleteDialogTitle"
      :body="deleteDialogBody"
      :confirm="t('action.delete')"
      :return-focus="() => dialogReturnFocus(deleteReturnSongId)"
      destructive
      @confirm="onConfirmDelete"
    />
  </div>
</template>
