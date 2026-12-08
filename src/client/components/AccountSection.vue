<script setup lang="ts">
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { accountNotice } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import ReadinessNotice from './ReadinessNotice.vue'

/**
 * Settings → Account (A3 PLAN.md §4.6, §15 C6, C2 AUTH-06): whose songbook this device holds,
 * separated Sign Out (online session only) and Remove Local Data (destructive), the account ID
 * under "For support", and, for a complete songbook only, the session notice.
 */
const emit = defineEmits<{
  switch: []
  'sign-out': []
  'remove-local': []
}>()
const account = useAccountStore()
const readiness = useReadinessStore()
const { signals, onSongbookAction } = useSongbookNotices(() => {
  emit('switch')
})

const notice = computed(() =>
  readiness.library === 'complete' ? accountNotice(signals.value, readiness.online) : null,
)
const showSignOut = computed(() => account.session !== 'signed-out')
</script>

<template>
  <section v-if="account.profile" aria-labelledby="account-heading" class="mt-8">
    <h2 id="account-heading" class="text-lg font-semibold">{{ t('account.heading') }}</h2>
    <div class="mt-3 flex flex-col gap-3" :inert="readiness.resuming" data-testid="account-section">
      <p data-testid="account-owner">
        {{ format('account.owner', { email: account.profile.email }) }}
      </p>
      <ReadinessNotice
        v-if="notice"
        :entry="notice"
        data-testid="account-notice"
        @action="onSongbookAction"
      />
      <div class="flex flex-wrap items-center gap-2 pt-1">
        <Button
          v-if="showSignOut"
          variant="outline"
          :disabled="!readiness.online || readiness.resuming"
          data-testid="account-sign-out"
          @click="emit('sign-out')"
        >
          {{ t('action.signOut') }}
        </Button>
        <Button
          variant="destructive"
          :disabled="readiness.resuming"
          data-testid="account-remove-local"
          @click="emit('remove-local')"
        >
          {{ t('action.removeLocalData') }}
        </Button>
      </div>
      <p v-if="showSignOut && !readiness.online" class="text-sm text-muted-foreground">
        {{ t('account.signOut.offline') }}
      </p>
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
