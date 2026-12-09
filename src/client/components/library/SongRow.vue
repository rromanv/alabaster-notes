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
      <template #start-actions="{ close, commit }">
        <button
          type="button"
          :class="
            cn(
              'flex min-h-11 flex-col items-center justify-center gap-0.5 bg-raised text-xs font-medium text-bridge-text transition-all duration-150',
              commit
                ? 'w-0 overflow-hidden px-0 opacity-0 pointer-events-none'
                : 'min-w-11 w-[72px] px-1',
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
          <Star
            class="size-4"
            :class="song.isFavorite ? 'fill-star-fill stroke-star-stroke' : ''"
            aria-hidden="true"
          />
          <span>{{ song.isFavorite ? t('action.unfavorite') : t('action.favorite') }}</span>
        </button>
        <button
          type="button"
          :class="
            cn(
              'flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 bg-primary text-xs font-medium text-primary-foreground transition-all duration-150',
              commit ? 'flex-1 px-3' : 'w-[72px] px-1',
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
          <ListPlus class="size-4" aria-hidden="true" />
          <span>{{ t('library.swipe.setlist') }}</span>
        </button>
      </template>

      <template #end-actions="{ close, commit }">
        <button
          v-if="song.isArchived"
          type="button"
          :class="
            cn(
              'flex min-h-11 flex-col items-center justify-center gap-0.5 bg-secondary text-xs font-medium text-secondary-foreground transition-all duration-150',
              commit
                ? 'w-0 overflow-hidden px-0 opacity-0 pointer-events-none'
                : 'min-w-11 w-[72px] px-1',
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
          <ArchiveRestore class="size-4" aria-hidden="true" />
          <span>{{ t('action.restore') }}</span>
        </button>
        <button
          v-else
          type="button"
          :class="
            cn(
              'flex min-h-11 flex-col items-center justify-center gap-0.5 bg-secondary text-xs font-medium text-secondary-foreground transition-all duration-150',
              commit
                ? 'w-0 overflow-hidden px-0 opacity-0 pointer-events-none'
                : 'min-w-11 w-[72px] px-1',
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
          <Archive class="size-4" aria-hidden="true" />
          <span>{{ t('action.archive') }}</span>
        </button>
        <button
          type="button"
          :class="
            cn(
              'flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 bg-destructive text-xs font-medium text-destructive-foreground transition-all duration-150',
              commit ? 'flex-1 px-3' : 'w-[72px] px-1',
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
          <Trash2 class="size-4" aria-hidden="true" />
          <span>{{ t('action.delete') }}</span>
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
