<script setup lang="ts">
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import SongList from '@/components/library/SongList.vue'
import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'
import { useLibraryStore } from '@/stores/library'

const library = useLibraryStore()
</script>

<template>
  <section aria-labelledby="library-heading" class="mx-auto max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 id="library-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
        {{ t('nav.library') }}
      </h1>
      <div v-if="library.session !== null && library.listSongs.length > 0" class="flex gap-2">
        <RouterLink :to="{ name: 'song-new' }" :class="buttonVariants()">
          {{ t('action.newSong') }}
        </RouterLink>
        <RouterLink :to="{ name: 'import' }" :class="buttonVariants({ variant: 'outline' })">
          {{ t('action.importCharts') }}
        </RouterLink>
      </div>
    </div>
    <LibraryGate class="mt-6">
      <SongList />
    </LibraryGate>
  </section>
</template>
