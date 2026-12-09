<script setup lang="ts">
import { Download, Plus } from '@lucide/vue'
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import SongList from '@/components/library/SongList.vue'
import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'
import { cn } from '@/lib/utils'
import { useLibraryStore } from '@/stores/library'

const library = useLibraryStore()
</script>

<template>
  <section aria-labelledby="library-heading" class="mx-auto max-w-3xl">
    <div class="flex items-center justify-between gap-2">
      <h1 id="library-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
        {{ t('nav.library') }}
      </h1>
      <div
        v-if="library.session !== null && library.listSongs.length > 0"
        class="flex shrink-0 items-center gap-2"
      >
        <RouterLink
          :to="{ name: 'song-new' }"
          :aria-label="t('action.newSong')"
          :class="cn(buttonVariants(), 'px-3')"
        >
          <Plus class="size-4" aria-hidden="true" />
          <span class="sm:hidden">{{ t('action.newShort') }}</span>
          <span class="hidden sm:inline">{{ t('action.newSong') }}</span>
        </RouterLink>
        <RouterLink
          :to="{ name: 'import' }"
          :aria-label="t('action.importCharts')"
          :class="cn(buttonVariants({ variant: 'outline' }), 'px-3')"
        >
          <Download class="size-4" aria-hidden="true" />
          <span class="hidden sm:inline">{{ t('action.importCharts') }}</span>
        </RouterLink>
      </div>
    </div>
    <LibraryGate class="mt-3">
      <SongList />
    </LibraryGate>
  </section>
</template>
