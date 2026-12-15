<script setup lang="ts">
import { Archive, ArchiveRestore, Copy, Download, Play, Plus, Trash2 } from '@lucide/vue'
import { computed, nextTick, onScopeDispose, ref, watch, type Component } from 'vue'
import { onBeforeRouteLeave, RouterLink, useRouter } from 'vue-router'

import EmptyState from '@/components/EmptyState.vue'
import LibraryGate from '@/components/LibraryGate.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SetlistImportDialog from '@/components/setlists/SetlistImportDialog.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import SwipeRow from '@/components/ui/SwipeRow.vue'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, formatCalendarDate, t } from '@/copy'
import {
  createSetlist,
  deleteSetlist,
  duplicateSetlist,
  setSetlistArchived,
} from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import {
  resolveSwipeSide,
  type ResolvedSwipeSide,
  type SetlistSwipeAction,
} from '@/library/swipe-preferences'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { cn } from '@/lib/utils'
import { canQuickStart } from '@/setlists/readiness'
import { prepareStartCheck } from '@/setlists/start-check'
import { useSetlists } from '@/setlists/use-setlists'
import { useReadinessStore } from '@/stores/readiness'

import { fitUtf16, LIMITS } from '../../shared/limits'

const router = useRouter()
const owner = useOwnerSession()
const readiness = useReadinessStore()
const items = useSetlists()
const swipePrefs = usePreference('ui.swipeActions')

const setlistCountEl = ref<HTMLElement | null>(null)
const filter = ref<'active' | 'archived'>('active')
const createOpen = ref(false)
const importOpen = ref(false)
const saving = ref(false)
const createError = ref<string | null>(null)
const actionError = ref<string | null>(null)
const statusMessage = ref<string | null>(null)
const openSwipeId = ref<string | null>(null)

const pendingArchive = ref<{ readonly id: string; readonly name: string } | null>(null)
const archiveConfirmOpen = ref(false)
const pendingDelete = ref<{ readonly id: string; readonly name: string } | null>(null)
const deleteConfirmOpen = ref(false)
const mutating = ref(false)

const visible = computed(() => {
  const list = items.value ?? []
  const wantArchived = filter.value === 'archived'
  return list
    .filter((entry) => (entry.setlist.isArchived ?? false) === wantArchived)
    .sort((a, b) => {
      const dateA = a.setlist.date ?? ''
      const dateB = b.setlist.date ?? ''
      if (dateA !== dateB) return dateB.localeCompare(dateA)
      return b.setlist.updatedAt - a.setlist.updatedAt
    })
    .map((entry) => {
      const startSwipe = resolveRowSwipe('right', entry.entryCount)
      const endSwipe = resolveRowSwipe('left', entry.entryCount)
      return {
        ...entry,
        startSwipe,
        endSwipe,
        startCollapsing:
          startSwipe.collapsingAction === null
            ? null
            : setlistActionMeta(startSwipe.collapsingAction, entry.setlist),
        startExpanding:
          startSwipe.expandingAction === null
            ? null
            : setlistActionMeta(startSwipe.expandingAction, entry.setlist),
        endCollapsing:
          endSwipe.collapsingAction === null
            ? null
            : setlistActionMeta(endSwipe.collapsingAction, entry.setlist),
        endExpanding:
          endSwipe.expandingAction === null
            ? null
            : setlistActionMeta(endSwipe.expandingAction, entry.setlist),
      }
    })
})

const totalActive = computed(
  () => (items.value ?? []).filter((entry) => !(entry.setlist.isArchived ?? false)).length,
)
const totalArchived = computed(
  () => (items.value ?? []).filter((entry) => entry.setlist.isArchived === true).length,
)

watch(totalArchived, (count) => {
  if (count === 0 && filter.value === 'archived') filter.value = 'active'
})

watch(filter, () => {
  openSwipeId.value = null
})

watch(createOpen, (isOpen) => {
  if (isOpen) createError.value = null
})

