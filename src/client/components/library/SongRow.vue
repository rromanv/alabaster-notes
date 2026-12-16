<script setup lang="ts">
import { Archive, ArchiveRestore, ListPlus, Star, Tag, Trash2 } from '@lucide/vue'
import { computed, type Component } from 'vue'
import { RouterLink } from 'vue-router'

import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import SwipeRow from '@/components/ui/SwipeRow.vue'
import { Toggle } from '@/components/ui/toggle'
import { format, formatDate, t } from '@/copy'
import type { ListSong, Sort } from '@/library/filters'
import type { RowSummary } from '@/library/search'
import {
  DEFAULT_SWIPE_PREFERENCES,
  resolveSwipeSide,
  type LibrarySwipeAction,
  type SwipePreferences,
} from '@/library/swipe-preferences'
import { cn } from '@/lib/utils'

/**
 * Compact song row inside `<ul>` with configurable edge-safe swipe actions, stretched `min-h-11`
 * title link, monospace Key pill, and 44×44 Favorite toggle (E0-03, E0-04, E7).
 */
const props = withDefaults(
  defineProps<{
    song: ListSong
    highlight?: boolean
    alternateTitle: string | null
    summary: RowSummary | undefined
    tags: readonly string[]
    sort: Sort
    selecting: boolean
    selected: boolean
    openSwipeId: string | null
    swipeConfig?: SwipePreferences['library']
  }>(),
  {
    swipeConfig: () => DEFAULT_SWIPE_PREFERENCES.library,
  },
)

const emit = defineEmits<{
  favorite: [value: boolean]
  select: [value: boolean]
  'update:openSwipeId': [id: string | null]
  'add-to-setlist': []
  'add-tag': []
  archive: []
  restore: []
  delete: []
}>()

const edited = computed(() => format('song.lastEdited', { date: formatDate(props.song.touchedAt) }))
const showEdited = computed(
  () =>
    props.sort === 'recent' ||
    (!props.alternateTitle &&
      !props.summary?.artist &&
      !props.song.isDraft &&
      !props.song.isArchived &&
      props.tags.length === 0),
)

const startSide = computed(() => resolveSwipeSide(props.swipeConfig.right))
const endSide = computed(() => resolveSwipeSide(props.swipeConfig.left))

interface SwipeButtonMeta {
  readonly icon: Component
  readonly iconClass: string
  readonly toneClass: string
  readonly label: string
  readonly ariaLabel: string
  readonly testId: string
}

function actionMeta(action: LibrarySwipeAction): SwipeButtonMeta {
  switch (action) {
    case 'favorite':
      return {
        icon: Star,
        iconClass: props.song.isFavorite ? 'fill-star-fill stroke-star-stroke' : '',
        toneClass: 'bg-raised text-bridge-text',
        label: props.song.isFavorite ? t('library.swipe.unfavoriteLabel') : t('action.favorite'),
        ariaLabel: props.song.isFavorite
          ? format('library.swipe.unfavorite', { title: props.song.title })
          : format('song.favorite', { title: props.song.title }),
        testId: 'swipe-favorite',
      }
    case 'addToSetlist':
      return {
        icon: ListPlus,
        iconClass: '',
        toneClass: 'bg-primary text-primary-foreground',
        label: t('library.swipe.setlist'),
        ariaLabel: format('library.swipe.addToSetlist', { title: props.song.title }),
        testId: 'swipe-add-to-setlist',
      }
    case 'addTag':
      return {
        icon: Tag,
        iconClass: '',
        toneClass: 'bg-secondary text-secondary-foreground',
        label: t('library.swipe.tagLabel'),
        ariaLabel: format('library.swipe.addTag', { title: props.song.title }),
        testId: 'swipe-add-tag',
      }
    case 'archive':
      return props.song.isArchived
        ? {
            icon: ArchiveRestore,
            iconClass: '',
            toneClass: 'bg-secondary text-secondary-foreground',
            label: t('action.restore'),
            ariaLabel: format('library.swipe.restore', { title: props.song.title }),
            testId: 'swipe-restore',
          }
        : {
            icon: Archive,
            iconClass: '',
            toneClass: 'bg-secondary text-secondary-foreground',
            label: t('action.archive'),
            ariaLabel: format('library.swipe.archive', { title: props.song.title }),
            testId: 'swipe-archive',
          }
    case 'delete':
      return {
        icon: Trash2,
        iconClass: '',
        toneClass: 'bg-destructive text-destructive-foreground',
        label: t('action.delete'),
        ariaLabel: format('library.swipe.delete', { title: props.song.title }),
        testId: 'swipe-delete',
      }
  }
}

