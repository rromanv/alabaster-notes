<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import { buttonVariants } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { NOTICES } from '@/legal/notices.generated'

/**
 * One notice's license, shown in full and available offline (B2 PLAN.md §6.4), found by its
 * `name@version` (B1.1 PLAN.md §12 AM12).
 */
const route = useRoute()
const id = computed(() => String(route.params.package ?? ''))
const notice = computed(() => NOTICES.find((entry) => entry.id === id.value) ?? null)
</script>

<template>
  <section aria-labelledby="license-heading" class="mx-auto flex max-w-3xl flex-col gap-4">
    <h1
      id="license-heading"
      tabindex="-1"
      class="text-2xl font-semibold tracking-tight break-words"
    >
      {{ format('settings.licenseTitle', { name: notice?.name ?? id }) }}
    </h1>
    <template v-if="notice">
      <p class="text-muted-foreground">
        {{ [notice.version, notice.license].filter((part) => part !== null).join(' · ') }}
      </p>
      <pre
        v-for="text in notice.texts"
        :key="text.file"
        data-testid="license-text"
        class="rounded-lg border bg-card p-4 text-sm whitespace-pre-wrap"
        >{{ text.text }}</pre>
    </template>
    <p v-else>{{ t('settings.licenseMissing') }}</p>
    <RouterLink
      :to="{ name: 'settings' }"
      :class="buttonVariants({ variant: 'outline' })"
      class="self-start"
    >
      {{ t('settings.backToSettings') }}
    </RouterLink>
  </section>
</template>
