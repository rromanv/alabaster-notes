<script setup lang="ts">
import LibraryGate from '@/components/LibraryGate.vue'
import { t } from '@/copy/en'
</script>

<template>
  <section aria-labelledby="setlists-heading" class="mx-auto max-w-3xl">
    <h1 id="setlists-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('nav.setlists') }}
    </h1>
    <LibraryGate
      class="mt-6"
      empty-headline="empty.setlists.headline"
      empty-body="empty.setlists.bodyNow"
      count-kind="setlists"
    />
  </section>
</template>