function triggerAction(action: LibrarySwipeAction, close?: () => void): void {
  if (action === 'favorite') {
    emit('favorite', !props.song.isFavorite)
    close?.()
    return
  }
  close?.()
  if (action === 'addToSetlist') emit('add-to-setlist')
  else if (action === 'addTag') emit('add-tag')
  else if (action === 'archive') {
    if (props.song.isArchived) emit('restore')
    else emit('archive')
  } else {
    emit('delete')
  }
}

function onFullSwipeStart(): void {
  if (startSide.value.longSwipeAction !== null) {
    triggerAction(startSide.value.longSwipeAction)
  }
}

function onFullSwipeEnd(): void {
  if (endSide.value.longSwipeAction !== null) {
    triggerAction(endSide.value.longSwipeAction)
  }
}
</script>

<template>
  <li data-testid="song-row" :data-song="song.id" class="group/row border-b last:border-b-0">
    <SwipeRow
      :id="song.id"
      :open-id="openSwipeId"
      :disabled="selecting"
      :has-start-actions="startSide.hasActions"
      :has-end-actions="endSide.hasActions"
      :full-swipe-start="startSide.fullSwipe"
      :full-swipe-end="endSide.fullSwipe"
      :start-width="startSide.width || 144"
      :end-width="endSide.width || 144"
      @update:open-id="(id) => emit('update:openSwipeId', id)"
      @full-swipe-start="onFullSwipeStart"
      @full-swipe-end="onFullSwipeEnd"
    >
      <template #start-actions="{ close, commit, progress, dragging }">
        <button
          v-if="startSide.collapsingAction !== null"
          type="button"
          :style="
            startSide.fullSwipe
              ? {
                  width: `${Math.round(72 * (1 - progress))}px`,
                  opacity: Number((1 - progress).toFixed(2)),
                }
              : undefined
          "
          :class="
            cn(
              'flex min-h-11 items-center justify-center overflow-hidden text-xs font-medium',
              actionMeta(startSide.collapsingAction).toneClass,
              startSide.fullSwipe ? 'shrink-0' : 'min-w-[72px] flex-1',
              !dragging &&
                'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
              progress === 0 && 'min-w-11',
              commit && startSide.fullSwipe && 'pointer-events-none',
            )
          "
          :aria-label="actionMeta(startSide.collapsingAction).ariaLabel"
          :data-testid="actionMeta(startSide.collapsingAction).testId"
          @click="triggerAction(startSide.collapsingAction, close)"
        >
          <span class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1">
            <component
              :is="actionMeta(startSide.collapsingAction).icon"
              :class="cn('size-4', actionMeta(startSide.collapsingAction).iconClass)"
              aria-hidden="true"
            />
            <span class="whitespace-nowrap">
              {{ actionMeta(startSide.collapsingAction).label }}
            </span>
          </span>
        </button>
        <button
          v-if="startSide.expandingAction !== null"
          type="button"
          :class="
            cn(
              'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 px-2 text-xs font-medium',
              startSide.collapsingAction === null ? 'min-w-[84px]' : 'min-w-[72px]',
              actionMeta(startSide.expandingAction).toneClass,
              commit && startSide.fullSwipe && 'font-semibold',
            )
          "
          :aria-label="actionMeta(startSide.expandingAction).ariaLabel"
          :data-testid="actionMeta(startSide.expandingAction).testId"
          @click="triggerAction(startSide.expandingAction, close)"
        >
          <component
            :is="actionMeta(startSide.expandingAction).icon"
            :class="
              cn(
                'size-4 transition-transform duration-150 motion-reduce:transition-none',
                actionMeta(startSide.expandingAction).iconClass,
                commit && startSide.fullSwipe && 'scale-110',
              )
            "
            aria-hidden="true"
          />
          <span class="whitespace-nowrap">
            {{ actionMeta(startSide.expandingAction).label }}
          </span>
        </button>
      </template>

      <template #end-actions="{ close, commit, progress, dragging }">
        <button
          v-if="endSide.collapsingAction !== null"
          type="button"
          :style="
            endSide.fullSwipe
              ? {
                  width: `${Math.round(72 * (1 - progress))}px`,
                  opacity: Number((1 - progress).toFixed(2)),
                }
              : undefined
          "
          :class="
            cn(
              'flex min-h-11 items-center justify-center overflow-hidden text-xs font-medium',
              actionMeta(endSide.collapsingAction).toneClass,
              endSide.fullSwipe ? 'shrink-0' : 'min-w-[72px] flex-1',
              !dragging &&
                'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
              progress === 0 && 'min-w-11',
              commit && endSide.fullSwipe && 'pointer-events-none',
            )
          "
          :aria-label="actionMeta(endSide.collapsingAction).ariaLabel"
          :data-testid="actionMeta(endSide.collapsingAction).testId"
          @click="triggerAction(endSide.collapsingAction, close)"
        >
          <span class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1">
            <component
              :is="actionMeta(endSide.collapsingAction).icon"
              :class="cn('size-4', actionMeta(endSide.collapsingAction).iconClass)"
              aria-hidden="true"
            />
            <span class="whitespace-nowrap">
              {{ actionMeta(endSide.collapsingAction).label }}
            </span>
          </span>
        </button>
        <button
          v-if="endSide.expandingAction !== null"
          type="button"
          :class="
            cn(
              'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 px-2 text-xs font-medium',
              endSide.collapsingAction === null ? 'min-w-[84px]' : 'min-w-[72px]',
              actionMeta(endSide.expandingAction).toneClass,
              commit && endSide.fullSwipe && 'font-semibold',
            )
          "
          :aria-label="actionMeta(endSide.expandingAction).ariaLabel"
          :data-testid="actionMeta(endSide.expandingAction).testId"
          @click="triggerAction(endSide.expandingAction, close)"
        >
          <component
            :is="actionMeta(endSide.expandingAction).icon"
            :class="
              cn(
                'size-4 transition-transform duration-150 motion-reduce:transition-none',
                actionMeta(endSide.expandingAction).iconClass,
                commit && endSide.fullSwipe && 'scale-110',
              )
            "
            aria-hidden="true"
          />
          <span class="whitespace-nowrap">
            {{ actionMeta(endSide.expandingAction).label }}
          </span>
        </button>
      </template>

      <div
        class="@container flex items-center gap-2 px-3 py-0.5"
        :class="{ 'bg-bridge/10 inset-ring-2 inset-ring-bridge': highlight }"
        :data-return-highlight="highlight || undefined"
      >
        <label
          v-if="selecting"
          class="relative z-10 flex size-11 shrink-0 items-center justify-center"
        >
          <Checkbox
            :model-value="selected"
            :aria-label="song.title"
            @update:model-value="(value) => emit('select', value === true)"
          />
        </label>

        <div class="relative flex min-w-0 flex-1 flex-col justify-center">
          <div class="flex items-center gap-2">
            <span
              v-if="song.isDraft || song.isArchived"
              class="size-2 shrink-0 rounded-full"
              :class="song.isArchived ? 'bg-muted-foreground' : 'bg-bridge'"
              aria-hidden="true"
            />
            <RouterLink
              :to="{ name: 'song', params: { songId: song.id } }"
              class="inline-flex min-h-11 min-w-11 flex-1 items-center pt-1.5 pb-2.5 font-medium leading-snug wrap-anywhere break-words after:absolute after:inset-0 hover:underline"
              >{{ song.title }}</RouterLink
            >
          </div>
          <p
            class="-mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 pb-1.5 text-xs text-muted-foreground"
          >
            <span v-if="alternateTitle" class="wrap-anywhere">{{ alternateTitle }}</span>
            <span v-if="summary?.artist" class="wrap-anywhere">{{ summary.artist }}</span>
            <Badge v-if="song.isDraft" variant="outline" class="px-1.5 py-0 text-[11px]">
              {{ t('song.draft') }}
            </Badge>
            <Badge v-if="song.isArchived" variant="outline" class="px-1.5 py-0 text-[11px]">
              {{ t('song.archived') }}
            </Badge>
            <Badge
              v-for="tag in tags"
              :key="tag"
              variant="secondary"
              class="max-w-full px-1.5 py-0 text-[11px] wrap-anywhere whitespace-normal"
            >
              {{ tag }}
            </Badge>
            <span v-if="showEdited">{{ edited }}</span>
          </p>
        </div>

        <div class="relative z-10 flex shrink-0 items-center gap-1">
          <span
            v-if="summary?.key"
            class="rounded-md bg-key-pill px-2 py-0.5 font-mono text-xs font-semibold text-key-pill-fg"
            data-testid="song-key-pill"
          >
            {{ summary.key }}
          </span>
          <Toggle
            size="icon"
            :model-value="song.isFavorite"
            :aria-label="format('song.favorite', { title: song.title })"
            @update:model-value="(value) => emit('favorite', value)"
          >
            <Star
              :class="
                cn(
                  'size-4',
                  song.isFavorite ? 'fill-star-fill stroke-star-stroke' : 'text-muted-foreground',
                )
              "
              aria-hidden="true"
            />
          </Toggle>
        </div>
      </div>
    </SwipeRow>
  </li>
</template>
