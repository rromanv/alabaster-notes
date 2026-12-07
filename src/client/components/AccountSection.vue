<script setup lang="ts">
import { computed } from 'vue'

import { format, t } from '@/copy/en'
import { accountNotice } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import ReadinessNotice from './ReadinessNotice.vue'

/**
 * Settings → Account (A3 PLAN.md §4.6, §15 C6): whose songbook this device holds, the account ID
 * under "For support", and, for a complete songbook only, the session notice. Nothing here ever
 * blocks the songbook. Switch is Settings' to open: it owns the one SwitchAccountDialog (MR F31).
 */
const emit = defineEmits<{ switch: [] }>()
const account = useAccountStore()
const readiness = useReadinessStore()
const { signals, onSongbookAction } = useSongbookNotices(() => {
  emit('switch')
})

const notice = computed(() =>
  readiness.library === 'complete' ? accountNotice(signals.value, readiness.online) : null,
)
</script>

<template>
  <section v-if="account.profile" aria-labelledby="account-heading" class="mt-8">
    <h2 id="account-heading" class="text-lg font-semibold">{{ t('account.heading') }}</h2>
    <div class="mt-3 flex flex-col gap-3" data-testid="account-section">
      <p data-testid="account-owner">
        {{ format('account.owner', { email: account.profile.email }) }}
      </p>
      <ReadinessNotice
        v-if="notice"
        :entry="notice"
        data-testid="account-notice"
        @action="onSongbookAction"
      />
      <details class="text-sm text-muted-foreground">
        <summary class="min-h-11 cursor-pointer py-2">{{ t('account.support') }}</summary>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt>{{ t('account.id') }}</dt>
          <dd data-testid="account-id" class="font-mono break-all">
            {{ account.profile.userId }}
          </dd>
        </dl>
      </details>
    </div>
  </section>
</template>
