<script setup lang="ts">
import LibraryGate from '@/components/LibraryGate.vue'
import { t } from '@/copy/en'
</script>

<template>
  <section aria-labelledby="drafts-heading" class="mx-auto max-w-3xl">
    <h1 id="drafts-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('nav.drafts') }}
    </h1>
    <LibraryGate
      class="mt-6"
      empty-headline="empty.drafts.headline"
      empty-body="empty.drafts.bodyNow"
      count-kind="drafts"
    />
  </section>
</template>
