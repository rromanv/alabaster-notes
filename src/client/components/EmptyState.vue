<script setup lang="ts">
import type { Component } from 'vue'

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { format, t, type CopyKey, type CopyParams } from '@/copy/en'

/** An empty screen: what isn't here yet, and the next step (COPY.md Empty States, MR F26). */
defineProps<{ headline: CopyKey; body: CopyKey; params?: CopyParams; icon?: Component }>()
</script>

<template>
  <Empty class="rounded-lg border border-dashed">
    <EmptyHeader>
      <EmptyMedia v-if="icon" variant="icon">
        <component :is="icon" aria-hidden="true" />
      </EmptyMedia>
      <EmptyTitle>{{ params === undefined ? t(headline) : format(headline, params) }}</EmptyTitle>
      <EmptyDescription>{{ t(body) }}</EmptyDescription>
    </EmptyHeader>
    <EmptyContent v-if="$slots.default" class="flex-row flex-wrap justify-center">
      <slot />
    </EmptyContent>
  </Empty>
</template>
