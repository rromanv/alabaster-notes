<script setup lang="ts">
import { computed, onMounted } from 'vue'

import ReadinessNotice from '@/components/ReadinessNotice.vue'
import StorageErrorNotice from '@/components/StorageErrorNotice.vue'
import { t } from '@/copy/en'
import { settingsReadinessView, type RecoveryAction } from '@/readiness/copy-map'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()
const view = computed(() => settingsReadinessView(readiness.readiness, readiness.online))
const versionLine = `${__APP_VERSION__} (${__BUILD_ID__})`

// The app line reflects what is stored right now, not only what was stored at launch.
onMounted(() => {
  void readiness.recheckShell()
})

function onStorageAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryStorage()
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
          <ReadinessNotice :entry="view.songbook" data-testid="songbook-line" />
          <ReadinessNotice :entry="view.app" data-testid="app-line" @action="onAppAction" />
        </template>
      </div>
    </section>

    <section aria-labelledby="about-heading" class="mt-8">
      <h2 id="about-heading" class="text-lg font-semibold">{{ t('settings.aboutHeading') }}</h2>
      <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        <dt class="text-muted-foreground">{{ t('settings.version') }}</dt>
        <dd data-testid="app-version" class="font-mono text-sm break-all">{{ versionLine }}</dd>
      </dl>
    </section>
  </section>
</template>
