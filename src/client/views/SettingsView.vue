<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

import AccountSection from '@/components/AccountSection.vue'
import ReadinessNotice from '@/components/ReadinessNotice.vue'
import StorageErrorNotice from '@/components/StorageErrorNotice.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import { format, t } from '@/copy/en'
import { NOTICES } from '@/legal/notices.generated'
import { settingsReadinessView, type RecoveryAction } from '@/readiness/copy-map'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()
const account = useAccountStore()
const view = computed(() =>
  settingsReadinessView(readiness.readiness, readiness.online, {
    session: account.session,
    bootstrap: account.bootstrap,
    mismatch: account.mismatch,
    ownerEmail: account.profile?.email ?? null,
  }),
)
const switching = ref(false)
const versionLine = `${__APP_VERSION__} (${__BUILD_ID__})`

// The app line reflects what is stored right now, not only what was stored at launch.
onMounted(() => {
  void readiness.recheckShell()
})

function onStorageAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryStorage()
}

function onSongbookAction(action: RecoveryAction): void {
  if (action === 'sign-in') account.signIn()
  else if (action === 'switch') switching.value = true
  else void account.tryAgain()
}

function onAppAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryShell()
}
</script>

<template>
  <section aria-labelledby="settings-heading" class="mx-auto max-w-3xl">
    <h1 id="settings-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('nav.settings') }}
    </h1>

    <AccountSection />

    <section aria-labelledby="offline-heading" class="mt-8">
      <h2 id="offline-heading" class="text-lg font-semibold">{{ t('settings.offlineHeading') }}</h2>
      <div class="mt-3 flex flex-col gap-3" data-testid="offline-readiness" :data-view="view.kind">
        <StorageErrorNotice
          v-if="view.kind === 'storage-error'"
          :entry="view.entry"
          @action="onStorageAction"
        />
        <ReadinessNotice
          v-else-if="view.kind === 'overall'"
          :entry="view.entry"
          data-testid="overall-line"
        />
        <template v-else>
          <ReadinessNotice
            :entry="view.songbook"
            data-testid="songbook-line"
            @action="onSongbookAction"
          />
          <ReadinessNotice :entry="view.app" data-testid="app-line" @action="onAppAction" />
        </template>
      </div>
      <SwitchAccountDialog v-model:open="switching" />
    </section>

    <section aria-labelledby="about-heading" class="mt-8">
      <h2 id="about-heading" class="text-lg font-semibold">{{ t('settings.aboutHeading') }}</h2>
      <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        <dt class="text-muted-foreground">{{ t('settings.version') }}</dt>
        <dd data-testid="app-version" class="font-mono text-sm break-all">{{ versionLine }}</dd>
      </dl>
      <section
        aria-labelledby="open-source-heading"
        class="mt-6 flex flex-col gap-3"
        data-testid="open-source"
      >
        <h3 id="open-source-heading" class="font-semibold">{{ t('settings.openSource') }}</h3>
        <p>
          {{ t('settings.gplNotice') }}
          <RouterLink
            :to="{ name: 'license', params: { package: 'chordsheetjs' } }"
            class="inline-flex min-h-11 items-center underline"
            data-testid="gpl-link"
            >{{ t('settings.readLicense') }}</RouterLink
          >
        </p>
        <p data-testid="source-offer">
          {{ format('settings.sourceOffer', { version: versionLine }) }}
        </p>
        <p class="text-muted-foreground">{{ t('settings.openSourceBody') }}</p>
        <ul class="flex flex-col gap-1">
          <li v-for="notice in NOTICES" :key="notice.name">
            <RouterLink
              :to="{ name: 'license', params: { package: notice.name } }"
              class="inline-flex min-h-11 items-center underline"
            >
              {{ notice.name }} {{ notice.version }} · {{ notice.license }}
            </RouterLink>
          </li>
        </ul>
      </section>
    </section>
  </section>
</template>
