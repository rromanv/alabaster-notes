<script setup lang="ts">
import { Archive, ArchiveRestore, ListPlus, Star, Trash2 } from '@lucide/vue'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import SwipeRow from '@/components/ui/SwipeRow.vue'
import { Toggle } from '@/components/ui/toggle'
import { format, t } from '@/copy/en'
import type { ListSong, Sort } from '@/library/filters'
import type { RowSummary } from '@/library/search'
import { cn } from '@/lib/utils'

/**
 * Compact song row inside `<ul>` with edge-safe swipe actions, stretched `min-h-11` title link,
 * monospace Key pill, and 44×44 Favorite toggle (E0-03, E0-04, MR F13/F14).
 */
const props = defineProps<{
  song: ListSong
  alternateTitle: string | null
  summary: RowSummary | undefined
  tags: readonly string[]
  sort: Sort
  selecting: boolean
  selected: boolean
  openSwipeId: string | null
}>()

const emit = defineEmits<{
  favorite: [value: boolean]
  select: [value: boolean]
  'update:openSwipeId': [id: string | null]
  'add-to-setlist': []
  archive: []
  restore: []
  delete: []
}>()

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const edited = computed(() =>
  format('song.lastEdited', { date: dateFormat.format(new Date(props.song.touchedAt)) }),
)
const showEdited = computed(
  () =>
    props.sort === 'recent' ||
    (!props.alternateTitle &&
      !props.summary?.artist &&
      !props.song.isDraft &&
      !props.song.isArchived &&
      props.tags.length === 0),
)
</script>

<template>
  <li data-testid="song-row" :data-song="song.id" class="group/row border-b last:border-b-0">
    <SwipeRow
      :id="song.id"
      :open-id="openSwipeId"
      :disabled="selecting"
      has-start-actions
      has-end-actions
      full-swipe-start
      full-swipe-end
      :start-width="144"
      :end-width="144"
      @update:open-id="(id) => emit('update:openSwipeId', id)"
      @full-swipe-start="emit('add-to-setlist')"
      @full-swipe-end="emit('delete')"
    >
      <template #start-actions="{ close, commit, progress, dragging }">
        <button
          type="button"
          :style="{
            width: `${Math.round(72 * (1 - progress))}px`,
            opacity: Number((1 - progress).toFixed(2)),
          }"
          :class="
            cn(
              'flex min-h-11 shrink-0 items-center justify-center overflow-hidden bg-raised text-xs font-medium text-bridge-text',
              !dragging &&
                'transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
              progress === 0 && 'min-w-11',
              commit && 'pointer-events-none',
            )
          "
          :aria-label="
            song.isFavorite
              ? format('library.swipe.unfavorite', { title: song.title })
              : format('song.favorite', { title: song.title })
          "
          data-testid="swipe-favorite"
          @click="
            () => {
              emit('favorite', !song.isFavorite)
              close()
            }
          "
        >
          <span class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1">
            <Star
              class="size-4"
              :class="song.isFavorite ? 'fill-star-fill stroke-star-stroke' : ''"
              aria-hidden="true"
            />
            <span class="whitespace-nowrap">{{
              song.isFavorite ? t('action.unfavorite') : t('action.favorite')
            }}</span>
          </span>
        </button>
        <button
          type="button"
          :class="
            cn(
              'flex min-h-11 min-w-[72px] flex-1 flex-col items-center justify-center gap-0.5 bg-primary px-2 text-xs font-medium text-primary-foreground',
              commit && 'font-semibold',
            )
          "
          :aria-label="format('library.swipe.addToSetlist', { title: song.title })"
          data-testid="swipe-add-to-setlist"
          @click="
            () => {
              close()
              emit('add-to-setlist')
            }
          "
        >
          <ListPlus
            :class="
              cn(
                'size-4 transition-transform duration-150 motion-reduce:transition-none',
                commit && 'scale-110',
              )
            "
            aria-hidden="true"
          />
          <span class="whitespace-nowrap">{{ t('library.swipe.setlist') }}</span>
        </button>
      </template>

      <template #end-actions="{ close, commit, progress, dragging }">
        <button
          v-if="song.isArchived"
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
          :aria-label="format('library.swipe.restore', { title: song.title })"
          data-testid="swipe-restore"
          @click="
            () => {
              close()
              emit('restore')
            }
          "
        >
          <span class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1">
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
          :aria-label="format('library.swipe.archive', { title: song.title })"
          data-testid="swipe-archive"
          @click="
            () => {
              close()
              emit('archive')
            }
          "
        >
          <span class="flex w-[72px] shrink-0 flex-col items-center justify-center gap-0.5 px-1">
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
          :aria-label="format('library.swipe.delete', { title: song.title })"
          data-testid="swipe-delete"
          @click="
            () => {
              close()
              emit('delete')
            }
          "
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

      <div class="@container flex items-center gap-2 px-3 py-0.5">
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
