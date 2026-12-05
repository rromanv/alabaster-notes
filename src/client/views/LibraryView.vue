<script setup lang="ts">
import LibraryGate from '@/components/LibraryGate.vue'
import { t } from '@/copy/en'
</script>

<template>
  <section aria-labelledby="library-heading" class="mx-auto max-w-3xl">
    <h1 id="library-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('nav.library') }}
    </h1>
    <LibraryGate
      class="mt-6"
      empty-headline="empty.library.headline"
      empty-body="empty.library.bodyNow"
      count-kind="songs"
    />
  </section>
</template>
