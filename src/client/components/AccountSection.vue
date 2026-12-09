<script setup lang="ts">
import { User } from '@lucide/vue'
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
  <section v-if="account.profile" aria-labelledby="account-heading" class="flex flex-col gap-2">
    <h2 id="account-heading" class="flex items-center gap-2 text-sm font-semibold">
      <User class="size-4 text-muted-foreground" aria-hidden="true" />
      <span>{{ t('account.heading') }}</span>
    </h2>
    <div
      class="divide-y divide-border rounded-xl border bg-card"
      :inert="readiness.resuming"
      data-testid="account-section"
    >
      <div class="flex flex-col gap-3 p-4">
        <p class="text-sm font-medium break-words" data-testid="account-owner">
          {{ format('account.owner', { email: account.profile.email }) }}
        </p>
        <ReadinessNotice
          v-if="notice"
          :entry="notice"
          class="rounded-lg border-0 bg-raised"
          data-testid="account-notice"
          @action="onSongbookAction"
        />
      </div>

      <div class="flex flex-col gap-2 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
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
      </div>

      <details class="px-4 py-1 text-sm text-muted-foreground">
        <summary class="flex min-h-11 cursor-pointer items-center py-2 font-medium text-foreground">
          {{ t('account.support') }}
        </summary>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 pb-3">
          <dt>{{ t('account.id') }}</dt>
          <dd data-testid="account-id" class="font-mono tabular-nums break-all text-foreground">
            {{ account.profile.userId }}
          </dd>
        </dl>
      </details>
    </div>
  </section>
</template>