const countText = computed(() => {
  const count = visible.value.length
  return count === 1 ? t('setlists.count.one') : format('setlists.count.other', { count })
})

function songCountLabel(count: number): string {
  if (count === 0) return t('setlists.songCount.zero')
  return count === 1 ? t('setlists.songCount.one') : format('setlists.songCount.other', { count })
}

function setlistSubtitle(date: string | null | undefined, count: number): string {
  const songs = songCountLabel(count)
  return date ? `${formatCalendarDate(date)} · ${songs}` : songs
}

async function onCreate(payload: {
  readonly name: string
  readonly date: string | null
  readonly notes: string | null
}): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    createError.value = t(failureKey('stale'))
    return
  }
  saving.value = true
  createError.value = null
  try {
    const result = await createSetlist(deps, payload)
    if (result.kind === 'ok') {
      createOpen.value = false
      await router.push({ name: 'setlist', params: { setlistId: result.value } })
      return
    }
    createError.value = t(failureKey(result.kind))
  } finally {
    saving.value = false
  }
}

async function onImported(setlistId: string): Promise<void> {
  await router.push({ name: 'setlist', params: { setlistId } })
}

function onFilterChange(value: unknown): void {
  if (value === 'active' || value === 'archived') filter.value = value
}

let launch = 0
function cancelLaunch(): void {
  launch++
}
onBeforeRouteLeave(cancelLaunch)
onScopeDispose(cancelLaunch)
watch(
  [
    filter,
    createOpen,
    importOpen,
    archiveConfirmOpen,
    deleteConfirmOpen,
    mutating,
    () => readiness.resuming,
  ],
  cancelLaunch,
  { flush: 'sync' },
)

async function quickPerform(setlistId: string): Promise<void> {
  if (readiness.resuming || mutating.value) return
  const request = ++launch
  actionError.value = null
  const detail = await prepareStartCheck(owner.deps, setlistId)()
  if (request !== launch) return
  if (!detail) {
    actionError.value = t('setlist.check.unavailable')
    return
  }
  await router.push({
    name: canQuickStart(detail) ? 'perform-setlist' : 'setlist',
    params: { setlistId },
  })
}

function openSwipeArchive(id: string, name: string, close: () => void): void {
  close()
  pendingArchive.value = { id, name }
  archiveConfirmOpen.value = true
}

function openSwipeDelete(id: string, name: string, close: () => void): void {
  close()
  pendingDelete.value = { id, name }
  deleteConfirmOpen.value = true
}

async function onSwipeDuplicate(id: string, name: string, close: () => void): Promise<void> {
  close()
  if (readiness.resuming || mutating.value) return
  const deps = owner.deps()
  if (deps === null) {
    actionError.value = t(failureKey('stale'))
    return
  }
  mutating.value = true
  actionError.value = null
  try {
    const copyName = fitUtf16(`${name} ${t('setlist.copySuffix')}`, LIMITS.setlistName)
    const result = await duplicateSetlist(deps, id, copyName)
    if (result.kind !== 'ok') {
      actionError.value = t(failureKey(result.kind))
      return
    }
    statusMessage.value = format('setlists.duplicated', { name })
  } finally {
    mutating.value = false
  }
}

interface SetlistSwipeButtonMeta {
  readonly action: SetlistSwipeAction
  readonly icon: Component
  readonly toneClass: string
  readonly label: string
  readonly ariaLabel: string
  readonly testId: string
}

function resolveRowSwipe(
  direction: 'right' | 'left',
  entryCount: number,
): ResolvedSwipeSide<SetlistSwipeAction> {
  return resolveSwipeSide(
    swipePrefs.value.value.setlists[direction],
    (action) => action !== 'perform' || entryCount > 0,
  )
}

