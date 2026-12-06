<script setup lang="ts">
import { Star } from '@lucide/vue'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { buttonVariants } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import type { ListSong } from '@/library/filters'
import type { RowSummary } from '@/library/search'

/** One song in a list (B2 PLAN.md §6.1). The favorite toggle is a 44×44 px target. */
const props = defineProps<{
  song: ListSong
  alternateTitle: string | null
  summary: RowSummary | undefined
  tags: readonly string[]
  selecting: boolean
  selected: boolean
}>()
const emit = defineEmits<{ favorite: [value: boolean]; select: [value: boolean] }>()

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const edited = computed(() =>
  format('song.lastEdited', { date: dateFormat.format(new Date(props.song.touchedAt)) }),
)
const details = computed(() =>
  [props.summary?.artist, props.summary?.key].filter((part) => part !== null && part !== undefined),
)
</script>

<template>
  <li
    data-testid="song-row"
    :data-song="song.id"
    class="flex items-start gap-3 border-b px-1 py-3 last:border-b-0"
  >
    <input
      v-if="selecting"
      type="checkbox"
      class="mt-3 size-5 shrink-0"
      :checked="selected"
      :aria-label="song.title"
      @change="emit('select', ($event.target as HTMLInputElement).checked)"
    />
    <div class="min-w-0 flex-1">
      <RouterLink
        :to="{ name: 'song', params: { songId: song.id } }"
        class="block min-h-11 rounded-md py-1 font-medium break-words hover:underline"
      >
        {{ song.title }}
        <span v-if="alternateTitle" class="block text-sm font-normal text-muted-foreground">
          {{ alternateTitle }}
        </span>
      </RouterLink>
      <p v-if="details.length > 0" class="text-sm text-muted-foreground">
        {{ details.join(' · ') }}
      </p>
      <p class="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span
          v-if="song.isDraft"
          class="rounded border px-1.5 py-0.5 text-xs font-medium text-foreground"
          >{{ t('song.draft') }}</span
        >
        <span
          v-if="song.isArchived"
          class="rounded border px-1.5 py-0.5 text-xs font-medium text-foreground"
          >{{ t('song.archived') }}</span
        >
        <span v-for="tag in tags" :key="tag" class="rounded bg-muted px-1.5 py-0.5 text-xs">{{
          tag
        }}</span>
        <span>{{ edited }}</span>
      </p>
    </div>
    <button
      type="button"
      :class="buttonVariants({ variant: 'ghost', size: 'icon' })"
      :aria-pressed="song.isFavorite"
      :aria-label="
        format(song.isFavorite ? 'song.unfavorite' : 'song.favorite', { title: song.title })
      "
      @click="emit('favorite', !song.isFavorite)"
    >
      <Star :class="song.isFavorite ? 'fill-current' : ''" aria-hidden="true" />
    </button>
  </li>
</template>
