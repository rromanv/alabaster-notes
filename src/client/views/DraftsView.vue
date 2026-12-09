<script setup lang="ts">
import { Plus } from '@lucide/vue'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import SongList from '@/components/library/SongList.vue'
import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'
import { cn } from '@/lib/utils'
import { useLibraryStore } from '@/stores/library'

const library = useLibraryStore()
const hasDrafts = computed(() => library.listSongs.some((song) => song.isDraft && !song.isArchived))
</script>

<template>
  <section aria-labelledby="drafts-heading" class="mx-auto max-w-3xl">
    <div class="flex items-center justify-between gap-2">
      <h1 id="drafts-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
        {{ t('nav.drafts') }}
      </h1>
      <RouterLink
        v-if="library.session !== null && hasDrafts"
        :to="{ name: 'song-new', query: { draft: '1' } }"
        :class="cn(buttonVariants(), 'px-3')"
      >
        <Plus class="size-4" aria-hidden="true" />
        {{ t('action.startDraft') }}
      </RouterLink>
    </div>
    <LibraryGate class="mt-3">
      <SongList locked="drafts" />
    </LibraryGate>
  </section>
</template>