function setlistActionMeta(
  action: SetlistSwipeAction,
  setlist: { readonly name: string; readonly isArchived?: boolean },
): SetlistSwipeButtonMeta {
  switch (action) {
    case 'perform':
      return {
        action,
        icon: Play,
        toneClass: 'bg-primary text-primary-foreground',
        label: t('action.perform'),
        ariaLabel: format('setlists.swipe.perform', { name: setlist.name }),
        testId: 'setlist-swipe-perform',
      }
    case 'duplicate':
      return {
        action,
        icon: Copy,
        toneClass: 'bg-secondary text-secondary-foreground',
        label: t('action.duplicate'),
        ariaLabel: format('setlists.swipe.duplicate', { name: setlist.name }),
        testId: 'setlist-swipe-duplicate',
      }
    case 'archive':
      return setlist.isArchived === true
        ? {
            action,
            icon: ArchiveRestore,
            toneClass: 'bg-secondary text-secondary-foreground',
            label: t('action.restore'),
            ariaLabel: format('setlists.swipe.restore', { name: setlist.name }),
            testId: 'setlist-swipe-restore',
          }
        : {
            action,
            icon: Archive,
            toneClass: 'bg-secondary text-secondary-foreground',
            label: t('action.archive'),
            ariaLabel: format('setlists.swipe.archive', { name: setlist.name }),
            testId: 'setlist-swipe-archive',
          }
    case 'delete':
      return {
        action,
        icon: Trash2,
        toneClass: 'bg-destructive text-destructive-foreground',
        label: t('action.delete'),
        ariaLabel: format('setlists.swipe.delete', { name: setlist.name }),
        testId: 'setlist-swipe-delete',
      }
  }
}

function triggerSetlistAction(
  action: SetlistSwipeAction,
  setlist: { readonly id: string; readonly name: string; readonly isArchived?: boolean },
  close: () => void,
): void {
  if (action === 'perform') {
    close()
    void quickPerform(setlist.id)
  } else if (action === 'duplicate') {
    void onSwipeDuplicate(setlist.id, setlist.name, close)
  } else if (action === 'archive') {
    if (setlist.isArchived === true) void onSwipeRestore(setlist.id, setlist.name, close)
    else openSwipeArchive(setlist.id, setlist.name, close)
  } else {
    openSwipeDelete(setlist.id, setlist.name, close)
  }
}

function fallbackFocusTarget(preferHeading = false): HTMLElement | null {
  if (!preferHeading && setlistCountEl.value !== null && setlistCountEl.value.isConnected) {
    return setlistCountEl.value
  }
  return document.getElementById('setlists-heading')
}

function rowReturnFocus(id: string | undefined): HTMLElement | null {
  if (id !== undefined) {
    const link = document.querySelector<HTMLElement>(`[data-setlist="${id}"] a`)
    if (link !== null) return link
  }
  return fallbackFocusTarget()
}

let restoreToHeadingOnEmpty = false
watch(
  () => totalActive.value + totalArchived.value,
  (total) => {
    if (!restoreToHeadingOnEmpty) return
    restoreToHeadingOnEmpty = false
    if (total === 0) document.getElementById('setlists-heading')?.focus()
  },
  { flush: 'post' },
)

async function moveFocusAfterRemoval(willBeEmpty = false): Promise<void> {
  restoreToHeadingOnEmpty = true
  await nextTick()
  fallbackFocusTarget(willBeEmpty)?.focus()
}

async function onConfirmArchive(): Promise<void> {
  const target = pendingArchive.value
  if (readiness.resuming || target === null || mutating.value) return
  const deps = owner.deps()
  if (deps === null) {
    actionError.value = t(failureKey('stale'))
    return
  }
  mutating.value = true
  actionError.value = null
  try {
    const result = await setSetlistArchived(deps, target.id, true)
    if (result.kind !== 'ok') {
      actionError.value = t(failureKey(result.kind))
      return
    }
    statusMessage.value = format('setlists.status.archived', { name: target.name })
    await moveFocusAfterRemoval(false)
  } finally {
    mutating.value = false
  }
}

