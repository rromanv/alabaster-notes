<script setup lang="ts">
import { computed } from 'vue'

import { t } from '@/copy/en'
import { useAccountStore } from '@/stores/account'

/**
 * The download's progress (A3 PLAN.md §4.6): a native progress bar, named by the same line it
 * sits under, so no bare numbers appear in templates. Indeterminate until the total is known.
 */
const account = useAccountStore()
const total = computed(() => account.progress?.total ?? 0)
const received = computed(() => Math.min(account.progress?.received ?? 0, total.value))
</script>

<template>
  <progress
    v-if="total > 0"
    data-testid="download-progress"
    class="h-2 w-full"
    :max="total"
    :value="received"
    :aria-label="t('readiness.downloading')"
  />
  <progress
    v-else
    data-testid="download-progress"
    class="h-2 w-full"
    :aria-label="t('readiness.downloading')"
  />
</template>
