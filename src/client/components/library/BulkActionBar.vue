<script setup lang="ts">
import { Archive, ArchiveRestore, ListPlus, Star, Tag, Trash2 } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { t } from '@/copy/en'

defineProps<{
  selectedCount: number
  allFavorited: boolean
  allArchived: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  'add-to-setlist': []
  'add-tag': []
  'toggle-favorite': []
  archive: []
  restore: []
  delete: []
}>()
</script>

<template>
  <div
    role="region"
    :aria-label="t('library.bulk.landmark')"
    data-testid="bulk-action-bar"
    class="fixed inset-x-0 bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-20 border-t bg-card/95 px-3 py-2 shadow-lg backdrop-blur-xs md:sticky md:bottom-4 md:rounded-xl md:border md:shadow-md"
  >
    <div class="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-add-to-setlist"
        @click="emit('add-to-setlist')"
      >
        <ListPlus aria-hidden="true" />
        {{ t('action.addToSetlist') }}
      </Button>

      <Button
        type="button"
        variant="outline"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-add-tag"
        @click="emit('add-tag')"
      >
        <Tag aria-hidden="true" />
        {{ t('action.addTag') }}
      </Button>

      <Button
        type="button"
        variant="outline"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-favorite"
        @click="emit('toggle-favorite')"
      >
        <Star aria-hidden="true" />
        {{ allFavorited ? t('action.unfavorite') : t('action.favorite') }}
      </Button>

      <Button
        v-if="allArchived"
        type="button"
        variant="outline"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-restore"
        @click="emit('restore')"
      >
        <ArchiveRestore aria-hidden="true" />
        {{ t('action.restore') }}
      </Button>
      <Button
        v-else
        type="button"
        variant="outline"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-archive"
        @click="emit('archive')"
      >
        <Archive aria-hidden="true" />
        {{ t('action.archive') }}
      </Button>

      <Button
        type="button"
        variant="destructive"
        class="px-3"
        :disabled="selectedCount === 0 || busy"
        data-testid="bulk-delete"
        @click="emit('delete')"
      >
        <Trash2 aria-hidden="true" />
        {{ t('action.delete') }}
      </Button>
    </div>
  </div>
</template>