async function onSwipeRestore(id: string, name: string, close: () => void): Promise<void> {
  close()
  if (readiness.resuming || mutating.value) return
  const deps = owner.deps()
  if (deps === null) {
    actionError.value = t(failureKey('stale'))
    return
  }
  mutating.value = true
  actionError.value = null
  try {
    const result = await setSetlistArchived(deps, id, false)
    if (result.kind !== 'ok') {
      actionError.value = t(failureKey(result.kind))
      return
    }
    statusMessage.value = format('setlists.status.restored', { name })
    await moveFocusAfterRemoval(false)
  } finally {
    mutating.value = false
  }
}

async function onConfirmDelete(): Promise<void> {
  const target = pendingDelete.value
  if (readiness.resuming || target === null || mutating.value) return
  const deps = owner.deps()
  if (deps === null) {
    actionError.value = t(failureKey('stale'))
    return
  }
  const willBeEmpty = totalActive.value + totalArchived.value <= 1
  mutating.value = true
  actionError.value = null
  try {
    const result = await deleteSetlist(deps, target.id)
    if (result.kind !== 'ok') {
      actionError.value = t(failureKey(result.kind))
      return
    }
    statusMessage.value = format('setlists.status.deleted', { name: target.name })
    await moveFocusAfterRemoval(willBeEmpty)
  } finally {
    mutating.value = false
  }
}
</script>

