<script setup lang="ts">
import { RouterLink } from 'vue-router'

import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'
</script>

<template>
  <section aria-labelledby="not-found-heading" class="mx-auto max-w-3xl">
    <h1 id="not-found-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('notFound.title') }}
    </h1>
    <p class="mt-2 text-muted-foreground">{{ t('notFound.body') }}</p>
    <RouterLink to="/library" :class="buttonVariants({ variant: 'outline' })" class="mt-6">
      {{ t('notFound.action') }}
    </RouterLink>
  </section>
</template>
