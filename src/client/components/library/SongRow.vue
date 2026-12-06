<script setup lang="ts">
import { Star } from '@lucide/vue'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Toggle } from '@/components/ui/toggle'
import { format, t } from '@/copy/en'
import type { ListSong } from '@/library/filters'
import type { RowSummary } from '@/library/search'
import { cn } from '@/lib/utils'

/**
 * One song in a list (B2 PLAN.md §6.1). The favorite toggle and the selection checkbox are
 * 44×44 px targets; the favorite keeps one label and says its state through `aria-pressed`
 * (MR F13, F14).
 */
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
    class="flex items-start gap-2 border-b px-3 py-3 last:border-b-0"
  >
    <label v-if="selecting" class="flex size-11 shrink-0 items-center justify-center">
      <Checkbox
        :model-value="selected"
        :aria-label="song.title"
        @update:model-value="(value) => emit('select', value === true)"
      />
    </label>
    <div class="flex min-w-0 flex-1 flex-col gap-1">
      <RouterLink
        :to="{ name: 'song', params: { songId: song.id } }"
        class="flex min-h-11 flex-col justify-center rounded-md font-medium break-words hover:underline"
      >
        {{ song.title }}
        <span v-if="alternateTitle" class="text-sm font-normal text-muted-foreground">
          {{ alternateTitle }}
        </span>
      </RouterLink>
      <p v-if="details.length > 0" class="text-sm text-muted-foreground">
        {{ details.join(' · ') }}
      </p>
      <p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge v-if="song.isDraft" variant="outline">{{ t('song.draft') }}</Badge>
        <Badge v-if="song.isArchived" variant="outline">{{ t('song.archived') }}</Badge>
        <Badge v-for="tag in tags" :key="tag" variant="secondary">{{ tag }}</Badge>
        <span>{{ edited }}</span>
      </p>
    </div>
    <Toggle
      size="icon"
      :model-value="song.isFavorite"
      :aria-label="format('song.favorite', { title: song.title })"
      @update:model-value="(value) => emit('favorite', value)"
    >
      <Star :class="cn(song.isFavorite && 'fill-current')" aria-hidden="true" />
    </Toggle>
  </li>
</template>