<template>
  <section aria-labelledby="setlists-heading" class="mx-auto flex max-w-3xl flex-col gap-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 id="setlists-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
        {{ t('nav.setlists') }}
      </h1>
      <div v-if="items !== null" class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          class="min-h-11 px-3"
          data-testid="import-setlist"
          @click="importOpen = true"
        >
          <Download aria-hidden="true" />
          {{ t('setlists.import') }}
        </Button>
        <Button
          type="button"
          class="min-h-11 px-3"
          data-testid="create-setlist"
          @click="createOpen = true"
        >
          <Plus aria-hidden="true" />
          {{ t('action.createSetlist') }}
        </Button>
      </div>
    </div>

    <LibraryGate>
      <div class="flex flex-col gap-3">
        <div
          v-if="totalActive > 0 || totalArchived > 0"
          class="flex flex-wrap items-center justify-between gap-3"
        >
          <p
            ref="setlistCountEl"
            tabindex="-1"
            data-programmatic-focus
            class="text-sm text-muted-foreground"
            data-testid="setlist-count"
          >
            {{ countText }}
          </p>
          <ToggleGroup
            v-if="totalArchived > 0"
            type="single"
            variant="filter"
            :model-value="filter"
            :aria-label="t('nav.setlists')"
            data-testid="setlists-filter"
            @update:model-value="onFilterChange"
          >
            <ToggleGroupItem value="active" data-testid="setlists-filter-active">
              {{ t('setlists.filter.active') }}
            </ToggleGroupItem>
            <ToggleGroupItem value="archived" data-testid="setlists-filter-archived">
              {{ t('setlists.filter.archived') }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <LiveRegion role="alert" :text="actionError" class="text-sm text-destructive" />
        <LiveRegion :text="statusMessage" class="sr-only" data-testid="setlists-status" />

        <EmptyState
          v-if="items !== null && visible.length === 0 && filter === 'active'"
          headline="empty.setlists.headline"
          body="empty.setlists.body"
        >
          <Button type="button" class="min-h-11" @click="createOpen = true">
            {{ t('action.createSetlist') }}
          </Button>
        </EmptyState>

        <p
          v-else-if="items !== null && visible.length === 0 && filter === 'archived'"
          class="rounded-xl border bg-card p-6 text-center text-muted-foreground"
        >
          {{ t('setlists.emptyArchived') }}
        </p>

        <ul
          v-else-if="visible.length > 0"
          class="rounded-xl border bg-card"
          data-testid="setlist-list"
        >
          <li
            v-for="item in visible"
            :key="item.setlist.id"
            :data-setlist="item.setlist.id"
            class="group/row border-b last:border-b-0"
            data-testid="setlist-row"
          >
            <SwipeRow
              :id="item.setlist.id"
              v-model:open-id="openSwipeId"
              :has-start-actions="item.startSwipe.hasActions"
              :has-end-actions="item.endSwipe.hasActions"
              :full-swipe-start="item.startSwipe.fullSwipe"
              :full-swipe-end="item.endSwipe.fullSwipe"
              :start-width="item.startSwipe.width || 84"
              :end-width="item.endSwipe.width || 144"
              @full-swipe-start="
                () => {
                  const act = item.startSwipe.longSwipeAction
                  if (act !== null) triggerSetlistAction(act, item.setlist, () => undefined)
                }
              "
              @full-swipe-end="
                () => {
                  const act = item.endSwipe.longSwipeAction
                  if (act !== null) triggerSetlistAction(act, item.setlist, () => undefined)
                }
              "
            >
              <template #start-actions="{ close, commit, progress, dragging }">
                <button
                  v-if="item.startCollapsing !== null"
                  type="button"
                  :style="
                    item.startSwipe.fullSwipe
                      ? {
                          width: `${Math.round(72 * (1 - progress))}px`,
                          opacity: Number((1 - progress).toFixed(2)),
                        }
                      : undefined
                  "
                  :class="
                    cn(
                      'flex min-h-11 items-center justify-center overflow-hidden text-xs font-medium',
                      item.startCollapsing.toneClass,
                      item.startSwipe.fullSwipe ? 'shrink-0' : 'min-w-[72px] flex-1',
                      !dragging &&
                        'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
                      progress === 0 && 'min-w-11',
                      commit && item.startSwipe.fullSwipe && 'pointer-events-none',
                    )
                  "
                  :aria-label="item.startCollapsing.ariaLabel"
                  :data-testid="item.startCollapsing.testId"
                  @click="triggerSetlistAction(item.startCollapsing.action, item.setlist, close)"
                >
                  <span
                    class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1"
                  >
                    <component :is="item.startCollapsing.icon" class="size-4" aria-hidden="true" />
                    <span class="whitespace-nowrap">{{ item.startCollapsing.label }}</span>
                  </span>
                </button>
                <button
                  v-if="item.startExpanding !== null"
                  type="button"
                  :class="
                    cn(
                      'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 px-2 text-xs font-medium',
                      item.startCollapsing === null ? 'min-w-[84px]' : 'min-w-[72px]',
                      item.startExpanding.toneClass,
                      commit && item.startSwipe.fullSwipe && 'font-semibold',
                    )
                  "
                  :aria-label="item.startExpanding.ariaLabel"
                  :data-testid="item.startExpanding.testId"
                  @click="triggerSetlistAction(item.startExpanding.action, item.setlist, close)"
                >
                  <component
                    :is="item.startExpanding.icon"
                    :class="
                      cn(
                        'size-4 transition-transform duration-150 motion-reduce:transition-none',
                        commit && item.startSwipe.fullSwipe && 'scale-110',
                      )
                    "
                    aria-hidden="true"
                  />
                  <span class="whitespace-nowrap">{{ item.startExpanding.label }}</span>
                </button>
              </template>

              <template #end-actions="{ close, commit, progress, dragging }">
                <button
                  v-if="item.endCollapsing !== null"
                  type="button"
                  :style="
                    item.endSwipe.fullSwipe
                      ? {
                          width: `${Math.round(72 * (1 - progress))}px`,
                          opacity: Number((1 - progress).toFixed(2)),
                        }
                      : undefined
                  "
                  :class="
                    cn(
                      'flex min-h-11 items-center justify-center overflow-hidden text-xs font-medium',
                      item.endCollapsing.toneClass,
                      item.endSwipe.fullSwipe ? 'shrink-0' : 'min-w-[72px] flex-1',
                      !dragging &&
                        'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
                      progress === 0 && 'min-w-11',
                      commit && item.endSwipe.fullSwipe && 'pointer-events-none',
                    )
                  "
                  :aria-label="item.endCollapsing.ariaLabel"
                  :data-testid="item.endCollapsing.testId"
                  @click="triggerSetlistAction(item.endCollapsing.action, item.setlist, close)"
                >
                  <span
                    class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1"
                  >
                    <component :is="item.endCollapsing.icon" class="size-4" aria-hidden="true" />
                    <span class="whitespace-nowrap">{{ item.endCollapsing.label }}</span>
                  </span>
                </button>
                <button
                  v-if="item.endExpanding !== null"
                  type="button"
                  :class="
                    cn(
                      'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 px-2 text-xs font-medium',
                      item.endCollapsing === null ? 'min-w-[84px]' : 'min-w-[72px]',
                      item.endExpanding.toneClass,
                      commit && item.endSwipe.fullSwipe && 'font-semibold',
                    )
                  "
                  :aria-label="item.endExpanding.ariaLabel"
                  :data-testid="item.endExpanding.testId"
                  @click="triggerSetlistAction(item.endExpanding.action, item.setlist, close)"
                >
                  <component
                    :is="item.endExpanding.icon"
                    :class="
                      cn(
                        'size-4 transition-transform duration-150 motion-reduce:transition-none',
                        commit && item.endSwipe.fullSwipe && 'scale-110',
                      )
                    "
                    aria-hidden="true"
                  />
                  <span class="whitespace-nowrap">{{ item.endExpanding.label }}</span>
                </button>
              </template>

              <div class="flex items-center justify-between gap-3 px-3 py-1.5">
                <RouterLink
                  :to="{ name: 'setlist', params: { setlistId: item.setlist.id } }"
                  class="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md py-0.5"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-medium wrap-anywhere">{{ item.setlist.name }}</span>
                    <Badge
                      v-if="item.setlist.isArchived"
                      variant="outline"
                      class="px-1.5 py-0 text-[11px]"
                    >
                      {{ t('setlist.archivedBadge') }}
                    </Badge>
                  </div>
                  <span class="text-xs text-muted-foreground">
                    {{ setlistSubtitle(item.setlist.date, item.entryCount) }}
                  </span>
                </RouterLink>

                <Button
                  v-if="item.entryCount > 0"
                  type="button"
                  variant="outline"
                  size="icon"
                  :aria-label="`${t('setlist.startPerformance')}: ${item.setlist.name}`"
                  data-testid="setlist-quick-perform"
                  @click="quickPerform(item.setlist.id)"
                >
                  <Play aria-hidden="true" />
                </Button>
              </div>
            </SwipeRow>
          </li>
        </ul>
      </div>

      <SetlistFormDialog
        v-model:open="createOpen"
        mode="create"
        :saving="saving"
        :error="createError"
        @submit="onCreate"
      />
      <SetlistImportDialog v-model:open="importOpen" @imported="onImported" />

      <ConfirmDialog
        v-model:open="archiveConfirmOpen"
        :title="
          pendingArchive
            ? format('setlists.confirmArchive.title', { name: pendingArchive.name })
            : ''
        "
        :body="t('setlists.confirmArchive.body')"
        :confirm="t('action.archive')"
        :return-focus="() => rowReturnFocus(pendingArchive?.id)"
        @confirm="onConfirmArchive"
      />

      <ConfirmDialog
        v-model:open="deleteConfirmOpen"
        :title="
          pendingDelete ? format('setlist.confirmDelete.title', { name: pendingDelete.name }) : ''
        "
        :body="t('setlist.confirmDelete.body')"
        :confirm="t('setlist.delete')"
        :return-focus="() => rowReturnFocus(pendingDelete?.id)"
        destructive
        @confirm="onConfirmDelete"
      />
    </LibraryGate>
  </section>
</template>
