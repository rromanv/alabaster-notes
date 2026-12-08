<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

import AccountSection from '@/components/AccountSection.vue'
import BackupSection from '@/components/backup/BackupSection.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ReadinessNotice from '@/components/ReadinessNotice.vue'
import RemoveLocalDataDialog from '@/components/RemoveLocalDataDialog.vue'
import SignOutDialog from '@/components/SignOutDialog.vue'
import StorageErrorNotice from '@/components/StorageErrorNotice.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/copy/en'
import { NOTICES } from '@/legal/notices.generated'
import { noticeLabel } from '@/legal/label'
import { formatAppVersion } from '@/lib/version'
import { usePreference } from '@/library/use-preference'
import { settingsReadinessView, type RecoveryAction } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()
const library = useLibraryStore()
const switching = ref(false)
const signingOut = ref(false)
const removingLocal = ref(false)
const removedAnnouncement = ref<string | null>(null)
const { signals, onSongbookAction, onStorageAction } = useSongbookNotices(() => {
  switching.value = true
})
const view = computed(() =>
  settingsReadinessView(readiness.readiness, readiness.online, signals.value),
)
const instrument = usePreference('instrument')
const versionLine = formatAppVersion(__APP_VERSION__, __GIT_SHA__, __DEPLOY_CHANNEL__)
const buildLine = __BUILD_ID__

// The app line reflects what is stored right now, not only what was stored at launch.
onMounted(() => {
  void readiness.recheckShell()
})

function onAppAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryShell()
}

function onInstrumentChange(value: unknown): void {
  if (value === 'guitar' || value === 'piano') {
    void instrument.set(value)
  }
}

function onLocalRemoved(): void {
  removedAnnouncement.value = t('account.remove.done')
}
</script>

<template>
  <section aria-labelledby="settings-heading" class="mx-auto max-w-3xl">
    <h1 id="settings-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
      {{ t('nav.settings') }}
    </h1>

    <LiveRegion :text="removedAnnouncement" data-testid="settings-removed-status" />

    <AccountSection
      @switch="switching = true"
      @sign-out="signingOut = true"
      @remove-local="
        () => {
          removedAnnouncement = null
          removingLocal = true
        }
      "
    />
    <SignOutDialog v-model:open="signingOut" />
    <RemoveLocalDataDialog v-model:open="removingLocal" @removed="onLocalRemoved" />

    <BackupSection />

    <section
      v-if="library.session !== null"
      aria-labelledby="preferences-heading"
      class="mt-8 flex flex-col gap-3"
      data-testid="settings-preferences"
    >
      <h2 id="preferences-heading" class="text-lg font-semibold">
        {{ t('settings.preferencesHeading') }}
      </h2>
      <div class="flex flex-col gap-2 rounded-lg border bg-card p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <span id="settings-instrument-label" class="text-sm font-medium">
              {{ t('palette.instrument') }}
            </span>
            <p class="text-sm text-muted-foreground">{{ t('settings.instrumentHelp') }}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="filter"
            :model-value="instrument.value.value"
            aria-labelledby="settings-instrument-label"
            data-testid="settings-instrument"
            @update:model-value="onInstrumentChange"
          >
            <ToggleGroupItem value="guitar" data-testid="settings-instrument-guitar">
              {{ t('instrument.guitar') }}
            </ToggleGroupItem>
            <ToggleGroupItem value="piano" data-testid="settings-instrument-piano">
              {{ t('instrument.piano') }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
    </section>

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
        <dt class="text-muted-foreground">{{ t('settings.build') }}</dt>
        <dd data-testid="app-build" class="font-mono text-sm break-all">{{ buildLine }}</dd>
      </dl>
      <section
        aria-labelledby="open-source-heading"
        class="mt-6 flex flex-col gap-3"
        data-testid="open-source"
      >
        <h3 id="open-source-heading" class="font-semibold">{{ t('settings.openSource') }}</h3>
        <p class="text-muted-foreground">{{ t('settings.openSourceBody') }}</p>
        <ul class="flex flex-col gap-1" data-testid="notices">
          <li v-for="notice in NOTICES" :key="notice.id">
            <RouterLink
              :to="{ name: 'license', params: { package: notice.id } }"
              class="inline-flex min-h-11 items-center underline"
            >
              {{ noticeLabel(notice) }}
            </RouterLink>
          </li>
        </ul>
      </section>
    </section>
  </section>
</template>
