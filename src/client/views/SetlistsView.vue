<script setup lang="ts">
import { Archive, ArchiveRestore, Download, Play, Plus, Trash2 } from '@lucide/vue'
import { computed, nextTick, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import EmptyState from '@/components/EmptyState.vue'
import LibraryGate from '@/components/LibraryGate.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SetlistImportDialog from '@/components/setlists/SetlistImportDialog.vue'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import SwipeRow from '@/components/ui/SwipeRow.vue'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, formatCalendarDate, t } from '@/copy'
import { createSetlist, deleteSetlist, setSetlistArchived } from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { cn } from '@/lib/utils'
import { useSetlists } from '@/setlists/use-setlists'
import { useReadinessStore } from '@/stores/readiness'

const router = useRouter()
const owner = useOwnerSession()
const readiness = useReadinessStore()
const items = useSetlists()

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

function onSwipePerform(setlistId: string, close: () => void): void {
  close()
  void router.push({ name: 'perform-setlist', params: { setlistId } })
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
              :has-start-actions="item.entryCount > 0"
              has-end-actions
              :full-swipe-start="item.entryCount > 0"
              full-swipe-end
              :start-width="84"
              :end-width="144"
              @full-swipe-start="onSwipePerform(item.setlist.id, () => undefined)"
              @full-swipe-end="openSwipeDelete(item.setlist.id, item.setlist.name, () => undefined)"
            >
              <template #start-actions="{ close, commit }">
                <button
                  type="button"
                  :class="
                    cn(
                      'flex min-h-11 min-w-[84px] flex-1 flex-col items-center justify-center gap-0.5 bg-primary px-2 text-xs font-medium text-primary-foreground',
                      commit && 'font-semibold',
                    )
                  "
                  :aria-label="format('setlists.swipe.perform', { name: item.setlist.name })"
                  data-testid="setlist-swipe-perform"
                  @click="onSwipePerform(item.setlist.id, close)"
                >
                  <Play
                    :class="
                      cn(
                        'size-4 transition-transform duration-150 motion-reduce:transition-none',
                        commit && 'scale-110',
                      )
                    "
                    aria-hidden="true"
                  />
                  <span class="whitespace-nowrap">{{ t('action.perform') }}</span>
                </button>
              </template>

              <template #end-actions="{ close, commit, progress, dragging }">
                <button
                  v-if="item.setlist.isArchived"
                  type="button"
                  :style="{
                    width: `${Math.round(72 * (1 - progress))}px`,
                    opacity: Number((1 - progress).toFixed(2)),
                  }"
                  :class="
                    cn(
                      'flex min-h-11 shrink-0 items-center justify-center overflow-hidden bg-secondary text-xs font-medium text-secondary-foreground',
                      !dragging &&
                        'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
                      progress === 0 && 'min-w-11',
                      commit && 'pointer-events-none',
                    )
                  "
                  :aria-label="format('setlists.swipe.restore', { name: item.setlist.name })"
                  data-testid="setlist-swipe-restore"
                  @click="onSwipeRestore(item.setlist.id, item.setlist.name, close)"
                >
                  <span
                    class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1"
                  >
                    <ArchiveRestore class="size-4" aria-hidden="true" />
                    <span class="whitespace-nowrap">{{ t('action.restore') }}</span>
                  </span>
                </button>
                <button
                  v-else
                  type="button"
                  :style="{
                    width: `${Math.round(72 * (1 - progress))}px`,
                    opacity: Number((1 - progress).toFixed(2)),
                  }"
                  :class="
                    cn(
                      'flex min-h-11 shrink-0 items-center justify-center overflow-hidden bg-secondary text-xs font-medium text-secondary-foreground',
                      !dragging &&
                        'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
                      progress === 0 && 'min-w-11',
                      commit && 'pointer-events-none',
                    )
                  "
                  :aria-label="format('setlists.swipe.archive', { name: item.setlist.name })"
                  data-testid="setlist-swipe-archive"
                  @click="openSwipeArchive(item.setlist.id, item.setlist.name, close)"
                >
                  <span
                    class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1"
                  >
                    <Archive class="size-4" aria-hidden="true" />
                    <span class="whitespace-nowrap">{{ t('action.archive') }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  :class="
                    cn(
                      'flex min-h-11 min-w-[72px] flex-1 flex-col items-center justify-center gap-0.5 bg-destructive px-2 text-xs font-medium text-destructive-foreground',
                      commit && 'font-semibold',
                    )
                  "
                  :aria-label="format('setlists.swipe.delete', { name: item.setlist.name })"
                  data-testid="setlist-swipe-delete"
                  @click="openSwipeDelete(item.setlist.id, item.setlist.name, close)"
                >
                  <Trash2
                    :class="
                      cn(
                        'size-4 transition-transform duration-150 motion-reduce:transition-none',
                        commit && 'scale-110',
                      )
                    "
                    aria-hidden="true"
                  />
                  <span class="whitespace-nowrap">{{ t('action.delete') }}</span>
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

                <RouterLink
                  v-if="item.entryCount > 0"
                  :to="{ name: 'perform-setlist', params: { setlistId: item.setlist.id } }"
                  :class="
                    cn(buttonVariants({ variant: 'outline', size: 'icon' }), 'size-11 shrink-0')
                  "
                  :aria-label="`${t('setlist.startPerformance')}: ${item.setlist.name}`"
                  data-testid="setlist-quick-perform"
                >
                  <Play aria-hidden="true" />
                </RouterLink>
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
